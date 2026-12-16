/**
 * 3.2: cursor opaco e chave desligada, sem banco.
 *   cd backend && node --import tsx --test src/modules/inbox/chatCursor.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

test("cursor: ida e volta; outro cliente, versão ou lixo dá null", async () => {
  const { codificar, decodificar } = await import("./chatCursor.js");
  const c = { v: 1 as const, k: "cli-a", c: { t: "2026-12-15T10:00:00.123Z", i: "conv-1" }, m: { t: "2026-12-15T10:00:00.000Z", i: null } };
  const raw = codificar(c);
  assert.deepEqual(decodificar(raw, "cli-a"), c);
  assert.equal(decodificar(raw, "cli-b"), null);
  assert.equal(decodificar(codificar({ ...c, v: 2 as any }), "cli-a"), null);
  assert.equal(decodificar(codificar({ ...c, c: { t: "não é data", i: null } }), "cli-a"), null);
  assert.equal(decodificar("lixo", "cli-a"), null);
  assert.equal(decodificar("x".repeat(3000), "cli-a"), null);
});

test("chave desligada: rota 404 sem tocar no banco; comCursor roda fn com o db recebido", async () => {
  delete process.env.CHAT_CURSOR_ENABLED;
  const { listChatChanges } = await import("./changes.controller.js");
  let status = 0;
  const res: any = { status(c: number) { status = c; return res; }, json() { return res; } };
  await listChatChanges({ query: { clientId: "x" }, user: { organizationId: "o", access: null } } as any, res);
  assert.equal(status, 404);
  const { comCursor } = await import("./chatCursor.js");
  const db = { marca: "falso" };
  let tocou = false;
  const r = await comCursor(db, "cli", async (d) => d.marca, async () => { tocou = true; });
  assert.equal(r, "falso");
  assert.equal(tocou, false);
});

test("chave ligada: comCursor abre a transação no db recebido, nunca no prisma global", async () => {
  process.env.CHAT_CURSOR_ENABLED = "1";
  try {
    const { comCursor } = await import("./chatCursor.js");
    const chamadas: string[] = [];
    const tx = {
      $queryRaw: async () => { chamadas.push("trava"); return []; },
      $executeRaw: async () => 0,
      marca: "tx",
    };
    const db = { marca: "db", $transaction: async (f: (t: typeof tx) => Promise<unknown>) => { chamadas.push("tx"); return f(tx); } };
    const r = await comCursor(db as any, "cli", async (d: any) => d.marca, async () => { chamadas.push("tocar"); });
    assert.equal(r, "tx");
    assert.deepEqual(chamadas, ["tx", "trava", "tocar"]);
    await assert.rejects(comCursor({ marca: "sem tx" }, "cli", async () => 1, async () => {}), /\$transaction/);
  } finally {
    delete process.env.CHAT_CURSOR_ENABLED;
  }
});

test("idsMensagemDaFila: sourceId simples é o id; composto busca por outbox_id", async () => {
  const { idsMensagemDaFila } = await import("./chatCursor.js");
  let buscou = false;
  const db = { chatMessage: { findMany: async () => { buscou = true; return [{ id: "cmsg_x" }]; } } };
  assert.deepEqual(await idsMensagemDaFila(db, { id: "wob_1", sourceId: "cmsg_1" }), ["cmsg_1"]);
  assert.equal(buscou, false);
  assert.deepEqual(await idsMensagemDaFila(db, { id: "wob_1", sourceId: "cli:u:req" }), ["cmsg_x"]);
});
