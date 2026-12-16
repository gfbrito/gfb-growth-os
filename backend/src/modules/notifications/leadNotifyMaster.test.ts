/**
 * V3.16b: regras puras do aviso de lead pelo número mestre (sem banco, sem variáveis de ambiente).
 *   cd backend && node --import tsx --test src/modules/notifications/leadNotifyMaster.test.ts
 * Não importa services/db.js nem config/env.ts.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MASTER_DEPENDS_ON, MASTER_FALLBACK_TAG, MASTER_TEMPLATE_NAME, avisoLeadNovoInput, inFallback, joinAnswers, leadNotifyMasterFlag,
  leadNotifyMasterOn, needsMasterFallback, previousEmail,
} from "./leadNotifyMaster.js";

const ALL = { LEAD_NOTIFY_MASTER_ENABLED: "1", LEAD_NOTIFY_OUTBOX_ENABLED: "1", WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED: "1", WHATSAPP_TEMPLATES_ENABLED: "1" };

test("chave nova desligada por padrão; só liga com as dependentes (V3.16a, V3.15b, modelos)", () => {
  assert.equal(leadNotifyMasterFlag({}), false);
  assert.equal(leadNotifyMasterOn({}), false);
  assert.equal(leadNotifyMasterOn(ALL), true);
  assert.deepEqual([...MASTER_DEPENDS_ON], ["LEAD_NOTIFY_OUTBOX_ENABLED", "WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED", "WHATSAPP_TEMPLATES_ENABLED"]);
  for (const k of MASTER_DEPENDS_ON) assert.equal(leadNotifyMasterOn({ ...ALL, [k]: "0" }), false, k);
  assert.equal(leadNotifyMasterOn({ ...ALL, LEAD_NOTIFY_MASTER_ENABLED: "true" }), false);
});

test("modelo aprovado da V3.15a e marca da reserva", () => {
  assert.equal(MASTER_TEMPLATE_NAME, "aviso_lead_novo");
  assert.equal(MASTER_FALLBACK_TAG, "mestre");
});

test("parâmetros do aviso_lead_novo: ordem do modelo, respostas numa linha com ' | ', sem quebra de linha", () => {
  const p = avisoLeadNovoInput({
    title: "FORM X", when: "16/12/2026 às 12:00 • Instagram", name: " Ana ", phoneFormatted: "+55 (11) 98888-7777",
    email: "", answerLines: ["Cidade: Campinas\nSP", "  ", "Interesse:\torçamento"], waDigits: "5511988887777",
  });
  assert.deepEqual(p, {
    formOrClient: "FORM X",
    receivedAtAndOrigin: "16/12/2026 às 12:00 • Instagram",
    leadName: "Ana",
    leadPhone: "+55 (11) 98888-7777",
    leadEmail: null,
    answers: "Cidade: Campinas SP | Interesse: orçamento",
    whatsappLink: "https://wa.me/5511988887777",
  });
  const vazio = avisoLeadNovoInput({ title: "C", when: "w", name: null, phoneFormatted: null, email: null, answerLines: [], waDigits: null });
  assert.equal(vazio.answers, null);
  assert.equal(vazio.whatsappLink, null);
  assert.equal(joinAnswers([]), null);
});

test("reserva: só depois de todas as linhas fechadas, só para envio do mestre, uma vez", () => {
  const via = { via: "mestre" };
  const T = "TEMPLATE";
  assert.equal(needsMasterFallback([{ status: "SENT", mediaType: T }, { status: "NOT_SENT", mediaType: T }], via), true);
  assert.equal(needsMasterFallback([{ status: "FAILED", mediaType: T }], via), true, "ambíguo e temporário esgotado também caem (1B.4, D22)");
  assert.equal(needsMasterFallback([{ status: "SENT", mediaType: T }, { status: "PENDING", mediaType: T }], via), false, "linha aberta");
  assert.equal(needsMasterFallback([{ status: "SENT", mediaType: T }, { status: "SENT", mediaType: T }], via), false, "tudo entregue");
  assert.equal(needsMasterFallback([{ status: "FAILED", mediaType: null }], undefined), false, "envio de hoje (V3.16a)");
  assert.equal(needsMasterFallback([{ status: "FAILED", mediaType: T }], { via: "mestre", reserva: true }), false, "reserva já pedida");
  assert.equal(needsMasterFallback([], via), false);
});

test("volta da reserva e e-mail do 1º envio", () => {
  assert.equal(inFallback(null), false);
  assert.equal(inFallback({ whatsapp: { via: "mestre" } }), false);
  assert.equal(inFallback({ whatsapp: { via: "mestre", reserva: true } }), true);
  assert.equal(inFallback({ whatsapp: { via: "reserva" } }), true);
  assert.deepEqual(previousEmail({ email: { status: "SENT" } }), { sent: 1, failed: 0 });
  assert.deepEqual(previousEmail({ email: { status: "FAILED" } }), { sent: 0, failed: 1 });
  assert.deepEqual(previousEmail({}), { sent: 0, failed: 0 });
});

test("respostas cortadas no teto antes de ir para a Meta", async () => {
  const { ANSWERS_MAX } = await import("./leadNotifyMaster.js");
  const longa = Array.from({ length: 50 }, (_, i) => `Pergunta ${i}: ${"x".repeat(20)}`);
  const a = joinAnswers(longa)!;
  assert.equal(a.length <= ANSWERS_MAX, true);
  assert.ok(a.endsWith("…"));
  assert.equal(joinAnswers(["Cidade: Campinas"]), "Cidade: Campinas");
});
