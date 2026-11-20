/**
 * Executor de lançamentos: funções puras (sem banco).
 *   cd backend && node --import tsx --test src/modules/launches/launch.executor.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const { isRealGroup, messageOutcome, groupName, actionChange } = await import("./launch.executor.js");

test("isRealGroup: só JID real e convite que não seja inventado", () => {
  assert.equal(isRealGroup({ whatsappGroupId: "120363012345678901@g.us", inviteUrl: "https://chat.whatsapp.com/AbC123" }), true);
  assert.equal(isRealGroup({ whatsappGroupId: "5511999990000-1600000000@g.us", inviteUrl: "" }), true);
  // gerados pelo código antigo
  assert.equal(isRealGroup({ whatsappGroupId: "120363012341@g.us", inviteUrl: "https://chat.whatsapp.com/invite_vip_1" }), false);
  assert.equal(isRealGroup({ whatsappGroupId: "1203630_linked_2@g.us", inviteUrl: "https://chat.whatsapp.com/linked_2" }), false);
});

test("messageOutcome: SENT só com tudo enviado; nada enviado e sem falha = NOT_SENT", () => {
  assert.equal(messageOutcome({ sent: 3, failed: 0, other: 0 }), "SENT");
  assert.equal(messageOutcome({ sent: 2, failed: 1, other: 0 }), "PARTIAL");
  assert.equal(messageOutcome({ sent: 1, failed: 0, other: 2 }), "PARTIAL");
  assert.equal(messageOutcome({ sent: 0, failed: 2, other: 1 }), "FAILED");
  assert.equal(messageOutcome({ sent: 0, failed: 0, other: 4 }), "NOT_SENT");
});

test("groupName e actionChange", () => {
  assert.equal(groupName(null, "Black Friday", 3), "Black Friday - Grupo 3");
  assert.equal(groupName("{nome} #{n}", "BF", 2), "BF #2");
  assert.deepEqual(actionChange("LOCK_MESSAGES", ""), { kind: "announce", value: true });
  assert.deepEqual(actionChange("CHANGE_NAME", "Novo"), { kind: "subject", value: "Novo" });
  assert.equal(actionChange("APAGAR_TUDO", ""), null);
});
