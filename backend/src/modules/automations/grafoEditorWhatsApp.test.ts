/**
 * 4.12: o grafo que o editor em lista monta para um fluxo do WhatsApp (frontend/src/components/automations/passos.ts,
 * montarGrafo com canal "whatsapp" e número oficial) passa na mesma validação da publicação, com as chaves da 4.9 e da 4.10.
 * O fixture foi gerado por montarGrafo: janela, texto com modelo de reserva, modelo, espera, etapa, horário, origem,
 * descadastrado, etiqueta e mover etapa.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { validarGrafo, type Grafo } from "./graph.js";

const grafoWhatsApp = {"schemaVersion":1,"id":"f1","gatilho":{"tipo":"comentario","palavras":["quero"]},"inicio":"p1","nos":[{"id":"p1","tipo":"condicao","sideEffect":"nenhum","se":{"janela":"aberta"}},{"id":"p2","tipo":"mensagem","sideEffect":"envio","texto":"Oi {{first_name}}!","modelo":{"nome":"pedido_saiu","idioma":"pt_BR","valores":["{{first_name}}","A1"]},"semModelo":"seguir"},{"id":"p3","tipo":"modelo","sideEffect":"envio","modelo":{"nome":"pedido_saiu","idioma":"pt_BR","valores":["{{first_name}}","A1"]},"semModelo":"parar"},{"id":"p4","tipo":"espera","sideEffect":"nenhum","horas":48},{"id":"p5","tipo":"condicao","sideEffect":"nenhum","se":{"etapa":"VENDA"}},{"id":"p6","tipo":"condicao","sideEffect":"nenhum","se":{"horario":{"de":22,"ate":6,"dias":[1,5]}}},{"id":"p7","tipo":"condicao","sideEffect":"nenhum","se":{"origem":"ADS"}},{"id":"p8","tipo":"condicao","sideEffect":"nenhum","se":{"descadastrado":true}},{"id":"p9","tipo":"etiqueta","sideEffect":"contato","etiqueta":"quer","acao":"adicionar"},{"id":"p10","tipo":"mover_etapa","sideEffect":"crm","etapa":"QUALIFICADO"},{"id":"fim","tipo":"fim","sideEffect":"nenhum"}],"arestas":[{"de":"p1","rotulo":"sim","para":"p2"},{"de":"p1","rotulo":"nao","para":"p3"},{"de":"p2","rotulo":"proximo","para":"p4"},{"de":"p3","rotulo":"proximo","para":"p4"},{"de":"p4","rotulo":"proximo","para":"p5"},{"de":"p5","rotulo":"sim","para":"p6"},{"de":"p5","rotulo":"nao","para":"p7"},{"de":"p6","rotulo":"sim","para":"p8"},{"de":"p6","rotulo":"nao","para":"p8"},{"de":"p7","rotulo":"sim","para":"p8"},{"de":"p7","rotulo":"nao","para":"p8"},{"de":"p8","rotulo":"sim","para":"fim"},{"de":"p8","rotulo":"nao","para":"p9"},{"de":"p9","rotulo":"proximo","para":"p10"},{"de":"p10","rotulo":"proximo","para":"fim"}]} as unknown as Grafo;

const CHAVES = ["AUTOMATION_WHATSAPP_TEMPLATES_ENABLED", "AUTOMATION_CONDITIONS_V2_ENABLED", "AUTOMATIONS_WHATSAPP_ENABLED"] as const;
const antes = CHAVES.map((c) => process.env[c]);
const ligar = (v: string | undefined) => { for (const c of CHAVES) { if (v === undefined) delete process.env[c]; else process.env[c] = v; } };

test("grafo do editor do WhatsApp passa em validarGrafo com as chaves ligadas", () => {
  ligar("1");
  try { assert.deepEqual(validarGrafo(grafoWhatsApp), []); } finally { CHAVES.forEach((c, i) => { if (antes[i] === undefined) delete process.env[c]; else process.env[c] = antes[i]; }); }
});

test("sem as chaves o servidor recusa modelo e condição nova com a frase que o editor traduz", () => {
  ligar(undefined);
  try {
    const erros = validarGrafo(grafoWhatsApp);
    assert.ok(erros.includes("tipo desconhecido: modelo"));
    assert.ok(erros.some((e) => e.startsWith("modelo exige AUTOMATION_WHATSAPP_TEMPLATES_ENABLED: p2")));
    assert.ok(erros.some((e) => e.startsWith("condição exige AUTOMATION_CONDITIONS_V2_ENABLED: p1")));
  } finally { CHAVES.forEach((c, i) => { if (antes[i] === undefined) delete process.env[c]; else process.env[c] = antes[i]; }); }
});
