/**
 * GT.5 (05 §4.2.4): governance_events com request_id, result, actor_role, motivo condicional e CHECK de kind alargado.
 * - kinds antigos continuam aceitos (com motivo), kinds novos entram, kind fora da lista é recusado;
 * - motivo obrigatório nos 5 kinds antigos, em atribuicao e em politica; opcional (nulo ou não vazio) nos outros;
 * - CHECKs novos NOT VALID, antigos fora, gatilho só-inserção ativo; o create do Prisma dos escritores atuais segue igual;
 * - a volta em etapas documentada em docs/SQL_MANUAL.md (seção GT.5) roda num schema descartável, recusa quando há linha nova e,
 *   sem linha nova, devolve a tabela ao estado da 20261213130000_e_gov_governance_events.
 * Só SQL cru, menos o create. As linhas ficam no banco de teste (a tabela não deixa apagar): target com prefixo único.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { assertTestDatabase } from "./dbGuard.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const PREFIXO = `gt5${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;

const KINDS_ANTIGOS = ["switch", "teto", "fluxo", "pausa", "aprovacao"];
const KINDS_NOVOS = ["atribuicao", "permissao", "meta", "campanha_status", "exportacao", "politica", "calendario", "hub_cadastro"];
const MOTIVO_OBRIGATORIO = new Set([...KINDS_ANTIGOS, "atribuicao", "politica"]);

const MIGRACOES = fileURLToPath(new URL("../../prisma/migrations/", import.meta.url));
const MANUAL = fileURLToPath(new URL("../../../docs/SQL_MANUAL.md", import.meta.url));
const PASTA_EGOV = "20261213130000_e_gov_governance_events";
const PASTA_GT5 = "20261227120000_gt_5_governance_events";

after(async () => {
  if (!enabled) return;
  const { prisma } = await import("../services/db.js");
  await prisma.$disconnect();
});

async function db() {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../services/db.js")).prisma;
}

type Campos = {
  kind: string;
  motivo: string | null;
  target: string;
  result?: string | null;
  requestId?: string | null;
  actorRole?: string | null;
};

async function inserir(c: Campos) {
  const prisma = await db();
  const linhas = await prisma.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO governance_events (kind, target, motivo, result, request_id, actor_role)
    VALUES (${c.kind}, ${c.target}, ${c.motivo}, ${c.result ?? null}, ${c.requestId ?? null}, ${c.actorRole ?? null})
    RETURNING id`;
  return linhas[0].id;
}

/** Separa um arquivo SQL em comandos: ignora comentário de linha, respeita aspas simples e corpo $$...$$. */
function comandos(sql: string): string[] {
  const out: string[] = [];
  let atual = "";
  let i = 0;
  let aspas = false;
  let dolar = false;
  while (i < sql.length) {
    const c = sql[i];
    if (!aspas && !dolar && c === "-" && sql[i + 1] === "-") {
      while (i < sql.length && sql[i] !== "\n") i++;
      continue;
    }
    if (!aspas && c === "$" && sql[i + 1] === "$") {
      dolar = !dolar;
      atual += "$$";
      i += 2;
      continue;
    }
    if (!dolar && c === "'") aspas = !aspas;
    if (!aspas && !dolar && c === ";") {
      if (atual.trim()) out.push(atual.trim());
      atual = "";
      i++;
      continue;
    }
    atual += c;
    i++;
  }
  if (atual.trim()) out.push(atual.trim());
  return out;
}

/** Bloco ```sql da seção GT.5 do SQL_MANUAL.md cuja primeira linha é `-- volta GT.5: <nome>`, já separado em comandos. */
function blocoDaVolta(nome: string): string[] {
  const texto = readFileSync(MANUAL, "utf8");
  const ini = texto.indexOf("## GT.5:");
  assert.ok(ini >= 0, "SQL_MANUAL.md sem a seção GT.5");
  const fim = texto.indexOf("\n## ", ini + 1);
  const secao = texto.slice(ini, fim < 0 ? undefined : fim);
  const bloco = [...secao.matchAll(/```sql\n([\s\S]*?)```/g)].map((m) => m[1]).find((b) => b.startsWith(`-- volta GT.5: ${nome}\n`));
  assert.ok(bloco, `seção GT.5 sem o bloco "volta GT.5: ${nome}"`);
  return comandos(bloco);
}

test("kinds antigos: aceitos com motivo, recusados sem motivo ou com motivo vazio", { skip }, async () => {
  for (const kind of KINDS_ANTIGOS) {
    await inserir({ kind, target: `${PREFIXO}-antigo-${kind}`, motivo: "motivo de teste" });
    await assert.rejects(inserir({ kind, target: `${PREFIXO}-antigo-nulo-${kind}`, motivo: null }), /governance_events_motivo_v2_chk/);
    await assert.rejects(inserir({ kind, target: `${PREFIXO}-antigo-vazio-${kind}`, motivo: "   " }), /governance_events_motivo_v2_chk/);
  }
});

test("kinds novos: aceitos com as colunas novas; motivo obrigatório só em atribuicao e politica", { skip }, async () => {
  const prisma = await db();
  for (const kind of KINDS_NOVOS) {
    const id = await inserir({
      kind,
      target: `${PREFIXO}-novo-${kind}`,
      motivo: "motivo de teste",
      result: "ok",
      requestId: `req-${PREFIXO}`,
      actorRole: "GESTOR",
    });
    const [lida] = await prisma.$queryRaw<Array<{ kind: string; result: string; request_id: string; actor_role: string }>>`
      SELECT kind, result, request_id, actor_role FROM governance_events WHERE id = ${id}`;
    assert.deepEqual(lida, { kind, result: "ok", request_id: `req-${PREFIXO}`, actor_role: "GESTOR" });

    const semMotivo = inserir({ kind, target: `${PREFIXO}-novo-nulo-${kind}`, motivo: null });
    if (MOTIVO_OBRIGATORIO.has(kind)) await assert.rejects(semMotivo, /governance_events_motivo_v2_chk/);
    else assert.equal(typeof (await semMotivo), "bigint");
    await assert.rejects(inserir({ kind, target: `${PREFIXO}-novo-vazio-${kind}`, motivo: " " }), /governance_events_motivo_v2_chk/);
  }
});

test("kind fora da lista é recusado; result só nulo, ok, falhou, negado ou solicitado", { skip }, async () => {
  for (const kind of ["outro", "SWITCH", "", "hub", "campanha"]) {
    await assert.rejects(inserir({ kind, target: `${PREFIXO}-kind-${kind}`, motivo: "teste" }), /governance_events_kind_v2_chk/);
  }
  for (const result of ["ok", "falhou", "negado", "solicitado"]) {
    await inserir({ kind: "meta", target: `${PREFIXO}-res-${result}`, motivo: null, result });
  }
  for (const result of ["sucesso", "OK", ""]) {
    await assert.rejects(
      inserir({ kind: "meta", target: `${PREFIXO}-res-x-${result}`, motivo: null, result }),
      /governance_events_result_chk/,
    );
  }
});

test("catálogo: CHECKs antigos fora, novos NOT VALID, colunas anuláveis e gatilho só-inserção ativo", { skip }, async () => {
  const prisma = await db();
  const checks = await prisma.$queryRaw<Array<{ conname: string; convalidated: boolean }>>`
    SELECT k.conname, k.convalidated FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid
    WHERE c.relname = 'governance_events' AND c.relnamespace = current_schema()::regnamespace AND k.contype = 'c'
    ORDER BY k.conname`;
  assert.deepEqual(checks, [
    { conname: "governance_events_approval_via_chk", convalidated: true },
    { conname: "governance_events_kind_v2_chk", convalidated: false },
    { conname: "governance_events_motivo_v2_chk", convalidated: false },
    { conname: "governance_events_result_chk", convalidated: false },
  ]);

  const colunas = await prisma.$queryRaw<Array<{ column_name: string; is_nullable: string; data_type: string }>>`
    SELECT column_name, is_nullable, data_type FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'governance_events'
      AND column_name IN ('motivo', 'request_id', 'result', 'actor_role')
    ORDER BY column_name`;
  assert.deepEqual(colunas, [
    { column_name: "actor_role", is_nullable: "YES", data_type: "text" },
    { column_name: "motivo", is_nullable: "YES", data_type: "text" },
    { column_name: "request_id", is_nullable: "YES", data_type: "text" },
    { column_name: "result", is_nullable: "YES", data_type: "text" },
  ]);

  const id = await inserir({ kind: "hub_cadastro", target: `${PREFIXO}-gatilho`, motivo: null, result: "solicitado" });
  const MSG = /governance_events é só de inserção/;
  await assert.rejects(prisma.$executeRaw`UPDATE governance_events SET result = 'ok' WHERE id = ${id}`, MSG);
  await assert.rejects(prisma.$executeRaw`DELETE FROM governance_events WHERE id = ${id}`, MSG);
});

test("escritor atual pelo Prisma (como encerrarCliente): mesmo create, colunas novas nulas", { skip }, async () => {
  const prisma = await db();
  const ev = await prisma.governanceEvent.create({
    data: { kind: "pausa", target: `${PREFIXO}-prisma`, motivo: "encerramento de teste", before: { a: 1 }, after: { a: 0 } },
  });
  assert.equal(ev.kind, "pausa");
  assert.equal(ev.motivo, "encerramento de teste");
  assert.equal(ev.requestId, null);
  assert.equal(ev.result, null);
  assert.equal(ev.actorRole, null);
});

test("volta do SQL_MANUAL em etapas, num schema descartável: guardas, recusas, desistência e volta ao estado da E-GOV", { skip }, async () => {
  const prisma = await db();
  const schema = `gt5_volta_${randomBytes(4).toString("hex")}`;
  const egov = comandos(readFileSync(`${MIGRACOES}${PASTA_EGOV}/migration.sql`, "utf8"));
  const gt5 = comandos(readFileSync(`${MIGRACOES}${PASTA_GT5}/migration.sql`, "utf8"));
  const [pre] = blocoDaVolta("pré-checagem");
  const etapa1 = blocoDaVolta("etapa 1");
  const etapa2 = blocoDaVolta("etapa 2");
  // Na etapa 3, BEGIN e COMMIT ficam de fora: o teste inteiro já é uma transação que termina em ROLLBACK.
  const etapa3 = blocoDaVolta("etapa 3").filter((c) => !/^(BEGIN|COMMIT)$/i.test(c));
  const desistir = blocoDaVolta("desistir");
  const FIM = new Error("rollback de propósito");
  const CHECKS_GT5 = [
    "governance_events_approval_via_chk",
    "governance_events_kind_v2_chk",
    "governance_events_motivo_v2_chk",
    "governance_events_result_chk",
  ];

  await assert.rejects(
    prisma.$transaction(
      async (tx) => {
        const run = async (sqls: string[]) => {
          for (const s of sqls) await tx.$executeRawUnsafe(s);
        };
        const checks = () =>
          tx.$queryRawUnsafe<Array<{ conname: string; convalidated: boolean }>>(
            `SELECT k.conname, k.convalidated FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid
             WHERE c.relname = 'governance_events' AND c.relnamespace = $1::regnamespace AND k.contype = 'c' ORDER BY k.conname`,
            schema,
          );
        const pendentes = async () => (await tx.$queryRawUnsafe<Array<{ count: bigint }>>(pre))[0].count;
        const emSavepoint = async (nome: string, fn: () => Promise<void>) => {
          await tx.$executeRawUnsafe(`SAVEPOINT ${nome}`);
          await fn();
          await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${nome}`);
        };

        await tx.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
        await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}"`);
        await tx.$executeRawUnsafe(`CREATE TABLE "_prisma_migrations" ("migration_name" text NOT NULL)`);

        // Estado anterior: E-GOV com uma linha de cada kind antigo.
        await run(egov);
        for (const kind of KINDS_ANTIGOS) {
          await tx.$executeRawUnsafe(`INSERT INTO governance_events (kind, target, motivo) VALUES ($1, 'antes', 'motivo antigo')`, kind);
        }
        await tx.$executeRawUnsafe(`INSERT INTO "_prisma_migrations" VALUES ($1)`, PASTA_GT5);

        // GT.5 aplica e as linhas antigas cabem nos CHECKs novos (VALIDATE varre a tabela).
        await run(gt5);
        for (const k of ["governance_events_kind_v2_chk", "governance_events_motivo_v2_chk", "governance_events_result_chk"]) {
          await tx.$executeRawUnsafe(`ALTER TABLE governance_events VALIDATE CONSTRAINT "${k}"`);
        }
        assert.equal(Number(await pendentes()), 0);

        // Linha nova já gravada: a pré-checagem acusa, a etapa 2 falha no VALIDATE e "desistir" devolve o estado da GT.5.
        await emSavepoint("linha_nova", async () => {
          await tx.$executeRawUnsafe(`INSERT INTO governance_events (kind, target, motivo) VALUES ('meta', 'depois', NULL)`);
          assert.equal(Number(await pendentes()), 1);
          await run(etapa1);
          await assert.rejects(run(etapa2), /governance_events_kind_chk/);
        });
        await emSavepoint("so_coluna_nova", async () => {
          await tx.$executeRawUnsafe(
            `INSERT INTO governance_events (kind, target, motivo, request_id) VALUES ('pausa', 'depois', 'm', 'req-1')`,
          );
          await run(etapa1);
          await assert.rejects(run(etapa2), /governance_events_gt5_volta_colunas_chk/);
        });
        await emSavepoint("desistir", async () => {
          await run(etapa1);
          await run(desistir);
          assert.deepEqual((await checks()).map((c) => c.conname), CHECKS_GT5);
        });

        // Etapa 3 sem a etapa 2 (guardas ainda NOT VALID): recusa pelo catálogo, sem varrer.
        await emSavepoint("sem_etapa2", async () => {
          await run(etapa1);
          await assert.rejects(run(etapa3), /volta recusada/);
        });

        // Volta completa. Depois da etapa 1, gravação incompatível já é recusada pelas guardas.
        await run(etapa1);
        await emSavepoint("guardas", async () => {
          await assert.rejects(
            tx.$executeRawUnsafe(`INSERT INTO governance_events (kind, target, motivo) VALUES ('meta', 'x', 'y')`),
            /governance_events_kind_chk/,
          );
        });
        await emSavepoint("guardas_nulo", async () => {
          await assert.rejects(
            tx.$executeRawUnsafe(`INSERT INTO governance_events (kind, target, motivo) VALUES ('fluxo', 'x', NULL)`),
            /governance_events_(gt5_volta_motivo_nn|motivo_v2)_chk/,
          );
        });
        await emSavepoint("guardas_coluna", async () => {
          await assert.rejects(
            tx.$executeRawUnsafe(`INSERT INTO governance_events (kind, target, motivo, result) VALUES ('fluxo', 'x', 'y', 'ok')`),
            /governance_events_gt5_volta_colunas_chk/,
          );
        });
        await tx.$executeRawUnsafe(`INSERT INTO governance_events (kind, target, motivo) VALUES ('teto', 'durante', 'app N-1')`);
        await run(etapa2);
        await run(etapa3);

        assert.deepEqual(await checks(), [
          { conname: "governance_events_approval_via_chk", convalidated: true },
          { conname: "governance_events_kind_chk", convalidated: true },
          { conname: "governance_events_motivo_chk", convalidated: true },
        ]);
        const colunas = await tx.$queryRawUnsafe<Array<{ column_name: string; is_nullable: string }>>(
          `SELECT column_name, is_nullable FROM information_schema.columns
           WHERE table_schema = $1 AND table_name = 'governance_events' ORDER BY ordinal_position`,
          schema,
        );
        assert.deepEqual(
          colunas.map((c) => `${c.column_name}:${c.is_nullable}`),
          ["id:NO", "created_at:NO", "organization_id:YES", "client_id:YES", "actor_user_id:YES", "kind:NO", "target:YES",
            "before:YES", "after:YES", "motivo:NO", "approval_via:YES"],
        );
        const linhas = await tx.$queryRawUnsafe<Array<{ kind: string }>>(`SELECT kind FROM governance_events ORDER BY id`);
        assert.deepEqual(linhas.map((l) => l.kind), [...KINDS_ANTIGOS, "teto"]);
        const mig = await tx.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM "_prisma_migrations" WHERE migration_name = $1`, PASTA_GT5);
        assert.equal(mig.length, 0);

        // De volta ao estado antigo: kind novo é recusado pelo CHECK antigo e o gatilho segue.
        await emSavepoint("final", async () => {
          await assert.rejects(
            tx.$executeRawUnsafe(`INSERT INTO governance_events (kind, target, motivo) VALUES ('meta', 'x', 'y')`),
            /governance_events_kind_chk/,
          );
        });
        await assert.rejects(tx.$executeRawUnsafe(`DELETE FROM governance_events`), /só de inserção/);
        throw FIM;
      },
      { timeout: 60_000, maxWait: 10_000 },
    ),
    (e) => e === FIM,
  );

  const sobrou = await prisma.$queryRaw<unknown[]>`SELECT 1 FROM pg_namespace WHERE nspname = ${schema}`;
  assert.equal(sobrou.length, 0, "schema descartável ficou no banco");
});
