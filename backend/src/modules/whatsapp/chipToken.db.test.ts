/**
 * 1.2-a com banco: token da EvoGo por chip em app_settings, cifrado; GET devolve só os 4 últimos;
 * OWNER de uma organização não grava no chip de outra.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/modules/whatsapp/chipToken.db.test.ts
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
process.env.APP_ENCRYPTION_KEY ||= Buffer.alloc(32, 9).toString("base64");

const f = enabled ? novaFabrica() : null;

type Prisma = (typeof import("../../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}

after(async () => {
  if (!f) return;
  const p = await db();
  const like = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM app_settings WHERE organization_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM whatsapp_instances WHERE id LIKE ${like}`;
  await f.limpar();
  await p.$disconnect();
});

const { getGatewayChipTokens, putGatewayChipToken } = await import("./whatsapp.admin.controller.js");
const { loadChipTokens, chipDaOrganizacao, chipTokenKey } = await import("./chipToken.js");

let n = 0;
async function chip(clientId: string | null, organizationId: string | null): Promise<string> {
  const p = await db();
  const id = `${f!.prefixo}-ck-${++n}`;
  await p.$executeRaw`INSERT INTO whatsapp_instances (id, client_id, name, instance_key, organization_id, scope)
    VALUES (${id}, ${clientId}, ${id}, ${id}, ${organizationId}, ${clientId ? "CLIENT" : "AGENCY_SHARED"})`;
  return id;
}

async function chamar(h: (req: never, res: never) => Promise<void>, req: Record<string, unknown>) {
  const out: { status: number; body: unknown } = { status: 200, body: undefined };
  const res = {
    status(c: number) {
      out.status = c;
      return res;
    },
    json(b: unknown) {
      out.body = b;
      return res;
    },
  };
  await h(req as never, res as never);
  return out;
}

const dono = (org: string) => ({ id: `${f!.prefixo}-dono`, role: "OWNER", organizationId: org, access: null });

async function valorCru(org: string, instanceKey: string): Promise<string | null> {
  const p = await db();
  const r = await p.$queryRaw<Array<{ v: string }>>`SELECT value::text AS v FROM app_settings
    WHERE organization_id = ${org} AND key = ${chipTokenKey(instanceKey)}`;
  return r[0]?.v ?? null;
}

test("PUT cifra, GET mostra só os 4 últimos, outra organização dá 404, vazio apaga", { skip }, async () => {
  const p = await db();
  const orgA = await f!.organizacao();
  const orgB = await f!.organizacao();
  const cliA = await f!.cliente(orgA);
  const cliB = await f!.cliente(orgB);
  const chipA = await chip(cliA.id, null);
  const chipShared = await chip(null, orgA.id);
  const chipSolto = await chip(null, null);
  const chipB = await chip(cliB.id, null);

  assert.equal(await chipDaOrganizacao(p, orgA.id, chipA), true);
  assert.equal(await chipDaOrganizacao(p, orgA.id, chipShared), true);
  assert.equal(await chipDaOrganizacao(p, orgA.id, chipSolto), false);
  assert.equal(await chipDaOrganizacao(p, orgA.id, chipB), false);

  const tokA = "token-secreto-do-chip-A-1234";
  const r1 = await chamar(putGatewayChipToken, { user: dono(orgA.id), params: { instanceKey: chipA }, body: { token: tokA } });
  assert.equal(r1.status, 200);
  assert.deepEqual(r1.body, { success: true, instanceKey: chipA, tokenLast4: "1234" });
  const cru = await valorCru(orgA.id, chipA);
  assert.ok(cru && cru.includes("enc:"), "valor gravado cifrado");
  assert.ok(!cru!.includes(tokA) && !cru!.includes("secreto"), "token puro não aparece no banco");

  const r2 = await chamar(putGatewayChipToken, { user: dono(orgA.id), params: { instanceKey: chipShared }, body: { token: "outro-token-5678" } });
  assert.equal(r2.status, 200);

  const g = await chamar(getGatewayChipTokens, { user: dono(orgA.id) });
  assert.equal(g.status, 200);
  assert.deepEqual(g.body, { chips: [{ instanceKey: chipA, tokenLast4: "1234" }, { instanceKey: chipShared, tokenLast4: "5678" }].sort((a, b) => a.instanceKey.localeCompare(b.instanceKey)) });
  assert.ok(!JSON.stringify(g.body).includes("secreto"));

  // Chip de outra organização, chip solto e chip inexistente: mesma resposta, nada gravado
  for (const k of [chipB, chipSolto, `${f!.prefixo}-nao-existe`]) {
    const r = await chamar(putGatewayChipToken, { user: dono(orgA.id), params: { instanceKey: k }, body: { token: "invasor-9999" } });
    assert.equal(r.status, 404);
    assert.deepEqual(r.body, { error: "Chip não encontrado" });
  }
  const nB = await p.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM app_settings WHERE key LIKE ${"whatsapp.evogo.chip:" + f!.prefixo + "%"} AND (key = ${chipTokenKey(chipB)} OR key = ${chipTokenKey(chipSolto)})`;
  assert.equal(Number(nB[0].n), 0);
  assert.deepEqual((await chamar(getGatewayChipTokens, { user: dono(orgB.id) })).body, { chips: [] });

  const inval = await chamar(putGatewayChipToken, { user: dono(orgA.id), params: { instanceKey: "a:b" }, body: { token: "x-0000" } });
  assert.equal(inval.status, 400);
  assert.deepEqual(inval.body, { error: "Chave do chip inválida" });

  assert.deepEqual({ ...await loadChipTokens(p, orgA.id) }, { [chipA]: tokA, [chipShared]: "outro-token-5678" });

  const apaga = await chamar(putGatewayChipToken, { user: dono(orgA.id), params: { instanceKey: chipShared }, body: { token: "" } });
  assert.equal(apaga.status, 200);
  assert.equal(await valorCru(orgA.id, chipShared), null);
  assert.deepEqual({ ...await loadChipTokens(p, orgA.id) }, { [chipA]: tokA });
});

test("sem APP_ENCRYPTION_KEY o PUT dá 500 e não grava texto puro", { skip }, async () => {
  const { setEncryptionKeyForTests } = await import("../../utils/crypto.js");
  const org = await f!.organizacao();
  const cli = await f!.cliente(org);
  const k = await chip(cli.id, null);
  setEncryptionKeyForTests(null);
  try {
    const r = await chamar(putGatewayChipToken, { user: dono(org.id), params: { instanceKey: k }, body: { token: "texto-puro-4321" } });
    assert.equal(r.status, 500);
    assert.equal(await valorCru(org.id, k), null);
  } finally {
    setEncryptionKeyForTests(undefined);
  }
});


test("PUT recusa tokens inválidos sem alterar o banco", { skip }, async () => {
  const org = await f!.organizacao();
  const cli = await f!.cliente(org);
  const k = await chip(cli.id, null);
  for (const token of ["enc:v1:lixo", "enc:v2:lixo", "enc:v3:lixo", null, 123, {}, "x".repeat(513)]) {
    const r = await chamar(putGatewayChipToken, { user: dono(org.id), params: { instanceKey: k }, body: { token } });
    assert.equal(r.status, 400);
    assert.equal(await valorCru(org.id, k), null);
  }
  const valido = await chamar(putGatewayChipToken, { user: dono(org.id), params: { instanceKey: k }, body: { token: "token-valido-1234" } });
  assert.equal(valido.status, 200);
  const antes = await valorCru(org.id, k);
  const ausente = await chamar(putGatewayChipToken, { user: dono(org.id), params: { instanceKey: k }, body: {} });
  assert.equal(ausente.status, 400);
  assert.equal(await valorCru(org.id, k), antes);
});

test("chip com organizações divergentes não tem dono", { skip }, async () => {
  const p = await db();
  const orgA = await f!.organizacao();
  const orgB = await f!.organizacao();
  const cliB = await f!.cliente(orgB);
  const k = await chip(cliB.id, orgA.id);
  for (const org of [orgA.id, orgB.id]) {
    assert.equal(await chipDaOrganizacao(p, org, k), false);
    const r = await chamar(putGatewayChipToken, { user: dono(org), params: { instanceKey: k }, body: { token: "token-1234" } });
    assert.equal(r.status, 404);
    assert.equal(await valorCru(org, k), null);
  }
});
