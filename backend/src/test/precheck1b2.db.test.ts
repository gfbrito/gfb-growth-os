/**
 * 1B.2: CHECK "conta MASTER não tem cliente" e pré-checagem scripts/precheck/1b_2_validar.sql.
 * Só SQL cru: o cliente Prisma gerado é compartilhado.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { assertTestDatabase } from "./dbGuard.js";
import { novaFabrica } from "./factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const ARQUIVO = fileURLToPath(new URL("../../../scripts/precheck/1b_2_validar.sql", import.meta.url));

const f = enabled ? novaFabrica() : null;

type Prisma = (typeof import("../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../services/db.js")).prisma;
}

after(async () => {
  if (!f) return;
  const p = await db();
  await p.$executeRaw`DELETE FROM channel_accounts WHERE external_id LIKE ${`${f.prefixo}%`}`;
  await f.limpar();
  await p.$disconnect();
});

let n = 0;
type Conta = { id?: string; cli?: string | null; org?: string | null; scope: string };
function inserirConta(tx: any, x: Conta): Promise<string> {
  const id = x.id ?? `${f!.prefixo}-ca-${++n}`;
  return tx
    .$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${id}, 'whatsapp', ${id}, ${x.cli ?? null}, ${x.org ?? null}, ${x.scope}, 'nenhum', 'evogo')`
    .then(() => id);
}

const sqlPrecheck = () => readFileSync(ARQUIVO, "utf8");

/** Roda a pré-checagem dentro da transação do teste; devolve (constraint, id). */
async function rodar(tx: any): Promise<{ constraint_name: string; id: string }[]> {
  return tx.$queryRawUnsafe(sqlPrecheck());
}

const ROLLBACK = new Error("rollback");
/** Executa fn numa transação e sempre desfaz. */
async function emRollback(fn: (tx: any) => Promise<void>): Promise<void> {
  const p = await db();
  await assert.rejects(
    p.$transaction(async (tx) => {
      await fn(tx);
      throw ROLLBACK;
    }),
    (e) => e === ROLLBACK,
  );
}

test("CHECK novo: MASTER com cliente recusada; MASTER sem cliente e CLIENT com cliente aceitas; NOT VALID", { skip }, async () => {
  const p = await db();
  const cli = await f!.cliente();
  await assert.rejects(inserirConta(p, { scope: "MASTER", cli: cli.id, org: cli.organizationId }), /channel_accounts_mestre_sem_cliente_chk/);
  await inserirConta(p, { scope: "MASTER", org: cli.organizationId });
  await inserirConta(p, { scope: "CLIENT", cli: cli.id, org: cli.organizationId });
  const r = await p.$queryRaw<{ convalidated: boolean }[]>`SELECT convalidated FROM pg_constraint WHERE conname = 'channel_accounts_mestre_sem_cliente_chk' AND contype = 'c'`;
  assert.equal(r.length, 1);
  assert.equal(r[0].convalidated, false);
});

test("pré-checagem: zero linha no banco limpo, dentro de BEGIN READ ONLY", { skip }, async () => {
  const p = await db();
  await emRollback(async (tx) => {
    await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
    assert.deepEqual(await rodar(tx), []);
  });
  void p;
});

test("pré-checagem acha a linha que quebra o CHECK de whatsapp_instances", { skip }, async () => {
  await emRollback(async (tx) => {
    const id = `${f!.prefixo}-chip-1`;
    await tx.$executeRawUnsafe(`ALTER TABLE whatsapp_instances DROP CONSTRAINT whatsapp_instances_scope_chk`);
    await tx.$executeRaw`INSERT INTO whatsapp_instances (id, name, instance_key, scope) VALUES (${id}, ${id}, ${id}, 'INVENTADO')`;
    const r = await rodar(tx);
    assert.deepEqual(r.map((x) => [x.constraint_name, x.id]), [["whatsapp_instances_scope_chk", id]]);
  });
});

test("pré-checagem acha a linha que quebra o cliente_chk do chip", { skip }, async () => {
  await emRollback(async (tx) => {
    const id = `${f!.prefixo}-chip-2`;
    await tx.$executeRawUnsafe(`ALTER TABLE whatsapp_instances DROP CONSTRAINT whatsapp_instances_cliente_chk`);
    await tx.$executeRaw`INSERT INTO whatsapp_instances (id, name, instance_key, scope) VALUES (${id}, ${id}, ${id}, 'CLIENT')`;
    const r = await rodar(tx);
    assert.deepEqual(r.map((x) => [x.constraint_name, x.id]), [["whatsapp_instances_cliente_chk", id]]);
  });
});

test("pré-checagem acha a linha da fila sem conta (FK)", { skip }, async () => {
  await emRollback(async (tx) => {
    const cli = await f!.cliente();
    const id = `${f!.prefixo}-ob-1`;
    await tx.$executeRawUnsafe(`ALTER TABLE whatsapp_outbox DROP CONSTRAINT whatsapp_outbox_channel_account_id_fkey`);
    await tx.$executeRaw`INSERT INTO whatsapp_outbox (id, client_id, source_type, source_id, recipient, recipient_kind, text, expires_at, channel_account_id)
      VALUES (${id}, ${cli.id}, 'CHAT', ${id}, '5511900000000', 'CONTACT', 'oi', now() + interval '1 hour', ${`${f!.prefixo}-sumiu`})`;
    const r = await rodar(tx);
    assert.deepEqual(r.map((x) => [x.constraint_name, x.id]), [["whatsapp_outbox_channel_account_id_fkey", id]]);
  });
});

test("pré-checagem acha a prioridade fora de 0, 1 e 2", { skip }, async () => {
  await emRollback(async (tx) => {
    const cli = await f!.cliente();
    const id = `${f!.prefixo}-ob-2`;
    await tx.$executeRawUnsafe(`ALTER TABLE whatsapp_outbox DROP CONSTRAINT whatsapp_outbox_priority_chk`);
    await tx.$executeRaw`INSERT INTO whatsapp_outbox (id, client_id, source_type, source_id, recipient, recipient_kind, text, expires_at, priority)
      VALUES (${id}, ${cli.id}, 'CHAT', ${id}, '5511900000000', 'CONTACT', 'oi', now() + interval '1 hour', 7)`;
    const r = await rodar(tx);
    assert.deepEqual(r.map((x) => [x.constraint_name, x.id]), [["whatsapp_outbox_priority_chk", id]]);
  });
});

test("pré-checagem acha a conta MASTER com cliente (CHECK novo)", { skip }, async () => {
  await emRollback(async (tx) => {
    const cli = await f!.cliente();
    await tx.$executeRawUnsafe(`ALTER TABLE channel_accounts DROP CONSTRAINT channel_accounts_mestre_sem_cliente_chk`);
    const id = await inserirConta(tx, { scope: "MASTER", cli: cli.id, org: cli.organizationId });
    const r = await rodar(tx);
    assert.deepEqual(r.map((x) => [x.constraint_name, x.id]), [["channel_accounts_mestre_sem_cliente_chk", id]]);
  });
});

test("arquivo da pré-checagem: só leitura, sem comando do psql, uma consulta", () => {
  const texto = readFileSync(ARQUIVO, "utf8");
  const linhas = texto.split("\n");
  assert.ok(!linhas.some((l) => /^\s*\\/.test(l)), "linha começando com barra invertida");
  const semComentario = linhas.filter((l) => !/^\s*--/.test(l)).join("\n");
  for (const palavra of ["INSERT", "UPDATE", "DELETE", "COMMIT", "SET", "DROP", "ALTER"]) {
    assert.ok(!new RegExp(`\\b${palavra}\\b`, "i").test(semComentario), `palavra ${palavra} fora de comentário`);
  }
  assert.equal((semComentario.match(/;/g) ?? []).length, 1, "uma consulta só");
  assert.ok(semComentario.trimEnd().endsWith(";"));
  assert.ok(/^\s*SELECT\b/i.test(semComentario));
  const cabecalho = linhas.filter((l) => /^\s*--/.test(l));
  assert.ok(linhas.slice(0, cabecalho.length).every((l) => /^\s*--/.test(l)), "cabeçalho em comentário no topo");
  assert.ok(cabecalho.length <= 8, "cabeçalho em até 8 linhas");
  // Nenhuma coluna de dado pessoal na saída.
  assert.ok(!/\b(name|phone|number|numero|text|instance_key|external_id)\b/i.test(semComentario.replace(/'[^']*'/g, "")), "coluna de dado pessoal");
});
