/**
 * S-org4: preenche organization_id de tasks e task_routines (colunas criadas anuláveis na migração 20261220100000).
 * Roda depois do deploy da S-org4. Só escreve no banco do Growth OS. Só precisa de DATABASE_URL.
 *
 * Padrão = contagem (SELECT em transação READ ONLY curta; nada gravado, nenhuma linha travada).
 * Gravar exige --aplicar: cada lote numa transação curta, lock_timeout 3s, pausa entre lotes.
 * Só toca linha com organization_id nulo: idempotente, a segunda rodada não muda nada.
 *
 * Regras:
 * - Uma organização só no banco: tudo que está nulo recebe ela.
 * - Mais de uma:
 *   - tarefa com cliente → organização do cliente;
 *   - tarefa interna (sem cliente) → organização de quem criou / é responsável, só se for UMA
 *     (membros de várias organizações, ou criador e responsável de organizações diferentes = ambíguo);
 *   - rotina → organização dos clientes inscritos, só se for UMA e a rotina não tiver inscrição da agência;
 *   - o resto fica nulo (continua visível pela regra antiga) e é contado como "ambíguas".
 *
 * Uso (dentro do container do backend):
 *   node scripts/backfill-s-org4.mjs              # contagem (padrão; não grava)
 *   node scripts/backfill-s-org4.mjs --aplicar    # grava
 *   opções: --lote N | --lote=N (1..10000, padrão 500), --help
 * Fora do container (dev): node --import tsx scripts/backfill-s-org4.mjs ...
 *
 * Código de saída: 0 = ok; 1 = erro de banco ou configuração; 2 = opção inválida (sai antes de conectar).
 * Se "travados" vier maior que zero: rode --aplicar de novo depois.
 */
import { pathToFileURL } from "node:url";

export const USO = `Uso: node scripts/backfill-s-org4.mjs [--aplicar] [--lote N]
  (sem opção)    contagem do que seria preenchido; não grava nada
  --aplicar      grava (lotes curtos, lock_timeout 3s, pausa entre lotes)
  --lote N       tamanho do lote, 1..10000 (padrão 500); também --lote=N
  --help         esta ajuda`;

const LOTE_MAX = 10_000;
const LOTE_PADRAO = 500;
const PAUSA_MS = 200;

/** Lê os argumentos. Devolve { ajuda } | { erro } | { modo: "contar" | "aplicar", lote: number | undefined }. */
export function lerArgs(argv) {
  let aplicar = false;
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
  return { modo: aplicar ? "aplicar" : "contar", lote };
}

// ---------------------------------------------------------------------------
// Candidatos (SELECT): cada um devolve id + org resolvida, só de linhas com organization_id nulo.
// ---------------------------------------------------------------------------

const AGENCIA = "__agency__";

const SQL = {
  /** Tarefa com cliente: organização do cliente. */
  tarefasCliente: `SELECT t.id, c.organization_id AS org FROM tasks t JOIN clients c ON c.id = t.client_id
    WHERE t.organization_id IS NULL AND c.organization_id IS NOT NULL`,
  /** Tarefa interna: uma única organização somando criador e responsável. */
  tarefasInternas: `SELECT t.id, min(m.organization_id) AS org FROM tasks t
    JOIN organization_members m ON m.user_id = t.created_by_user_id OR m.user_id = t.assigned_user_id
    WHERE t.organization_id IS NULL AND t.client_id IS NULL
    GROUP BY t.id HAVING count(DISTINCT m.organization_id) = 1`,
  /** Rotina: uma única organização entre os clientes inscritos, sem inscrição da agência. */
  rotinas: `SELECT r.id, min(c.organization_id) AS org FROM task_routines r
    JOIN client_routine_subscriptions s ON s.routine_id = r.id
    LEFT JOIN clients c ON c.id = s.client_id
    WHERE r.organization_id IS NULL
    GROUP BY r.id
    HAVING bool_and(s.client_id <> '${AGENCIA}' AND c.organization_id IS NOT NULL) AND count(DISTINCT c.organization_id) = 1`,
};

async function organizacoes(db) {
  const rows = await db.$queryRawUnsafe(`SELECT id FROM organizations ORDER BY created_at, id`);
  return rows.map((r) => r.id);
}

/** Contagem (transação READ ONLY): nada gravado. */
export async function contar(prisma) {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`SET TRANSACTION READ ONLY`);
    const orgs = await organizacoes(tx);
    const n = async (sql) => Number((await tx.$queryRawUnsafe(`SELECT count(*)::int AS n FROM (${sql}) x`))[0].n);
    const tarefasNulas = await n(`SELECT id FROM tasks WHERE organization_id IS NULL`);
    const rotinasNulas = await n(`SELECT id FROM task_routines WHERE organization_id IS NULL`);
    if (orgs.length === 0) return { organizacoes: 0, tarefasNulas, rotinasNulas, tarefas: 0, rotinas: 0, tarefasAmbiguas: tarefasNulas, rotinasAmbiguas: rotinasNulas };
    if (orgs.length === 1) return { organizacoes: 1, tarefasNulas, rotinasNulas, tarefas: tarefasNulas, rotinas: rotinasNulas, tarefasAmbiguas: 0, rotinasAmbiguas: 0 };
    const tarefas = (await n(SQL.tarefasCliente)) + (await n(SQL.tarefasInternas));
    const rotinas = await n(SQL.rotinas);
    return { organizacoes: orgs.length, tarefasNulas, rotinasNulas, tarefas, rotinas, tarefasAmbiguas: tarefasNulas - tarefas, rotinasAmbiguas: rotinasNulas - rotinas };
  }, { timeout: 60_000 });
}

/** Um lote: trava (SKIP LOCKED) e grava; devolve quantas gravou, ou -1 se a trava esgotou. */
async function lote(prisma, tabela, candidatos, tamanho) {
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '3s'`);
      return tx.$executeRawUnsafe(
        `WITH alvo AS (${candidatos} LIMIT ${Number(tamanho)}),
              livre AS (SELECT x.id, alvo.org FROM ${tabela} x JOIN alvo ON alvo.id = x.id
                        WHERE x.organization_id IS NULL FOR UPDATE OF x SKIP LOCKED)
         UPDATE ${tabela} t SET organization_id = livre.org FROM livre WHERE t.id = livre.id`
      );
    });
  } catch (err) {
    // 55P03 = lock_not_available (lock_timeout)
    if (err?.meta?.code === "55P03" || String(err?.message ?? "").includes("55P03")) return -1;
    throw err;
  }
}

/** Grava em lotes curtos. pausar() entre lotes. */
export async function aplicar(prisma, { lote: tamanho = LOTE_PADRAO, pausar = async () => {} } = {}) {
  const orgs = await organizacoes(prisma);
  const out = { organizacoes: orgs.length, tarefas: 0, rotinas: 0, travados: 0, lotes: 0 };
  if (orgs.length === 0) return out;
  const unica = orgs.length === 1 ? orgs[0].replace(/'/g, "''") : null;
  const passos = unica
    ? [
        ["tasks", "tarefas", `SELECT id, '${unica}'::text AS org FROM tasks WHERE organization_id IS NULL`],
        ["task_routines", "rotinas", `SELECT id, '${unica}'::text AS org FROM task_routines WHERE organization_id IS NULL`],
      ]
    : [
        ["tasks", "tarefas", SQL.tarefasCliente],
        ["tasks", "tarefas", SQL.tarefasInternas],
        ["task_routines", "rotinas", SQL.rotinas],
      ];
  for (const [tabela, campo, sql] of passos) {
    for (;;) {
      const n = await lote(prisma, tabela, sql, tamanho);
      out.lotes++;
      if (n < 0) { out.travados++; break; }
      out[campo] += n;
      if (n < tamanho) break;
      await pausar();
    }
  }
  return out;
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
  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient();
  try {
    const c = await contar(prisma);
    console.log(`Organizações: ${c.organizacoes}. Sem organização: ${c.tarefasNulas} tarefas, ${c.rotinasNulas} rotinas.`);
    console.log(`Preenchíveis: ${c.tarefas} tarefas, ${c.rotinas} rotinas. Ficam nulas (ambíguas): ${c.tarefasAmbiguas} tarefas, ${c.rotinasAmbiguas} rotinas.`);
    if (a.modo === "contar") {
      console.log("Só contagem: nada foi gravado. Para gravar, rode com --aplicar.");
      return 0;
    }
    const pausar = () => new Promise((r) => setTimeout(r, PAUSA_MS));
    const r = await aplicar(prisma, { lote: a.lote ?? LOTE_PADRAO, pausar });
    console.log(`Gravado: ${r.tarefas} tarefas, ${r.rotinas} rotinas em ${r.lotes} lotes; travados: ${r.travados}.`);
    if (r.travados) console.log("Houve trava esgotada: rode --aplicar de novo.");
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
