import test from "node:test";
import assert from "node:assert/strict";
import { estadoDado, paraPulada, type PoliticaFrescor } from "./estadoDado.js";

// Defaults só de teste: os valores reais vêm da D-14.
const H = 3_600_000;
const POL: PoliticaFrescor = {
  insights: { maxIdadeMs: 24 * H },
  leads: { maxIdadeMs: 6 * H },
  organico: { maxIdadeMs: 72 * H },
};
const agora = new Date("2026-12-21T12:00:00Z");
const atras = (ms: number) => new Date(agora.getTime() - ms);

test("sync velho com métricas boas dá DESATUALIZADO, nunca OK", () => {
  const r = estadoDado({ classe: "insights", agora, politica: POL, ultimoSync: atras(48 * H), valor: 1500 });
  assert.equal(r.estado, "DESATUALIZADO");
});

test("nunca sincronizou não é OK", () => {
  const r = estadoDado({ classe: "insights", agora, politica: POL, ultimoSync: null, valor: 100 });
  assert.equal(r.estado, "SEM_DADOS");
  assert.notEqual(estadoDado({ classe: "insights", agora, politica: POL }).estado, "OK");
});

test("saldo indisponível dá NAO_AVALIADO:indisponivel_api", () => {
  const r = estadoDado({ classe: "insights", agora, politica: POL, ultimoSync: atras(H), indisponivelApi: true });
  assert.deepEqual(r, { estado: "NAO_AVALIADO", motivo: "indisponivel_api" });
});

test("zero real (sincronizou e veio 0) difere de SEM_DADOS", () => {
  const zero = estadoDado({ classe: "leads", agora, politica: POL, ultimoSync: atras(H), valor: 0 });
  const sem = estadoDado({ classe: "leads", agora, politica: POL, ultimoSync: atras(H), valor: null });
  assert.equal(zero.estado, "ZERO");
  assert.equal(sem.estado, "SEM_DADOS");
});

test("pausado ou folga", () => {
  assert.deepEqual(estadoDado({ classe: "insights", agora, politica: POL, pausado: true }), { estado: "PAUSADO", motivo: "pausado" });
  assert.deepEqual(estadoDado({ classe: "insights", agora, politica: POL, folga: true, pausado: true }), { estado: "PAUSADO", motivo: "folga" });
  // pausado não depende de política
  assert.equal(estadoDado({ classe: "insights", agora, pausado: true }).estado, "PAUSADO");
});

test("erro de coleta, mesmo com sync recente e valor", () => {
  const r = estadoDado({ classe: "insights", agora, politica: POL, ultimoSync: atras(H), valor: 10, erroColeta: true });
  assert.equal(r.estado, "ERRO_COLETA");
});

test("fronteira exata do limiar: igual é fresco, +1 ms é DESATUALIZADO", () => {
  const base = { classe: "leads" as const, agora, politica: POL, valor: 5 };
  assert.equal(estadoDado({ ...base, ultimoSync: atras(6 * H) }).estado, "OK");
  assert.equal(estadoDado({ ...base, ultimoSync: atras(6 * H + 1) }).estado, "DESATUALIZADO");
  assert.equal(estadoDado({ ...base, ultimoSync: atras(6 * H - 1) }).estado, "OK");
});

test("frescor é por classe", () => {
  const sync = atras(10 * H);
  assert.equal(estadoDado({ classe: "insights", agora, politica: POL, ultimoSync: sync, valor: 1 }).estado, "OK");
  assert.equal(estadoDado({ classe: "leads", agora, politica: POL, ultimoSync: sync, valor: 1 }).estado, "DESATUALIZADO");
  assert.equal(estadoDado({ classe: "organico", agora, politica: POL, ultimoSync: sync, valor: 1 }).estado, "OK");
});

test("sem política (ausente, nula ou da classe) é NAO_AVALIADO:SEM_POLITICA, nunca OK", () => {
  const e = { classe: "insights" as const, agora, ultimoSync: atras(1), valor: 9 };
  const esperado = { estado: "NAO_AVALIADO", motivo: "SEM_POLITICA" };
  assert.deepEqual(estadoDado(e), esperado);
  assert.deepEqual(estadoDado({ ...e, politica: null }), esperado);
  assert.deepEqual(estadoDado({ ...e, politica: {} }), esperado);
  assert.deepEqual(estadoDado({ ...e, politica: { leads: { maxIdadeMs: H } } }), esperado);
});

test("OK com dado fresco e valor positivo; strings ISO aceitas; datas ruins não viram OK", () => {
  assert.equal(estadoDado({ classe: "insights", agora, politica: POL, ultimoSync: atras(H).toISOString(), valor: 3 }).estado, "OK");
  assert.deepEqual(estadoDado({ classe: "insights", agora, politica: POL, ultimoSync: "lixo", valor: 3 }), { estado: "NAO_AVALIADO", motivo: "sync_invalido" });
  assert.deepEqual(estadoDado({ classe: "insights", agora, politica: POL, ultimoSync: new Date(agora.getTime() + 1), valor: 3 }), { estado: "NAO_AVALIADO", motivo: "sync_no_futuro" });
  assert.deepEqual(estadoDado({ classe: "insights", agora, politica: POL, ultimoSync: atras(H), valor: NaN }), { estado: "NAO_AVALIADO", motivo: "valor_invalido" });
});

test("paraPulada: mesmo formato de regras_puladas; OK e ZERO não pulam", () => {
  const s = estadoDado({ classe: "insights", agora, politica: POL, ultimoSync: atras(1), indisponivelApi: true });
  const p = paraPulada("saldo_baixo", s);
  assert.deepEqual(Object.keys(p!).sort(), ["motivo", "tipo"]);
  assert.equal(p!.tipo, "saldo_baixo");
  assert.equal(paraPulada("x", { estado: "OK" }), null);
  assert.equal(paraPulada("x", { estado: "ZERO" }), null);
  for (const st of [{ estado: "SEM_DADOS" }, { estado: "ERRO_COLETA" }, { estado: "PAUSADO", motivo: "folga" }, { estado: "DESATUALIZADO", idadeMs: 2, maxIdadeMs: 1 }] as const) {
    assert.ok(paraPulada("x", st)!.motivo.length > 0);
  }
});

test("relógio inválido nunca dá OK", () => {
  for (const a of [new Date(NaN), new Date("lixo")]) {
    const r = estadoDado({ classe: "insights", agora: a, politica: POL, ultimoSync: atras(H), valor: 100 });
    assert.deepEqual(r, { estado: "NAO_AVALIADO", motivo: "relogio_invalido" });
  }
});

test("limiar não finito ou negativo dá política inválida, nunca OK", () => {
  for (const v of [NaN, Infinity, -Infinity, -1]) {
    const r = estadoDado({ classe: "insights", agora, politica: { insights: { maxIdadeMs: v } }, ultimoSync: atras(H), valor: 100 });
    assert.deepEqual(r, { estado: "NAO_AVALIADO", motivo: "politica_invalida" });
  }
  // classe sem política continua SEM_POLITICA
  assert.deepEqual(estadoDado({ classe: "insights", agora, politica: {}, ultimoSync: atras(H), valor: 1 }), { estado: "NAO_AVALIADO", motivo: "SEM_POLITICA" });
});

test("saldo indisponível vence a falta de política", () => {
  for (const politica of [undefined, null, {}] as const) {
    const r = estadoDado({ classe: "insights", agora, politica, indisponivelApi: true });
    assert.deepEqual(r, { estado: "NAO_AVALIADO", motivo: "indisponivel_api" });
  }
});

test("valor infinito nunca dá OK", () => {
  assert.deepEqual(estadoDado({ classe: "insights", agora, politica: POL, ultimoSync: atras(H), valor: Infinity }), { estado: "NAO_AVALIADO", motivo: "valor_invalido" });
});
