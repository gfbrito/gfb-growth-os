/**
 * IG.7b/1: passos v1, parte 1 (mensagem com imagem, botões e respostas rápidas com alternativa,
 * espera dentro da janela, variáveis). Puro.
 *   cd backend && node --import tsx --test src/modules/automations/passosV1.test.ts
 */
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { decideNext, novaExecucao, type ContatoCanal, type Evento, type Execucao } from "./engine.js";
import type { Grafo, No } from "./graph.js";
import { politicaInstagramSimulada } from "./policy.js";
import { comAlternativa, errosPassosV1, ESPERA_MAX_H, opcaoPorNumero, primeirosEnvios, textoAlternativa } from "./passosV1.js";
import { simular } from "./simulador.js";

const conta = { id: "conta-ig-1", provider: "instagram", scope: "instagram_manage_messages" };
const t0 = new Date("2026-12-13T10:00:00Z");
const mais = (min: number) => new Date(t0.getTime() + min * 60_000);
const contato = (extra: Partial<ContatoCanal> = {}): ContatoCanal => ({ id: "c1", ultimaMensagemEm: null, saiu: false, etiquetas: [], campos: {}, ...extra });
const exec = (g: Grafo): Execucao => novaExecucao({ clientId: "cli-1", runId: "run-1", grafo: g, conta });
const comentario = (texto: string, em = t0): Evento => ({ id: "ev-1", tipo: "comentario", texto, em });
const mensagem = (texto: string, em: Date, id = "ev-2"): Evento => ({ id, tipo: "mensagem", texto, em });

const ligar = () => { process.env.IG_FLOW_STEPS_V1_ENABLED = "1"; };
afterEach(() => { delete process.env.IG_FLOW_STEPS_V1_ENABLED; });

function grafo(nos: No[], arestas: Grafo["arestas"], inicio = nos[0]!.id): Grafo {
  return { schemaVersion: 1, id: "g", gatilho: { tipo: "comentario", palavras: ["QUERO"] }, inicio, nos, arestas };
}
const fim: No = { id: "fim", tipo: "fim", sideEffect: "nenhum" };

/** Comentário: texto, depois botões; Sim manda imagem, Não termina. */
const gBotoes = (estilo?: "botoes" | "respostas_rapidas"): Grafo => grafo(
  [
    { id: "oi", tipo: "mensagem", sideEffect: "envio", texto: "Oi {{first_name}}!" },
    { id: "pergunta", tipo: "botoes", sideEffect: "envio", texto: "Quer o guia?", opcoes: ["Sim", "Não"], ...(estilo ? { estilo } : {}) },
    { id: "foto", tipo: "mensagem", sideEffect: "envio", texto: "", imagem: "https://cdn.exemplo.com/guia.png" },
    fim,
  ],
  [
    { de: "oi", rotulo: "proximo", para: "pergunta" },
    { de: "pergunta", rotulo: "Sim", para: "foto" },
    { de: "pergunta", rotulo: "Não", para: "fim" },
    { de: "foto", rotulo: "proximo", para: "fim" },
  ],
);

test("alternativa: texto fixo com número por opção; número escolhe a opção", () => {
  assert.equal(textoAlternativa(["Sim", "Não"]), "Responda com o número da opção:\n1. Sim\n2. Não");
  assert.equal(comAlternativa("Quer?  ", ["A"]), "Quer?\n\nResponda com o número da opção:\n1. A");
  assert.equal(opcaoPorNumero("2", ["Sim", "Não"]), "Não");
  assert.equal(opcaoPorNumero(" 1. ", ["Sim", "Não"]), "Sim");
  assert.equal(opcaoPorNumero("3", ["Sim", "Não"]), null);
  assert.equal(opcaoPorNumero("0", ["Sim", "Não"]), null);
  assert.equal(opcaoPorNumero("1 sim", ["Sim", "Não"]), null);
});

test("chave desligada: botões sem alternativa, número não escolhe, imagem ignorada, publicação sem regras novas", () => {
  const g = gBotoes("respostas_rapidas");
  const c = contato({ ultimaMensagemEm: t0 });
  const r1 = decideNext({ grafo: g, execucao: exec(g), evento: comentario("QUERO"), contato: c, politica: politicaInstagramSimulada, agora: t0, variaveis: { first_name: "Ana" } });
  const botoes = r1.efeitos.find((e) => e.nodeId === "pergunta");
  assert.ok(botoes && botoes.tipo === "enviar");
  assert.equal(botoes.texto, "Quer o guia?");
  assert.equal("estilo" in botoes, false);
  const r2 = decideNext({ grafo: g, execucao: r1.proximoEstado, evento: mensagem("1", mais(1)), contato: c, politica: politicaInstagramSimulada, agora: mais(1) });
  assert.deepEqual(r2.efeitos, []);
  assert.equal(r2.proximoEstado.status, "esperando");
  const r3 = decideNext({ grafo: g, execucao: r1.proximoEstado, evento: mensagem("Sim", mais(1)), contato: c, politica: politicaInstagramSimulada, agora: mais(1) });
  const foto = r3.efeitos[0];
  assert.ok(foto && foto.tipo === "enviar");
  assert.equal(foto.texto, "");
  assert.equal("imagem" in foto, false);
});

test("botões: alternativa no texto, aviso no fim, estilo no efeito; o número segue pelo ramo", () => {
  ligar();
  const g = gBotoes("respostas_rapidas");
  const c = contato({ ultimaMensagemEm: t0 });
  const r1 = decideNext({ grafo: g, execucao: exec(g), evento: comentario("QUERO"), contato: c, politica: politicaInstagramSimulada, agora: t0, variaveis: { first_name: "Ana" } });
  assert.deepEqual(r1.efeitos.map((e) => e.nodeId), ["oi", "pergunta"]);
  const [oi, pergunta] = r1.efeitos;
  assert.ok(oi?.tipo === "enviar" && pergunta?.tipo === "enviar");
  assert.equal(oi.texto, "Oi Ana!\n\nMensagem automática.");
  assert.equal(pergunta.texto, "Quer o guia?\n\nResponda com o número da opção:\n1. Sim\n2. Não");
  assert.equal(pergunta.estilo, "respostas_rapidas");
  assert.deepEqual(pergunta.opcoes, ["Sim", "Não"]);
  const r2 = decideNext({ grafo: g, execucao: r1.proximoEstado, evento: mensagem("1", mais(1)), contato: c, politica: politicaInstagramSimulada, agora: mais(1) });
  assert.equal(r2.efeitos[0]?.nodeId, "foto");
  const r3 = decideNext({ grafo: g, execucao: r1.proximoEstado, evento: mensagem("2", mais(1)), contato: c, politica: politicaInstagramSimulada, agora: mais(1) });
  assert.deepEqual(r3.efeitos, []);
  assert.equal(r3.proximoEstado.status, "concluida");
});

test("imagem: vai sozinha, sem texto e sem gastar o aviso; o texto seguinte leva o aviso", () => {
  ligar();
  const g = grafo(
    [
      { id: "pergunta", tipo: "botoes", sideEffect: "envio", texto: "Quer?", opcoes: ["Sim"] },
      { id: "foto", tipo: "mensagem", sideEffect: "envio", texto: "", imagem: "https://cdn.exemplo.com/a.png" },
      { id: "txt", tipo: "mensagem", sideEffect: "envio", texto: "Aqui está." },
      fim,
    ],
    [
      { de: "pergunta", rotulo: "Sim", para: "foto" },
      { de: "foto", rotulo: "proximo", para: "txt" },
      { de: "txt", rotulo: "proximo", para: "fim" },
    ],
  );
  const c = contato({ ultimaMensagemEm: t0 });
  const est: Execucao = { ...exec(g), status: "esperando", noAtual: "pergunta", visitas: { pergunta: 1 }, esperandoDesde: t0.toISOString() };
  const r = decideNext({ grafo: g, execucao: est, evento: mensagem("Sim", mais(1)), contato: c, politica: politicaInstagramSimulada, agora: mais(1) });
  const [foto, txt] = r.efeitos;
  assert.ok(foto?.tipo === "enviar" && txt?.tipo === "enviar");
  assert.equal(foto.imagem, "https://cdn.exemplo.com/a.png");
  assert.equal(foto.texto, "");
  assert.equal(txt.texto, "Aqui está.\n\nMensagem automática.");
});

test("janela fechada: botões e imagem não geram efeito; a execução para com o motivo da janela", () => {
  ligar();
  const g = gBotoes("botoes");
  const c = contato({ ultimaMensagemEm: t0 });
  const est: Execucao = { ...exec(g), status: "esperando", noAtual: "pergunta", visitas: { oi: 1, pergunta: 1 }, esperandoDesde: t0.toISOString(), avisou: true };
  // Resposta "1" chega, mas a política diz janela fechada (simulada com política que sempre fecha).
  const fechada = { channel: "instagram", windowFor: () => ({ aberta: false, fechaEm: null, motivo: "janela de 24 h" }) };
  const r = decideNext({ grafo: g, execucao: est, evento: mensagem("1", mais(1)), contato: c, politica: fechada, agora: mais(1) });
  assert.deepEqual(r.efeitos, []);
  assert.equal(r.proximoEstado.status, "parada");
  assert.equal(r.proximoEstado.motivo, "janela de 24 h");
});

test("publicação: regras de imagem, opções, texto, chave solta e espera", () => {
  const erros = (nos: No[], arestas: Grafo["arestas"], inicio?: string) => errosPassosV1(grafo(nos, arestas, inicio));
  const okBotoes: No = { id: "b", tipo: "botoes", sideEffect: "envio", texto: "Quer?", opcoes: ["Sim", "Não"] };
  assert.deepEqual(erros([okBotoes, fim], [{ de: "b", rotulo: "Sim", para: "fim" }, { de: "b", rotulo: "Não", para: "fim" }]), []);
  // botões: 4 opções é demais para botão, mas cabe em respostas rápidas
  const quatro = ["A", "B", "C", "D"];
  assert.match(erros([{ ...okBotoes, opcoes: quatro } as No], []).join(), /1 a 3 opções/);
  assert.equal(erros([{ ...okBotoes, opcoes: quatro, estilo: "respostas_rapidas" } as No], []).some((e) => /opções/.test(e)), false);
  assert.match(erros([{ ...okBotoes, opcoes: ["1", "Não"] } as No], []).join(), /só número/);
  assert.match(erros([{ ...okBotoes, opcoes: ["Sim", "sim"] } as No], []).join(), /repetida/);
  assert.match(erros([{ ...okBotoes, opcoes: ["x".repeat(21)] } as No], []).join(), /20 caracteres/);
  assert.match(erros([{ ...okBotoes, opcoes: ["{{username}}"] } as No], []).join(), /variável/);
  assert.match(erros([{ ...okBotoes, estilo: "carrossel" } as unknown as No], []).join(), /estilo/);
  // imagem
  const img = (imagem: string, texto = ""): No => ({ id: "i", tipo: "mensagem", sideEffect: "envio", texto, imagem });
  const depoisDeBotao = (n: No) => erros([okBotoes, n, fim], [{ de: "b", rotulo: "Sim", para: n.id }, { de: "b", rotulo: "Não", para: "fim" }, { de: n.id, rotulo: "proximo", para: "fim" }]);
  assert.deepEqual(depoisDeBotao(img("https://cdn.exemplo.com/a.png")), []);
  assert.match(depoisDeBotao(img("http://cdn.exemplo.com/a.png")).join(), /https/);
  assert.match(depoisDeBotao(img("https://u:p@cdn.exemplo.com/a.png")).join(), /https/);
  assert.match(depoisDeBotao(img("https://cdn.exemplo.com/a.png", "legenda")).join(), /sozinha/);
  assert.match(erros([img("https://cdn.exemplo.com/a.png"), fim], [{ de: "i", rotulo: "proximo", para: "fim" }]).join(), /primeiro envio/);
  // texto
  const msg = (texto: string): No => ({ id: "m", tipo: "mensagem", sideEffect: "envio", texto });
  assert.match(erros([msg("Oi {{nome}}")], []).join(), /chave solta/);
  assert.match(erros([msg("Oi {{first_name")], []).join(), /chave solta/);
  assert.deepEqual(erros([msg("Oi {{first_name}}, {{ username }}")], []), []);
  assert.match(erros([msg("x".repeat(970))], []).join(), /limite do Direct/);
  assert.match(erros([msg("  ")], []).join(), /precisa de texto/);
});

test("espera: recusa espera que passa da janela, sozinha ou somada até um envio; resposta da pessoa zera a soma", () => {
  const m = (id: string): No => ({ id, tipo: "mensagem", sideEffect: "envio", texto: "oi" });
  const e = (id: string, horas: number): No => ({ id, tipo: "espera", sideEffect: "nenhum", horas });
  const cadeia = (nos: No[]) => nos.slice(0, -1).map((n, i) => ({ de: n.id, rotulo: "proximo", para: nos[i + 1]!.id }));
  const nos1 = [m("a"), e("e1", 24), m("b"), fim];
  assert.match(errosPassosV1(grafo(nos1, cadeia(nos1))).join(), /e1 de 24 h passa da janela/);
  const nos2 = [m("a"), e("e1", 12), e("e2", 12), m("b"), fim];
  assert.match(errosPassosV1(grafo(nos2, cadeia(nos2))).join(), /espera de 24 h antes de b/);
  const nos3 = [m("a"), e("e1", ESPERA_MAX_H), m("b"), fim];
  assert.deepEqual(errosPassosV1(grafo(nos3, cadeia(nos3))), []);
  const nos4 = [m("a"), e("e1", 0), fim];
  assert.match(errosPassosV1(grafo(nos4, cadeia(nos4))).join(), /maior que zero/);
  // Espera longa sem envio depois (só fim) não reprova pela soma.
  const nos5 = [m("a"), e("e1", 12), e("e2", 12), fim];
  assert.deepEqual(errosPassosV1(grafo(nos5, cadeia(nos5))), []);
  // 12 h, botão (pessoa responde), 12 h, envio: a janela recomeça no botão.
  const b: No = { id: "b", tipo: "botoes", sideEffect: "envio", texto: "Ok?", opcoes: ["Sim"] };
  const g6 = grafo([m("a"), e("e1", 12), b, e("e2", 12), m("c"), fim], [
    { de: "a", rotulo: "proximo", para: "e1" }, { de: "e1", rotulo: "proximo", para: "b" },
    { de: "b", rotulo: "Sim", para: "e2" }, { de: "e2", rotulo: "proximo", para: "c" }, { de: "c", rotulo: "proximo", para: "fim" },
  ]);
  assert.deepEqual(errosPassosV1(g6), []);
  // Laço espera de 10 h com envio: na 3ª volta a soma passa.
  const g7 = grafo([m("a"), e("e1", 10)], [{ de: "a", rotulo: "proximo", para: "e1" }, { de: "e1", rotulo: "proximo", para: "a" }]);
  assert.match(errosPassosV1(g7).join(), /antes de a/);
});

test("primeirosEnvios: para no primeiro nó de envio de cada caminho", () => {
  const g = gBotoes();
  assert.deepEqual(primeirosEnvios(g).map((n) => n.id), ["oi"]);
});

test("simulador: linha legível de imagem, respostas rápidas, espera da resposta e janela fechada", () => {
  ligar();
  const g = gBotoes("respostas_rapidas");
  const sim = simular({ grafo: g, clientId: "cli-1", conta, contato: contato(), variaveis: { first_name: "Ana" } }, [
    { evento: comentario("QUERO") },
    { evento: mensagem("1", mais(2)) },
  ]);
  const texto = sim.linhas.join("\n");
  assert.match(texto, /\[respostas rápidas: Sim \| Não\]/);
  assert.match(texto, /Robô espera a resposta: "Sim" ou 1, "Não" ou 2\./);
  assert.match(texto, /Robô \(Direct\): imagem https:\/\/cdn\.exemplo\.com\/guia\.png/);
  assert.deepEqual(sim.ramosBotoes, ["pergunta:Sim"]);
  // 30 h depois, sem nova mensagem: a resposta chega com a janela fechada (política que sempre fecha).
  const fechada = { channel: "instagram", windowFor: () => ({ aberta: false, fechaEm: null, motivo: "janela de 24 h" }) };
  const sim2 = simular({ grafo: g, clientId: "cli-1", conta, contato: contato(), politica: fechada }, [{ evento: comentario("QUERO") }]);
  assert.match(sim2.linhas.join("\n"), /Passo pulado, janela fechada: nada sai para o Instagram\./);
});


test("execução do WhatsApp: botões seguem como antes; a imagem vai no efeito para o passo fechar como pulado", () => {
  ligar();
  const g = gBotoes("respostas_rapidas");
  const wa = { id: "ca-wa", provider: "whatsapp", scope: "CLIENT" };
  const c = contato({ ultimaMensagemEm: t0 });
  const e0 = novaExecucao({ clientId: "cli-1", runId: "run-wa", grafo: g, conta: wa });
  const r1 = decideNext({ grafo: g, execucao: e0, evento: { id: "t", tipo: "tempo", em: t0 }, contato: c, politica: politicaInstagramSimulada, agora: t0 }, { gatilhoExterno: true });
  const pergunta = r1.efeitos.find((e) => e.nodeId === "pergunta");
  assert.ok(pergunta?.tipo === "enviar");
  assert.equal(pergunta.texto, "Quer o guia?");
  assert.equal("estilo" in pergunta, false);
  const r2 = decideNext({ grafo: g, execucao: r1.proximoEstado, evento: mensagem("1", mais(1)), contato: c, politica: politicaInstagramSimulada, agora: mais(1) });
  assert.deepEqual(r2.efeitos, []);
  const r3 = decideNext({ grafo: g, execucao: r1.proximoEstado, evento: mensagem("Sim", mais(1)), contato: c, politica: politicaInstagramSimulada, agora: mais(1) });
  const foto = r3.efeitos[0];
  assert.ok(foto?.tipo === "enviar");
  assert.deepEqual([foto.texto, foto.imagem], ["", "https://cdn.exemplo.com/guia.png"]);
  // Com a chave desligada também: no WhatsApp a imagem nunca vira texto vazio na fila.
  delete process.env.IG_FLOW_STEPS_V1_ENABLED;
  const r4 = decideNext({ grafo: g, execucao: r1.proximoEstado, evento: mensagem("Sim", mais(1)), contato: c, politica: politicaInstagramSimulada, agora: mais(1) });
  const foto2 = r4.efeitos[0];
  assert.ok(foto2?.tipo === "enviar");
  assert.equal(foto2.imagem, "https://cdn.exemplo.com/guia.png");
});
