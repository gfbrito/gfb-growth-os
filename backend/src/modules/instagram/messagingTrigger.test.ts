/**
 * Gatilhos do Direct (IG.5/b) sem banco: leitura das fixtures, matriz evento x regra, chave do referral, motor.
 *   cd backend && node --import tsx --test src/modules/instagram/messagingTrigger.test.ts
 */
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { lerMensagem, decidirMensagem, tiposDoEvento, criarProcessadorMensagem, LIMITE_ROBO } = await import("./messagingTrigger.js");
const { splitInstagramBody, acharMessaging } = await import("./instagram.webhook.js");
const fx = await import("../../test-fixtures/meta/instagramMessaging.js");
const { decideNext, novaExecucao } = await import("../automations/engine.js");

type Gatilho = Parameters<typeof decidirMensagem>[1]["gatilhos"][number];

const AGORA = new Date(fx.IG_TS + 60_000);
const ENV = process.env.IG_MESSAGING_TRIGGERS_ENABLED;
afterEach(() => {
  if (ENV === undefined) delete process.env.IG_MESSAGING_TRIGGERS_ENABLED;
  else process.env.IG_MESSAGING_TRIGGERS_ENABLED = ENV;
});

let n = 0;
const g = (kind: Gatilho["kind"], o: Partial<Gatilho> = {}): Gatilho => ({
  id: `t${++n}`, flowId: o.flowId ?? `f-${kind}`, kind, allPosts: true, mediaIds: [], keywords: [], ref: null, minIntervalSeconds: 86_400, ...o,
});
const ctx = (gatilhos: Gatilho[], o: Partial<Parameters<typeof decidirMensagem>[1]> = {}) => ({
  contaExternalId: fx.IG_CONTA, agora: AGORA, gatilhos, ultimaExecucao: {}, recentes: 0, ...o,
});

const TODOS = [
  g("mensagem", { keywords: ["quero"] }),
  g("resposta_story", { keywords: [] }),
  g("mencao_story"),
  g("link_ref", { ref: "promo-natal" }),
];

const qual = (ev: unknown, gatilhos = TODOS, o = {}) => {
  const d = decidirMensagem(lerMensagem(ev), ctx(gatilhos, o));
  return d.disparar ? d.gatilho.kind : d.motivo;
};

test("fixtures: lidas na ordem certa", () => {
  assert.deepEqual(tiposDoEvento(lerMensagem(fx.igDirectTexto("m1", "Quero!"))!), ["mensagem"]);
  assert.deepEqual(tiposDoEvento(lerMensagem(fx.igRespostaStory("m2", "lindo", "st1"))!), ["resposta_story", "mensagem"]);
  assert.deepEqual(tiposDoEvento(lerMensagem(fx.igMencaoStory("m3"))!), ["mencao_story"]);
  assert.deepEqual(tiposDoEvento(lerMensagem(fx.igReferral("promo-natal"))!), ["link_ref"]);
  assert.deepEqual(tiposDoEvento(lerMensagem(fx.igPostbackRef("m4", "promo-natal"))!), ["link_ref"]);
  assert.deepEqual(tiposDoEvento(lerMensagem(fx.igDirectComRef("m5", "quero", "promo-natal"))!), ["link_ref", "mensagem"]);
  const mencao = lerMensagem(fx.igMencaoStory("m3"))!;
  assert.equal(mencao.texto, "");
  assert.ok(!JSON.stringify(mencao).includes("lookaside"), "a URL da mídia não é lida");
});

test("matriz evento x regra", () => {
  assert.equal(qual(fx.igDirectTexto("m1", "Quero!")), "mensagem");
  assert.equal(qual(fx.igDirectTexto("m1", "queroquero")), "sem gatilho");
  assert.equal(qual(fx.igDirectTexto("m1", "oi")), "sem gatilho");
  assert.equal(qual(fx.igRespostaStory("m2", "😍", "st1")), "resposta_story");
  assert.equal(qual(fx.igMencaoStory("m3")), "mencao_story");
  assert.equal(qual(fx.igReferral("promo-natal")), "link_ref");
  assert.equal(qual(fx.igReferral("outra")), "sem gatilho");
  assert.equal(qual(fx.igPostbackRef("m4", "promo-natal")), "link_ref");
  assert.equal(qual(fx.igDirectComRef("m5", "quero", "outra")), "mensagem");
  assert.equal(qual(fx.igEco("m6", "quero")), "própria conta");
  assert.equal(qual(fx.igDirectTexto("m7", "quero", { de: fx.IG_CONTA })), "própria conta");
  assert.equal(qual(fx.igApagada("m8")), "mensagem apagada");
  assert.equal(qual({ ...fx.igDirectTexto("m9", "x"), message: undefined, postback: { mid: "m9", title: "Sim", payload: "SIM" } }), "botão fora do gatilho");
  assert.equal(qual({ sender: { id: "1" }, recipient: { id: fx.IG_CONTA }, timestamp: fx.IG_TS, reaction: { mid: "m", action: "react" } }), "não é mensagem");
});

test("mensagem: gatilho sem palavra nunca casa; resposta a Story com palavra e por Story", () => {
  assert.equal(qual(fx.igDirectTexto("m1", "qualquer"), [g("mensagem", { keywords: [] })]), "sem gatilho");
  const porStory = [g("resposta_story", { allPosts: false, mediaIds: ["st9"], keywords: ["eu"] })];
  assert.equal(qual(fx.igRespostaStory("m2", "Eu!", "st9"), porStory), "resposta_story");
  assert.equal(qual(fx.igRespostaStory("m2", "Eu!", "st1"), porStory), "sem gatilho");
  assert.equal(qual(fx.igRespostaStory("m2", "nada", "st9"), porStory), "sem gatilho");
  // Resposta a Story que não casou tenta a palavra no Direct.
  assert.equal(qual(fx.igRespostaStory("m2", "quero", "st1"), [...porStory, g("mensagem", { keywords: ["quero"] })]), "mensagem");
});

test("prioridade: uma regra por evento, link_ref antes da palavra, o gatilho mais antigo dentro do tipo", () => {
  const a = g("mensagem", { keywords: ["quero"], flowId: "fa" });
  const b = g("mensagem", { keywords: ["quero"], flowId: "fb" });
  const d = decidirMensagem(lerMensagem(fx.igDirectTexto("m", "quero")), ctx([a, b]));
  assert.ok(d.disparar && d.gatilho.flowId === "fa");
  assert.equal(qual(fx.igDirectComRef("m", "quero", "promo-natal")), "link_ref");
});

test("evento com mais de 24 h, robô e intervalo", () => {
  const velho = fx.igDirectTexto("m", "quero", { ts: fx.IG_TS - 24 * 3600_000 });
  assert.equal(qual(velho), "evento antigo");
  assert.equal(qual(fx.igDirectTexto("m", "quero", { ts: fx.IG_TS - 23 * 3600_000 })), "mensagem");
  assert.equal(qual(fx.igDirectTexto("m", "quero"), TODOS, { recentes: LIMITE_ROBO }), "possível robô");
  assert.equal(qual(fx.igDirectTexto("m", "quero"), TODOS, { recentes: LIMITE_ROBO - 1 }), "mensagem");
  assert.equal(qual(fx.igDirectTexto("m", "quero"), TODOS, { ultimaExecucao: { "f-mensagem": new Date(AGORA.getTime() - 3600_000) } }), "intervalo mínimo");
  assert.equal(qual(fx.igDirectTexto("m", "quero"), TODOS, { ultimaExecucao: { "f-mensagem": new Date(AGORA.getTime() - 86_400_000) } }), "mensagem");
});

test("webhook: as fixtures viram itens com a chave do mid; eco fica echo", () => {
  const corpo = fx.igCorpo([
    fx.igDirectTexto("mA", "quero"), fx.igRespostaStory("mB", "oi", "st"), fx.igMencaoStory("mC"),
    fx.igReferral("r"), fx.igPostbackRef("mD", "r"), fx.igEco("mE", "x"),
  ]);
  const { items, invalidos } = splitInstagramBody(corpo);
  assert.equal(invalidos, 0);
  assert.deepEqual(items.map((i) => i.kind), ["message", "message", "message", "referral", "postback", "echo"]);
  assert.deepEqual(items.slice(0, 3).map((i) => i.dedupeKey), ["message:mA", "message:mB", "message:mC"]);
  for (const it of items) assert.equal(acharMessaging(corpo, fx.IG_CONTA, it.dedupeKey), corpo.entry[0].messaging[items.indexOf(it)]);
  assert.equal(acharMessaging(corpo, "999", items[0].dedupeKey), null, "só o entry da conta");
});

test("referral: chave estável com o remetente; ida e volta da chave não muda a chave", () => {
  const corpo = fx.igCorpo([fx.igReferral("r", { de: "111" }), fx.igReferral("r", { de: "222" })]);
  const chaves = () => splitInstagramBody(corpo).items.map((i) => i.dedupeKey);
  delete process.env.IG_MESSAGING_TRIGGERS_ENABLED;
  const desligada = chaves();
  process.env.IG_MESSAGING_TRIGGERS_ENABLED = "1";
  const ligada = chaves();
  delete process.env.IG_MESSAGING_TRIGGERS_ENABLED;
  const deVolta = chaves();
  assert.deepEqual(ligada, desligada);
  assert.deepEqual(deVolta, desligada);
  assert.notEqual(desligada[0], desligada[1], "duas pessoas no mesmo ms não colidem");
  assert.ok(desligada[0].startsWith("hash:") && !desligada[0].includes("111"));
  assert.equal(acharMessaging(corpo, fx.IG_CONTA, desligada[1]), corpo.entry[0].messaging[1]);
});

test("processador desligado sem a chave: ignorado sem tocar no banco", async () => {
  delete process.env.IG_MESSAGING_TRIGGERS_ENABLED;
  const db = new Proxy({}, { get: () => { throw new Error("tocou no banco"); } }) as any;
  const r = await criarProcessadorMensagem({ db })({
    id: "1", channel: "instagram", externalAccountId: fx.IG_CONTA, senderExternalId: "1", clientId: "c", kind: "message", optoutCandidate: false, eventId: "1",
  });
  assert.equal(r, "ignorado");
});

test("motor: gatilhoCasado começa o fluxo com evento mensagem; sem ele, como no main", () => {
  const grafo = {
    schemaVersion: 1, id: "g", gatilho: { tipo: "comentario", palavras: ["quero"] }, inicio: "m1",
    nos: [{ id: "m1", tipo: "mensagem", sideEffect: "envio", texto: "oi" }, { id: "f", tipo: "fim", sideEffect: "nenhum" }],
    arestas: [{ de: "m1", rotulo: "proximo", para: "f" }],
  } as any;
  const conta = { id: "ca", provider: "instagram" } as any;
  const entrada = {
    grafo, execucao: novaExecucao({ clientId: "c", runId: "r", grafo, conta }),
    evento: { id: "message:m", tipo: "mensagem" as const, texto: "", em: AGORA },
    contato: { id: "ct", ultimaMensagemEm: null, saiu: false, etiquetas: [], campos: {} } as any,
    politica: { windowFor: () => ({ aberta: true, fechaEm: null, motivo: null }), validateStep: () => [] } as any,
    agora: AGORA,
  };
  assert.equal(decideNext(entrada).efeitos.length, 0);
  assert.ok(decideNext(entrada, { gatilhoCasado: true }).efeitos.some((e) => e.tipo === "enviar"));
  // gatilhoCasado não abre execução por evento "tempo".
  assert.equal(decideNext({ ...entrada, evento: { id: "t", tipo: "tempo", em: AGORA } }, { gatilhoCasado: true }).efeitos.length, 0);
});
