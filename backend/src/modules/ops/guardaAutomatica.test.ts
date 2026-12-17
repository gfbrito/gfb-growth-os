/**
 * Guarda automática (2.5), sem banco: um falso do Prisma registra o SQL.
 *   cd backend && node --import tsx --test src/modules/ops/guardaAutomatica.test.ts
 * Não importa services/db.js nem config/env.ts (npm test roda sem variáveis).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GUARDA_LOG_IDS, GUARDA_LOTE, GUARDA_MAX_LOTES, GUARDA_MAX_ORFAOS, GuardaAbortada, modoGuarda, runGuardaOnce, type GuardaDb } from "./guardaAutomatica.js";

type Passo = { sql: string; values: unknown[] };

/** Cada lote: trava, cliente alvo, conversas e os três DELETE. */
function falso(opts: { travas?: boolean[]; alvos?: Array<string | null>; deletes?: Array<[number, number, number]>; totais?: Record<string, number>; lista?: string[]; orfaos?: number; clientes?: number } = {}) {
  const passos: Passo[] = [];
  const travas = [...(opts.travas ?? [])];
  const alvos = [...(opts.alvos ?? [])];
  const deletes = [...(opts.deletes ?? [])];
  let atual: [number, number, number] = [0, 0, 0];
  let k = 0;
  const tx = {
    async $queryRaw(q: TemplateStringsArray, ...values: unknown[]) {
      const sql = q.join("?");
      passos.push({ sql, values });
      if (sql.includes("pg_try_advisory_xact_lock")) return [{ ok: travas.length ? travas.shift() : true }];
      if (sql.includes("COUNT(DISTINCT c.client_id)")) return [{ n: opts.orfaos ?? 1 }];
      if (sql.includes("AS n FROM clients")) return [{ n: opts.clientes ?? 10 }];
      if (sql.includes("WITH alvo")) return [opts.totais ?? {}];
      if (sql.includes("SELECT DISTINCT c.client_id")) return (opts.lista ?? []).map((client_id) => ({ client_id }));
      if (sql.includes("ORDER BY c.client_id LIMIT 1")) {
        const a = alvos.length ? alvos.shift() : null;
        return a ? [{ client_id: a }] : [];
      }
      if (sql.includes("SELECT c.id FROM chat_conversations")) {
        atual = deletes.shift() ?? [0, 0, 0];
        k = 0;
        return [{ id: "conv-1" }, { id: "conv-2" }];
      }
      throw new Error(`SQL inesperado: ${sql}`);
    },
    async $executeRaw(q: TemplateStringsArray, ...values: unknown[]) {
      passos.push({ sql: q.join("?"), values });
      return atual[k++] ?? 0;
    },
  };
  const db: GuardaDb = { ...tx, async $transaction(fn) { return fn(tx); } };
  return { db, passos };
}

const deletes = (p: Passo[]) => p.filter((x) => /^\s*DELETE/.test(x.sql));

test("modoGuarda: só '1' apaga, 'simular' conta, o resto desliga", () => {
  assert.equal(modoGuarda("1"), "apagar");
  assert.equal(modoGuarda("simular"), "simular");
  for (const v of [undefined, "", "0", "true", "SIMULAR", "apagar"]) assert.equal(modoGuarda(v), "desligada");
});

test("desligada: nenhuma consulta ao banco", async () => {
  const { db, passos } = falso();
  const s = await runGuardaOnce({ modo: "desligada", db });
  assert.equal(passos.length, 0);
  assert.deepEqual({ lotes: s.lotes, conversas: s.conversas, mensagens: s.mensagens }, { lotes: 0, conversas: 0, mensagens: 0 });
});

test("simular: totais sem LIMIT, LIMIT só na lista de ids, e nada apagado", async () => {
  const { db, passos } = falso({ orfaos: 2, totais: { conversas: 3, mensagens: 10, notas: 0 }, lista: ["sumiu-a", "sumiu-b"] });
  const s = await runGuardaOnce({ modo: "simular", db });
  assert.equal(deletes(passos).length, 0);
  assert.deepEqual(s.clientes, ["sumiu-a", "sumiu-b"]);
  assert.equal(s.listaCortada, false);
  assert.deepEqual([s.clientesOrfaos, s.conversas, s.mensagens], [2, 3, 10]);
  const tot = passos.find((x) => x.sql.includes("WITH alvo"))!;
  assert.doesNotMatch(tot.sql, /LIMIT/);
  assert.match(tot.sql, /last_message_at < \?/);
  const lista = passos.find((x) => x.sql.includes("SELECT DISTINCT c.client_id"))!;
  assert.match(lista.sql, /LIMIT \?/);
});

test("simular: lista maior que o limite é cortada e marcada", async () => {
  const muitos = Array.from({ length: GUARDA_LOG_IDS + 1 }, (_, i) => `c${i}`);
  const { db } = falso({ orfaos: 999, totais: { conversas: 999 }, lista: muitos });
  const s = await runGuardaOnce({ modo: "simular", db });
  assert.equal(s.clientes.length, GUARDA_LOG_IDS);
  assert.equal(s.listaCortada, true);
  assert.equal(s.conversas, 999);
});

test("freio: clients vazia aborta antes de qualquer DELETE", async () => {
  const { db, passos } = falso({ clientes: 0, alvos: ["sumiu-a"], deletes: [[0, 5, 1]] });
  await assert.rejects(runGuardaOnce({ modo: "apagar", db }), (e: Error) => e instanceof GuardaAbortada && /clients vazia/.test(e.message));
  assert.equal(deletes(passos).length, 0);
});

test("freio: mais de 5 clientes sumidos aborta; 5 passa", async () => {
  const a = falso({ orfaos: GUARDA_MAX_ORFAOS + 1, alvos: ["sumiu-a"], deletes: [[0, 5, 1]] });
  await assert.rejects(runGuardaOnce({ modo: "apagar", db: a.db }), GuardaAbortada);
  assert.equal(deletes(a.passos).length, 0);
  const b = falso({ orfaos: GUARDA_MAX_ORFAOS, alvos: ["sumiu-a", null], deletes: [[0, 5, 1]] });
  const s = await runGuardaOnce({ modo: "apagar", db: b.db });
  assert.equal(s.conversas, 1);
});

test("apagar: notas, mensagens e conversa nessa ordem, com client_id e LIMIT", async () => {
  const { db, passos } = falso({ alvos: ["sumiu-a"], deletes: [[0, 5, 2]] });
  const s = await runGuardaOnce({ modo: "apagar", db, agora: new Date("2026-12-16T12:00:00.000Z") });
  const d = deletes(passos);
  assert.equal(d.length, 3);
  assert.match(d[0].sql, /DELETE FROM chat_conversation_notes/);
  assert.match(d[1].sql, /DELETE FROM chat_messages/);
  assert.match(d[2].sql, /DELETE FROM chat_conversations/);
  for (const x of d) assert.ok(x.values.includes("sumiu-a"), `DELETE sem o cliente: ${x.sql}`);
  assert.match(d[1].sql, /LIMIT \?/);
  assert.ok(d[1].values.includes(GUARDA_LOTE));
  for (const x of d) assert.match(x.sql, /NOT EXISTS \(SELECT 1 FROM clients k WHERE k\.id = \?\)/, `DELETE sem reconferir o cliente: ${x.sql}`);
  assert.match(d[1].sql, /m\.created_at < \?/);
  assert.match(d[2].sql, /NOT EXISTS \(SELECT 1 FROM chat_messages m WHERE m\.conversation_id = c\.id\)/);
  const conv = passos.find((x) => x.sql.includes("SELECT c.id FROM chat_conversations"))!;
  assert.match(conv.sql, /LIMIT \?/);
  assert.match(conv.sql, /c\.last_message_at < \?/);
  assert.match(conv.sql, /m2\.created_at >= \?/);
  const corte = conv.values.find((v) => v instanceof Date) as Date;
  assert.equal(corte.toISOString(), "2026-11-16T12:00:00.000Z");
  assert.deepEqual({ lotes: s.lotes, conversas: s.conversas, mensagens: s.mensagens, notas: s.notas, clientes: s.clientes }, { lotes: 1, conversas: 2, mensagens: 5, notas: 0, clientes: ["sumiu-a"] });
  assert.equal(s.travado, false);
});

test("a trava vem antes de tudo e, ocupada, para o ciclo sem apagar", async () => {
  const { db, passos } = falso({ travas: [false], alvos: ["sumiu-a"] });
  const s = await runGuardaOnce({ modo: "apagar", db });
  const iTrava = passos.findIndex((x) => x.sql.includes("pg_try_advisory_xact_lock"));
  assert.ok(iTrava >= 0);
  assert.ok(!passos.slice(0, iTrava).some((x) => x.sql.includes("chat_conversations c\n         WHERE NOT EXISTS") && x.sql.includes("LIMIT 1")));
  assert.equal(deletes(passos).length, 0);
  assert.equal(s.travado, true);
  assert.equal(s.lotes, 0);
});

test("teto de lotes: para no máximo e marca noTeto", async () => {
  const n = 3;
  const { db } = falso({ alvos: Array(10).fill("sumiu-a"), deletes: Array(10).fill([0, GUARDA_LOTE, 0]) });
  const s = await runGuardaOnce({ modo: "apagar", db, maxLotes: n });
  assert.equal(s.lotes, n);
  assert.equal(s.noTeto, true);
  assert.ok(GUARDA_MAX_LOTES <= 50 && GUARDA_LOTE <= 1000, "lote pequeno");
});

test("lote que não tira nada pula o cliente no ciclo", async () => {
  const { db, passos } = falso({ alvos: ["preso", "sumiu-b", null], deletes: [[0, 0, 0], [0, 1, 1]] });
  const s = await runGuardaOnce({ modo: "apagar", db });
  const alvos = passos.filter((x) => x.sql.includes("ORDER BY c.client_id LIMIT 1"));
  assert.deepEqual(alvos[1].values[0], ["preso"]);
  assert.deepEqual(s.clientes, ["preso", "sumiu-b"]);
  assert.equal(s.conversas, 1);
});

test("sem cliente sumido: um lote de consulta e nenhum DELETE", async () => {
  const { db, passos } = falso({ alvos: [null] });
  const s = await runGuardaOnce({ modo: "apagar", db });
  assert.equal(deletes(passos).length, 0);
  assert.equal(s.lotes, 0);
});

test("o módulo não importa banco, env nem logger", () => {
  const aqui = path.dirname(fileURLToPath(import.meta.url));
  const src = fs.readFileSync(path.join(aqui, "guardaAutomatica.ts"), "utf8");
  // 2.5-m: único import permitido é a função única da mídia recebida (sem banco, env nem logger).
  const imports = src.match(/^import .*$/gm) ?? [];
  assert.deepEqual(imports, ['import { apagarMidiaRecebidaVencida } from "../media/inboundMedia.expira.js";']);
  const exp = fs.readFileSync(path.join(aqui, "../media/inboundMedia.expira.ts"), "utf8");
  assert.ok(!/services\/(db|prisma)|config\/env|utils\/logger/.test(exp));
});

test("o ciclo diário chama a guarda e a chave está registrada", () => {
  const aqui = path.dirname(fileURLToPath(import.meta.url));
  const dr = fs.readFileSync(path.join(aqui, "dataRetention.ts"), "utf8");
  assert.match(dr, /await guardaTick\(\)/);
  assert.match(dr, /process\.env\.GUARDA_AUTOMATICA_ENABLED/);
  const flags = fs.readFileSync(path.join(aqui, "../../config/flags.ts"), "utf8");
  assert.match(flags, /GUARDA_AUTOMATICA_ENABLED: /);
});
