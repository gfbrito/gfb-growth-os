/**
 * 1.21: partes puras da prova de permissão WhatsApp (sem banco).
 *   cd backend && node --import tsx --test src/modules/crm/permissaoWhatsapp.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CATEGORIAS_PERMISSAO, ERRO_DECLARACAO, FONTES_MARKETING, ORIGENS_DECLARAVEIS, ORIGENS_PERMISSAO, PERGUNTA_PERMISSAO_META,
  VERSAO_CONTATO_INICIOU, colunasDaProva, deveGravar, exigeProvaDeMarketing, provaDaConversaDoContato, provaDeclarada,
  provaDoFormularioMeta, provaDoFormularioSite, provaMarketingExigida, versaoValida,
} from "./permissaoWhatsapp.js";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);
const { gateDecision, NOT_SENT_WHY, notSentText } = await import("../whatsapp/sendGate.js");

const EM = new Date("2026-12-17T12:00:00.000Z");

test("lista fechada igual à do CHECK da 1.21-e", () => {
  assert.deepEqual([...ORIGENS_PERMISSAO], ["formulario_site", "meta_lead_ads", "whatsapp_contato", "instagram_dm", "checkout", "importacao", "cadastro_manual"]);
  assert.deepEqual([...CATEGORIAS_PERMISSAO], ["marketing", "utility"]);
  for (const o of ORIGENS_DECLARAVEIS) assert.ok(ORIGENS_PERMISSAO.includes(o));
  assert.ok(!ORIGENS_DECLARAVEIS.includes("meta_lead_ads") && !ORIGENS_DECLARAVEIS.includes("whatsapp_contato"), "só o sistema grava essas");
});

test("colunasDaProva: sempre os 4 campos juntos", () => {
  const c = colunasDaProva({ em: EM, origem: "cadastro_manual", versaoTexto: "v1", categoria: "utility" });
  assert.deepEqual(c, { whatsappOptInAt: EM, whatsappOptInSource: "cadastro_manual", whatsappOptInTextVersion: "v1", whatsappOptInCategory: "utility" });
  assert.ok(Object.values(c).every((v) => v !== null && v !== undefined));
});

test("versaoValida: recusa vazio, espaço, quebra de linha, não texto e texto longo", () => {
  assert.equal(versaoValida(" v1 "), "v1");
  for (const v of ["", "   ", "a\nb", null, undefined, 3, "x".repeat(121)]) assert.equal(versaoValida(v), null, String(v));
});

test("formulário do site: só com a caixa marcada (true) e a versão do texto", () => {
  assert.deepEqual(provaDoFormularioSite({ caixaMarcada: true, versaoTexto: "site-v1" }, EM), { em: EM, origem: "formulario_site", versaoTexto: "site-v1", categoria: "marketing" });
  assert.equal(provaDoFormularioSite({ caixaMarcada: true, versaoTexto: "site-v1", categoria: "utility" }, EM)?.categoria, "utility");
  for (const caixa of [false, "on", "true", 1, undefined, null]) assert.equal(provaDoFormularioSite({ caixaMarcada: caixa, versaoTexto: "v1" }, EM), null, String(caixa));
  assert.equal(provaDoFormularioSite({ caixaMarcada: true, versaoTexto: "" }, EM), null, "sem versão do texto");
  assert.equal(provaDoFormularioSite({ caixaMarcada: true, versaoTexto: "v1", categoria: "promo" }, EM), null);
});

test("conversa iniciada pelo contato: prova de utility, nunca de marketing", () => {
  assert.deepEqual(provaDaConversaDoContato(EM), { em: EM, origem: "whatsapp_contato", versaoTexto: VERSAO_CONTATO_INICIOU, categoria: "utility" });
});

test("formulário da Meta: sozinho não marca; só a pergunta de permissão respondida com sim", () => {
  const base = [{ name: "full_name", values: ["Ana"] }, { name: "email", values: ["a@b.c"] }, { name: "phone_number", values: ["+5564999990001"] }];
  const form = { formId: "123", respondidoEm: EM };
  assert.equal(provaDoFormularioMeta(base, form), null, "formulário sem a pergunta");
  assert.equal(provaDoFormularioMeta([], form), null);
  assert.equal(provaDoFormularioMeta(null, form), null);
  for (const sim of ["sim", "Sim", " SIM ", "Sim, autorizo", "autorizo", "yes", "true"]) {
    assert.deepEqual(provaDoFormularioMeta([...base, { name: PERGUNTA_PERMISSAO_META, values: [sim] }], form),
      { em: EM, origem: "meta_lead_ads", versaoTexto: "meta_form:123", categoria: "marketing" }, sim);
  }
  for (const nao of ["não", "nao", "", "talvez", "sim!", "s"]) {
    assert.equal(provaDoFormularioMeta([...base, { name: PERGUNTA_PERMISSAO_META, values: [nao] }], form), null, nao);
  }
  assert.equal(provaDoFormularioMeta([{ name: PERGUNTA_PERMISSAO_META, values: [] }], form), null, "sem resposta");
  assert.equal(provaDoFormularioMeta([{ name: PERGUNTA_PERMISSAO_META, values: ["sim", "não"] }], form), null, "duas respostas");
  assert.equal(provaDoFormularioMeta([{ name: "outra_pergunta", values: ["sim"] }], form), null, "sim em outra pergunta");
  assert.equal(provaDoFormularioMeta([{ name: PERGUNTA_PERMISSAO_META, values: ["sim"] }], { formId: "", respondidoEm: EM }), null, "sem id do formulário");
});

test("cadastro manual: origem declarada, categoria e versão obrigatórias", () => {
  assert.deepEqual(provaDeclarada({ origem: "cadastro_manual", categoria: "marketing", versaoTexto: "balcao-v1" }, EM),
    { ok: true, prova: { em: EM, origem: "cadastro_manual", versaoTexto: "balcao-v1", categoria: "marketing" } });
  assert.deepEqual(provaDeclarada("sim", EM), { ok: false, erro: ERRO_DECLARACAO.FORMATO });
  assert.deepEqual(provaDeclarada([], EM), { ok: false, erro: ERRO_DECLARACAO.FORMATO });
  for (const origem of ["meta_lead_ads", "whatsapp_contato", "MANUAL", undefined]) {
    assert.deepEqual(provaDeclarada({ origem, categoria: "marketing", versaoTexto: "v1" }, EM), { ok: false, erro: ERRO_DECLARACAO.ORIGEM }, String(origem));
  }
  assert.deepEqual(provaDeclarada({ origem: "checkout", categoria: "MARKETING", versaoTexto: "v1" }, EM), { ok: false, erro: ERRO_DECLARACAO.CATEGORIA });
  assert.deepEqual(provaDeclarada({ origem: "checkout", categoria: "utility", versaoTexto: " " }, EM), { ok: false, erro: ERRO_DECLARACAO.VERSAO });
});

test("deveGravar: vazio grava, utility sobe para marketing, marketing não muda", () => {
  const mk = { em: EM, origem: "formulario_site" as const, versaoTexto: "v", categoria: "marketing" as const };
  const ut = provaDaConversaDoContato(EM);
  assert.equal(deveGravar(null, ut), true);
  assert.equal(deveGravar({ whatsappOptInAt: null, whatsappOptInCategory: null }, ut), true);
  assert.equal(deveGravar({ whatsappOptInAt: EM, whatsappOptInCategory: "utility" }, mk), true);
  assert.equal(deveGravar({ whatsappOptInAt: EM, whatsappOptInCategory: "utility" }, ut), false);
  assert.equal(deveGravar({ whatsappOptInAt: EM, whatsappOptInCategory: "marketing" }, ut), false);
  assert.equal(deveGravar({ whatsappOptInAt: EM, whatsappOptInCategory: "marketing" }, mk), false);
});

test("quem exige prova de marketing: envio em massa e lançamento para contato; o resto não", () => {
  assert.deepEqual([...FONTES_MARKETING], ["CRM_BROADCAST", "LAUNCH_MESSAGE"]);
  assert.equal(exigeProvaDeMarketing({ sourceType: "CRM_BROADCAST", recipientKind: "CONTACT" }), true);
  assert.equal(exigeProvaDeMarketing({ sourceType: "LAUNCH_MESSAGE", recipientKind: "CONTACT" }), true);
  assert.equal(exigeProvaDeMarketing({ sourceType: "LAUNCH_MESSAGE", recipientKind: "GROUP" }), false);
  for (const t of ["CHAT", "LAUNCH_INBOX", "LEAD_NOTIFY", "UTILITY_TEMPLATE", "OPTOUT_ASK", "OPTOUT_DONE", "AUTOMATION"]) {
    assert.equal(exigeProvaDeMarketing({ sourceType: t, recipientKind: "CONTACT" }), false, t);
  }
});

test("chave WHATSAPP_MARKETING_PROOF_ENABLED: desligada por padrão, só \"1\" liga", () => {
  const antes = process.env.WHATSAPP_MARKETING_PROOF_ENABLED;
  try {
    delete process.env.WHATSAPP_MARKETING_PROOF_ENABLED;
    assert.equal(provaMarketingExigida(), false);
    process.env.WHATSAPP_MARKETING_PROOF_ENABLED = "true";
    assert.equal(provaMarketingExigida(), false);
    process.env.WHATSAPP_MARKETING_PROOF_ENABLED = "1";
    assert.equal(provaMarketingExigida(), true);
  } finally {
    if (antes === undefined) delete process.env.WHATSAPP_MARKETING_PROOF_ENABLED;
    else process.env.WHATSAPP_MARKETING_PROOF_ENABLED = antes;
  }
});

test("gateDecision: sem permissão de marketing pula (SKIP) depois do opt-out e antes da janela", () => {
  const now = new Date("2026-12-17T02:00:00.000Z"); // 23h BRT: fora da janela
  const base = {
    now, expiresAt: new Date(now.getTime() + 24 * 3600_000), globalDisabled: false, clientPaused: false, gatewayReady: true,
    instance: { status: "CONNECTED" }, instanceKey: "chip", optedOut: false, automatic: true,
  };
  assert.deepEqual(gateDecision({ ...base, semPermissaoMarketing: true }), { action: "SKIP", reason: notSentText(NOT_SENT_WHY.NO_MARKETING_PERMISSION) });
  assert.deepEqual(gateDecision({ ...base, optedOut: true, semPermissaoMarketing: true }), { action: "SKIP", reason: notSentText(NOT_SENT_WHY.OPT_OUT) });
  assert.equal(gateDecision({ ...base, semPermissaoMarketing: false }).action, "HOLD");
  assert.equal(gateDecision(base).action, "HOLD", "sem o campo, nada muda");
  assert.equal(gateDecision({ ...base, instance: { status: "DISCONNECTED" }, semPermissaoMarketing: true }).action, "HOLD", "chip fora segura antes");
});
