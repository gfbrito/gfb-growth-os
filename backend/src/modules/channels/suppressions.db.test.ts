/**
 * recordSuppression e isSuppressed com banco (IG.4a-c). Só SQL cru.
 * A tabela não deixa apagar; o after() desliga o gatilho só dentro da própria transação.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/modules/channels/suppressions.db.test.ts
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");

const f = enabled ? novaFabrica() : null;

type Prisma = (typeof import("../../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}

after(async () => {
  if (!f) return;
  const p = await db();
  await p.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`ALTER TABLE contact_suppressions DISABLE TRIGGER contact_suppressions_no_delete`);
    await tx.$executeRaw`DELETE FROM contact_suppressions WHERE organization_id LIKE ${`${f.prefixo}%`}`;
    await tx.$executeRawUnsafe(`ALTER TABLE contact_suppressions ENABLE TRIGGER contact_suppressions_no_delete`);
  });
  await f.limpar();
  await p.$disconnect();
});

const { recordSuppression, isSuppressed, contactHash, suppressedKeys } = await import("./suppressions.js");

test("grava pending_review com o hash, sem a chave em claro; repetida não cria outra", { skip }, async () => {
  const p = await db();
  const cli = await f!.cliente();
  const s = { channel: "instagram" as const, scope: "client" as const, clientId: cli.id, organizationId: cli.organizationId, contactKey: "900101", origin: "mensagem" as const, sourceItemId: 5n };
  assert.deepEqual(await recordSuppression(p, s), { criada: true });
  assert.deepEqual(await recordSuppression(p, { ...s, sourceItemId: 6n }), { criada: false });
  const rows = await p.$queryRaw<Array<{ contact_hash: string; state: string; origin: string; source_item_id: bigint; scope: string }>>`
    SELECT contact_hash, state, origin, source_item_id, scope FROM contact_suppressions WHERE client_id = ${cli.id}`;
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], { contact_hash: contactHash("instagram", "900101"), state: "pending_review", origin: "mensagem", source_item_id: 5n, scope: "client" });
  const [n] = await p.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM contact_suppressions WHERE contact_hash = '900101' OR id LIKE '%900101%'`;
  assert.equal(n.n, 0);
});

test("isSuppressed: ativa sim; revogada não; outro canal, contato ou cliente não", { skip }, async () => {
  const p = await db();
  const cli = await f!.cliente();
  const outro = await f!.cliente({ id: cli.organizationId });
  const q = { channel: "instagram" as const, clientId: cli.id, organizationId: cli.organizationId, contactKey: "900102" };
  assert.equal(await isSuppressed(p, q), false);
  await recordSuppression(p, { ...q, scope: "client", origin: "botao", sourceItemId: null });
  assert.equal(await isSuppressed(p, q), true);
  assert.equal(await isSuppressed(p, { ...q, channel: "whatsapp" }), false);
  assert.equal(await isSuppressed(p, { ...q, contactKey: "900103" }), false);
  assert.equal(await isSuppressed(p, { ...q, clientId: outro.id }), false);
  await p.$executeRaw`UPDATE contact_suppressions SET revoked_at = now(), revoked_by_user_id = 'dono', revoked_reason = 'pedido do cliente', updated_at = now()
    WHERE client_id = ${cli.id}`;
  assert.equal(await isSuppressed(p, q), false);
});

test("escopo organização vale para todos os clientes da organização, não para outra", { skip }, async () => {
  const p = await db();
  const a = await f!.cliente();
  const b = await f!.cliente({ id: a.organizationId });
  const fora = await f!.cliente();
  const q = { channel: "instagram" as const, organizationId: a.organizationId, contactKey: "900104" };
  assert.deepEqual(await recordSuppression(p, { ...q, scope: "organization", clientId: null, origin: "mensagem", sourceItemId: null }), { criada: true });
  assert.equal(await isSuppressed(p, { ...q, clientId: a.id }), true);
  assert.equal(await isSuppressed(p, { ...q, clientId: b.id }), true);
  assert.equal(await isSuppressed(p, { ...q, clientId: null }), true);
  assert.equal(await isSuppressed(p, { ...q, clientId: fora.id, organizationId: fora.organizationId }), false);
});

test("suppressedKeys: de 3 chaves (ativa, revogada, de outro cliente) devolve só a ativa", { skip }, async () => {
  const p = await db();
  const cli = await f!.cliente();
  const outro = await f!.cliente({ id: cli.organizationId });
  const base = { channel: "whatsapp" as const, scope: "client" as const, organizationId: cli.organizationId, origin: "mensagem" as const, sourceItemId: null };
  await recordSuppression(p, { ...base, clientId: cli.id, contactKey: "5511900000201" });
  await recordSuppression(p, { ...base, clientId: cli.id, contactKey: "5511900000202" });
  await recordSuppression(p, { ...base, clientId: outro.id, contactKey: "5511900000203" });
  await p.$executeRaw`UPDATE contact_suppressions SET revoked_at = now(), revoked_by_user_id = 'dono', revoked_reason = 'pedido do cliente', updated_at = now()
    WHERE client_id = ${cli.id} AND contact_hash = ${contactHash("whatsapp", "5511900000202")}`;
  const r = await suppressedKeys(p, {
    channel: "whatsapp",
    clientId: cli.id,
    organizationId: cli.organizationId,
    contactKeys: ["5511900000201", "5511900000202", "5511900000203"],
  });
  assert.deepEqual([...r], ["5511900000201"]);
});
