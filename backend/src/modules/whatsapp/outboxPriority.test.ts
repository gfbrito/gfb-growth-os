/**
 * Prioridade da fila por tipo de origem (V3.7). Pura.
 *   cd backend && node --import tsx --test src/modules/whatsapp/outboxPriority.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const { OUTBOX_PRIORITY, PRIORITY_BY_SOURCE, priorityForSource } = await import("./outboxPriority.js");
const { SENDING_HOURS_BY_SOURCE } = await import("./sendGate.js");

test("valores: resposta 0, automação 1, massa 2", () => {
  assert.deepEqual({ ...OUTBOX_PRIORITY }, { RESPOSTA: 0, AUTOMACAO: 1, MASSA: 2 });
});

test("tabela por tipo de origem", () => {
  const esperado: Record<string, number> = {
    CHAT: 0,
    LAUNCH_INBOX: 0,
    LEAD_NOTIFY: 0,
    UTILITY_TEMPLATE: 1,
    AUTOMATION: 1,
    LAUNCH_MESSAGE: 2,
    CRM_BROADCAST: 2,
  };
  for (const [tipo, p] of Object.entries(esperado)) assert.equal(priorityForSource(tipo), p, tipo);
});

test("tipo desconhecido = 2 (nunca fura a fila)", () => {
  for (const tipo of ["", "chat", "OUTRO", "toString", "__proto__", "constructor"]) {
    assert.equal(priorityForSource(tipo), 2, tipo);
  }
});

test("toda chave de SENDING_HOURS_BY_SOURCE tem prioridade definida", () => {
  for (const tipo of Object.keys(SENDING_HOURS_BY_SOURCE)) assert.ok(Object.hasOwn(PRIORITY_BY_SOURCE, tipo), tipo);
});

test("dados de prioridade respeitam a chave", async () => {
  const { outboxPriorityData } = await import("./outboxPriority.js");
  const previous = process.env.WHATSAPP_OUTBOX_PRIORITY_ENABLED;
  try {
    delete process.env.WHATSAPP_OUTBOX_PRIORITY_ENABLED;
    assert.deepEqual(outboxPriorityData("CHAT"), {});
    process.env.WHATSAPP_OUTBOX_PRIORITY_ENABLED = "1";
    for (const [source, priority] of [["CHAT", 0], ["LAUNCH_MESSAGE", 2], ["XYZ", 2], ["__proto__", 2]] as const) {
      assert.deepEqual(outboxPriorityData(source), { priority });
    }
  } finally {
    if (previous === undefined) delete process.env.WHATSAPP_OUTBOX_PRIORITY_ENABLED;
    else process.env.WHATSAPP_OUTBOX_PRIORITY_ENABLED = previous;
  }
});
