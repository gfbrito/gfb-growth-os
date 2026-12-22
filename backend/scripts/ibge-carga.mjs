/**
 * HUB.12: script de carga idempotente do IBGE lite (UFs, municípios e aliases).
 * Lê a fixture oficial do repositório (backend/prisma/fixtures/ibge-lite.json) ou um arquivo JSON/CSV passado
 * por --arquivo, faz upsert em lotes no Postgres e imprime as contagens.
 *
 * NÃO roda automaticamente em produção (não é chamado por start.sh nem por migrações).
 * Em NODE_ENV=production exige IBGE_CARGA_ENABLED=1 explicitamente (exceto em --dry-run).
 *
 * Uso:
 *   node scripts/ibge-carga.mjs --dry-run
 *   node scripts/ibge-carga.mjs
 *   node scripts/ibge-carga.mjs --arquivo /caminho/municipios.csv --lote 500
 *   IBGE_CARGA_ENABLED=1 node scripts/ibge-carga.mjs
 * Em desenvolvimento sem build:
 *   npx tsx scripts/ibge-carga.mjs --dry-run
 */
import { readFileSync } from "node:fs";
import { extname, resolve } from "node:path";

const ibge = await import("../dist/modules/hub/ibge/ibge.js").catch(
  () => import("../src/modules/hub/ibge/ibge.ts")
);

function parseArgs(argv) {
  const out = {
    arquivo: null,
    formato: null,
    lote: 500,
    dryRun: false,
    erro: null,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      out.dryRun = true;
    } else if (arg === "--arquivo") {
      const val = argv[++i];
      if (!val || val.startsWith("--")) return { ...out, erro: "--arquivo exige um caminho de arquivo." };
      out.arquivo = resolve(val);
    } else if (arg === "--formato") {
      const val = argv[++i];
      if (val !== "json" && val !== "csv") return { ...out, erro: "--formato deve ser json ou csv." };
      out.formato = val;
    } else if (arg === "--lote") {
      const val = Number(argv[++i]);
      if (!Number.isInteger(val) || val < 1 || val > 2000) {
        return { ...out, erro: "--lote deve ser um inteiro entre 1 e 2000." };
      }
      out.lote = val;
    } else {
      return { ...out, erro: `opção desconhecida: ${arg}` };
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (args.erro) {
  console.error(`[ibge-carga] Recusado: ${args.erro}`);
  process.exit(1);
}

const caminho = args.arquivo ?? ibge.caminhoFixtureIbge();
const formato = args.formato ?? (extname(caminho).toLowerCase() === ".csv" ? "csv" : "json");

const log = (msg, extra) =>
  console.log(`[ibge-carga] ${new Date().toISOString()} ${msg}${extra ? " " + JSON.stringify(extra) : ""}`);

try {
  const conteudo = readFileSync(caminho, "utf8");
  const dados = ibge.parseArquivoIbge(conteudo, formato);

  log("arquivo lido", {
    caminho,
    formato,
    ufs: dados.ufs.length,
    municipios: dados.municipios.length,
    aliases: dados.aliases.length,
    lote: args.lote,
    dryRun: args.dryRun,
  });

  if (args.dryRun) {
    log("dry-run concluído: nada foi gravado no banco");
    process.exit(0);
  }

  if (process.env.NODE_ENV === "production" && process.env.IBGE_CARGA_ENABLED !== "1") {
    console.error("[ibge-carga] Recusado: em NODE_ENV=production defina IBGE_CARGA_ENABLED=1 explicitamente.");
    process.exit(1);
  }

  const store = await import("../dist/modules/hub/ibge/ibge.store.js").catch(
    () => import("../src/modules/hub/ibge/ibge.store.ts")
  );
  const { prisma } = await import("../dist/services/db.js").catch(() => import("../src/services/db.ts"));

  try {
    const res = await store.carregarIbgeNoBanco(prisma, dados, { tamanhoLote: args.lote });
    log("carga concluída", res);
  } finally {
    await prisma.$disconnect();
  }
} catch (err) {
  console.error(`[ibge-carga] Erro: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
