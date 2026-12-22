/**
 * 6.8/3: resposta da IA fora da janela, parte pura (chave, modelo configurado, modelo adequado, variáveis, saída).
 *   cd backend && node --import tsx --test src/modules/ai/whatsappModelo.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deriveParameterSpec, validateTemplateParams } from "../channels/templateParams.js";
import {
  CORPO_MODELO_MAX, MOTIVO_PRECISA_MODELO, decidirSaida, modeloConfigurado, modeloForaJanelaEnabled, montarModeloIa, type ModeloLinhaIa,
} from "./whatsappModelo.js";
import { podeSugerirWhatsapp, type FatosPortao } from "./whatsappPortao.js";
import { estadoEnvio } from "./whatsappReply.js";

const corpo = (text: string) => [{ type: "BODY", text }];
const linha = (o: Partial<ModeloLinhaIa> = {}, comps: unknown[] = corpo("Olá! Sobre a sua mensagem: {{1}} Até já.")): ModeloLinhaIa => ({
  name: "resposta_ia", language: "pt_BR", category: "UTILITY", status: "APPROVED", missingSince: null,
  components: comps, parameterSpec: deriveParameterSpec(comps), ...o,
});

const agora = new Date("2026-12-21T15:00:00Z");
const fatos = (o: Partial<FatosPortao> = {}): FatosPortao => ({
  agora, chaveLigada: true, prereqsFaltando: [], clienteStatus: "ATIVO", temBase: true,
  telefoneContato: "5511961000011", telefoneChip: null, descadastrado: false, sairPendente: false,
  freio: { geral: false, chaveEnvios: false, ia: false, cliente: false, numero: "ok" },
  ultimaDoContatoEm: new Date(agora.getTime() - 3600_000), ...o,
});
const fechada = { ultimaDoContatoEm: new Date(agora.getTime() - 25 * 3600_000) };

test("6.8/3: chave nasce desligada; modelo configurado por nome ou nome:idioma", () => {
  assert.equal(modeloForaJanelaEnabled({}), false);
  for (const v of ["true", "0", "", "sim"]) assert.equal(modeloForaJanelaEnabled({ AI_WHATSAPP_OUTSIDE_WINDOW_ENABLED: v }), false);
  assert.equal(modeloForaJanelaEnabled({ AI_WHATSAPP_OUTSIDE_WINDOW_ENABLED: "1" }), true);
  assert.equal(modeloConfigurado({}), null);
  assert.deepEqual(modeloConfigurado({ AI_WHATSAPP_OUTSIDE_WINDOW_TEMPLATE: "resposta_ia" }), { nome: "resposta_ia", idioma: "pt_BR" });
  assert.deepEqual(modeloConfigurado({ AI_WHATSAPP_OUTSIDE_WINDOW_TEMPLATE: " resposta_ia:en_US " }), { nome: "resposta_ia", idioma: "en_US" });
  for (const v of ["Resposta IA", "a:b:c", "resposta_ia:portugues", ":pt_BR"]) assert.equal(modeloConfigurado({ AI_WHATSAPP_OUTSIDE_WINDOW_TEMPLATE: v }), null, v);
  const flags = readFileSync(new URL("../../config/flags.ts", import.meta.url), "utf8");
  assert.match(flags, /AI_WHATSAPP_OUTSIDE_WINDOW_ENABLED:/);
  assert.match(flags, /AI_WHATSAPP_OUTSIDE_WINDOW_TEMPLATE:/);
});

test("6.8/3: saída pelo veredito do portão: texto só com a janela aberta; fora dela, modelo ou a marca", () => {
  // Janela aberta: texto, com a chave ligada ou não.
  assert.deepEqual(decidirSaida(podeSugerirWhatsapp(fatos()), true, true), { via: "texto" });
  // Fora da janela, chave desligada: recusa como na 6.8/2, mesmo com modelo.
  const fora = podeSugerirWhatsapp(fatos(fechada));
  const off = decidirSaida(fora, false, true);
  assert.equal(off.via, "recusa");
  assert.equal(off.via === "recusa" && off.code, "FORA_DA_JANELA");
  // Chave ligada: modelo adequado ou a marca; nunca texto livre.
  assert.deepEqual(decidirSaida(fora, true, true), { via: "modelo" });
  assert.deepEqual(decidirSaida(fora, true, false), { via: "precisaModelo", motivo: MOTIVO_PRECISA_MODELO });
  assert.equal(MOTIVO_PRECISA_MODELO, "fora da janela: precisa de modelo");
  // Outro motivo junto com a janela (SAIR, descadastro, freio, protegido): recusa, o modelo não salva.
  for (const o of [{ sairPendente: true }, { descadastrado: true }, { freio: { ...fatos().freio, cliente: true } }, { telefoneContato: "5564992933763" }]) {
    const r = decidirSaida(podeSugerirWhatsapp(fatos({ ...fechada, ...o })), true, true);
    assert.equal(r.via, "recusa", JSON.stringify(o));
  }
});

test("6.8/3: modelo adequado: aprovado, presente, utilidade e uma variável só, de texto, no corpo", () => {
  assert.equal(montarModeloIa(linha(), null).ok, true);
  const nao = (l: ModeloLinhaIa | null, re: RegExp) => {
    const r = montarModeloIa(l, "Oi");
    assert.equal(r.ok, false);
    assert.match(r.ok ? "" : r.motivo, re);
  };
  nao(null, /não sincronizado/);
  nao(linha({ status: "PAUSED" }), /não aprovado.*PAUSED/);
  nao(linha({ status: "REJECTED" }), /não aprovado.*REJECTED/);
  nao(linha({ status: "PENDING" }), /não aprovado/);
  nao(linha({ missingSince: new Date() }), /sumiu/);
  nao(linha({ category: "MARKETING" }), /utilidade/);
  nao(linha({}, corpo("Sem variável nenhuma.")), /uma variável só/);
  nao(linha({}, corpo("Oi {{1}}, sobre {{2}}")), /uma variável só/);
  nao(linha({}, [{ type: "HEADER", format: "TEXT", text: "Para {{1}}" }, { type: "BODY", text: "Texto: {{1}}" }]), /uma variável só/);
  nao(linha({}, [{ type: "HEADER", format: "IMAGE" }, { type: "BODY", text: "Texto: {{1}}" }]), /uma variável só/);
  nao(linha({}, [{ type: "HEADER", format: "TEXT", text: "Aviso" }, { type: "BODY", text: "Sem variável" }, { type: "BUTTONS", buttons: [{ type: "URL", url: "https://x.com/{{1}}" }] }]), /uma variável só/);
});

test("6.8/3: variável validada: texto limpo pela regra da Meta, conferido e com o corpo dentro do limite", () => {
  const r = montarModeloIa(linha(), "  A consulta custa R$ 200.\tAgende   já.\n ");
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.deepEqual(r.components, [{ type: "body", parameters: [{ type: "text", text: "A consulta custa R$ 200. Agende já." }] }]);
  assert.equal(r.corpo, "Olá! Sobre a sua mensagem: A consulta custa R$ 200. Agende já. Até já.");
  assert.equal(validateTemplateParams(deriveParameterSpec(corpo("Olá! Sobre a sua mensagem: {{1}} Até já.")), r.components).ok, true);
  // Variável com nome (NAMED): vai com parameter_name.
  const comps = corpo("Oi! {{resposta}} Até já.");
  const named = montarModeloIa({ ...linha(), components: comps, parameterSpec: deriveParameterSpec(comps, "NAMED") }, "Tudo certo.");
  assert.equal(named.ok, true);
  assert.deepEqual(named.ok && named.components[0].parameters, [{ type: "text", text: "Tudo certo.", parameter_name: "resposta" }]);
  // Vazio e longo demais: não serve (a sugestão fica sem modelo).
  assert.equal(montarModeloIa(linha(), " \n\t ").ok, false);
  const longo = montarModeloIa(linha(), "a".repeat(CORPO_MODELO_MAX));
  assert.equal(longo.ok, false);
  assert.match(longo.ok ? "" : longo.motivo, /não cabe/);
});

test("6.8/3: estado do envio mostra 'precisa de modelo' (na aprovação e com a janela fechando antes do despacho)", () => {
  assert.deepEqual(estadoEnvio({ status: "NOT_SENT", statusReason: `não enviado: ${MOTIVO_PRECISA_MODELO}` }), { estado: "precisaModelo", motivo: `não enviado: ${MOTIVO_PRECISA_MODELO}` });
  assert.equal(estadoEnvio({ status: "SKIPPED", statusReason: `não enviado: ${MOTIVO_PRECISA_MODELO}` })?.estado, "precisaModelo");
  assert.equal(estadoEnvio({ status: "CANCELED", statusReason: `não enviado: ${MOTIVO_PRECISA_MODELO}` })?.estado, "precisaModelo");
  assert.equal(estadoEnvio({ status: "SKIPPED", statusReason: "não enviado: descadastrado" })?.estado, "falhou");
  assert.equal(estadoEnvio({ status: "FAILED", statusReason: "envio incerto: x" })?.estado, "incerto");
});
