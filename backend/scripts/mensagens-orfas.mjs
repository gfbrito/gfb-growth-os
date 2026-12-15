/**
 * 0.2: conta, e só com --aplicar --esperado N apaga, as mensagens de chat sem conversa.
 * D20 provisória: por padrão só conta. Apagar exige --esperado N igual à contagem que o dono viu;
 * se a contagem do momento for outra, sai com 3 sem apagar nada.
 * Só precisa de DATABASE_URL. Nunca imprime texto, nome ou telefone: só contagens, datas e id de conversa cortado.
 *
 * Uso (dentro do container do backend):
 *   node scripts/mensagens-orfas.mjs                          # só conta (padrão)
 *   node scripts/mensagens-orfas.mjs --aplicar --esperado N   # apaga em lotes, imprime antes e depois
 *   opções: --lote N | --lote=N (1..10000, padrão 1000), --esperado=N, --help
 * Fora do container (dev): node --import tsx scripts/mensagens-orfas.mjs ...
 *
 * Código de saída: 0 = ok; 1 = erro de banco ou configuração; 2 = opção inválida (sai antes de conectar);
 * 3 = a contagem mudou (nada apagado).
 */
import { pathToFileURL } from "node:url";

export const USO = `Uso: node scripts/mensagens-orfas.mjs [--aplicar --esperado N] [--lote N]
  (sem opção)      conta as mensagens sem conversa; não apaga nada
  --aplicar        apaga (exige --esperado)
  --esperado N     a contagem que o dono viu; se a de agora for outra, nada é apagado
  --lote N         tamanho do lote, 1..10000 (padrão 1000); também --lote=N
  --help           esta ajuda`;

const LOTE_MAX = 10_000;
const PAUSA_MS = 200;

const inteiro = (v, min, max) => {
  if (v === undefined || !/^[0-9]+$/.test(v)) return null;
  const n = Number(v);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
};

/** Devolve { ajuda } | { erro } | { modo: "contar" | "aplicar", lote, esperado }. */
export function lerArgs(argv) {
  let aplicar = false;
  let lote;
  let esperado;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") return { ajuda: true };
    if (a === "--aplicar") {
      aplicar = true;
    } else if (a === "--lote" || a.startsWith("--lote=")) {
      if (lote !== undefined) return { erro: "--lote repetido" };
      const n = inteiro(a === "--lote" ? argv[++i] : a.slice("--lote=".length), 1, LOTE_MAX);
      if (n === null) return { erro: `--lote precisa de um número inteiro de 1 a ${LOTE_MAX}` };
      lote = n;
    } else if (a === "--esperado" || a.startsWith("--esperado=")) {
      if (esperado !== undefined) return { erro: "--esperado repetido" };
      const n = inteiro(a === "--esperado" ? argv[++i] : a.slice("--esperado=".length), 0, Number.MAX_SAFE_INTEGER);
      if (n === null) return { erro: "--esperado precisa de um número inteiro de 0 para cima" };
      esperado = n;
    } else {
      return { erro: `opção desconhecida: ${a}` };
    }
  }
  if (aplicar && esperado === undefined) return { erro: "--aplicar precisa de --esperado N (a contagem que o dono viu)" };
  if (!aplicar && esperado !== undefined) return { erro: "--esperado só vale junto com --aplicar" };
  return { modo: aplicar ? "aplicar" : "contar", lote, esperado };
}

// Mesma implementação da aplicação: dist/ na imagem; src/ com tsx no dev. Só cai no src/ se o dist/ não existir.
async function carregar() {
  try {
    return await import("../dist/modules/whatsapp/mensagensOrfas.js");
  } catch (err) {
    if (err?.code !== "ERR_MODULE_NOT_FOUND") throw err;
    return import("../src/modules/whatsapp/mensagensOrfas.ts");
  }
}

const data = (d) => (d ? new Date(d).toISOString() : "nenhuma");

function imprimirContagem(c) {
  console.log(`Mensagens sem conversa: ${c.total}`);
  console.log(`Mais antiga: ${data(c.maisAntiga)}`);
  console.log(`Mais nova: ${data(c.maisNova)}`);
  if (c.porConversa.length) {
    console.log("Conversas com mais mensagens (id cortado):");
    for (const x of c.porConversa) console.log(`  ${x.conversa}  ${x.n}`);
  }
}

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
  const { contarOrfas, apagarOrfas } = await carregar();
  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient();
  try {
    if (a.modo === "contar") {
      imprimirContagem(await contarOrfas(prisma));
      console.log("Só contagem: nada foi apagado. Para apagar, rode com --aplicar --esperado N.");
      return 0;
    }
    const pausar = () => new Promise((r) => setTimeout(r, PAUSA_MS));
    const r = await apagarOrfas(prisma, { esperado: a.esperado, lote: a.lote, pausar });
    console.log(`Mensagens sem conversa antes: ${r.antes}`);
    console.log(`Apagadas: ${r.apagadas}; por lote: ${r.porLote.join(", ") || "nenhum"}`);
    if (r.travados) console.log(`Travadas (ficaram): ${r.travados}. Rode a contagem e o --aplicar de novo.`);
    console.log(`Mensagens sem conversa depois: ${r.depois}`);
    console.log("Concluído.");
    return 0;
  } catch (err) {
    if (err?.code === "CONTAGEM_MUDOU") {
      console.error(`A contagem mudou: agora são ${err.atual}, você informou ${a.esperado}. Nada foi apagado. Rode a contagem de novo.`);
      return 3;
    }
    // Só o código: a mensagem do banco pode trazer dados.
    console.error(`Falhou: ${err?.meta?.code ?? err?.errorCode ?? err?.code ?? err?.name ?? "erro"}`);
    return 1;
  } finally {
    await prisma.$disconnect().catch(() => {});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
