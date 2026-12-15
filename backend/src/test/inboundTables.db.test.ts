/**
 * IG.2-e: channel_accounts, inbound_events e inbound_items (só schema; nada grava até a IG.2r).
 * Só SQL cru: o cliente Prisma gerado é compartilhado e pode não ter as tabelas.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "./dbGuard.js";
import { novaFabrica } from "./factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";

const f = enabled ? novaFabrica() : null;
const TROCA = /troca de dono por UPDATE não é aceita/;

type Prisma = (typeof import("../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../services/db.js")).prisma;
}

after(async () => {
  if (!f) return;
  const p = await db();
  const pre = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM inbound_items WHERE external_account_id LIKE ${pre}`;
  await p.$executeRaw`DELETE FROM inbound_events WHERE meta_app_key LIKE ${pre}`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE external_id LIKE ${pre}`;
  await f.limpar();
  await p.$disconnect();
});

let n = 0;
async function conta(o: { ext: string; org: string; cli: string | null; scope: string; status?: string; releasedAt?: Date | null }): Promise<string> {
  const p = await db();
  const id = `${f!.prefixo}-ca-${++n}`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, status, released_at, meta_app_key, login_type)
    VALUES (${id}, 'instagram', ${o.ext}, ${o.cli}, ${o.org}, ${o.scope}, ${o.status ?? "active"}, ${o.releasedAt ?? null}, 'gfb', 'facebook')`;
  return id;
}

async function evento(): Promise<bigint> {
  const p = await db();
  const [r] = await p.$queryRaw<Array<{ id: bigint }>>`INSERT INTO inbound_events (channel, meta_app_key, body, body_bytes)
    VALUES ('instagram', ${f!.prefixo}, '{"entry":[]}'::jsonb, 13) RETURNING id`;
  return r.id;
}

type Item = { ext: string; dedupe: string; cli?: string | null; org?: string | null; scope?: string; state?: string; via?: string; channel?: string; contaId?: string | null; eventId?: bigint | null };
async function item(o: Item): Promise<bigint> {
  const p = await db();
  const [r] = await p.$queryRaw<Array<{ id: bigint }>>`INSERT INTO inbound_items
      (event_id, channel, channel_account_id, external_account_id, client_id, organization_id, scope, kind, dedupe_key, state, via)
    VALUES (${o.eventId ?? null}, ${o.channel ?? "instagram"}, ${o.contaId ?? null}, ${o.ext}, ${o.cli ?? null}, ${o.org ?? null},
      ${o.scope ?? "CLIENT"}, 'comment', ${o.dedupe}, ${o.state ?? "recebido"}, ${o.via ?? "webhook"}) RETURNING id`;
  return r.id;
}

test("uma conta ativa por (channel, external_id); depois de released, a nova entra", { skip }, async () => {
  const p = await db();
  const cli = await f!.cliente();
  const outro = await f!.cliente({ id: cli.organizationId });
  const ext = `${f!.prefixo}-ig-1`;
  const a = await conta({ ext, org: cli.organizationId, cli: cli.id, scope: "CLIENT" });
  await assert.rejects(conta({ ext, org: cli.organizationId, cli: outro.id, scope: "CLIENT" }), /23505.*Key \(channel, external_id\)/);

  await assert.rejects(p.$executeRaw`UPDATE channel_accounts SET status = 'released' WHERE id = ${a}`, /channel_accounts_released_chk/);
  await p.$executeRaw`UPDATE channel_accounts SET status = 'released', released_at = now() WHERE id = ${a}`;
  await conta({ ext, org: cli.organizationId, cli: outro.id, scope: "CLIENT" });

  const [r] = await p.$queryRaw<Array<{ ativas: number; total: number }>>`
    SELECT count(*) FILTER (WHERE status = 'active')::int AS ativas, count(*)::int AS total FROM channel_accounts WHERE external_id = ${ext}`;
  assert.deepEqual(r, { ativas: 1, total: 2 });
});

test("conta CLIENT sem client_id falha; MASTER sem client_id entra; valores fora da lista falham", { skip }, async () => {
  const p = await db();
  const cli = await f!.cliente();
  const org = { id: cli.organizationId as string };
  await assert.rejects(conta({ ext: `${f!.prefixo}-ig-2`, org: org.id, cli: null, scope: "CLIENT" }), /channel_accounts_cliente_chk/);
  await assert.rejects(conta({ ext: `${f!.prefixo}-ig-2`, org: org.id, cli: null, scope: "AGENCY_SHARED" }), /channel_accounts_cliente_chk/);
  await conta({ ext: `${f!.prefixo}-ig-2`, org: org.id, cli: null, scope: "MASTER" });
  await assert.rejects(conta({ ext: `${f!.prefixo}-ig-3`, org: org.id, cli: cli.id, scope: "OUTRO" }), /channel_accounts_scope_chk/);
  await assert.rejects(conta({ ext: `${f!.prefixo}-ig-4`, org: org.id, cli: null, scope: "MASTER", status: "outro" }), /channel_accounts_status_chk/);
  await assert.rejects(
    p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, organization_id, scope, meta_app_key, login_type)
      VALUES (${f!.prefixo + "-ca-x"}, 'outro', ${f!.prefixo + "-ig-5"}, ${org.id}, 'MASTER', 'gfb', 'facebook')`,
    /channel_accounts_channel_chk/,
  );
});

test("UPDATE de dono falha com a mensagem do gatilho; state e attempts mudam", { skip }, async () => {
  const p = await db();
  const cli = await f!.cliente();
  const outro = await f!.cliente({ id: cli.organizationId });
  const ext = `${f!.prefixo}-ig-6`;
  const a = await conta({ ext, org: cli.organizationId, cli: cli.id, scope: "CLIENT" });
  const b = await conta({ ext: `${f!.prefixo}-ig-7`, org: cli.organizationId, cli: cli.id, scope: "CLIENT" });
  await assert.rejects(p.$executeRaw`UPDATE channel_accounts SET client_id = ${outro.id} WHERE id = ${a}`, TROCA);
  await assert.rejects(p.$executeRaw`UPDATE channel_accounts SET client_id = NULL, scope = 'MASTER' WHERE id = ${a}`, TROCA);

  const it = await item({ ext, dedupe: "d-1", cli: cli.id, contaId: a });
  await assert.rejects(p.$executeRaw`UPDATE inbound_items SET client_id = ${outro.id} WHERE id = ${it}`, TROCA);
  await assert.rejects(p.$executeRaw`UPDATE inbound_items SET channel_account_id = ${b} WHERE id = ${it}`, TROCA);
  await assert.rejects(p.$executeRaw`UPDATE inbound_items SET channel_account_id = NULL WHERE id = ${it}`, TROCA);

  await p.$executeRaw`UPDATE inbound_items SET state = 'processando', attempts = attempts + 1, locked_until = now() WHERE id = ${it}`;
  await p.$executeRaw`UPDATE channel_accounts SET subscribed_at = now() WHERE id = ${a}`;
  const [r] = await p.$queryRaw<Array<{ state: string; attempts: number; client_id: string; channel_account_id: string }>>`
    SELECT state, attempts, client_id, channel_account_id FROM inbound_items WHERE id = ${it}`;
  assert.deepEqual(r, { state: "processando", attempts: 1, client_id: cli.id, channel_account_id: a });
});

test("item sem dono: CLIENT exige cliente; UNKNOWN só ignorado; MASTER com organização entra", { skip }, async () => {
  const org = await f!.organizacao();
  const ext = `${f!.prefixo}-ig-8`;
  await assert.rejects(item({ ext, dedupe: "s-1", scope: "CLIENT" }), /inbound_items_cliente_chk/);
  await assert.rejects(item({ ext, dedupe: "s-2", scope: "UNKNOWN" }), /inbound_items_sem_dono_chk/);
  await assert.rejects(item({ ext, dedupe: "s-3", scope: "MASTER" }), /inbound_items_sem_dono_chk/);
  await item({ ext, dedupe: "s-4", scope: "UNKNOWN", state: "ignorado" });
  await item({ ext, dedupe: "s-5", scope: "MASTER", org: org.id });
  await assert.rejects(item({ ext, dedupe: "s-6", scope: "OUTRO", state: "ignorado" }), /inbound_items_scope_chk/);
});

test("mesmo evento na mesma conta não vira dois itens; em duas contas vira", { skip }, async () => {
  const cli = await f!.cliente();
  const ext1 = `${f!.prefixo}-ig-9`;
  const ext2 = `${f!.prefixo}-ig-10`;
  await item({ ext: ext1, dedupe: "mid-1", cli: cli.id });
  await assert.rejects(item({ ext: ext1, dedupe: "mid-1", cli: cli.id }), /23505.*Key \(channel, external_account_id, dedupe_key\)/);
  await item({ ext: ext2, dedupe: "mid-1", cli: cli.id });
  await item({ ext: ext1, dedupe: "mid-1", cli: cli.id, channel: "whatsapp" });
});

test("state, via e channel fora da lista falham pelo CHECK", { skip }, async () => {
  const p = await db();
  const cli = await f!.cliente();
  const ext = `${f!.prefixo}-ig-11`;
  await assert.rejects(item({ ext, dedupe: "c-1", cli: cli.id, state: "outro" }), /inbound_items_state_chk/);
  await assert.rejects(item({ ext, dedupe: "c-2", cli: cli.id, via: "outro" }), /inbound_items_via_chk/);
  await assert.rejects(item({ ext, dedupe: "c-3", cli: cli.id, channel: "outro" }), /inbound_items_channel_chk/);
  await assert.rejects(p.$executeRaw`INSERT INTO inbound_events (channel) VALUES ('outro')`, /inbound_events_channel_chk/);
  await item({ ext, dedupe: "c-4", cli: cli.id, via: "poll", state: "feito" });
});

test("apagar o evento deixa o item com event_id nulo; body pode ser apagado depois", { skip }, async () => {
  const p = await db();
  const cli = await f!.cliente();
  const ev = await evento();
  const it = await item({ ext: `${f!.prefixo}-ig-12`, dedupe: "e-1", cli: cli.id, eventId: ev });

  await p.$executeRaw`UPDATE inbound_events SET body = NULL, body_purged_at = now() WHERE id = ${ev}`;
  await p.$executeRaw`DELETE FROM inbound_events WHERE id = ${ev}`;
  const [r] = await p.$queryRaw<Array<{ event_id: bigint | null }>>`SELECT event_id FROM inbound_items WHERE id = ${it}`;
  assert.equal(r.event_id, null);
});

test("cliente com conta ou item não sai por DELETE (RESTRICT)", { skip }, async () => {
  const p = await db();
  const cli = await f!.cliente();
  await item({ ext: `${f!.prefixo}-ig-13`, dedupe: "r-1", cli: cli.id });
  await assert.rejects(p.$executeRaw`DELETE FROM clients WHERE id = ${cli.id}`, /inbound_items_client_id_fkey/);
});

test("pg_indexes e pg_trigger têm os objetos só de SQL", { skip }, async () => {
  const p = await db();
  const idx = await p.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
    SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = current_schema()
      AND indexname IN ('channel_accounts_active_uniq', 'inbound_items_fila_idx', 'inbound_items_dedupe_uniq', 'inbound_items_ordem_contato_idx')
    ORDER BY indexname`;
  assert.deepEqual(idx.map((i) => i.indexname), ["channel_accounts_active_uniq", "inbound_items_dedupe_uniq", "inbound_items_fila_idx", "inbound_items_ordem_contato_idx"]);
  assert.match(idx[0].indexdef, /UNIQUE INDEX .*\(channel, external_id\) WHERE \(status = 'active'::text\)/);
  assert.match(idx[2].indexdef, /\(state, locked_until\) WHERE \(state = ANY \(ARRAY\['recebido'::text, 'processando'::text\]\)\)/);
  assert.match(idx[3].indexdef, /\(channel, external_account_id, sender_external_id, provider_at\)/);

  const trg = await p.$queryRaw<Array<{ tabela: string; tgname: string }>>`
    SELECT c.relname::text AS tabela, t.tgname::text AS tgname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
    WHERE NOT t.tgisinternal AND t.tgfoid = 'recusa_troca_de_dono()'::regprocedure ORDER BY 1`;
  assert.deepEqual(trg, [
    { tabela: "channel_accounts", tgname: "channel_accounts_recusa_troca_de_dono" },
    { tabela: "inbound_items", tgname: "inbound_items_recusa_troca_de_dono" },
  ]);

  const chk = await p.$queryRaw<Array<{ conname: string; convalidated: boolean }>>`
    SELECT k.conname::text AS conname, k.convalidated FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid
    WHERE c.relname IN ('channel_accounts', 'inbound_events', 'inbound_items') AND k.contype = 'c' ORDER BY 1`;
  assert.equal(chk.length, 13);
  // 1B.2: channel_accounts_mestre_sem_cliente_chk entra NOT VALID (tabela já em produção); o VALIDATE é migração separada.
  const naoValidados = chk.filter((k) => !k.convalidated).map((k) => k.conname);
  assert.deepEqual(naoValidados, ["channel_accounts_mestre_sem_cliente_chk"], "tabela nova: CHECK entra validado");
});
