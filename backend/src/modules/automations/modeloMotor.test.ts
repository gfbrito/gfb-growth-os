/**
 * 4.10: passo "enviar modelo" e regra da janela no motor (puro, sem banco).
 *   cd backend && node --import tsx --test src/modules/automations/modeloMotor.test.ts
 */
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { decideNext, MOTIVO, novaExecucao, type ContatoCanal, type Efeito, type Evento } from "./engine.js";
import { validarGrafo, type Grafo, type No } from "./graph.js";
import { MOTIVO_MODELO, MOTIVO_MODELO_SEM_CHAVE, janelaOficialAberta, validarRefModelo } from "./modeloMotor.js";
import { politicaWhatsApp } from "./policy.js";
import { simular } from "./simulador.js";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);
const { applyEffect, limparPortasEfeito, registrarPortasEfeito } = await import("./efeito.js");

const CHAVE = "AUTOMATION_WHATSAPP_TEMPLATES_ENABLED";
afterEach(() => {
  delete process.env[CHAVE];
  limparPortasEfeito();
});
const ligar = () => (process.env[CHAVE] = "1");

const t0 = new Date("2026-12-17T12:00:00Z");
const horas = (h: number) => new Date(t0.getTime() - h * 3600_000);
const tempo: Evento = { id: "crm-1", tipo: "tempo", em: t0 };
const MODELO = { nome: "pedido_saiu", idioma: "pt_BR", valores: ["{{first_name}}", "123"] };

function grafo(nos: Array<Record<string, unknown>>, arestas: Grafo["arestas"]): Grafo {
  return {
    schemaVersion: 1,
    id: "g410",
    gatilho: { tipo: "comentario", palavras: ["x"] },
    inicio: nos[0]!.id as string,
    nos: [...nos, { id: "f", tipo: "fim", sideEffect: "nenhum" }] as unknown as No[],
    arestas,
  };
}
const msg = (extra: Record<string, unknown> = {}) => grafo(
  [{ id: "m", tipo: "mensagem", sideEffect: "envio", texto: "Oi {{first_name}}", ...extra }, { id: "e", tipo: "etiqueta", sideEffect: "contato", etiqueta: "depois", acao: "adicionar" }],
  [{ de: "m", rotulo: "proximo", para: "e" }, { de: "e", rotulo: "proximo", para: "f" }],
);
const noModelo = (extra: Record<string, unknown> = {}) => grafo(
  [{ id: "t", tipo: "modelo", sideEffect: "envio", modelo: MODELO, ...extra }],
  [{ de: "t", rotulo: "proximo", para: "f" }],
);
const contato = (ultima: Date | null, extra: Partial<ContatoCanal> = {}): ContatoCanal => ({ id: "ct", ultimaMensagemEm: ultima, saiu: false, etiquetas: [], campos: {}, ...extra });

function rodar(g: Grafo, c: ContatoCanal, oficial: boolean | undefined, variaveis: Record<string, string> = { first_name: "Ana" }) {
  const conta = { id: "wa-1", provider: "whatsapp", scope: "CLIENT", ...(oficial === undefined ? {} : { oficial }) };
  return decideNext(
    { grafo: g, execucao: novaExecucao({ clientId: "cli", runId: "run", grafo: g, conta }), evento: tempo, contato: c, politica: politicaWhatsApp, agora: t0, variaveis },
    { gatilhoExterno: true },
  );
}
const tipos = (e: Efeito[]) => e.map((x) => x.tipo);

test("chave desligada: oficial com janela fechada para como hoje, e modelo no grafo é recusado na publicação", () => {
  const r = rodar(msg({ modelo: MODELO, semModelo: "seguir" }), contato(horas(30)), true);
  assert.deepEqual(r.efeitos, []);
  assert.equal(r.proximoEstado.status, "parada");
  assert.equal(r.proximoEstado.motivo, "janela de 24 h");
  assert.ok(validarGrafo(msg({ modelo: MODELO })).some((e) => e.startsWith(MOTIVO_MODELO_SEM_CHAVE)));
  // Versão já publicada (execução) roda como antes, ignorando os campos.
  assert.deepEqual(validarGrafo(msg({ modelo: MODELO }), { paraExecucao: true }), []);
  assert.ok(validarGrafo(noModelo()).some((e) => e.startsWith("tipo desconhecido")));
});

test("oficial, janela aberta: texto livre, nada de modelo", () => {
  ligar();
  const r = rodar(msg({ modelo: MODELO }), contato(horas(2)), true);
  assert.deepEqual(tipos(r.efeitos), ["enviar", "etiqueta"]);
  const e = r.efeitos[0]!;
  assert.equal(e.tipo === "enviar" && e.texto, "Oi Ana");
  assert.equal(e.tipo === "enviar" && e.modelo, undefined);
});

test("oficial, janela fechada com modelo: sai o modelo com as variáveis preenchidas, nunca o texto", () => {
  ligar();
  const r = rodar(msg({ modelo: MODELO }), contato(horas(30)), true);
  assert.deepEqual(tipos(r.efeitos), ["enviar", "etiqueta"]);
  const e = r.efeitos[0]!;
  assert.ok(e.tipo === "enviar" && e.modelo);
  assert.deepEqual(e.tipo === "enviar" && e.modelo, { nome: "pedido_saiu", idioma: "pt_BR", valores: ["Ana", "123"], semModelo: "parar" });
  assert.doesNotMatch(e.tipo === "enviar" ? e.texto : "", /Oi Ana/);
});

test("oficial, sem mensagem recebida nunca: janela fechada, modelo", () => {
  ligar();
  const r = rodar(msg({ modelo: MODELO }), contato(null), true);
  assert.ok(r.efeitos[0]?.tipo === "enviar" && r.efeitos[0].modelo);
});

test("oficial: fecha 10 min antes das 24 h (mesmo ponto do portão); 23h49 ainda texto, 23h50 já modelo", () => {
  ligar();
  const antes = rodar(msg({ modelo: MODELO }), contato(new Date(t0.getTime() - (23 * 60 + 49) * 60_000)), true).efeitos[0];
  const depois = rodar(msg({ modelo: MODELO }), contato(new Date(t0.getTime() - (23 * 60 + 50) * 60_000)), true).efeitos[0];
  assert.ok(antes?.tipo === "enviar" && !antes.modelo);
  assert.ok(depois?.tipo === "enviar" && depois.modelo);
  assert.equal(janelaOficialAberta(new Date(t0.getTime() + 60_000), t0), false, "mensagem no futuro não abre");
});

test("oficial, janela fechada sem modelo: padrão para com motivo legível; semModelo seguir pula e segue", () => {
  ligar();
  const parar = rodar(msg(), contato(horas(30)), true);
  assert.deepEqual(parar.efeitos, []);
  assert.equal(parar.proximoEstado.status, "parada");
  assert.equal(parar.proximoEstado.motivo, MOTIVO_MODELO.janelaSemModelo);

  const seguir = rodar(msg({ semModelo: "seguir" }), contato(horas(30)), true);
  assert.deepEqual(tipos(seguir.efeitos), ["pular", "etiqueta"]);
  assert.equal(seguir.efeitos[0]?.tipo === "pular" && seguir.efeitos[0].motivo, MOTIVO_MODELO.janelaSemModelo);
  assert.equal(seguir.proximoEstado.status, "concluida");
});

test("oficial, janela fechada: botões e pedido de dado param com motivo legível (nada de texto livre)", () => {
  ligar();
  const g = grafo([{ id: "b", tipo: "botoes", sideEffect: "envio", texto: "Qual?", opcoes: ["a"] }], [{ de: "b", rotulo: "a", para: "f" }]);
  const r = rodar(g, contato(horas(30)), true);
  assert.deepEqual(r.efeitos, []);
  assert.equal(r.proximoEstado.motivo, MOTIVO_MODELO.janelaInterativo);
});

test("não oficial (chip): sem janela da Meta nem modelo; D31 como hoje", () => {
  ligar();
  const fechada = rodar(msg({ modelo: MODELO }), contato(horas(30)), false);
  assert.deepEqual(fechada.efeitos, []);
  assert.equal(fechada.proximoEstado.motivo, "janela de 24 h");
  // D31: 23h55 ainda envia texto no chip (sem a margem do oficial).
  const r = rodar(msg({ modelo: MODELO }), contato(new Date(t0.getTime() - (23 * 60 + 55) * 60_000)), false);
  assert.ok(r.efeitos[0]?.tipo === "enviar" && !r.efeitos[0].modelo);
  // Conta sem o campo (estado antigo) = não oficial.
  assert.equal(rodar(msg({ modelo: MODELO }), contato(horas(30)), undefined).proximoEstado.motivo, "janela de 24 h");
});

test("nó modelo: sai dentro e fora da janela; não oficial pula ou para conforme semModelo", () => {
  ligar();
  for (const ultima of [horas(1), horas(40), null]) {
    const r = rodar(noModelo(), contato(ultima), true);
    assert.deepEqual(tipos(r.efeitos), ["enviar"]);
    assert.ok(r.efeitos[0]?.tipo === "enviar" && r.efeitos[0].modelo);
  }
  const parar = rodar(noModelo(), contato(horas(1)), false);
  assert.equal(parar.proximoEstado.motivo, MOTIVO_MODELO.naoOficial);
  const seguir = rodar(noModelo({ semModelo: "seguir" }), contato(horas(1)), false);
  assert.deepEqual(tipos(seguir.efeitos), ["pular"]);
  assert.equal(seguir.proximoEstado.status, "concluida");
});

test("descadastrado: modelo não sai (mesma parada do envio)", () => {
  ligar();
  const r = rodar(noModelo(), contato(horas(40), { saiu: true }), true);
  assert.deepEqual(r.efeitos, []);
  assert.equal(r.proximoEstado.motivo, MOTIVO.saida);
});

test("variável que fica vazia (sem nome): passo não sai e segue a regra do passo", () => {
  ligar();
  const r = rodar(noModelo(), contato(horas(40)), true, {});
  assert.deepEqual(r.efeitos, []);
  assert.equal(r.proximoEstado.motivo, MOTIVO_MODELO.variavelVazia);
});

test("com pararNoEnvio o nó modelo espera o resultado da fila e depois segue", () => {
  ligar();
  const g = noModelo();
  const conta = { id: "wa-1", provider: "whatsapp", scope: "CLIENT", oficial: true };
  const entrada = { grafo: g, execucao: novaExecucao({ clientId: "cli", runId: "run", grafo: g, conta }), evento: tempo, contato: contato(horas(40)), politica: politicaWhatsApp, agora: t0, variaveis: { first_name: "Ana" } };
  const a = decideNext(entrada, { gatilhoExterno: true, pararNoEnvio: true });
  assert.equal(a.proximoEstado.status, "esperando");
  const b = decideNext({ ...entrada, execucao: a.proximoEstado, evento: undefined }, { pararNoEnvio: true });
  assert.deepEqual(b.efeitos, []);
  assert.equal(b.proximoEstado.status, "concluida");
});

test("validação da forma do modelo", () => {
  ligar();
  assert.deepEqual(validarRefModelo("t", MODELO), []);
  assert.ok(validarRefModelo("t", { nome: "Pedido Saiu", idioma: "pt_BR", valores: [] }).length);
  assert.ok(validarRefModelo("t", { nome: "ok", idioma: "português", valores: [] }).length);
  assert.ok(validarRefModelo("t", { nome: "ok", idioma: "pt_BR", valores: [""] }).length);
  assert.ok(validarRefModelo("t", { nome: "ok", idioma: "pt_BR", valores: ["{{cpf}}"] }).some((e) => e.includes("cpf")));
  assert.ok(validarRefModelo("t", null).length);
  assert.deepEqual(validarGrafo(noModelo({ semModelo: "seguir" })), []);
  assert.ok(validarGrafo(noModelo({ semModelo: "talvez" })).some((e) => e.includes("semModelo")));
  assert.ok(validarGrafo(msg({ semModelo: "talvez" })).some((e) => e.includes("semModelo")));
});

test("simulador: linhas do modelo e do passo pulado", () => {
  ligar();
  const conta = { id: "wa-1", provider: "whatsapp", scope: "CLIENT", oficial: true };
  const com = simular(
    { grafo: msg({ modelo: MODELO }), clientId: "cli", conta, contato: contato(horas(1)), politica: politicaWhatsApp, variaveis: { first_name: "Ana" } },
    [{ evento: { id: "c1", tipo: "comentario", texto: "x", em: t0 } }],
  );
  // 4.12: no WhatsApp o comentário do teste é só o gatilho e não abre a janela; vale a última mensagem recebida (1 h atrás): sai texto.
  assert.ok(com.linhas.some((l) => l.includes('Robô (Direct): "Oi Ana"')));
  // Última mensagem há 40 h: o comentário NÃO reabre a janela, então sai o modelo (antes saía texto).
  const velho = simular(
    { grafo: msg({ modelo: MODELO }), clientId: "cli", conta, contato: contato(horas(40)), politica: politicaWhatsApp, variaveis: { first_name: "Ana" } },
    [{ evento: { id: "c1", tipo: "comentario", texto: "x", em: t0 } }],
  );
  assert.ok(velho.linhas.some((l) => l.includes('Robô (modelo aprovado "pedido_saiu"')), velho.linhas.join("\n"));
  const fechado = simular(
    { grafo: msg({ modelo: MODELO }), clientId: "cli", conta, contato: contato(horas(40)), politica: { ...politicaWhatsApp, windowFor: () => ({ aberta: false, fechaEm: null, motivo: "janela de 24 h" }) }, variaveis: { first_name: "Ana" } },
    [{ evento: { id: "c1", tipo: "comentario", texto: "x", em: t0 } }],
  );
  assert.ok(fechado.linhas.some((l) => l.includes('Robô (modelo aprovado "pedido_saiu", pt_BR): variáveis "Ana" | "123".')), fechado.linhas.join("\n"));
  const pulado = simular(
    { grafo: msg({ semModelo: "seguir" }), clientId: "cli", conta, contato: contato(horas(40)), politica: { ...politicaWhatsApp, windowFor: () => ({ aberta: false, fechaEm: null, motivo: "janela de 24 h" }) } },
    [{ evento: { id: "c1", tipo: "comentario", texto: "x", em: t0 } }],
  );
  assert.ok(pulado.linhas.some((l) => l.includes(`Passo pulado: ${MOTIVO_MODELO.janelaSemModelo}. A automação segue.`)), pulado.linhas.join("\n"));
});

// ---- applyEffect ----
type Chamada = { sql: string; valores: unknown[] };
function txFalso() {
  const chamadas: Chamada[] = [];
  const grava = async (s: TemplateStringsArray, ...valores: unknown[]) => {
    chamadas.push({ sql: s.join("?"), valores });
    return 1;
  };
  return { chamadas, tx: { $executeRaw: grava, $queryRaw: grava } as never };
}
const runWa = (mode: string) => ({ id: "r1", clientId: "c1", organizationId: "o1", channelAccountId: "ca", channelContactId: "ct", mode, canal: "whatsapp" }) as never;
const ctx = { agora: t0, commentId: null, expiresAt: new Date(t0.getTime() + 3600_000), atrasoMs: () => 0 };
const efModelo = (semModelo: "seguir" | "parar"): Efeito => ({ chave: "k1", nodeId: "t", passagem: 1, tipo: "enviar", texto: 'Modelo "pedido_saiu" (pt_BR)', modelo: { nome: "pedido_saiu", idioma: "pt_BR", valores: ["Ana"], semModelo } });

test("applyEffect: chave desligada recusa modelo e passo pulado", async () => {
  const { chamadas, tx } = txFalso();
  await assert.rejects(applyEffect(tx, runWa("real"), efModelo("parar"), ctx), /efeito desconhecido/);
  await assert.rejects(applyEffect(tx, runWa("real"), { chave: "k", nodeId: "m", passagem: 1, tipo: "pular", motivo: "x" }, ctx), /efeito desconhecido/);
  assert.equal(chamadas.length, 0);
});

test("applyEffect: modelo em real vai pela porta com a chave do passo; nunca pela fila de texto", async () => {
  ligar();
  const pedidos: Array<Record<string, unknown>> = [];
  registrarPortasEfeito({
    async enfileirarModeloWhatsApp(_tx, p) { pedidos.push(p); return { ok: true }; },
    async enfileirarWhatsApp() { throw new Error("texto não deveria sair"); },
  });
  const { chamadas, tx } = txFalso();
  assert.equal(await applyEffect(tx, runWa("real"), efModelo("parar"), ctx), 1);
  assert.equal(chamadas.length, 1);
  assert.ok(chamadas[0]!.valores.includes("aguardando"));
  assert.equal(pedidos.length, 1);
  assert.equal(pedidos[0]!.sourceId, "k1");
  assert.deepEqual(pedidos[0]!.valores, ["Ana"]);
  assert.equal((pedidos[0]!.expiresAt as Date).getTime(), t0.getTime() + 6 * 3600_000);
});

test("applyEffect: fila recusa o modelo; parar = passo falhou com motivo, seguir = passo pulado", async () => {
  ligar();
  registrarPortasEfeito({ async enfileirarModeloWhatsApp() { return { ok: false, motivo: "modelo não aprovado na Meta (PAUSED)" }; } });
  for (const [modo, estado, outcome] of [["parar", "falhou", "modelo não saiu: modelo não aprovado na Meta (PAUSED)"], ["seguir", "feito", "pulado: modelo não saiu: modelo não aprovado na Meta (PAUSED)"]] as const) {
    const { chamadas, tx } = txFalso();
    await applyEffect(tx, runWa("real"), efModelo(modo), ctx);
    assert.equal(chamadas.length, 2, modo);
    assert.match(chamadas[1]!.sql, /UPDATE automation_run_steps SET state/);
    assert.equal(chamadas[1]!.valores[0], estado);
    assert.equal(chamadas[1]!.valores[1], outcome);
  }
});

test("applyEffect: fora de real o modelo e o pulado só gravam o passo simulado", async () => {
  ligar();
  for (const mode of ["sem_envio", "simulacao"]) {
    for (const e of [efModelo("parar"), { chave: "k2", nodeId: "m", passagem: 1, tipo: "pular", motivo: "x" } as Efeito]) {
      const { chamadas, tx } = txFalso();
      assert.equal(await applyEffect(tx, runWa(mode), e, ctx), 1);
      assert.equal(chamadas.length, 1);
      assert.ok(chamadas[0]!.valores.includes(true), "simulated");
    }
  }
  const { chamadas, tx } = txFalso();
  await applyEffect(tx, runWa("real"), { chave: "k3", nodeId: "m", passagem: 1, tipo: "pular", motivo: "x" }, ctx);
  assert.ok(chamadas[0]!.valores.includes("pulado: x"));
  assert.ok(chamadas[0]!.valores.includes(false), "real: simulated = false");
});
