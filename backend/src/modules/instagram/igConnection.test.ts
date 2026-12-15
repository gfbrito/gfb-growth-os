/** IG.6b-a, parte pura: chave desligada não toca no banco; aviso 1x/24 h e só aos OWNER. */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(32);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { createDeduper } = await import("../ops/alertOps.js");
const { pauseIgAutomationsForDisconnect, notifyOwnersDisconnect, IG_DISCONNECT_DEDUP_MS } = await import("./igConnection.js");

const CHAVE = "IG_CONNECTION_PAUSE_ENABLED";
function comChave<T>(v: string | undefined, fn: () => Promise<T>): Promise<T> {
  const antes = process.env[CHAVE];
  if (v === undefined) delete process.env[CHAVE];
  else process.env[CHAVE] = v;
  return fn().finally(() => {
    if (antes === undefined) delete process.env[CHAVE];
    else process.env[CHAVE] = antes;
  });
}

function dbFalso() {
  const chamadas: string[] = [];
  const db: any = {
    $transaction: async (fn: any) => {
      chamadas.push("tx");
      return fn({ $queryRaw: async () => [{ id: "f1", organization_id: "o1" }], $executeRaw: async () => 1 });
    },
  };
  return { db, chamadas };
}

test("chave ausente ou diferente de 1: devolve 0 sem chamar o banco", async () => {
  for (const v of [undefined, "0", "true", ""]) {
    const { db, chamadas } = dbFalso();
    const n = await comChave(v, () => pauseIgAutomationsForDisconnect(db, { clientId: "c", motivo: "x", agora: new Date() }));
    assert.equal(n, 0);
    assert.deepEqual(chamadas, []);
  }
});

test("chave 1: entra na transação e devolve quantos pausou", async () => {
  const { db, chamadas } = dbFalso();
  const n = await comChave("1", () => pauseIgAutomationsForDisconnect(db, { clientId: "c", motivo: "x", agora: new Date() }));
  assert.equal(n, 1);
  assert.deepEqual(chamadas, ["tx"]);
});

test("aviso: 1 push em 24 h, 2 depois de 24 h, só para OWNER", async () => {
  const enviados: Array<{ ids: string[]; title: string; body: string }> = [];
  let agora = Date.UTC(2026, 11, 15, 12);
  const deps = {
    deduper: createDeduper(IG_DISCONNECT_DEDUP_MS),
    agora: () => agora,
    alvo: async () => ({ ownerIds: ["dono1", "dono2"], nome: "Loja Azul" }),
    enviar: async (ids: string[], p: any) => void enviados.push({ ids, title: p.title, body: p.body }),
  };
  await comChave("1", async () => {
    await notifyOwnersDisconnect("c1", 2, deps);
    agora += 23 * 3600_000;
    await notifyOwnersDisconnect("c1", 2, deps);
    assert.equal(enviados.length, 1);
    agora += 2 * 3600_000;
    await notifyOwnersDisconnect("c1", 2, deps);
  });
  assert.equal(enviados.length, 2);
  assert.deepEqual(enviados[0].ids, ["dono1", "dono2"]);
  assert.equal(enviados[0].title, "Instagram desconectado");
  assert.equal(enviados[0].body, "As automações do Instagram de Loja Azul pararam. Reconecte o acesso no cadastro do cliente.");
});

test("aviso: sem OWNER, chave desligada ou erro no envio não mandam nem lançam", async () => {
  let envios = 0;
  const base = { deduper: createDeduper(1000), agora: () => 1, enviar: async () => void envios++ };
  await comChave("1", async () => {
    await notifyOwnersDisconnect("c", 1, { ...base, alvo: async () => ({ ownerIds: [], nome: "x" }) });
    await notifyOwnersDisconnect("c2", 1, { ...base, alvo: async () => { throw new Error("boom"); } });
  });
  await comChave(undefined, () => notifyOwnersDisconnect("c3", 1, { ...base, alvo: async () => ({ ownerIds: ["a"], nome: "x" }) }));
  assert.equal(envios, 0);
});
