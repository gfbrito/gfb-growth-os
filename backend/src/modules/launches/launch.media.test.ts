/**
 *   cd backend && node --import tsx --test src/modules/launches/launch.media.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const { isPublicHttpsUrl, parseLaunchMessageBody } = await import("./launch.media.js");
const { createGateway, EVOGO_NO_MEDIA, GatewayUnsupportedError, mediaFileName } = await import("../whatsapp/gateway.js");

test("URL da mídia: só https com domínio público", () => {
  assert.ok(isPublicHttpsUrl("https://cdn.exemplo.com/a.png"));
  assert.ok(!isPublicHttpsUrl("http://cdn.exemplo.com/a.png"));
  assert.ok(!isPublicHttpsUrl("https://10.0.0.5/a.png"));
  assert.ok(!isPublicHttpsUrl("https://[::1]/a.png"));
  assert.ok(!isPublicHttpsUrl("https://localhost/a.png"));
  assert.ok(!isPublicHttpsUrl("https://growthos-backend/a.png"));
  assert.ok(!isPublicHttpsUrl("https://x.internal/a.png"));
  assert.ok(!isPublicHttpsUrl("https://u:p@cdn.exemplo.com/a.png"));
  assert.ok(!isPublicHttpsUrl("nada"));
});

test("corpo da mensagem: texto, mídia com legenda, áudio sem legenda, POLL recusado", () => {
  assert.deepEqual(parseLaunchMessageBody("TEXT", " oi ", null), { ok: true, kind: "TEXT", text: "oi" });
  assert.equal(parseLaunchMessageBody("TEXT", "", null).ok, false);
  assert.deepEqual(parseLaunchMessageBody("IMAGE", "legenda", "https://cdn.x.com/a.png"), { ok: true, kind: "IMAGE", url: "https://cdn.x.com/a.png", caption: "legenda" });
  assert.deepEqual(parseLaunchMessageBody("AUDIO", "ignorada", "https://cdn.x.com/a.ogg"), { ok: true, kind: "AUDIO", url: "https://cdn.x.com/a.ogg", caption: "" });
  const bad = parseLaunchMessageBody("IMAGE", "", "http://10.0.0.1/a.png");
  assert.equal(bad.ok, false);
  assert.equal(!bad.ok && bad.code, "INVALID_MEDIA_URL");
  const poll = parseLaunchMessageBody("POLL", "x", null);
  assert.equal(!poll.ok && poll.code, "TYPE_NOT_SUPPORTED");
});

test("gateway: Evolution manda sendMedia/sendWhatsAppAudio; EvoGo recusa mídia com mensagem clara", async () => {
  const calls: Array<{ url: string; body: any }> = [];
  const fake = (async (url: string, init: any) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ key: { id: "MID1" } }), { status: 200 });
  }) as unknown as typeof fetch;
  const evo = createGateway({ provider: "evolution", url: "http://evo", token: "k" }, fake);
  const r = await evo.sendMedia("chip1", "+55 11 98888-7777", { kind: "DOCUMENT", url: "https://cdn.x.com/files/Guia%20PDF.pdf", caption: "leia" });
  assert.equal(r.providerMessageId, "MID1");
  assert.equal(calls[0].url, "http://evo/message/sendMedia/chip1");
  assert.deepEqual(calls[0].body, { number: "5511988887777", mediatype: "document", media: "https://cdn.x.com/files/Guia%20PDF.pdf", caption: "leia", fileName: "Guia PDF.pdf" });
  await evo.sendMedia("chip1", "123@g.us", { kind: "AUDIO", url: "https://cdn.x.com/a.ogg", caption: "" });
  assert.equal(calls[1].url, "http://evo/message/sendWhatsAppAudio/chip1");
  assert.deepEqual(calls[1].body, { number: "123@g.us", audio: "https://cdn.x.com/a.ogg" });

  const evogo = createGateway({ provider: "evogo", url: "http://evogo", token: "t" }, fake);
  await assert.rejects(evogo.sendMedia("x", "5511988887777", { kind: "IMAGE", url: "https://cdn.x.com/a.png", caption: "" }), (e: unknown) => e instanceof GatewayUnsupportedError && (e as Error).message === EVOGO_NO_MEDIA);
  assert.equal(calls.length, 2);
  assert.equal(mediaFileName("nada"), "documento");
});
