/**
 * 1.7-c e 1.8-c, partes puras (sem banco).
 *   cd backend && node --import tsx --test src/modules/whatsapp/chatIdentity.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { chatIdentityEnabled, colunasMensagem, novoIdConversa, ORIGENS } from "./chatIdentity.js";

test("chave desligada por padrão; só \"1\" liga", () => {
  const antes = process.env.WHATSAPP_CHAT_IDENTITY_ENABLED;
  try {
    delete process.env.WHATSAPP_CHAT_IDENTITY_ENABLED;
    assert.equal(chatIdentityEnabled(), false);
    process.env.WHATSAPP_CHAT_IDENTITY_ENABLED = "true";
    assert.equal(chatIdentityEnabled(), false);
    process.env.WHATSAPP_CHAT_IDENTITY_ENABLED = "1";
    assert.equal(chatIdentityEnabled(), true);
  } finally {
    if (antes === undefined) delete process.env.WHATSAPP_CHAT_IDENTITY_ENABLED; else process.env.WHATSAPP_CHAT_IDENTITY_ENABLED = antes;
  }
});

test("100 ids de conversa no mesmo milissegundo não colidem", () => {
  const ids = Array.from({ length: 100 }, () => novoIdConversa());
  assert.equal(new Set(ids).size, 100);
  for (const id of ids) assert.match(id, /^chat_[0-9a-f-]{36}$/);
});

test("colunas da mensagem: kind padrão text e origin nunca nulo", () => {
  assert.deepEqual(colunasMensagem({ direction: "OUT", origin: "PANEL", clientId: "c1", numberId: null }), {
    clientId: "c1", numberId: null, direction: "OUT", kind: "text", origin: "PANEL",
  });
  assert.equal(colunasMensagem({ direction: "IN", origin: "INBOUND", clientId: "c1", numberId: "n1", kind: "image" }).kind, "image");
  assert.deepEqual([...ORIGENS], ["HISTORY", "PANEL", "INBOUND", "PHONE"]);
});
