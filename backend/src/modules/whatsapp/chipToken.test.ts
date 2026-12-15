/**
 * 1.2-a: chave do token por chip, leitura dos tokens e rotas de OWNER (sem banco).
 *   cd backend && node --import tsx --test src/modules/whatsapp/chipToken.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const { CHIP_TOKEN_PREFIX, chipTokenKey, instanceKeyFromSettingKey, loadChipTokens, chipDaOrganizacao } = await import("./chipToken.js");
const { GatewaySemOrganizacaoError } = await import("./gateway.js");

test("prefixo da chave", () => {
  assert.equal(CHIP_TOKEN_PREFIX, "whatsapp.evogo.chip:");
});

test("chipTokenKey aceita chave válida e apara espaços das pontas", () => {
  assert.equal(chipTokenKey("gos-org1-chip_2.a"), "whatsapp.evogo.chip:gos-org1-chip_2.a");
  assert.equal(chipTokenKey("  abc  "), "whatsapp.evogo.chip:abc");
  assert.equal(chipTokenKey("a".repeat(64)), "whatsapp.evogo.chip:" + "a".repeat(64));
});

test("chipTokenKey recusa vazio, dois-pontos, barra, espaço, 65 caracteres e não-texto", () => {
  for (const k of ["", "   ", "a:b", "a/b", "a b", "a\\b", "a%2Fb", "a".repeat(65), ".", "..", "a..b", "__proto__", "constructor", "prototype", "-abc", "abc_", null, undefined, 5]) {
    assert.throws(() => chipTokenKey(k as never), /chave do chip/);
  }
});

test("ida e volta com instanceKeyFromSettingKey", () => {
  for (const k of ["gos-org1-chip_2.a", "x", "A.B-c_9"]) {
    assert.equal(instanceKeyFromSettingKey(chipTokenKey(k)), k);
  }
  assert.equal(instanceKeyFromSettingKey("whatsapp.gateway"), null);
  assert.equal(instanceKeyFromSettingKey("whatsapp.evogo.chip:"), null);
  assert.equal(instanceKeyFromSettingKey("whatsapp.evogo.chip:a:b"), null);
});

function falso(rows: Array<{ key: string; value: unknown }>) {
  const chamadas: unknown[] = [];
  return {
    chamadas,
    appSetting: {
      findMany: async (args: unknown) => {
        chamadas.push(args);
        return rows;
      },
    },
  };
}

test("loadChipTokens filtra por organização e prefixo e ignora token vazio", async () => {
  const db = falso([
    { key: "whatsapp.evogo.chip:__proto__", value: { token: "bad" } },
    { key: "whatsapp.evogo.chip:constructor", value: { token: "bad" } },
    { key: "whatsapp.evogo.chip:prototype", value: { token: "bad" } },
    { key: "whatsapp.evogo.chip:chip-a", value: { token: "tok-aaaa-1111" } },
    { key: "whatsapp.evogo.chip:chip-b", value: { token: "  " } },
    { key: "whatsapp.evogo.chip:chip-c", value: {} },
    { key: "whatsapp.evogo.chip:chip-d", value: null },
    { key: "whatsapp.evogo.chip:chip-e", value: { token: "tok-eeee-2222" } },
  ]);
  const r = await loadChipTokens(db as never, "org1");
  assert.equal(Object.getPrototypeOf(r), null);
  assert.deepEqual({ ...r }, { "chip-a": "tok-aaaa-1111", "chip-e": "tok-eeee-2222" });
  assert.equal(r.toString, undefined);
  assert.equal(db.chamadas.length, 1);
  const where = (db.chamadas[0] as { where: unknown }).where;
  assert.deepEqual(where, { organizationId: "org1", key: { startsWith: "whatsapp.evogo.chip:" } });
});

test("loadChipTokens e chipDaOrganizacao com organização vazia rejeitam sem chamar o banco", async () => {
  for (const org of ["", "   ", undefined, null]) {
    const db = falso([]);
    await assert.rejects(loadChipTokens(db as never, org as never), GatewaySemOrganizacaoError);
    assert.equal(db.chamadas.length, 0);
    let sql = 0;
    await assert.rejects(chipDaOrganizacao({ $queryRaw: async () => (sql++, []) } as never, org as never, "chip"), GatewaySemOrganizacaoError);
    assert.equal(sql, 0);
  }
});

test("as duas rotas novas são só de OWNER", () => {
  const src = readFileSync(new URL("../../routes/api.routes.ts", import.meta.url), "utf8");
  assert.match(src, /router\.get\("\/api\/admin\/whatsapp\/gateway\/chips", requireRole\(UserRole\.OWNER\), getGatewayChipTokens\);/);
  assert.match(src, /router\.put\("\/api\/admin\/whatsapp\/gateway\/chips\/:instanceKey\/token", requireRole\(UserRole\.OWNER\), putGatewayChipToken\);/);
  assert.equal(src.match(/getGatewayChipTokens\)/g)?.length, 1);
  assert.equal(src.match(/putGatewayChipToken\)/g)?.length, 1);
});
