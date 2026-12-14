import test from "node:test";
import assert from "node:assert/strict";
import { sendTelegram, telegramFromEnv, type FetchLike } from "./alertTelegram.js";

const cfg = { token: "123:SEGREDO", chatId: "-100" };

test("telegramFromEnv: precisa de token e chat", () => {
  assert.equal(telegramFromEnv({}), null);
  assert.equal(telegramFromEnv({ TELEGRAM_BOT_TOKEN: "t" }), null);
  assert.equal(telegramFromEnv({ TELEGRAM_CHAT_ID: "c" }), null);
  assert.deepEqual(telegramFromEnv({ TELEGRAM_BOT_TOKEN: "t", TELEGRAM_CHAT_ID: "c" }), { token: "t", chatId: "c" });
});

test("sendTelegram: 1 POST na URL certa com chat_id e text", async () => {
  const calls: { url: string; body: string; method: string }[] = [];
  const f: FetchLike = async (url, init) => {
    calls.push({ url, body: init.body, method: init.method });
    return { ok: true, status: 200 };
  };
  assert.deepEqual(await sendTelegram(cfg, "oi", f), { ok: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].url, "https://api.telegram.org/bot123:SEGREDO/sendMessage");
  assert.deepEqual(JSON.parse(calls[0].body), { chat_id: "-100", text: "oi" });
});

test("sendTelegram: 401 e 500 dão ok false sem o token", async () => {
  for (const status of [401, 500]) {
    const r = await sendTelegram(cfg, "x", async () => ({ ok: false, status }));
    assert.equal(r.ok, false);
    assert.ok(r.erro && !r.erro.includes("SEGREDO"));
  }
});

test("sendTelegram: rede fora não lança e o erro não traz o token", async () => {
  const r = await sendTelegram(cfg, "x", async (url) => {
    throw new Error(`fetch failed ${url}`);
  });
  assert.equal(r.ok, false);
  assert.ok(r.erro && !r.erro.includes("SEGREDO") && r.erro.includes("***"));
});

test("sendTelegram: texto de 5000 caracteres sai com 4000", async () => {
  let body = "";
  await sendTelegram(cfg, "a".repeat(5000), async (_u, init) => {
    body = init.body;
    return { ok: true, status: 200 };
  });
  assert.equal(JSON.parse(body).text.length, 4000);
});
