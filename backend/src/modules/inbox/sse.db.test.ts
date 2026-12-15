/**
 * Canal SSE com banco: evento do cliente A chega só a quem tem acesso a A.
 * Pilha real (buildApp + listen(0) + fetch com cookie). Sem ALLOW_DB_TESTS=1 pula.
 */
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { assertTestDatabase } from "../../test/dbGuard.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
delete process.env.EVOLUTION_API_URL;
delete process.env.EVOLUTION_API_KEY;

const P = `sse32a1${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
const S = { org: `${P}-org`, org2: `${P}-org2`, A: `${P}-A`, B: `${P}-B`, ua: `${P}-ua`, ub: `${P}-ub`, owner2: `${P}-owner2` };

describe("SSE com banco: escopo por organização e cliente", { skip: enabled ? false : "sem ALLOW_DB_TESTS=1" }, () => {
  let prisma: typeof import("../../services/prisma.js").prisma;
  let publish: typeof import("./bus.js").publish;
  let server: http.Server;
  let base = "";
  const tokens: Record<string, string> = {};

  before(async () => {
    assertTestDatabase(process.env.DATABASE_URL);
    ({ prisma } = await import("../../services/prisma.js"));
    ({ publish } = await import("./bus.js"));
    const { buildApp } = await import("../../app.js");
    const { env } = await import("../../config/env.js");
    const jwt = (await import("jsonwebtoken")).default;

    await prisma.organization.create({ data: { id: S.org, name: S.org, slug: S.org } });
    await prisma.organization.create({ data: { id: S.org2, name: S.org2, slug: S.org2 } });
    for (const id of [S.A, S.B]) await prisma.client.create({ data: { id, organizationId: S.org, name: id, slug: id, createdAt: new Date(), updatedAt: new Date() } });
    for (const [id, cliente] of [[S.ua, S.A], [S.ub, S.B]] as const) {
      await prisma.user.create({ data: { id, email: `${id}@teste.invalid`, name: id, passwordHash: "x" } });
      await prisma.organizationMember.create({ data: { organizationId: S.org, userId: id, role: "COLLABORATOR" } });
      await prisma.clientMember.create({ data: { clientId: cliente, userId: id, modules: ["whatsapp"] } });
    }
    await prisma.user.create({ data: { id: S.owner2, email: `${S.owner2}@teste.invalid`, name: S.owner2, passwordHash: "x" } });
    await prisma.organizationMember.create({ data: { organizationId: S.org2, userId: S.owner2, role: "OWNER" } });
    for (const id of [S.ua, S.ub, S.owner2]) tokens[id] = jwt.sign({ sub: id, sv: 0 }, env.JWT_ACCESS_SECRET, { algorithm: "HS256", expiresIn: 600 });

    server = http.createServer(buildApp());
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    delete process.env.INBOX_SSE_ENABLED;
    if (server) await new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); });
    if (!prisma) return;
    await prisma.user.deleteMany({ where: { id: { in: [S.ua, S.ub, S.owner2] } } });
    await prisma.client.deleteMany({ where: { id: { in: [S.A, S.B] } } });
    await prisma.organization.deleteMany({ where: { id: { in: [S.org, S.org2] } } });
    await prisma.$disconnect();
  });

  /** Abre o fluxo com o cookie de sessão e acumula o texto recebido. */
  async function abrir(user: string, ac: AbortController) {
    const r = await fetch(`${base}/api/inbox/events`, { headers: { Cookie: `access_token=${tokens[user]}` }, signal: ac.signal });
    assert.equal(r.status, 200, user);
    const conn = { texto: "" };
    const reader = r.body!.getReader();
    const dec = new TextDecoder();
    (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          conn.texto += dec.decode(value);
        }
      } catch { /* abortado */ }
    })();
    return conn;
  }

  test("chave desligada: 404 com sessão válida", async () => {
    delete process.env.INBOX_SSE_ENABLED;
    const r = await fetch(`${base}/api/inbox/events`, { headers: { Cookie: `access_token=${tokens[S.ua]}` } });
    assert.equal(r.status, 404);
  });

  test("evento do cliente A chega a A; B e o OWNER de outra organização não recebem", async () => {
    process.env.INBOX_SSE_ENABLED = "1";
    const ac = new AbortController();
    try {
      const a = await abrir(S.ua, ac);
      const b = await abrir(S.ub, ac);
      const o = await abrir(S.owner2, ac);
      for (let i = 0; i < 100 && ![a, b, o].every((c) => c.texto.includes("retry: 5000")); i++) await new Promise((r) => setTimeout(r, 10));
      publish({ id: `${P}-ev1`, type: "message.new", organizationId: S.org, clientId: S.A, data: { conversationId: `${P}-cv` } });
      await new Promise((r) => setTimeout(r, 300));
      assert.ok(a.texto.includes(`id: ${P}-ev1`), a.texto);
      assert.ok(!b.texto.includes(`${P}-ev1`), b.texto);
      assert.ok(!o.texto.includes(`${P}-ev1`), o.texto);
    } finally {
      ac.abort();
    }
  });

  test("6 conexões do mesmo usuário: a 6ª recebe 429 SSE_LIMIT", async () => {
    process.env.INBOX_SSE_ENABLED = "1";
    const { conexoesAbertas } = await import("./sse.js");
    // o teste anterior abortou as dele; espera o servidor liberar as vagas
    for (let i = 0; i < 100 && conexoesAbertas() > 0; i++) await new Promise((r) => setTimeout(r, 10));
    const ac = new AbortController();
    try {
      for (let i = 0; i < 5; i++) await abrir(S.ua, ac);
      const r = await fetch(`${base}/api/inbox/events`, { headers: { Cookie: `access_token=${tokens[S.ua]}` } });
      assert.equal(r.status, 429);
      assert.equal(r.headers.get("retry-after"), "30");
      assert.deepEqual(await r.json(), { error: "Muitas conexões abertas. Feche outras abas e tente de novo.", code: "SSE_LIMIT" });
    } finally {
      ac.abort();
    }
  });
});
