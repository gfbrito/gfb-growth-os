/**
 *   cd backend && node --import tsx --test src/modules/automations/engine.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { decideNext, MOTIVO, novaExecucao, type ContatoCanal, type Efeito, type Evento, type Execucao } from "./engine.js";
import type { Grafo } from "./graph.js";
import { politicaInstagramSimulada } from "./policy.js";
import { stepKey } from "./stepKey.js";
import { grafoEmail, grafoGuia, grafoLembrete } from "./cenarios.js";

// 4.4: nós mover_etapa e criar_tarefa só existem com a chave; cada arquivo de teste roda no seu processo.
process.env.AUTOMATIONS_WHATSAPP_ENABLED = "1";

const conta = { id: "conta-ig-1", provider: "instagram", scope: "instagram_manage_messages" };
const t0 = new Date("2026-12-13T10:00:00Z");
const mais = (d: Date, min: number) => new Date(d.getTime() + min * 60_000);
const contato = (extra: Partial<ContatoCanal> = {}): ContatoCanal => ({
  id: "c1", ultimaMensagemEm: null, saiu: false, etiquetas: [], campos: {}, ...extra,
});
const exec = (grafo: Grafo, runId = "run-1"): Execucao => novaExecucao({ clientId: "cli-1", runId, grafo, conta });
const comentario = (texto: string, em = t0, id = "ev-1"): Evento => ({ id, tipo: "comentario", texto, em });
const mensagem = (texto: string, em: Date, id: string): Evento => ({ id, tipo: "mensagem", texto, em });
const envios = (e: Efeito[]) => e.filter((x) => x.tipo === "enviar");

function rodar(grafo: Grafo, execucao: Execucao, evento: Evento | undefined, agora: Date, c = contato()) {
  return decideNext({ grafo, execucao, evento, contato: c, politica: politicaInstagramSimulada, agora });
}

test("stepKey: única fonte da chave, passagem de 1 a 3", () => {
  const a = stepKey({ clientId: "cli-1", runId: "run-1", nodeId: "n", passagem: 1 });
  assert.equal(a, stepKey({ clientId: "cli-1", runId: "run-1", nodeId: "n", passagem: 1 }));
  assert.notEqual(a, stepKey({ clientId: "cli-1", runId: "run-1", nodeId: "n", passagem: 2 }));
  // separador dentro do id não gera colisão
  assert.notEqual(
    stepKey({ clientId: "a:b", runId: "c", nodeId: "n", passagem: 1 }),
    stepKey({ clientId: "a", runId: "b:c", nodeId: "n", passagem: 1 }),
  );
  assert.throws(() => stepKey({ clientId: "cli-1", runId: "run-1", nodeId: "n", passagem: 0 }));
  assert.throws(() => stepKey({ clientId: "cli-1", runId: "run-1", nodeId: "n", passagem: 4 }));
  assert.throws(() => stepKey({ clientId: "", runId: "run-1", nodeId: "n", passagem: 1 }));
});

test("comentário com a palavra do gatilho gera 1 envio; sem a palavra, nada", () => {
  const r = rodar(grafoGuia, exec(grafoGuia), comentario("Eu QUÉRO o guia!"), t0);
  assert.equal(envios(r.efeitos).length, 1);
  assert.equal(r.proximoEstado.status, "concluida");

  const nada = rodar(grafoGuia, exec(grafoGuia), comentario("que legal"), t0);
  assert.deepEqual(nada.efeitos, []);
  assert.equal(nada.proximoEstado.status, "nova");
  assert.equal(nada.proximoEstado.motivo, "sem gatilho");
});

test("decideNext não altera a entrada e repete a mesma saída para a mesma entrada", () => {
  const e = exec(grafoEmail);
  const copia = structuredClone(e);
  const a = rodar(grafoEmail, e, comentario("QUERO"), t0);
  const b = rodar(grafoEmail, e, comentario("QUERO"), t0);
  assert.deepEqual(e, copia);
  assert.deepEqual(a, b);
});

test("pessoa respondeu SAIR: nenhum envio, motivo saída", () => {
  const r1 = rodar(grafoLembrete, exec(grafoLembrete), comentario("QUERO"), t0);
  assert.equal(r1.proximoEstado.status, "esperando");
  const r2 = rodar(grafoLembrete, r1.proximoEstado, mensagem("Sair", mais(t0, 5), "ev-2"), mais(t0, 5));
  assert.deepEqual(envios(r2.efeitos), []);
  assert.equal(r2.proximoEstado.status, "parada");
  assert.equal(r2.proximoEstado.motivo, "saída");
  // contato que já saiu também não recebe
  const r3 = rodar(grafoGuia, exec(grafoGuia), comentario("QUERO"), t0, contato({ saiu: true }));
  assert.deepEqual(envios(r3.efeitos), []);
  assert.equal(r3.proximoEstado.motivo, "saída");
});

test("última mensagem da pessoa há 25 h: nenhum envio, motivo janela de 24 h", () => {
  const r1 = rodar(grafoLembrete, exec(grafoLembrete), comentario("QUERO"), t0);
  const depois = mais(t0, 25 * 60);
  const c = contato({ ultimaMensagemEm: t0 });
  const r2 = rodar(grafoLembrete, r1.proximoEstado, { id: "tick", tipo: "tempo", em: depois }, depois, c);
  assert.deepEqual(envios(r2.efeitos), []);
  assert.equal(r2.proximoEstado.status, "parada");
  assert.equal(r2.proximoEstado.motivo, "janela de 24 h");
  // com mensagem da pessoa há 1 h, o lembrete sai
  const r3 = rodar(grafoLembrete, r1.proximoEstado, undefined, depois, contato({ ultimaMensagemEm: mais(depois, -60) }));
  assert.equal(envios(r3.efeitos).length, 1);
});

test("espera ainda não venceu: nada acontece", () => {
  const r1 = rodar(grafoLembrete, exec(grafoLembrete), comentario("QUERO"), t0);
  const r2 = rodar(grafoLembrete, r1.proximoEstado, undefined, mais(t0, 60), contato({ ultimaMensagemEm: t0 }));
  assert.deepEqual(r2.efeitos, []);
  assert.equal(r2.proximoEstado.status, "esperando");
});

test("pedir e-mail, inválido, pedir de novo: 2 envios com chaves diferentes; repetir a passagem 2 dá a mesma chave", () => {
  const r1 = rodar(grafoEmail, exec(grafoEmail), comentario("QUERO"), t0);
  const ev2 = mensagem("joao@", mais(t0, 2), "ev-2");
  const r2 = rodar(grafoEmail, r1.proximoEstado, ev2, mais(t0, 2));
  const [a] = envios(r1.efeitos);
  const [b] = envios(r2.efeitos);
  assert.ok(a && b);
  assert.equal(a.passagem, 1);
  assert.equal(b.passagem, 2);
  assert.equal(r2.passagem, 2);
  assert.notEqual(a.chave, b.chave);
  assert.equal(b.chave, stepKey({ clientId: "cli-1", runId: "run-1", nodeId: a.nodeId, passagem: 2 }));
  const repetida = rodar(grafoEmail, r1.proximoEstado, ev2, mais(t0, 2));
  assert.equal(envios(repetida.efeitos)[0]?.chave, b.chave);

  const r3 = rodar(grafoEmail, r2.proximoEstado, mensagem("joao@exemplo.com", mais(t0, 3), "ev-3"), mais(t0, 3));
  assert.equal(r3.proximoEstado.campos.email, "joao@exemplo.com");
  assert.deepEqual(r3.efeitos.map((x) => x.tipo), ["etiqueta", "iniciar_lead", "enviar"]);
  assert.equal(r3.proximoEstado.status, "concluida");
});

test("quarta visita ao mesmo nó para a execução", () => {
  let e = rodar(grafoEmail, exec(grafoEmail), comentario("QUERO"), t0).proximoEstado;
  e = rodar(grafoEmail, e, mensagem("x", mais(t0, 1), "a"), mais(t0, 1)).proximoEstado;
  e = rodar(grafoEmail, e, mensagem("y", mais(t0, 2), "b"), mais(t0, 2)).proximoEstado;
  assert.equal(e.visitas["pede_email"], 3);
  const r = rodar(grafoEmail, e, mensagem("z", mais(t0, 3), "c"), mais(t0, 3));
  assert.deepEqual(envios(r.efeitos), []);
  assert.equal(r.proximoEstado.status, "parada");
  assert.equal(r.proximoEstado.motivo, "limite de 3 passagens");
});

test("botões, condição, campo e passar para humano", () => {
  const g: Grafo = {
    schemaVersion: 1,
    id: "menu",
    gatilho: { tipo: "comentario", palavras: ["menu"] },
    inicio: "pergunta",
    nos: [
      { id: "pergunta", tipo: "botoes", sideEffect: "envio", texto: "Você já é aluno?", opcoes: ["Sim", "Não"] },
      { id: "marca", tipo: "campo", sideEffect: "contato", campo: "aluno", valor: "sim" },
      { id: "cond", tipo: "condicao", sideEffect: "nenhum", se: { campo: "aluno" } },
      { id: "equipe", tipo: "humano", sideEffect: "atendimento", nota: "Aluno pediu ajuda" },
      { id: "fim", tipo: "fim", sideEffect: "nenhum" },
    ],
    arestas: [
      { de: "pergunta", rotulo: "Sim", para: "marca" },
      { de: "pergunta", rotulo: "Não", para: "cond" },
      { de: "marca", rotulo: "proximo", para: "cond" },
      { de: "cond", rotulo: "sim", para: "equipe" },
      { de: "cond", rotulo: "nao", para: "fim" },
    ],
  };
  const r1 = rodar(g, exec(g), comentario("MENU"), t0);
  assert.deepEqual(envios(r1.efeitos)[0]?.opcoes, ["Sim", "Não"]);
  const outro = rodar(g, r1.proximoEstado, mensagem("talvez", mais(t0, 1), "x"), mais(t0, 1));
  assert.equal(outro.proximoEstado.status, "esperando");
  const sim = rodar(g, r1.proximoEstado, mensagem("sim", mais(t0, 1), "y"), mais(t0, 1));
  assert.deepEqual(sim.efeitos.map((x) => x.tipo), ["campo", "humano"]);
  assert.equal(sim.proximoEstado.status, "humano");
  const nao = rodar(g, r1.proximoEstado, mensagem("nao", mais(t0, 1), "z"), mais(t0, 1));
  assert.deepEqual(nao.efeitos, []);
  assert.equal(nao.proximoEstado.status, "concluida");
});

test("grafo inválido é recusado", () => {
  const g = { ...grafoGuia, schemaVersion: 2 } as unknown as Grafo;
  assert.throws(() => rodar(g, exec(grafoGuia), comentario("QUERO"), t0), /schemaVersion/);
});

test("teto de nós por chamada: para em esperando e a chamada seguinte segue do nó que faltou", () => {
  const ids = Array.from({ length: 25 }, (_, i) => `e${i}`);
  const g: Grafo = {
    schemaVersion: 1,
    id: "fila",
    gatilho: { tipo: "comentario", palavras: ["quero"] },
    inicio: "e0",
    nos: [
      ...ids.map((id) => ({ id, tipo: "etiqueta" as const, sideEffect: "contato" as const, etiqueta: id, acao: "adicionar" as const })),
      { id: "fim", tipo: "fim", sideEffect: "nenhum" },
    ],
    arestas: ids.map((id, i) => ({ de: id, rotulo: "proximo", para: ids[i + 1] ?? "fim" })),
  };
  const entrada = { grafo: g, contato: contato(), politica: politicaInstagramSimulada, agora: t0 };
  const r1 = decideNext({ ...entrada, execucao: exec(g), evento: comentario("quero") }, { maxNos: 20 });
  assert.equal(r1.proximoEstado.status, "esperando");
  assert.equal(r1.proximoEstado.motivo, MOTIVO.tetoPassos);
  assert.equal(r1.efeitos.length, 20);
  const r2 = decideNext({ ...entrada, execucao: r1.proximoEstado }, { maxNos: 20 });
  assert.equal(r2.proximoEstado.status, "concluida");
  assert.deepEqual(r2.efeitos.map((e) => e.nodeId), ids.slice(20));
  const chaves = [...r1.efeitos, ...r2.efeitos].map((e) => e.chave);
  assert.equal(new Set(chaves).size, 25);
  assert.ok(Object.values(r2.proximoEstado.visitas).every((v) => v === 1));

  // Sem maxNos (simulador): tudo numa chamada, como antes.
  const sim = decideNext({ ...entrada, execucao: exec(g), evento: comentario("quero") });
  assert.equal(sim.proximoEstado.status, "concluida");
  assert.equal(sim.efeitos.length, 25);
});

// 4.4: gatilho do CRM (evento "tempo") e passos mover etapa e criar tarefa.
const grafoCrm: Grafo = {
  schemaVersion: 1,
  id: "g-crm",
  gatilho: { tipo: "comentario", palavras: ["nunca-usada"] },
  inicio: "m",
  nos: [
    { id: "m", tipo: "mensagem", sideEffect: "envio", texto: "Oi, vi seu cadastro" },
    { id: "e", tipo: "mover_etapa", sideEffect: "crm", etapa: "CONTATO" },
    { id: "t", tipo: "criar_tarefa", sideEffect: "atendimento", titulo: "Ligar" },
    { id: "f", tipo: "fim", sideEffect: "nenhum" },
  ],
  arestas: [
    { de: "m", rotulo: "proximo", para: "e" },
    { de: "e", rotulo: "proximo", para: "t" },
    { de: "t", rotulo: "proximo", para: "f" },
  ],
};
const tempo: Evento = { id: "lead-criado:1", tipo: "tempo", em: t0 };

test("4.4: evento tempo só abre a execução com gatilhoExterno; sem ele, sem gatilho", () => {
  const c = contato({ ultimaMensagemEm: mais(t0, -60) });
  const sem = decideNext({ grafo: grafoCrm, execucao: exec(grafoCrm), evento: tempo, contato: c, politica: politicaInstagramSimulada, agora: t0 });
  assert.equal(sem.efeitos.length, 0);
  assert.equal(sem.proximoEstado.motivo, MOTIVO.semGatilho);
  const com = decideNext({ grafo: grafoCrm, execucao: exec(grafoCrm), evento: tempo, contato: c, politica: politicaInstagramSimulada, agora: t0 }, { gatilhoExterno: true });
  assert.deepEqual(com.efeitos.map((e) => e.tipo), ["enviar", "mover_etapa", "criar_tarefa"]);
  const [, mover, tarefa] = com.efeitos;
  assert.equal(mover.tipo === "mover_etapa" && mover.etapa, "CONTATO");
  assert.equal(tarefa.tipo === "criar_tarefa" && tarefa.titulo, "Ligar");
  assert.equal(tarefa.chave, stepKey({ clientId: "cli-1", runId: "run-1", nodeId: "t", passagem: 1 }));
  assert.equal(com.proximoEstado.status, "concluida");
});

test("4.4: gatilhoExterno não abre com comentário sem a palavra nem com mensagem", () => {
  for (const ev of [comentario("oi"), mensagem("oi", t0, "m1")]) {
    const r = decideNext({ grafo: grafoCrm, execucao: exec(grafoCrm), evento: ev, contato: contato(), politica: politicaInstagramSimulada, agora: t0 }, { gatilhoExterno: true });
    assert.equal(r.efeitos.length, 0);
  }
});

test("4.4: gatilho externo com janela fechada para antes do envio e não move etapa", () => {
  const r = decideNext({ grafo: grafoCrm, execucao: exec(grafoCrm), evento: tempo, contato: contato(), politica: politicaInstagramSimulada, agora: t0 }, { gatilhoExterno: true });
  assert.equal(r.efeitos.length, 0);
  assert.equal(r.proximoEstado.status, "parada");
});

test("preencherTexto: troca as variáveis e nunca deixa chave crua", async () => {
  const { preencherTexto, variaveisDoContato } = await import("./engine.js");
  const ana = variaveisDoContato({ display_name: "Ana Souza", username: "ana.s" });
  assert.deepEqual(ana, { first_name: "Ana", username: "ana.s" });
  assert.equal(preencherTexto("Oi {{first_name}}!", ana), "Oi Ana!");
  assert.equal(preencherTexto("Oi {{ first_name }}!", ana), "Oi Ana!");
  assert.equal(preencherTexto("Oi {{first_name}}!", {}), "Oi!");
  assert.equal(preencherTexto("Oi, {{first_name}}! Tudo bem?", { first_name: "  " }), "Oi! Tudo bem?");
  assert.equal(preencherTexto("Oi {{first_name}} tudo bem", {}), "Oi tudo bem");
  assert.equal(preencherTexto("{{first_name}}, tudo bem?", {}), "tudo bem?");
  assert.equal(preencherTexto("Oi, {{first_name}}, tudo bem?", {}), "Oi, tudo bem?");
  assert.equal(preencherTexto("Oi {{first_name}}", {}), "Oi");
  assert.equal(preencherTexto("{{username}}", ana), "@ana.s");
  assert.equal(preencherTexto("{{username}}", { username: "@ana.s" }), "@ana.s");
  assert.equal(preencherTexto("Oi {{desconhecida}}.", ana), "Oi.");
  assert.equal(preencherTexto("Oi {{First_Name}}!", ana), "Oi!", "caixa exata");
  // Uma passada só: valor com chave não é trocado de novo nem sai cru.
  const torto = variaveisDoContato({ display_name: "{{username}} x", username: "ana.s" });
  const t = preencherTexto("Oi {{first_name}}!", torto);
  assert.ok(!t.includes("@ana.s") && !t.includes("{{"), t);
  assert.equal(variaveisDoContato({ display_name: "A".repeat(60), username: null }).first_name, "A".repeat(40));
  assert.deepEqual(variaveisDoContato({ display_name: "   ", username: "" }), { first_name: null, username: null });
});

test("aviso de mensagem automática só no 1º envio da execução; chave não muda com o texto", async () => {
  const { AVISO_AUTOMATICO } = await import("./engine.js");
  const g: Grafo = {
    schemaVersion: 1,
    id: "vars",
    gatilho: { tipo: "comentario", palavras: ["QUERO"] },
    inicio: "a",
    nos: [
      { id: "a", tipo: "mensagem", sideEffect: "envio", texto: "Oi {{first_name}}!" },
      { id: "b", tipo: "mensagem", sideEffect: "envio", texto: "Até mais, {{username}}." },
      { id: "fim", tipo: "fim", sideEffect: "nenhum" },
    ],
    arestas: [{ de: "a", rotulo: "proximo", para: "b" }, { de: "b", rotulo: "proximo", para: "fim" }],
  };
  const variaveis = { first_name: "Ana", username: "ana.s" };
  const entrada = { grafo: g, execucao: exec(g), evento: comentario("QUERO"), contato: contato({ ultimaMensagemEm: t0 }), politica: politicaInstagramSimulada, agora: t0 };
  const r = decideNext({ ...entrada, variaveis });
  const [e1, e2] = envios(r.efeitos);
  assert.equal(e1?.texto, `Oi Ana!\n\n${AVISO_AUTOMATICO}`);
  assert.equal(e2?.texto, "Até mais, @ana.s.");
  assert.equal(r.proximoEstado.avisou, true);
  const sem = decideNext(entrada);
  assert.equal(envios(sem.efeitos)[0]?.texto, `Oi!\n\n${AVISO_AUTOMATICO}`);
  assert.deepEqual(envios(sem.efeitos).map((e) => e.chave), [e1?.chave, e2?.chave]);

  // Executor: para em cada envio; reprocessar o 1º passo dá o mesmo texto e a 2ª chamada vem sem aviso.
  const p1 = decideNext({ ...entrada, variaveis }, { pararNoEnvio: true });
  assert.deepEqual(decideNext({ ...entrada, variaveis }, { pararNoEnvio: true }), p1);
  const p2 = decideNext({ ...entrada, execucao: p1.proximoEstado, evento: undefined, variaveis }, { pararNoEnvio: true });
  assert.equal(envios(p2.efeitos)[0]?.texto, "Até mais, @ana.s.");

  // Execução antiga sem o campo conta como não avisada.
  const antiga = { ...exec(g) } as Execucao;
  delete (antiga as { avisou?: boolean }).avisou;
  assert.match(envios(decideNext({ ...entrada, execucao: antiga }).efeitos)[0]?.texto ?? "", /Mensagem automática\.$/);
});

test("WhatsApp (4.4): variáveis trocadas, sem o aviso de mensagem automática do Instagram", () => {
  const wa = novaExecucao({ clientId: "cli-1", runId: "run-wa", grafo: grafoCrm, conta: { id: "wa-1", provider: "whatsapp", scope: "CLIENT" } });
  const g: Grafo = { ...grafoCrm, nos: grafoCrm.nos.map((n) => (n.id === "m" ? { ...n, texto: "Oi {{first_name}}" } : n)) as Grafo["nos"] };
  const r = decideNext(
    { grafo: g, execucao: { ...wa, grafoId: g.id }, evento: tempo, contato: contato({ ultimaMensagemEm: mais(t0, -60) }), politica: politicaInstagramSimulada, agora: t0, variaveis: { first_name: "Ana" } },
    { gatilhoExterno: true },
  );
  assert.equal(envios(r.efeitos)[0]?.texto, "Oi Ana");
  assert.notEqual(r.proximoEstado.avisou, true);
});
