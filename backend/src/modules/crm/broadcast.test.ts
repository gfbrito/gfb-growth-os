/**
 * Mensagens em massa do CRM: montagem da audiência, plano e estado da campanha (puros, sem banco).
 *   cd backend && node --import tsx --test src/modules/crm/broadcast.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const {
  parseAudienceFilters, buildAudience, whatsappDigits, normalizeTemplate, estimateMinutes,
  countOutbox, broadcastStatus, planBroadcast,
} = await import("./broadcast.audience.js");
const { NOT_CONFIGURED } = await import("../whatsapp/sendGate.js");

test("parseAudienceFilters: só valores conhecidos; ALL e vazio = sem filtro", () => {
  const r = parseAudienceFilters({ temperature: "HOT", stage: "ALL", origin: "ads", tags: "vip, black friday ,vip" });
  assert.ok(r.ok);
  assert.deepEqual(r.ok && r.filters, { temperatures: ["HOT"], stages: [], origin: "ADS", tags: ["vip", "black friday"] });

  const many = parseAudienceFilters({ temperatures: ["hot", "WARM", "xyz"], stages: ["BUYER", "VIP"] });
  assert.deepEqual(many.ok && many.filters.temperatures, ["HOT", "WARM"]);
  assert.deepEqual(many.ok && many.filters.stages, ["BUYER", "VIP"]);

  assert.deepEqual(parseAudienceFilters(null), { ok: true, filters: { temperatures: [], stages: [], origin: null, tags: [] } });
  assert.equal(parseAudienceFilters({ origin: "HACK" }).ok, false);
  assert.equal(parseAudienceFilters({ tags: Array.from({ length: 21 }, (_, i) => `t${i}`) }).ok, false);
});

test("whatsappDigits: normaliza pelo utils/phone e exige 10+ dígitos", () => {
  assert.equal(whatsappDigits("(11) 98765-4321"), "5511987654321");
  assert.equal(whatsappDigits("+55 11 98765-4321"), "5511987654321");
  assert.equal(whatsappDigits("12345"), null);
  assert.equal(whatsappDigits("+12345678"), null); // válido para o normalizador, curto demais para WhatsApp
  assert.equal(whatsappDigits(null), null);
});

test("buildAudience: tira opt-out, inválido e repetido; opt-out vale para o mesmo número em outro contato", () => {
  const a = buildAudience(
    [
      { id: "1", name: " Maria Souza ", phone: "+5511987654321", whatsappOptOut: false },
      { id: "2", name: "João", phone: "11 98765-4321", whatsappOptOut: null }, // mesmo número da Maria
      { id: "3", name: "Ana", phone: "+5511911112222", whatsappOptOut: true },
      { id: "4", name: "Beto", phone: "abc", whatsappOptOut: false },
      { id: "5", name: "Caio", phone: "21 93333-4444", whatsappOptOut: false }, // opt-out em outro contato
      { id: "6", name: "", phone: "+5511955556666", whatsappOptOut: false },
      { id: "7", name: "Dani", phone: "", whatsappOptOut: true }, // opt-out conta antes de inválido
    ],
    ["+5521933334444", "lixo"],
  );
  assert.equal(a.matched, 7);
  assert.deepEqual(a.recipients, [
    { leadId: "1", phone: "5511987654321", name: "Maria Souza" },
    { leadId: "6", phone: "5511955556666", name: null },
  ]);
  assert.equal(a.excludedOptOut, 3);
  assert.equal(a.excludedInvalid, 1);
  assert.equal(a.excludedDuplicate, 1);
  assert.equal(a.matched, a.recipients.length + a.excludedOptOut + a.excludedInvalid + a.excludedDuplicate);
});

test("normalizeTemplate e estimateMinutes", () => {
  assert.equal(normalizeTemplate("  {Oi|Olá}, {primeiro_nome}! "), "{Oi|Olá}, {nome}!");
  assert.equal(estimateMinutes(0, 15, 45), 0);
  assert.equal(estimateMinutes(10, 15, 45), 5);
  assert.equal(estimateMinutes(1, 15, 45), 1);
});

test("countOutbox: quatro colunas a partir dos status do outbox", () => {
  const c = countOutbox([
    { status: "PENDING", count: 2 }, { status: "RETRY", count: 1 }, { status: "SENDING", count: 1 },
    { status: "SENT", count: 5 }, { status: "FAILED", count: 1 },
    { status: "NOT_SENT", count: 2 }, { status: "SKIPPED", count: 1 }, { status: "CANCELED", count: 1 },
  ]);
  assert.deepEqual(c, { queued: 4, sent: 5, failed: 1, notSent: 4, total: 14 });
});

test("broadcastStatus: nunca 'Enviada' sem tudo SENT", () => {
  const s = (queued: number, sent: number, failed: number, notSent: number) =>
    broadcastStatus({ queued, sent, failed, notSent, total: queued + sent + failed + notSent });
  assert.equal(s(0, 0, 0, 0), "NOT_SENT");
  assert.equal(s(5, 0, 0, 0), "QUEUED");
  assert.equal(s(4, 1, 0, 0), "SENDING");
  assert.equal(s(4, 0, 0, 1), "SENDING");
  assert.equal(s(0, 5, 0, 0), "SENT");
  assert.equal(s(0, 4, 1, 0), "PARTIAL");
  assert.equal(s(0, 4, 0, 1), "PARTIAL");
  assert.equal(s(0, 0, 3, 2), "FAILED");
  assert.equal(s(0, 0, 0, 5), "NOT_SENT");
});

const base = {
  recipients: 10, maxRecipients: 200, gatewayReady: true, chip: { name: "Chip 1", status: "CONNECTED" },
  requestedChipMissing: false, globalDisabled: false, clientPaused: false, withinWindow: true,
  clientRemaining: 500, chipRemaining: 50, holdHours: 6,
};

test("planBroadcast: caminho feliz enfileira sem aviso", () => {
  assert.deepEqual(planBroadcast(base), { blockers: [], notSentReason: null, warnings: [] });
});

test("planBroadcast: sem gateway ou sem chip, registra como não enviado (sem bloquear por janela/teto)", () => {
  const ng = planBroadcast({ ...base, gatewayReady: false, withinWindow: false, clientRemaining: 0 });
  assert.equal(ng.notSentReason, NOT_CONFIGURED);
  assert.deepEqual(ng.blockers, []);
  assert.match(ng.warnings[0], /Nada será enviado/);
  const nc = planBroadcast({ ...base, chip: null, chipRemaining: null });
  assert.match(nc.notSentReason ?? "", /nenhum chip/);
});

test("planBroadcast: bloqueios de teto por ação, janela, tetos diários, chip e audiência vazia", () => {
  assert.match(planBroadcast({ ...base, recipients: 201 }).blockers.join(), /teto de 200/);
  assert.match(planBroadcast({ ...base, recipients: 0 }).blockers.join(), /Nenhum contato/);
  assert.match(planBroadcast({ ...base, withinWindow: false }).blockers.join(), /janela/);
  assert.match(planBroadcast({ ...base, clientRemaining: 9 }).blockers.join(), /mais 9/);
  assert.match(planBroadcast({ ...base, chipRemaining: 3 }).blockers.join(), /chip só pode enviar mais 3/);
  assert.match(planBroadcast({ ...base, chip: { name: "Chip 1", status: "QUARANTINED" } }).blockers.join(), /não está conectado/);
  assert.match(planBroadcast({ ...base, requestedChipMissing: true, chip: null }).blockers.join(), /não existe/);
  // teto por ação bloqueia mesmo sem gateway (nada de registrar campanha impossível)
  assert.equal(planBroadcast({ ...base, gatewayReady: false, recipients: 500 }).blockers.length, 1);
});

test("planBroadcast: freios global e do cliente avisam (a fila fica segurada)", () => {
  const p = planBroadcast({ ...base, globalDisabled: true, clientPaused: true });
  assert.deepEqual(p.blockers, []);
  assert.equal(p.warnings.length, 2);
  assert.match(p.warnings.join(), /6 h/);
});
