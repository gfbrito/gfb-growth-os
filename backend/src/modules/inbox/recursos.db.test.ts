/**
 * 3.1a: GET /api/whatsapp/inbox-recursos na pilha real (requireApiAuth + enforceAccess + apiRoutes).
 * Sem ALLOW_DB_TESTS=1 pula.
 *   cd backend && ALLOW_DB_TESTS=1 node --import tsx --test src/modules/inbox/recursos.db.test.ts
 */
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";

const f = novaFabrica();
const ENV = ["CONVERSATION_ASSIGN_ENABLED", "CONVERSATION_SITUATION_ENABLED"] as const;
const guardado = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

let server: http.Server | null = null;
let base = "";
let tokComWa = "";
let tokSemWa = "";
let tokOwner = "";
let cliAId = "";
let cliBId = "";

afterEach(() => {
  for (const k of ENV) {
    if (guardado[k] === undefined) delete process.env[k];
    else process.env[k] = guardado[k];
  }
});

before(async () => {
  if (!enabled) return;
  assertTestDatabase(process.env.DATABASE_URL);
  const { buildApp } = await import("../../app.js");
  const { env } = await import("../../config/env.js");
  const jwt = (await import("jsonwebtoken")).default;

  const org = await f.organizacao();
  const cliA = await f.cliente(org);
  const cliB = await f.cliente(org);
  cliAId = cliA.id;
  cliBId = cliB.id;

  const comWa = await f.usuario({ role: "COLLABORATOR", clientIds: [cliA.id], modules: ["whatsapp"] });
  const semWa = await f.usuario({ role: "COLLABORATOR", clientIds: [cliA.id], modules: ["crm"] });
  const owner = await f.usuario({ role: "OWNER", clientIds: [], organizationId: org.id });

  const sign = (id: string) => jwt.sign({ sub: id, sv: 0 }, env.JWT_ACCESS_SECRET, { algorithm: "HS256", expiresIn: 600 });
  tokComWa = sign(comWa.id);
  tokSemWa = sign(semWa.id);
  tokOwner = sign(owner.id);

  server = http.createServer(buildApp());
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  if (server) {
    await new Promise<void>((r) => {
      server!.close(() => r());
      server!.closeAllConnections();
    });
  }
  if (!enabled) return;
  const { prisma } = await import("../../services/db.js");
  await f.limpar();
  await prisma.$disconnect();
});

type RespostaBody = { code?: string; assign?: boolean; situation?: boolean } | null;

async function chamar(token: string | null, query = ""): Promise<{ status: number; body: RespostaBody }> {
  const res = await fetch(`${base}/api/whatsapp/inbox-recursos${query}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  const body = (await res.json().catch(() => null)) as RespostaBody;
  return { status: res.status, body };
}

test("sem autenticação responde 401", { skip }, async () => {
  const r = await chamar(null);
  assert.equal(r.status, 401);
});

test("usuário restrito sem módulo whatsapp recebe 403 do enforceAccess", { skip }, async () => {
  const r = await chamar(tokSemWa, `?clientId=${encodeURIComponent(cliAId)}`);
  assert.equal(r.status, 403);
  assert.equal(r.body?.code, "MODULE_DENIED");
});

test("usuário restrito pedindo outro cliente recebe 403 do enforceAccess", { skip }, async () => {
  const r = await chamar(tokComWa, `?clientId=${encodeURIComponent(cliBId)}`);
  assert.equal(r.status, 403);
  assert.equal(r.body?.code, "CLIENT_ACCESS_DENIED");
});

test("chaves desligadas e ligadas refletem CONVERSATION_ASSIGN_ENABLED e CONVERSATION_SITUATION_ENABLED", { skip }, async () => {
  delete process.env.CONVERSATION_ASSIGN_ENABLED;
  delete process.env.CONVERSATION_SITUATION_ENABLED;
  const r0 = await chamar(tokComWa, `?clientId=${encodeURIComponent(cliAId)}`);
  assert.equal(r0.status, 200);
  assert.deepEqual(r0.body, { assign: false, situation: false });

  process.env.CONVERSATION_ASSIGN_ENABLED = "1";
  const r1 = await chamar(tokComWa, `?clientId=${encodeURIComponent(cliAId)}`);
  assert.equal(r1.status, 200);
  assert.deepEqual(r1.body, { assign: true, situation: false });

  delete process.env.CONVERSATION_ASSIGN_ENABLED;
  process.env.CONVERSATION_SITUATION_ENABLED = "1";
  const r2 = await chamar(tokComWa, `?clientId=${encodeURIComponent(cliAId)}`);
  assert.equal(r2.status, 200);
  assert.deepEqual(r2.body, { assign: false, situation: true });

  process.env.CONVERSATION_ASSIGN_ENABLED = "1";
  process.env.CONVERSATION_SITUATION_ENABLED = "1";
  const r3 = await chamar(tokOwner);
  assert.equal(r3.status, 200);
  assert.deepEqual(r3.body, { assign: true, situation: true });
});
