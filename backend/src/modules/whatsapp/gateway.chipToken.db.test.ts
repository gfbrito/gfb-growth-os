/**
 * 1.2-b com banco: loadGatewayConfig traz o token de cada chip (decifrado) só com a chave ligada
 * e só da própria organização.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/modules/whatsapp/gateway.chipToken.db.test.ts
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
  await f.limpar();
  await p.$disconnect();
});

const { loadGatewayConfig, GATEWAY_KEY } = await import("./gateway.js");
const { chipTokenKey } = await import("./chipToken.js");

async function grava(p: Prisma, organizationId: string, key: string, value: Record<string, unknown>) {
  await p.appSetting.create({ data: { organizationId, key, value: value as never } });
}

test("chave ligada: chipTokens decifrados da própria organização; desligada: ausente", { skip }, async () => {
  const p = await db();
  const orgA = await f!.organizacao();
  const orgB = await f!.organizacao();
  const kA = `${f!.prefixo}-chipA`;
  const kB = `${f!.prefixo}-chipB`;
  const kOutra = `${f!.prefixo}-chipX`;
  await grava(p, orgA.id, GATEWAY_KEY, { provider: "evogo", url: "https://evogo.teste", token: "tok-geral-0000", instanceKey: kA });
  await grava(p, orgA.id, chipTokenKey(kA), { token: "tok-chip-A-1111" });
  await grava(p, orgA.id, chipTokenKey(kB), { token: "tok-chip-B-2222" });
  await grava(p, orgB.id, GATEWAY_KEY, { provider: "evogo", url: "https://evogo.teste", token: "tok-b-geral-3333" });
  await grava(p, orgB.id, chipTokenKey(kOutra), { token: "tok-outra-org-4444" });

  const cru = await p.$queryRaw<Array<{ v: string }>>`SELECT value::text AS v FROM app_settings
    WHERE organization_id = ${orgA.id} AND key = ${chipTokenKey(kB)}`;
  assert.ok(cru[0] && !cru[0].v.includes("tok-chip-B"), "token gravado cifrado");

  const prev = process.env.WHATSAPP_EVOGO_TOKEN_BY_CHIP_ENABLED;
  try {
    delete process.env.WHATSAPP_EVOGO_TOKEN_BY_CHIP_ENABLED;
    const off = await loadGatewayConfig(orgA.id);
    assert.ok(off);
    assert.equal("chipTokens" in off!, false);
    assert.equal(off!.token, "tok-geral-0000");

    process.env.WHATSAPP_EVOGO_TOKEN_BY_CHIP_ENABLED = "1";
    const configOnly = await loadGatewayConfig(orgA.id);
    assert.equal("chipTokens" in configOnly!, false);
    const on = await loadGatewayConfig(orgA.id, { withChipTokens: true });
    assert.deepEqual({ ...on!.chipTokens }, { [kA]: "tok-chip-A-1111", [kB]: "tok-chip-B-2222" });
    assert.equal(on!.token, "tok-geral-0000");

    const onB = await loadGatewayConfig(orgB.id, { withChipTokens: true });
    assert.deepEqual({ ...onB!.chipTokens }, { [kOutra]: "tok-outra-org-4444" });
  } finally {
    if (prev === undefined) delete process.env.WHATSAPP_EVOGO_TOKEN_BY_CHIP_ENABLED;
    else process.env.WHATSAPP_EVOGO_TOKEN_BY_CHIP_ENABLED = prev;
  }
});

test("chave ligada com Evolution: sem chipTokens", { skip }, async () => {
  const p = await db();
  const org = await f!.organizacao();
  await grava(p, org.id, GATEWAY_KEY, { provider: "evolution", url: "https://evo.teste", token: "global-5555" });
  await grava(p, org.id, chipTokenKey(`${f!.prefixo}-ev`), { token: "tok-ev-6666" });
  const prev = process.env.WHATSAPP_EVOGO_TOKEN_BY_CHIP_ENABLED;
  process.env.WHATSAPP_EVOGO_TOKEN_BY_CHIP_ENABLED = "1";
  try {
    const cfg = await loadGatewayConfig(org.id, { withChipTokens: true });
    assert.equal(cfg!.provider, "evolution");
    assert.equal("chipTokens" in cfg!, false);
  } finally {
    if (prev === undefined) delete process.env.WHATSAPP_EVOGO_TOKEN_BY_CHIP_ENABLED;
    else process.env.WHATSAPP_EVOGO_TOKEN_BY_CHIP_ENABLED = prev;
  }
});
