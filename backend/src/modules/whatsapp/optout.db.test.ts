/**
 * Descadastro do WhatsApp com banco (1.10a): SAIR grava em contact_suppressions e o portão lê a tabela.
 * A tabela não deixa apagar; o after() desliga o gatilho só dentro da própria transação.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/modules/whatsapp/optout.db.test.ts
 */
import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 8).toString("base64");

const f = enabled ? novaFabrica() : null;

type Prisma = (typeof import("../../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}

beforeEach(() => {
  process.env.WHATSAPP_SUPPRESSIONS_ENABLED = "1";
});

after(async () => {
  delete process.env.WHATSAPP_SUPPRESSIONS_ENABLED;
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

const { registrarSaidaWhatsapp } = await import("./optout.js");
const { recordSuppression, contactHash } = await import("../channels/suppressions.js");
const { isOptedOut, optedOutSet } = await import("./sendGate.js");

async function linhas(p: Prisma, clientId: string) {
  return p.$queryRaw<Array<{ channel: string; scope: string; state: string; origin: string; contact_hash: string }>>`
    SELECT channel, scope, state, origin, contact_hash FROM contact_suppressions WHERE client_id = ${clientId}`;
}

test("SAIR. grava uma linha whatsapp/client/pending_review; de novo não; frase com a palavra no meio não", { skip }, async () => {
  const p = await db();
  const cli = await f!.cliente();
  const fone = "+5511990000301";
  assert.deepEqual(await registrarSaidaWhatsapp(p, { clientId: cli.id, phone: fone, texto: "SAIR." }), { gravada: true });
  assert.deepEqual(await registrarSaidaWhatsapp(p, { clientId: cli.id, phone: fone, texto: "parar" }), { gravada: false });
  assert.deepEqual(await registrarSaidaWhatsapp(p, { clientId: cli.id, phone: "+5511990000302", texto: "quero sair do grupo" }), { gravada: false });
  const rows = await linhas(p, cli.id);
  assert.deepEqual(rows, [{ channel: "whatsapp", scope: "client", state: "pending_review", origin: "mensagem", contact_hash: contactHash("whatsapp", "5511990000301") }]);
});

test("só na tabela nova (lead sem whatsapp_opt_out): isOptedOut e optedOutSet seguram, com e sem o 9", { skip }, async () => {
  const p = await db();
  const cli = await f!.cliente();
  await f!.lead(cli, { phone: "+5511990000311", whatsappOptOut: false });
  assert.equal(await isOptedOut(cli.id, "+5511990000311"), false);
  await registrarSaidaWhatsapp(p, { clientId: cli.id, phone: "5511990000311", texto: "CANCELAR" });
  assert.equal(await isOptedOut(cli.id, "+5511990000311"), true);
  assert.equal(await isOptedOut(cli.id, "551190000311"), true);
  const set = await optedOutSet(cli.id, ["+55 11 99000-0311", "+5511990000312"]);
  assert.deepEqual([...set], ["5511990000311"]);
});

test("revogada não segura; outro cliente não segura; escopo da organização segura", { skip }, async () => {
  const p = await db();
  const a = await f!.cliente();
  const b = await f!.cliente({ id: a.organizationId });
  await registrarSaidaWhatsapp(p, { clientId: a.id, phone: "+5511990000321", texto: "sair" });
  assert.equal(await isOptedOut(a.id, "+5511990000321"), true);
  assert.equal(await isOptedOut(b.id, "+5511990000321"), false);
  await p.$executeRaw`UPDATE contact_suppressions SET revoked_at = now(), revoked_by_user_id = 'dono', revoked_reason = 'pedido do cliente', updated_at = now()
    WHERE client_id = ${a.id}`;
  assert.equal(await isOptedOut(a.id, "+5511990000321"), false);

  await recordSuppression(p, {
    channel: "whatsapp", scope: "organization", clientId: null, organizationId: a.organizationId,
    contactKey: "5511990000322", origin: "manual", sourceItemId: null,
  });
  assert.equal(await isOptedOut(a.id, "+5511990000322"), true);
  assert.equal(await isOptedOut(b.id, "+5511990000322"), true);
  const fora = await f!.cliente();
  assert.equal(await isOptedOut(fora.id, "+5511990000322"), false);
});

test("lead apagado depois do SAIR: o número continua suprimido", { skip }, async () => {
  const p = await db();
  const cli = await f!.cliente();
  const lead = await f!.lead(cli, { phone: "+5511990000331" });
  await registrarSaidaWhatsapp(p, { clientId: cli.id, phone: lead.phone, texto: "Sair" });
  await p.lead.delete({ where: { id: lead.id } });
  assert.equal(await isOptedOut(cli.id, "+5511990000331"), true);
});

test("chave desligada: não grava e o portão volta a ler só o lead", { skip }, async () => {
  const p = await db();
  const cli = await f!.cliente();
  await f!.lead(cli, { phone: "+5511990000341", whatsappOptOut: true });
  await registrarSaidaWhatsapp(p, { clientId: cli.id, phone: "+5511990000342", texto: "SAIR" });
  delete process.env.WHATSAPP_SUPPRESSIONS_ENABLED;
  assert.deepEqual(await registrarSaidaWhatsapp(p, { clientId: cli.id, phone: "+5511990000343", texto: "SAIR" }), { gravada: false });
  assert.equal((await linhas(p, cli.id)).length, 1);
  assert.equal(await isOptedOut(cli.id, "+5511990000341"), true);
  assert.equal(await isOptedOut(cli.id, "+5511990000342"), false);
  assert.deepEqual([...(await optedOutSet(cli.id, ["+5511990000341", "+5511990000342"]))], ["5511990000341"]);
});
