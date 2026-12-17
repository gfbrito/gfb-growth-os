/**
 * Aceite dos termos (puro, sem banco).
 *   cd backend && node --import tsx --test src/modules/terms/terms.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { Request, Response } from "express";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { TERMS_VERSION } = await import("./terms.service.js");
const { termsHandlers } = await import("./terms.routes.js");

const here = dirname(fileURLToPath(import.meta.url));

// No build do Docker só existe backend/: sem a página do frontend, o teste pula.
const paginaTermos = join(here, "../../../../frontend/public/termos/index.html");
test("TERMS_VERSION é a data de 'Última atualização' da página de termos", { skip: !existsSync(paginaTermos) }, () => {
  const html = readFileSync(paginaTermos, "utf8");
  const m = html.match(/Última atualização:\s*(\d{2})\/(\d{2})\/(\d{4})/);
  assert.ok(m, "data não encontrada na página");
  assert.equal(`${m![3]}-${m![2]}-${m![1]}`, TERMS_VERSION);
});

function fakeDb(captured: unknown[][]) {
  const db: any = {
    async $queryRaw(_q: TemplateStringsArray, ...v: unknown[]) {
      return v.length === 1 && String(_q[0]).includes("accepted_at FROM terms_acceptances WHERE id") ? [{ accepted_at: new Date("2026-12-15T00:00:00Z") }] : [];
    },
    async $executeRaw(_q: TemplateStringsArray, ...v: unknown[]) { captured.push(v); return 1; },
    async $transaction(fn: (tx: any) => Promise<unknown>) { return fn(db); },
  };
  return db;
}

async function call(user: any, body: unknown, ip: string | undefined = "203.0.113.9") {
  const captured: unknown[][] = [];
  const h = termsHandlers(fakeDb(captured));
  const out: { status: number; body?: any } = { status: 200 };
  const res = { status(s: number) { out.status = s; return this; }, json(b: any) { out.body = b; return this; } } as unknown as Response;
  await h.accept({ user, body, ip } as unknown as Request, res);
  return { out, captured };
}

test("POST aceite: COLLABORATOR e OWNER levam 403 TERMS_SO_CLIENTE", async () => {
  for (const role of ["COLLABORATOR", "OWNER"]) {
    const { out, captured } = await call({ id: "u", role, clientId: "c1" }, { versao: TERMS_VERSION });
    assert.equal(out.status, 403);
    assert.equal(out.body.code, "TERMS_SO_CLIENTE");
    assert.equal(captured.length, 0);
  }
  const sem = await call({ id: "u", role: "CLIENT" }, { versao: TERMS_VERSION });
  assert.equal(sem.out.status, 403);
});

test("POST aceite: versão antiga leva 409", async () => {
  const { out } = await call({ id: "u", role: "CLIENT", clientId: "c1" }, { versao: "2020-01-01" });
  assert.equal(out.status, 409);
  assert.equal(out.body.code, "TERMS_VERSAO_ANTIGA");
  assert.equal(out.body.versao, TERMS_VERSION);
});

test("POST aceite: CLIENT leva 201 e o ip_hash é hex de 64, nunca o IP", async () => {
  const { out, captured } = await call({ id: "u", role: "CLIENT", clientId: "c1" }, { versao: TERMS_VERSION });
  assert.equal(out.status, 201);
  assert.equal(out.body.versao, TERMS_VERSION);
  assert.equal(captured.length, 1);
  const hashes = captured[0].filter((v) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v));
  assert.equal(hashes.length, 1);
  assert.ok(!captured[0].includes("203.0.113.9"));
});
