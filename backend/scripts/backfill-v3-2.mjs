/**
 * V3.2-b/V3.2-c: liga cada chip de cliente à sua conta `channel_accounts` do WhatsApp e a fila à conta do chip.
 * Roda depois do deploy da V3.2 (migração 20261215140000).
 * Só escreve no banco do Growth OS: não chama a EvoGo nem a Evolution e não mexe em webhook,
 * status, cota, instance_key ou cliente do chip. Só precisa de DATABASE_URL (EVOLUTION_API_URL/KEY opcionais:
 * só servem para inferir o provedor do chip quando a organização não tem configuração de gateway).
 *
 * Padrão = relatório + contagem (SELECT em transação READ ONLY curta; nada gravado, nenhuma linha travada).
 * Gravar exige --aplicar: cada chip numa transação curta, cada lote da fila na sua, lock_timeout 3s, pausa entre lotes.
 * Ordem fixa ao gravar: chips, chips sem cliente, fila. Idempotente: a segunda rodada não muda nada.
 * Colisão (conta ativa do mesmo instance_key em outro cliente) não liga: vai para migration_conflicts.
 * Chip sem cliente (D111 provisória b): fica AGENCY_SHARED, sem conta.
 *
 * Uso (dentro do container do backend):
 *   node scripts/backfill-v3-2.mjs                  # relatório + contagem (padrão; não grava)
 *   node scripts/backfill-v3-2.mjs --relatorio      # só o relatório dos chips
 *   node scripts/backfill-v3-2.mjs --aplicar        # grava
 *   opções: --lote N | --lote=N (1..10000, padrão 1000), --help
 * Fora do container (dev): node --import tsx scripts/backfill-v3-2.mjs ...
 *
 * Código de saída: 0 = ok; 1 = erro de banco ou configuração; 2 = opção inválida (sai antes de conectar).
 * Se "corrida" ou "travados" vier maior que zero: rode --aplicar de novo depois.
 */
import { pathToFileURL } from "node:url";

export const USO = `Uso: node scripts/backfill-v3-2.mjs [--relatorio | --aplicar] [--lote N]
  (sem opção)    relatório + contagem do que seria ligado; não grava nada
  --relatorio    só o relatório dos chips
  --aplicar      grava (transações curtas, lock_timeout 3s)
  --lote N       tamanho do lote, 1..10000 (padrão 1000); também --lote=N
  --help         esta ajuda`;

const LOTE_MAX = 10_000;
const PAUSA_MS = 200;

/** Lê os argumentos. Devolve { ajuda } | { erro } | { modo: "contar" | "relatorio" | "aplicar", lote: number | undefined }. */
export function lerArgs(argv) {
  let aplicar = false;
  let relatorio = false;
  let lote;
  const loteDe = (v) => {
    if (v === undefined || !/^[0-9]+$/.test(v)) return null;
    const n = Number(v);
    return Number.isSafeInteger(n) && n >= 1 && n <= LOTE_MAX ? n : null;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") return { ajuda: true };
    if (a === "--aplicar") {
      aplicar = true;
    } else if (a === "--relatorio") {
      relatorio = true;
    } else if (a === "--lote" || a.startsWith("--lote=")) {
      if (lote !== undefined) return { erro: "--lote repetido" };
      const v = a === "--lote" ? argv[++i] : a.slice("--lote=".length);
      const n = loteDe(v);
      if (n === null) return { erro: `--lote precisa de um número inteiro de 1 a ${LOTE_MAX}` };
      lote = n;
    } else {
      return { erro: `opção desconhecida: ${a}` };
    }
  }
  if (aplicar && relatorio) return { erro: "--aplicar e --relatorio não andam juntos" };
  return { modo: aplicar ? "aplicar" : relatorio ? "relatorio" : "contar", lote };
}

// Mesma implementação da aplicação: dist/ na imagem; src/ com tsx no dev. Só cai no src/ se o dist/ não existir.
async function carregar() {
  try {
    return await import("../dist/modules/whatsapp/chipConta.js");
  } catch (err) {
    if (err?.code !== "ERR_MODULE_NOT_FOUND") throw err;
    return import("../src/modules/whatsapp/chipConta.ts");
  }
}

const json = (v) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? String(x) : x), 2);

export async function main(argv) {
  const a = lerArgs(argv);
  if (a.ajuda) {
    console.log(USO);
    return 0;
  }
  if (a.erro) {
    console.error(`${a.erro}\n${USO}`);
    return 2;
  }
  if (!(process.env.DATABASE_URL ?? "").trim()) {
    console.error("DATABASE_URL não definida.");
    return 1;
  }
  const { relatorioChips, contarTudo, aplicarTudo } = await carregar();
  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient();
  try {
    console.log("Relatório dos chips:");
    console.log(json(await relatorioChips(prisma)));
    if (a.modo === "relatorio") {
      console.log("Só relatório: nada foi gravado.");
      return 0;
    }
    if (a.modo === "contar") {
      const { chips, fila } = await contarTudo(prisma, { lote: a.lote });
      console.log("Contagem dos chips (nada gravado):");
      console.log(json(chips));
      console.log(`Fila (nada gravado): ${fila.ligariam} seriam ligadas, ${fila.outroCliente} de outro cliente ficariam sem conta; por lote: ${fila.porLote.join(", ") || "nenhum"}`);
      console.log("Só contagem: nada foi gravado. Para gravar, rode com --aplicar.");
      return 0;
    }
    // Pausa curta entre lotes de escrita: deixa o app respirar entre um lote e outro.
    const pausar = () => new Promise((r) => setTimeout(r, PAUSA_MS));
    const { chips, fila } = await aplicarTudo(prisma, { lote: a.lote, pausar });
    console.log("Chips:");
    console.log(json(chips));
    console.log(`Fila: ${fila.ligadas} ligadas, ${fila.outroCliente} de outro cliente ficaram sem conta, ${fila.travadas} travadas; por lote: ${fila.porLote.join(", ") || "nenhum"}`);
    if (chips.corrida || chips.travados || fila.travadas) console.log("Houve corrida ou trava esgotada: rode --aplicar de novo.");
    console.log("Concluído.");
    return 0;
  } catch (err) {
    // Só o código: a mensagem do banco pode trazer dados.
    console.error(`Falhou: ${err?.meta?.code ?? err?.code ?? err?.name ?? "erro"}`);
    return 1;
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
