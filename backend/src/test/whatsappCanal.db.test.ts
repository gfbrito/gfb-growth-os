/**
 * V3.2: colunas provider, scope, organization_id e channel_account_id do chip e channel_account_id da fila.
 * Só SQL cru: o cliente Prisma gerado é compartilhado e ainda não tem as colunas.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "./dbGuard.js";
import { novaFabrica } from "./factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";

const f = enabled ? novaFabrica() : null;

type Prisma = (typeof import("../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../services/db.js")).prisma;
}

after(async () => {
  if (!f) return;
  const p = await db();
  await p.$executeRaw`DELETE FROM whatsapp_outbox WHERE id LIKE ${`${f.prefixo}%`}`;
  await p.$executeRaw`DELETE FROM whatsapp_instances WHERE id LIKE ${`${f.prefixo}%`}`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE external_id LIKE ${`${f.prefixo}%`}`;
  await f.limpar();
  await p.$disconnect();
});

let n = 0;
async function conta(org: string, cli: string): Promise<string> {
  const p = await db();
  const id = `${f!.prefixo}-ca-${++n}`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${id}, 'whatsapp', ${id}, ${cli}, ${org}, 'CLIENT', 'nenhum', 'evogo')`;
  return id;
}

type Chip = { cli?: string | null; provider?: string | null; scope?: string | null; org?: string | null; conta?: string | null };
async function chip(x: Chip): Promise<string> {
  const p = await db();
  const id = `${f!.prefixo}-v32chip-${++n}`;
  await p.$executeRaw`INSERT INTO whatsapp_instances (id, client_id, name, instance_key, provider, scope, organization_id, channel_account_id)
    VALUES (${id}, ${x.cli ?? null}, ${id}, ${id}, ${x.provider ?? null}, ${x.scope ?? null}, ${x.org ?? null}, ${x.conta ?? null})`;
  return id;
}

async function filaComConta(cli: string, contaId: string | null): Promise<string> {
  const p = await db();
  const id = `${f!.prefixo}-v32ob-${++n}`;
  await p.$executeRaw`INSERT INTO whatsapp_outbox (id, client_id, source_type, source_id, recipient, recipient_kind, text, expires_at, channel_account_id)
    VALUES (${id}, ${cli}, 'CHAT', ${id}, '5511900000000', 'CONTACT', 'oi', now() + interval '1 hour', ${contaId})`;
  return id;
}

test("provider do chip: cloud_api recusado; evogo, evolution e nulo aceitos", { skip }, async () => {
  const cli = await f!.cliente();
  await assert.rejects(chip({ cli: cli.id, provider: "cloud_api" }), /whatsapp_instances_provider_chk/);
  await chip({ cli: cli.id, provider: "evogo" });
  await chip({ cli: cli.id, provider: "evolution" });
  await chip({ cli: cli.id, provider: null });
});

test("scope do chip: CLIENT exige cliente, AGENCY_SHARED não tem cliente, nulo aceito", { skip }, async () => {
  const cli = await f!.cliente();
  await assert.rejects(chip({ cli: null, scope: "CLIENT" }), /whatsapp_instances_cliente_chk/);
  await assert.rejects(chip({ cli: cli.id, scope: "AGENCY_SHARED" }), /whatsapp_instances_cliente_chk/);
  await assert.rejects(chip({ cli: null, scope: "MASTER" }), /whatsapp_instances_scope_chk/);
  await chip({ cli: cli.id, scope: "CLIENT", org: cli.organizationId });
  await chip({ cli: null, scope: "AGENCY_SHARED", org: cli.organizationId });
  await chip({ cli: null, scope: null });
  await chip({ cli: cli.id, scope: null });
});

test("um chip por conta: dois chips com o mesmo channel_account_id recusados", { skip }, async () => {
  const cli = await f!.cliente();
  const a = await conta(cli.organizationId, cli.id);
  await chip({ cli: cli.id, conta: a });
  await assert.rejects(chip({ cli: cli.id, conta: a }), /channel_account_id/);
});

test("organization_id do chip precisa existir", { skip }, async () => {
  await assert.rejects(chip({ org: `${f!.prefixo}-org-nao-existe` }), /whatsapp_instances_organization_id_fkey/);
});

test("fila: channel_account_id de conta inexistente recusado", { skip }, async () => {
  const cli = await f!.cliente();
  await assert.rejects(filaComConta(cli.id, `${f!.prefixo}-ca-nao-existe`), /whatsapp_outbox_channel_account_id_fkey/);
});

test("apagar a conta deixa channel_account_id nulo no chip e na fila, sem apagar a linha", { skip }, async () => {
  const p = await db();
  const cli = await f!.cliente();
  const a = await conta(cli.organizationId, cli.id);
  const c = await chip({ cli: cli.id, scope: "CLIENT", provider: "evogo", org: cli.organizationId, conta: a });
  const ob = await filaComConta(cli.id, a);
  await p.$executeRaw`DELETE FROM channel_accounts WHERE id = ${a}`;
  const [ch] = await p.$queryRaw<Array<{ channel_account_id: string | null }>>`SELECT channel_account_id FROM whatsapp_instances WHERE id = ${c}`;
  const [fi] = await p.$queryRaw<Array<{ channel_account_id: string | null }>>`SELECT channel_account_id FROM whatsapp_outbox WHERE id = ${ob}`;
  assert.equal(ch?.channel_account_id, null);
  assert.equal(fi?.channel_account_id, null);
});

test("N-1: chip e linha da fila só com as colunas de hoje continuam entrando", { skip }, async () => {
  const cli = await f!.cliente();
  const c = await f!.chip(cli);
  const ob = await f!.linhaFila(cli);
  const p = await db();
  const [ch] = await p.$queryRaw<Array<Record<string, unknown>>>`
    SELECT provider, scope, organization_id, channel_account_id FROM whatsapp_instances WHERE id = ${c.id}`;
  assert.deepEqual({ ...ch }, { provider: null, scope: null, organization_id: null, channel_account_id: null });
  const [fi] = await p.$queryRaw<Array<{ channel_account_id: string | null }>>`SELECT channel_account_id FROM whatsapp_outbox WHERE id = ${ob.id}`;
  assert.equal(fi?.channel_account_id, null);
});

test("constraints novas entram NOT VALID e o único do chip existe", { skip }, async () => {
  const p = await db();
  const ks = await p.$queryRaw<Array<{ conname: string; convalidated: boolean }>>`
    SELECT k.conname, k.convalidated FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid
    WHERE k.conname IN ('whatsapp_instances_provider_chk', 'whatsapp_instances_scope_chk', 'whatsapp_instances_cliente_chk',
      'whatsapp_instances_organization_id_fkey', 'whatsapp_instances_channel_account_id_fkey', 'whatsapp_outbox_channel_account_id_fkey')
    ORDER BY 1`;
  assert.equal(ks.length, 6);
  assert.deepEqual(ks.filter((k) => k.convalidated).map((k) => k.conname), []);
  const idx = await p.$queryRaw<Array<{ indexname: string }>>`SELECT indexname FROM pg_indexes
    WHERE tablename = 'whatsapp_instances' AND indexname = 'whatsapp_instances_channel_account_id_key'`;
  assert.equal(idx.length, 1);
});
