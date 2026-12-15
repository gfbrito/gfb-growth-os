/**
 * Contagem de aberturas por aba, sem banco.
 *   cd backend && node --import tsx --test src/modules/usage/usage.test.ts
 */
process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { Request, Response } from "express";

const { ABAS_CONTADAS, abaContavel, diaBrasil } = await import("./usage.js");
const { tabOpenHandler } = await import("./usage.routes.js");

afterEach(() => { delete process.env.USAGE_COUNT_ENABLED; });

function falso() {
  const chamadas: string[] = [];
  const db = {
    client: { findFirst: async (a: any) => { chamadas.push("findFirst"); return a.where.organizationId === "o1" && a.where.id === "c1" ? { id: "c1" } : null; } },
    $executeRaw: async () => { chamadas.push("exec"); return 1; },
  };
  return { db, chamadas };
}

function chamar(h: ReturnType<typeof tabOpenHandler>, body: unknown, user: any = { role: "GESTOR", organizationId: "o1" }) {
  const out = { status: 0, json: undefined as any };
  const res = { status(s: number) { out.status = s; return this; }, json(b: unknown) { out.json = b; return this; }, end() { return this; } } as unknown as Response;
  return h({ body, user } as unknown as Request, res).then(() => out);
}

test("lista fechada: aba fora dela é recusada", () => {
  assert.equal(abaContavel("traffic"), true);
  assert.equal(abaContavel("push-campaigns"), true);
  assert.equal(abaContavel("segredo"), false);
  assert.equal(abaContavel(42), false);
  assert.equal(ABAS_CONTADAS.length, 16);
});

test("diaBrasil: 02:30 UTC ainda é o dia anterior em São Paulo", () => {
  assert.equal(diaBrasil(new Date("2026-12-16T02:30:00Z")), "2026-12-15");
  assert.equal(diaBrasil(new Date("2026-12-16T12:00:00Z")), "2026-12-16");
});

test("chave desligada: 204 e o banco não é tocado", async () => {
  const { db, chamadas } = falso();
  const out = await chamar(tabOpenHandler({ db }), { tab: "traffic", clientId: "c1" });
  assert.equal(out.status, 204);
  assert.deepEqual(chamadas, []);
});

test("ligada: grava e responde 204", async () => {
  process.env.USAGE_COUNT_ENABLED = "1";
  const { db, chamadas } = falso();
  const out = await chamar(tabOpenHandler({ db }), { tab: "traffic", clientId: "c1" });
  assert.equal(out.status, 204);
  assert.deepEqual(chamadas, ["findFirst", "exec"]);
});

test("ligada: cliente de outra organização dá 403", async () => {
  process.env.USAGE_COUNT_ENABLED = "1";
  const { db, chamadas } = falso();
  const out = await chamar(tabOpenHandler({ db }), { tab: "traffic", clientId: "c1" }, { role: "GESTOR", organizationId: "o2" });
  assert.equal(out.status, 403);
  assert.equal(out.json.code, "CLIENT_ACCESS_DENIED");
  assert.ok(!chamadas.includes("exec"));
});

test("ligada: corpo sem tab ou aba inválida dá 400", async () => {
  process.env.USAGE_COUNT_ENABLED = "1";
  const { db } = falso();
  for (const body of [{}, undefined, { tab: "xis" }]) {
    const out = await chamar(tabOpenHandler({ db }), body);
    assert.equal(out.status, 400);
    assert.deepEqual(out.json, { error: "Aba inválida.", code: "INVALID_TAB" });
  }
});

test("ligada: clientId com tipo errado dá 400 INVALID_CLIENT", async () => {
  process.env.USAGE_COUNT_ENABLED = "1";
  const { db } = falso();
  for (const clientId of [5, ""]) {
    const out = await chamar(tabOpenHandler({ db }), { tab: "traffic", clientId });
    assert.equal(out.status, 400);
    assert.equal(out.json.code, "INVALID_CLIENT");
  }
});

test("ligada: usuário sem organização dá 204 sem gravar", async () => {
  process.env.USAGE_COUNT_ENABLED = "1";
  const { db, chamadas } = falso();
  const out = await chamar(tabOpenHandler({ db }), { tab: "traffic" }, { role: "GESTOR" });
  assert.equal(out.status, 204);
  assert.deepEqual(chamadas, []);
});
