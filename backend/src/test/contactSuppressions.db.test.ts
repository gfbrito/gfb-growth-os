/**
 * IG.4a-e: contact_suppressions (só schema; nada grava até a IG.4a-c).
 * Só SQL cru: o cliente Prisma gerado é compartilhado e pode não ter a tabela.
 * A tabela não deixa apagar; o after() desliga o gatilho só dentro da própria transação para limpar o prefixo.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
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
  await p.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`ALTER TABLE contact_suppressions DISABLE TRIGGER contact_suppressions_no_delete`);
    await tx.$executeRaw`DELETE FROM contact_suppressions WHERE id LIKE ${`${f.prefixo}%`}`;
    await tx.$executeRawUnsafe(`ALTER TABLE contact_suppressions ENABLE TRIGGER contact_suppressions_no_delete`);
  });
  await f.limpar();
  await p.$disconnect();
});

const hash = (contato: string) => createHmac("sha256", "chave-de-teste").update(contato).digest("hex");

let seq = 0;
interface Supressao {
  org: string;
  cli: string | null;
  scope?: string;
  channel?: string;
  contactHash?: string;
  origin?: string;
  sourceItemId?: bigint | null;
}
async function suprimir(x: Supressao): Promise<string> {
  const p = await db();
  const id = `${f!.prefixo}-cs-${++seq}`;
  await p.$executeRaw`INSERT INTO contact_suppressions
      (id, channel, scope, organization_id, client_id, contact_hash, origin, source_item_id)
    VALUES (${id}, ${x.channel ?? "instagram"}, ${x.scope ?? (x.cli ? "client" : "organization")}, ${x.org}, ${x.cli},
      ${x.contactHash ?? hash(`contato-${id}`)}, ${x.origin ?? "mensagem"}, ${x.sourceItemId ?? null})`;
  return id;
}

async function revogar(id: string, motivo: string | null, por: string | null = "usuario-dono") {
  const p = await db();
  return p.$executeRaw`UPDATE contact_suppressions
    SET revoked_at = now(), revoked_by_user_id = ${por}, revoked_reason = ${motivo}, updated_at = now() WHERE id = ${id}`;
}

async function linha(id: string) {
  const p = await db();
  const [r] = await p.$queryRaw<Array<{ state: string; revoked_at: Date | null; revoked_reason: string | null }>>`
    SELECT state, revoked_at, revoked_reason FROM contact_suppressions WHERE id = ${id}`;
  return r;
}

test("supressão nova entra pending_review, sem revogação; escopo organization sem client_id entra", { skip }, async () => {
  const cli = await f!.cliente();
  const id = await suprimir({ org: cli.organizationId, cli: cli.id });
  assert.deepEqual(await linha(id), { state: "pending_review", revoked_at: null, revoked_reason: null });
  await suprimir({ org: cli.organizationId, cli: null, scope: "organization", channel: "whatsapp", origin: "manual" });
});

test("escopo e client_id andam juntos; canal, origem e state só nos valores do app", { skip }, async () => {
  const cli = await f!.cliente();
  const o = { org: cli.organizationId };
  await assert.rejects(suprimir({ ...o, cli: null, scope: "client" }), /contact_suppressions_cliente_chk/);
  await assert.rejects(suprimir({ ...o, cli: cli.id, scope: "organization" }), /contact_suppressions_cliente_chk/);
  await assert.rejects(suprimir({ ...o, cli: null, scope: "outro" }), /contact_suppressions_scope_chk/);
  await assert.rejects(suprimir({ ...o, cli: cli.id, channel: "email" }), /contact_suppressions_channel_chk/);
  await assert.rejects(suprimir({ ...o, cli: cli.id, origin: "outra" }), /contact_suppressions_origin_chk/);
  const p = await db();
  await assert.rejects(
    p.$executeRaw`INSERT INTO contact_suppressions (id, channel, scope, organization_id, client_id, contact_hash, origin, state)
      VALUES (${`${f!.prefixo}-cs-st`}, 'instagram', 'client', ${cli.organizationId}, ${cli.id}, ${hash("x")}, 'mensagem', 'outro')`,
    /contact_suppressions_state_chk/,
  );
});

test("hash fora do formato HMAC-SHA256 em hex é recusado (IGSID em claro não entra)", { skip }, async () => {
  const cli = await f!.cliente();
  const o = { org: cli.organizationId, cli: cli.id };
  for (const ruim of ["17841400000000000", hash("a").toUpperCase(), hash("a").slice(0, 63), `${hash("a")}0`, "@fulano"]) {
    await assert.rejects(suprimir({ ...o, contactHash: ruim }), /contact_suppressions_hash_chk/, ruim.slice(0, 8));
  }
});

// O Postgres não põe o nome do índice de expressão na mensagem: código 23505 e a chave.
const DUP = /23505[\s\S]*COALESCE\(client_id, organization_id\)/;

test("segunda supressão ativa igual é recusada e entra depois de revogar a primeira", { skip }, async () => {
  const cli = await f!.cliente();
  const h = hash(`dup-${f!.prefixo}`);
  const o = { org: cli.organizationId, cli: cli.id, contactHash: h };
  const primeira = await suprimir(o);
  await assert.rejects(suprimir(o), DUP);
  // Mesmo hash em outro canal ou no escopo da organização é outra supressão.
  await suprimir({ ...o, channel: "whatsapp" });
  await suprimir({ ...o, cli: null, scope: "organization" });
  await assert.rejects(suprimir({ ...o, cli: null, scope: "organization" }), DUP);
  await revogar(primeira, "pedido do cliente");
  await suprimir(o);
});

test("DELETE e TRUNCATE são recusados e a linha fica", { skip }, async () => {
  const p = await db();
  const cli = await f!.cliente();
  const id = await suprimir({ org: cli.organizationId, cli: cli.id });
  await assert.rejects(p.$executeRaw`DELETE FROM contact_suppressions WHERE id = ${id}`, /não apaga linha/);
  await assert.rejects(p.$executeRawUnsafe(`TRUNCATE contact_suppressions`), /não apaga linha/);
  assert.ok(await linha(id));
});

test("state só vai de pending_review para confirmed", { skip }, async () => {
  const p = await db();
  const cli = await f!.cliente();
  const id = await suprimir({ org: cli.organizationId, cli: cli.id });
  await p.$executeRaw`UPDATE contact_suppressions SET state = 'confirmed', updated_at = now() WHERE id = ${id}`;
  assert.equal((await linha(id)).state, "confirmed");
  await assert.rejects(
    p.$executeRaw`UPDATE contact_suppressions SET state = 'pending_review' WHERE id = ${id}`,
    /state só vai de pending_review para confirmed/,
  );
});

test("colunas de identidade não mudam por UPDATE", { skip }, async () => {
  const p = await db();
  const cli = await f!.cliente();
  const id = await suprimir({ org: cli.organizationId, cli: cli.id });
  const MSG = /só muda state e a revogação/;
  await assert.rejects(p.$executeRaw`UPDATE contact_suppressions SET contact_hash = ${hash("outro")} WHERE id = ${id}`, MSG);
  await assert.rejects(p.$executeRaw`UPDATE contact_suppressions SET channel = 'whatsapp' WHERE id = ${id}`, MSG);
  await assert.rejects(p.$executeRaw`UPDATE contact_suppressions SET origin = 'manual' WHERE id = ${id}`, MSG);
  await assert.rejects(p.$executeRaw`UPDATE contact_suppressions SET source_item_id = 1 WHERE id = ${id}`, MSG);
});

test("revogação exige os três campos e motivo; completa entra uma vez só", { skip }, async () => {
  const p = await db();
  const cli = await f!.cliente();
  const id = await suprimir({ org: cli.organizationId, cli: cli.id });
  await assert.rejects(revogar(id, null), /contact_suppressions_revogacao_chk/);
  await assert.rejects(revogar(id, "   "), /contact_suppressions_revogacao_chk/);
  await assert.rejects(revogar(id, "motivo", null), /contact_suppressions_revogacao_chk/);
  await assert.rejects(
    p.$executeRaw`UPDATE contact_suppressions SET revoked_at = now() WHERE id = ${id}`,
    /contact_suppressions_revogacao_chk/,
  );
  assert.equal(await revogar(id, "pedido do cliente"), 1);
  assert.equal((await linha(id)).revoked_reason, "pedido do cliente");
  await assert.rejects(revogar(id, "de novo"), /revogada não muda mais/);
  await assert.rejects(
    p.$executeRaw`UPDATE contact_suppressions SET revoked_at = NULL, revoked_by_user_id = NULL, revoked_reason = NULL WHERE id = ${id}`,
    /revogada não muda mais/,
  );
  await assert.rejects(p.$executeRaw`UPDATE contact_suppressions SET state = 'confirmed' WHERE id = ${id}`, /revogada não muda mais/);
});

test("source_item_id de item que não existe é aceito (sem FK; a purga apaga o item)", { skip }, async () => {
  const cli = await f!.cliente();
  const id = await suprimir({ org: cli.organizationId, cli: cli.id, sourceItemId: 9_000_000_000_000n });
  assert.ok(await linha(id));
});

test("eraseClientData não apaga a supressão do cliente", { skip }, async () => {
  const p = await db();
  const { eraseClientData } = await import("../modules/crm/privacy.service.js");
  const cli = await f!.cliente();
  const id = await suprimir({ org: cli.organizationId, cli: cli.id });
  await eraseClientData(cli.id);
  assert.ok(await linha(id));
  const [{ n }] = await p.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM contact_suppressions WHERE client_id = ${cli.id}`;
  assert.equal(n, 1n);
});
