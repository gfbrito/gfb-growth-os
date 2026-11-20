/**
 * Fila única da API de Conversões: resolvedor de alvo, user_data, montagem do evento e disjuntor por dataset.
 *   cd backend && node --import tsx --test src/modules/capi/capi.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { pickMetaTarget, MSG_NO_TOKEN } = await import("./metaTarget.js");
const { buildUserData, sha256Hex } = await import("./capi.userData.js");
const { buildCapiEvent, DatasetBreaker, BREAKER_THRESHOLD } = await import("./capi.outbox.js");

const client = { pixelId: "111111", leadsDatasetId: "222222", wabaDatasetId: null, metaToken: "tok-cliente" };

test("pickMetaTarget: token do pixel do mesmo dataset, senão o do cliente", () => {
  const pixels = [{ pixelId: "111111", capiToken: "tok-pixel", testCode: "TEST1", isActive: true }];
  assert.deepEqual(pickMetaTarget("web", client, pixels), { ok: true, datasetId: "111111", token: "tok-pixel", testCode: "TEST1", tokenSource: "pixel" });
  const r = pickMetaTarget("leads", client, pixels);
  assert.equal(r.ok && r.token, "tok-cliente");
  assert.equal(r.ok && r.datasetId, "222222");
});

test("pickMetaTarget: sem dataset, sem token, dataset inválido e override", () => {
  assert.equal(pickMetaTarget("waba", client, []).ok, false);
  const noTok = pickMetaTarget("web", { ...client, metaToken: null }, []);
  assert.deepEqual(noTok, { ok: false, reason: MSG_NO_TOKEN });
  assert.equal(pickMetaTarget("web", { ...client, pixelId: "abc" }, []).ok, false);
  const ov = pickMetaTarget("web", client, [{ pixelId: "333333", capiToken: "t3", testCode: null, isActive: true }], "333333");
  assert.equal(ov.ok && ov.token, "t3");
  // web sem Client.pixelId usa o pixel ativo
  const fb = pickMetaTarget("web", { ...client, pixelId: null }, [{ pixelId: "444444", capiToken: null, testCode: null, isActive: true }]);
  assert.equal(fb.ok && fb.datasetId, "444444");
  assert.equal(pickMetaTarget("web", null, []).ok, false);
});

test("buildUserData: hash do telefone só com dígitos e DDI, sem IP/UA inventado", () => {
  const u = buildUserData({ email: " Ana@X.com ", phone: "(11) 98765-4321", name: "Ána Maria Souza" });
  assert.deepEqual(u.em, [sha256Hex("ana@x.com")]);
  assert.deepEqual(u.ph, [sha256Hex("5511987654321")]);
  assert.deepEqual(u.fn, [sha256Hex("ana")]);
  assert.deepEqual(u.ln, [sha256Hex("souza")]);
  assert.deepEqual(u.country, [sha256Hex("br")]);
  assert.equal(u.client_ip_address, undefined);
  assert.equal(u.client_user_agent, undefined);
  // e-mail que já veio em hash não é re-hasheado
  const h = sha256Hex("a@b.com");
  assert.deepEqual(buildUserData({ email: h }).em, [h]);
});

test("buildCapiEvent: completa nome, id e hora em segundos", () => {
  const ev = buildCapiEvent({ eventId: "pur_kiwify_1", eventName: "Purchase", eventTime: new Date("2026-11-20T10:00:00Z"), payload: { action_source: "website", custom_data: { value: 1 } } });
  assert.deepEqual(ev, { action_source: "website", custom_data: { value: 1 }, event_name: "Purchase", event_id: "pur_kiwify_1", event_time: Date.UTC(2026, 10, 20, 10) / 1000 });
});

test("disjuntor por dataset: erro temporário abre só aquele dataset; permanente não conta", () => {
  const b = new DatasetBreaker();
  const now = 1_000_000;
  for (let i = 0; i < BREAKER_THRESHOLD; i++) b.recordFailure("A", true, now);
  assert.equal(b.canSend("A", now), true, "token vencido de um cliente não abre o disjuntor");
  for (let i = 0; i < BREAKER_THRESHOLD; i++) b.recordFailure("A", false, now);
  assert.equal(b.canSend("A", now), false);
  assert.equal(b.canSend("B", now), true, "outro cliente/pixel segue enviando");
  assert.equal(b.canSend("A", now + 61_000), true);
  b.recordSuccess("A");
  assert.equal(b.canSend("A", now), true);
});
