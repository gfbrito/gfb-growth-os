/**
 * Contagem de abertura de aba e last_login_at com banco (V0-c). Pula sem ALLOW_DB_TESTS=1.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=...growthos_v0c_test node --import tsx --test src/modules/usage/usage.db.test.ts
 */
import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import bcrypt from "bcryptjs";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const f = enabled ? novaFabrica() : null;
const SENHA = "Senha-de-teste-123";

type Prisma = (typeof import("../../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}

beforeEach(() => { delete process.env.USAGE_COUNT_ENABLED; });

after(async () => {
  if (!f) return;
  const p = await db();
  await p.$executeRaw`DELETE FROM usage_tab_daily WHERE organization_id LIKE ${`${f.prefixo}%`}`;
  await f.limpar();
  await p.$disconnect();
});

async function comServidor(fn: (url: string) => Promise<void>): Promise<void> {
  assertTestDatabase(process.env.DATABASE_URL);
  const { buildApp } = await import("../../app.js");
  const server = http.createServer(buildApp());
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); });
  }
}

async function logar(url: string, email: string): Promise<string> {
  const r = await fetch(`${url}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: SENHA }) });
  assert.equal(r.status, 200);
  return r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
}

async function abrir(url: string, cookie: string, body: unknown): Promise<number> {
  const r = await fetch(`${url}/api/usage/tab-open`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body) });
  return r.status;
}

async function esperarLogin(id: string): Promise<Date | null> {
  const p = await db();
  for (let i = 0; i < 40; i++) {
    const [r] = await p.$queryRaw<Array<{ last_login_at: Date | null }>>`SELECT last_login_at FROM users WHERE id = ${id}`;
    if (r.last_login_at) return r.last_login_at;
    await new Promise((r2) => setTimeout(r2, 50));
  }
  return null;
}

async function cenario() {
  const cli = await f!.cliente();
  const u = await f!.usuario({ role: "OWNER", clientIds: [cli.id], extra: { passwordHash: await bcrypt.hash(SENHA, 4) } });
  return { cli, u };
}

async function linhas(org: string) {
  const p = await db();
  return p.$queryRaw<Array<{ client_id: string | null; tab: string; role: string; opens: number }>>`
    SELECT client_id, tab, role, opens FROM usage_tab_daily WHERE organization_id = ${org} ORDER BY client_id NULLS LAST, tab`;
}

test("ligada: duas aberturas iguais dão 1 linha com opens = 2; sem cliente é outra linha; login grava last_login_at", { skip }, async () => {
  process.env.USAGE_COUNT_ENABLED = "1";
  const { cli, u } = await cenario();
  await comServidor(async (url) => {
    const cookie = await logar(url, u.email);
    assert.ok(await esperarLogin(u.id), "last_login_at gravado");
    assert.equal(await abrir(url, cookie, { tab: "traffic", clientId: cli.id }), 204);
    assert.equal(await abrir(url, cookie, { tab: "traffic", clientId: cli.id }), 204);
    assert.equal(await abrir(url, cookie, { tab: "traffic" }), 204);
    assert.equal(await abrir(url, cookie, { tab: "traffic" }), 204);
    assert.equal(await abrir(url, cookie, { tab: "nada" }), 400);
  });
  const l = await linhas(cli.organizationId);
  assert.equal(l.length, 2);
  assert.deepEqual(l.map((x) => [x.client_id, x.tab, x.opens]), [[cli.id, "traffic", 2], [null, "traffic", 2]]);
});

test("cliente de outra organização: 403 e nada gravado", { skip }, async () => {
  process.env.USAGE_COUNT_ENABLED = "1";
  const { cli, u } = await cenario();
  const outro = await f!.cliente();
  await comServidor(async (url) => {
    const cookie = await logar(url, u.email);
    assert.equal(await abrir(url, cookie, { tab: "traffic", clientId: outro.id }), 403);
  });
  assert.equal((await linhas(cli.organizationId)).length, 0);
  assert.equal((await linhas(outro.organizationId)).length, 0);
});

test("desligada: login não grava last_login_at e a contagem não muda", { skip }, async () => {
  const { cli, u } = await cenario();
  await comServidor(async (url) => {
    const cookie = await logar(url, u.email);
    assert.equal(await abrir(url, cookie, { tab: "traffic", clientId: cli.id }), 204);
    await new Promise((r) => setTimeout(r, 300));
  });
  assert.equal(await esperarLogin(u.id), null);
  assert.equal((await linhas(cli.organizationId)).length, 0);
});
