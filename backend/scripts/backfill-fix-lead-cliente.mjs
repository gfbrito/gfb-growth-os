/**
 * FIX-lead-cliente (rodada 3): calcula o estado do roteamento (routing_state) das linhas de ads_leads gravadas antes
 * da migração 20261224110000. Até rodar, essas linhas ficam retidas em toda leitura (lista, aviso, CAPI, CRM,
 * automações): "nunca libere sem prova". Não roda na migração nem em produção sem o ok do dono.
 *
 * Mesma regra da ingestão (leadRouting.ts): anúncio, conjunto, campanha e página, só com vínculo atual
 * (cliente não CANCELADO e conta selecionada). OWNED = o cliente da linha é o dono provado; BLOCKED_OTHER_OWNER =
 * outro cliente é o dono (a linha fica escondida; pendência sem dado pessoal para o dono); QUARANTINED = sem dono
 * único (pendência aberta). Só lê linhas com routing_state e routing_dirty_at nulos: as sujas são do ciclo de 1 min.
 *
 * Padrão = contagem (só leitura; nada gravado): quantas linhas iriam para cada estado/motivo.
 * Gravar exige --aplicar: lotes curtos em ordem (client_id, id), escrita condicional (corrida = fica para o ciclo).
 * Retomável: a cada lote imprime a última chave; --depois CLIENTE:ID continua dali. Idempotente: a segunda rodada
 * não acha linha nenhuma (só as sem estado entram).
 *
 * Uso (dentro do container do backend):
 *   node scripts/backfill-fix-lead-cliente.mjs                       # contagem (padrão; não grava)
 *   node scripts/backfill-fix-lead-cliente.mjs --aplicar             # grava
 *   opções: --lote N (1..5000, padrão 500), --depois CLIENTE:ID, --help
 * Fora do container (dev): node --import tsx scripts/backfill-fix-lead-cliente.mjs ...
 *
 * Código de saída: 0 = ok; 1 = erro de banco ou configuração; 2 = opção inválida (sai antes de conectar).
 */
import { pathToFileURL } from "node:url";

export const USO = `Uso: node scripts/backfill-fix-lead-cliente.mjs [--aplicar] [--lote N] [--depois CLIENTE:ID]
  (sem opção)        contagem por estado/motivo; não grava nada
  --aplicar          grava o estado (lotes curtos, escrita condicional)
  --lote N           linhas por lote, 1..5000 (padrão 500); também --lote=N
  --depois C:I       retoma depois da chave (client_id:id) impressa pela rodada anterior; também --depois=C:I
  --help             esta ajuda`;

const LOTE_MAX = 5000;
const PAUSA_MS = 200;

/** Lê os argumentos. Devolve { ajuda } | { erro } | { aplicar, lote, depois }. */
export function lerArgs(argv) {
  let aplicar = false;
  let lote;
  let depois = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") return { ajuda: true };
    if (a === "--aplicar") {
      if (aplicar) return { erro: "--aplicar repetido" };
      aplicar = true;
    } else if (a === "--lote" || a.startsWith("--lote=")) {
      if (lote !== undefined) return { erro: "--lote repetido" };
      const v = a === "--lote" ? argv[++i] : a.slice("--lote=".length);
      if (v === undefined || !/^[0-9]+$/.test(v) || Number(v) < 1 || Number(v) > LOTE_MAX) return { erro: `--lote precisa de um número inteiro de 1 a ${LOTE_MAX}` };
      lote = Number(v);
    } else if (a === "--depois" || a.startsWith("--depois=")) {
      if (depois) return { erro: "--depois repetido" };
      const v = a === "--depois" ? argv[++i] : a.slice("--depois=".length);
      const k = v === undefined ? -1 : v.lastIndexOf(":");
      if (k <= 0 || k === v.length - 1) return { erro: "--depois precisa de CLIENTE:ID" };
      depois = { clientId: v.slice(0, k), id: v.slice(k + 1) };
    } else {
      return { erro: `opção desconhecida: ${a}` };
    }
  }
  return { aplicar, lote: lote ?? 500, depois };
}

// Mesma implementação da aplicação: dist/ na imagem; src/ com tsx no dev. Só cai no src/ se o dist/ não existir.
async function carregar(dist, src) {
  try {
    return await import(dist);
  } catch (err) {
    if (err?.code !== "ERR_MODULE_NOT_FOUND") throw err;
    return import(src);
  }
}

const somar = (acc, o) => {
  for (const [k, v] of Object.entries(o)) if (typeof v === "number") acc[k] = (acc[k] ?? 0) + v;
  return acc;
};

/** Laço dos lotes; `batch` injetável para o teste. Devolve { linhas, ultima, totais, porEstado }. */
export async function rodar(o, batch, log = console.log, pausar = () => new Promise((r) => setTimeout(r, PAUSA_MS))) {
  let after = o.depois;
  let linhas = 0;
  const totais = {};
  const porEstado = {};
  for (;;) {
    const r = await batch({ after, limit: o.lote, aplicar: o.aplicar });
    if (!r.rows) break;
    linhas += r.rows;
    after = r.last;
    const { would, ...stats } = r.stats;
    somar(totais, stats);
    somar(porEstado, would ?? {});
    log(`lote: ${r.rows} linha(s); última chave ${after.clientId}:${after.id}`);
    if (r.rows < o.lote) break;
    if (o.aplicar) await pausar();
  }
  return { linhas, ultima: after, totais, porEstado };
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
  const { backfillBatch } = await carregar("../dist/modules/traffic/leadRouting.estado.js", "../src/modules/traffic/leadRouting.estado.ts");
  const { prisma } = await carregar("../dist/services/db.js", "../src/services/db.ts");
  try {
    const r = await rodar(a, backfillBatch);
    if (!a.aplicar) {
      console.log(`Contagem (nada gravado): ${r.linhas} linha(s) sem estado.`);
      console.log(JSON.stringify(r.porEstado, null, 2));
      console.log("Para gravar, rode com --aplicar (precisa do ok do dono).");
    } else {
      console.log(`Gravado: ${r.linhas} linha(s) lidas.`);
      console.log(JSON.stringify(r.totais, null, 2));
      if (r.totais.raced) console.log("Houve corrida (linha mexida durante o lote): o ciclo de 1 min termina; ou rode de novo.");
    }
    if (r.ultima) console.log(`Última chave: ${r.ultima.clientId}:${r.ultima.id} (para retomar: --depois ${r.ultima.clientId}:${r.ultima.id})`);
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
