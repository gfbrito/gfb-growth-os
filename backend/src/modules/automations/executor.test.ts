/**
 * Executor sem banco: chave automations.run, espera crescente, parada no primeiro envio.
 *   cd backend && node --import tsx --test src/modules/automations/executor.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Grafo } from "./graph.js";
import { politicaInstagramSimulada } from "./policy.js";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const { automationsRunOn } = await import("../channels/sendAllowed.js");
const { desfecho, esperaDepoisDaFalha, MAX_PASSOS_SEGUIDOS, MAX_TENTATIVAS, rodarPasso, tentativasEsgotadas } = await import("./executor.js");
const { decideNext, MOTIVO, novaExecucao } = await import("./engine.js");

const SYS = "_system";
function fakeDb(rows: Array<{ organizationId: string; key: string; value: unknown }>) {
  return {
    appSetting: {
      findMany: async (a: { where: { organizationId: string; key: { in: string[] } } }) =>
        rows.filter((r) => r.organizationId === a.where.organizationId && a.where.key.in.includes(r.key)),
      upsert: async () => ({}),
    },
  };
}
const chave = (value: unknown, org = SYS) => [{ organizationId: org, key: "automations.run", value }];

test("automations.run: só desligado === false libera", async () => {
  assert.equal(await automationsRunOn(fakeDb([])), false, "ausente");
  assert.equal(await automationsRunOn(fakeDb(chave({ desligado: true, motivo: "x" }))), false, "desligada");
  for (const torto of [null, "ligado", 0, [], {}, { desligado: "false" }, { desligado: 0 }]) {
    assert.equal(await automationsRunOn(fakeDb(chave(torto))), false, JSON.stringify(torto));
  }
  assert.equal(await automationsRunOn(fakeDb(chave({ desligado: false }, "org-cliente"))), false, "org do cliente não vale");
  assert.equal(await automationsRunOn(fakeDb(chave({ desligado: false, motivo: "liga" }))), true, "ligada");
});

test("espera crescente depois de cada falha", () => {
  assert.deepEqual([1, 2, 3, 4, 5].map((n) => esperaDepoisDaFalha(n, 1000)), [1000, 2000, 4000, 8000, 16000]);
});

const no = <T extends object>(n: T) => n;
const grafo2Envios: Grafo = {
  schemaVersion: 1,
  id: "g-mem",
  gatilho: { tipo: "comentario", palavras: ["quero"] },
  inicio: "m1",
  nos: [
    no({ id: "m1", tipo: "mensagem", sideEffect: "envio", texto: "Oi" }),
    no({ id: "e1", tipo: "etiqueta", sideEffect: "contato", etiqueta: "lead", acao: "adicionar" }),
    no({ id: "m2", tipo: "mensagem", sideEffect: "envio", texto: "Tchau" }),
    no({ id: "f", tipo: "fim", sideEffect: "nenhum" }),
  ] as Grafo["nos"],
  arestas: [
    { de: "m1", rotulo: "proximo", para: "e1" },
    { de: "e1", rotulo: "proximo", para: "m2" },
    { de: "m2", rotulo: "proximo", para: "f" },
  ],
};
const t0 = new Date("2026-12-13T10:00:00Z");
const conta = { id: "ca1", provider: "instagram", scope: "CLIENT" };
const contato = { id: "c1", ultimaMensagemEm: t0, saiu: false, etiquetas: [], campos: {} };
const ev = { id: "ev1", tipo: "comentario" as const, texto: "quero", em: t0 };
const opcoes = { pararNoEnvio: true, maxNos: MAX_PASSOS_SEGUIDOS };

test("com 2 envios no grafo, para no primeiro e retoma depois do envio feito", () => {
  const exec = novaExecucao({ clientId: "cli", runId: "r1", grafo: grafo2Envios, conta });
  const base = { grafo: grafo2Envios, contato, politica: politicaInstagramSimulada, agora: t0 };

  const d1 = decideNext({ ...base, execucao: exec, evento: ev }, opcoes);
  assert.deepEqual(d1.efeitos.map((e) => `${e.tipo}:${e.nodeId}`), ["enviar:m1"]);
  assert.deepEqual(desfecho(d1, grafo2Envios, t0, 1), { status: "aguardando", proxima: null, motivo: null });
  // Envio feito: a execução segue já.
  assert.deepEqual(desfecho(d1, grafo2Envios, t0, 0), { status: "esperando", proxima: t0, motivo: null });

  const d2 = decideNext({ ...base, execucao: d1.proximoEstado }, opcoes);
  assert.deepEqual(d2.efeitos.map((e) => `${e.tipo}:${e.nodeId}`), ["etiqueta:e1", "enviar:m2"]);
  assert.notEqual(d1.efeitos[0].chave, d2.efeitos[1].chave);

  const d3 = decideNext({ ...base, execucao: d2.proximoEstado }, opcoes);
  assert.deepEqual(d3.efeitos, []);
  assert.equal(desfecho(d3, grafo2Envios, t0, 0).status, "concluida");

  // Sem a opção (simulador), os 2 envios saem na mesma chamada.
  const sim = decideNext({ ...base, execucao: exec, evento: ev });
  assert.deepEqual(sim.efeitos.map((e) => e.tipo), ["enviar", "etiqueta", "enviar"]);
  assert.equal(sim.proximoEstado.status, "concluida");
});

test("passos seguidos sem envio têm teto: espera e segue já, sem prender", () => {
  const nos = Array.from({ length: 25 }, (_, i) => ({ id: `c${i}`, tipo: "campo", sideEffect: "contato", campo: `k${i}`, valor: "v" }));
  const g: Grafo = {
    ...grafo2Envios,
    id: "g-longo",
    inicio: "c0",
    nos: [...nos, { id: "f", tipo: "fim", sideEffect: "nenhum" }] as Grafo["nos"],
    arestas: nos.map((n, i) => ({ de: n.id, rotulo: "proximo", para: i < 24 ? `c${i + 1}` : "f" })),
  };
  const exec = novaExecucao({ clientId: "cli", runId: "r2", grafo: g, conta });
  const d = decideNext({ grafo: g, execucao: exec, evento: ev, contato, politica: politicaInstagramSimulada, agora: t0 }, opcoes);
  assert.equal(d.efeitos.length, MAX_PASSOS_SEGUIDOS);
  assert.equal(d.proximoEstado.status, "esperando");
  assert.equal(d.proximoEstado.motivo, MOTIVO.tetoPassos);
  assert.deepEqual(desfecho(d, g, t0, 0), { status: "esperando", proxima: t0, motivo: MOTIVO.tetoPassos });
  // O simulador (teto 50) vai até o fim.
  const sim = decideNext({ grafo: g, execucao: exec, evento: ev, contato, politica: politicaInstagramSimulada, agora: t0 });
  assert.equal(sim.proximoEstado.status, "concluida");
});

test("um só limite de tentativas: 5 feitas esgotam", () => {
  assert.equal(MAX_TENTATIVAS, 5);
  assert.deepEqual([4, 5, 6].map(tentativasEsgotadas), [false, true, true]);
});

test("execução que fecha sem gatilho ou parada nunca fica sem motivo", () => {
  const exec = novaExecucao({ clientId: "cli", runId: "r3", grafo: grafo2Envios, conta });
  const d = decideNext({ grafo: grafo2Envios, execucao: exec, evento: { ...ev, texto: "oi" }, contato, politica: politicaInstagramSimulada, agora: t0 }, opcoes);
  assert.equal(d.proximoEstado.status, "nova");
  assert.deepEqual(desfecho(d, grafo2Envios, t0, 0), { status: "parada", proxima: null, motivo: MOTIVO.semGatilho });
  const semMotivo = { ...d, proximoEstado: { ...d.proximoEstado, motivo: null } };
  assert.equal(desfecho(semMotivo, grafo2Envios, t0, 0).motivo, MOTIVO.semGatilho);
  const parada = { ...d, proximoEstado: { ...d.proximoEstado, status: "parada" as const, motivo: null } };
  assert.ok(desfecho(parada, grafo2Envios, t0, 0).motivo);
});

test("rodarPasso: conta com escopo MASTER para a execução como canal sem motor sem gravar passo", async () => {
  const updates: Array<{ sql: string; values: unknown[] }> = [];
  let consultas = 0;
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray) => {
      const sql = strings.join("?");
      consultas++;
      if (sql.includes("FROM automation_runs")) {
        return [{
          id: "arun-master",
          client_id: "cli",
          organization_id: "org",
          flow_id: "fl1",
          flow_version_id: "fv1",
          channel_account_id: "ca-master",
          channel_contact_id: "ct1",
          status: "nova",
          state: { evento: { id: "ev1", tipo: "comentario", texto: "quero", em: t0.toISOString() } },
          attempts: 1,
          lock_owner: "dono-1",
        }];
      }
      if (sql.includes("FROM automation_flow_versions")) {
        // Canal instagram para garantir que só o ramo c.scope === "MASTER" dispara a parada.
        return [{
          graph: grafo2Envios,
          channel: "instagram",
          external_id: "ig-1",
          last_inbound_at: t0,
          human_takeover_until: null,
          scope: "MASTER",
        }];
      }
      if (sql.includes("FROM automation_triggers")) {
        return [{ s: 3600 }];
      }
      throw new Error(`consulta inesperada após bloqueio de MASTER: ${sql}`);
    },
    $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      updates.push({ sql: strings.join("?"), values });
      return 1;
    },
  };
  const db = {
    $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
  } as unknown as import("./executor.js").Db;

  const res = await rodarPasso(db, "arun-master", t0, "dono-1");
  assert.deepEqual(res, { tipo: "parada", passos: 0 });
  assert.equal(consultas, 3);
  assert.equal(updates.length, 1);
  assert.match(updates[0].sql, /UPDATE automation_runs SET status =/);
  assert.equal(updates[0].values[0], "parada");
  assert.equal(updates[0].values[1], null);
  assert.equal(updates[0].values[2], "canal sem motor");
  assert.equal(updates[0].values[3], t0);
  assert.equal(updates[0].values[6], "arun-master");
});
