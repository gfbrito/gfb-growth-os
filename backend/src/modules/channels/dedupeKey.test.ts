/**
 * Chave de deduplicação do inbound (IG.0 (g)): uma fixture por tipo.
 *   cd backend && node --import tsx --test src/modules/channels/dedupeKey.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { dedupeKey } from "./dedupeKey.js";

const AT = new Date("2026-12-14T12:00:00.000Z");
const MID = "aWdfZAG1faXRlbToxOklHTWVzc2FnZAUlEOjE3ODQx";

test("uma fixture por tipo com id do provedor", () => {
  const conta = "17841400000000001";
  const casos: Array<[string, string, string]> = [
    ["message", MID, `message:${MID}`],
    ["echo", MID, `echo:${MID}`],
    ["postback", MID, `postback:${MID}`],
    ["read", MID, `read:${MID}`],
    ["comment", "17890000000000001", "comment:17890000000000001"],
    ["live_comment", "17890000000000002", "live_comment:17890000000000002"],
    ["mention", "17890000000000003", "mention:17890000000000003"],
    ["story_insights", "17890000000000004", "story_insights:17890000000000004"],
  ];
  for (const [kind, providerId, esperado] of casos) {
    assert.equal(dedupeKey({ kind, providerId, account: conta, providerAt: AT }), esperado);
  }
});

test("status vai no fim", () => {
  assert.equal(dedupeKey({ kind: "reaction", providerId: MID, status: "react", account: "1", providerAt: AT }), `reaction:${MID}:react`);
  assert.equal(dedupeKey({ kind: "reaction", providerId: MID, status: "unreact", account: "1", providerAt: AT }), `reaction:${MID}:unreact`);
  assert.equal(dedupeKey({ kind: "status", providerId: "wamid.X", status: "delivered", account: "1", providerAt: AT }), "status:wamid.X:delivered");
});

test("sem id: hash estável, diferente por conta, tipo e hora", () => {
  const a = dedupeKey({ kind: "referral", account: "111", providerAt: AT });
  assert.match(a!, /^hash:[0-9a-f]{64}$/);
  assert.equal(dedupeKey({ kind: "referral", providerId: "", account: "111", providerAt: new Date(AT) }), a);
  assert.notEqual(dedupeKey({ kind: "referral", account: "222", providerAt: AT }), a);
  assert.notEqual(dedupeKey({ kind: "optin", account: "111", providerAt: AT }), a);
  assert.notEqual(dedupeKey({ kind: "referral", account: "111", providerAt: new Date(AT.getTime() + 1) }), a);
});

test("sem id e sem hora: null (item inválido)", () => {
  assert.equal(dedupeKey({ kind: "referral", account: "111", providerAt: null }), null);
  assert.equal(dedupeKey({ kind: "referral", account: "111", providerAt: new Date("x") }), null);
  assert.equal(dedupeKey({ kind: "", providerId: MID, account: "111", providerAt: AT }), null);
});
