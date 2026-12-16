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
const S = { org: `${P}-org`, org2: `${P}-org2`, A: `${P}-A`, B: `${P}-B`, ua: `${P}-ua`, ub: `${P}-ub`, owner2: `${P}-owner2`, owner: `${P}-owner`, admin: `${P}-admin`, gestor: `${P}-gestor`, cliente: `${P}-cliente`, sem: `${P}-sem` };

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
    for (const [id, role, modules] of [[S.owner, "OWNER", null], [S.admin, "ADMIN", null], [S.gestor, "GESTOR", ["whatsapp"]], [S.cliente, "CLIENT", ["whatsapp"]], [S.sem, "CLIENT", ["reports"]]] as const) {
      await prisma.user.create({ data: { id, email: `${id}@teste.invalid`, name: id, passwordHash: "x" } });
      await prisma.organizationMember.create({ data: { organizationId: S.org, userId: id, role } });
      if (modules) await prisma.clientMember.create({ data: { clientId: S.A, userId: id, modules: [...modules] } });
    }
    for (const id of [S.ua, S.ub, S.owner2, S.owner, S.admin, S.gestor, S.cliente, S.sem]) tokens[id] = jwt.sign({ sub: id, sv: 0 }, env.JWT_ACCESS_SECRET, { algorithm: "HS256", expiresIn: 600 });

    for (const [clientId, suffix] of [[S.A, "a"], [S.B, "b"]] as const) {
      await prisma.chatConversation.create({ data: { id: `${P}-chat-${suffix}`, clientId, phone: suffix, contactName: suffix, contactPhone: suffix, chipKey: "test", stage: "Atendimento" } });
      await prisma.chatMessage.create({ data: { id: `${P}-msg-${suffix}`, conversationId: `${P}-chat-${suffix}`, sender: "CONTACT", text: `${P}-secret-${suffix}`, status: "RECEIVED" } });
    }
    server = http.createServer(buildApp());
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    delete process.env.INBOX_SSE_ENABLED;
    if (server) await new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); });
    if (!prisma) return;
    await prisma.chatMessage.deleteMany({ where: { id: { startsWith: `${P}-msg-` } } });
    await prisma.chatConversation.deleteMany({ where: { id: { startsWith: `${P}-chat-` } } });
    await prisma.user.deleteMany({ where: { id: { in: [S.ua, S.ub, S.owner2, S.owner, S.admin, S.gestor, S.cliente, S.sem] } } });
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

  test("matriz de papéis filtra organização, cliente e módulo em cada evento", async () => {
    process.env.INBOX_SSE_ENABLED = "1";
    const ac = new AbortController();
    try {
      const users = [S.owner, S.admin, S.gestor, S.cliente, S.sem, S.owner2];
      const streams = await Promise.all(users.map((u) => abrir(u, ac)));
      for (let i = 0; i < 100 && !streams.every((c) => c.texto.includes("retry: 5000")); i++) await new Promise((r) => setTimeout(r, 10));
      for (const [id, clientId, organizationId] of [["a", S.A, S.org], ["b", S.B, S.org], ["outra", S.A, S.org2]] as const) {
        publish({ id: `${P}-${id}`, type: "message.new", organizationId, clientId, data: { conversationId: `${P}-conv-${id}` } });
      }
      await new Promise((r) => setTimeout(r, 300));
      for (const [i, allowed] of [[0, ["a", "b"]], [1, ["a", "b"]], [2, ["a"]], [3, ["a"]], [4, []], [5, ["outra"]]] as const) {
        for (const id of ["a", "b", "outra"]) assert.equal(streams[i].texto.includes(`id: ${P}-${id}\n`), (allowed as readonly string[]).includes(id), `${users[i]} / ${id}: ${streams[i].texto}`);
      }
    } finally { ac.abort(); }
  });

  test("conversas e mensagens respeitam papéis e rejeitam cursor de cliente alheio", async () => {
    process.env.WHATSAPP_CHAT_IDENTITY_ENABLED = "1";
    try {
      const get = (user: string, path: string) => fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${tokens[user]}` } });
      for (const [user, allowed] of [[S.owner, ["a", "b"]], [S.admin, ["a", "b"]], [S.gestor, ["a"]], [S.cliente, ["a"]], [S.sem, []], [S.owner2, []]] as const) {
        const list = await get(user, "/api/whatsapp/chats");
        const text = await list.text();
        if (user === S.sem) { assert.equal(list.status, 403); continue; }
        assert.equal(list.status, 200, text);
        for (const id of ["a", "b"]) {
          assert.equal(text.includes(`${P}-chat-${id}`), (allowed as readonly string[]).includes(id), `${user}: ${text}`);
          const messages = await get(user, `/api/whatsapp/chats/${P}-chat-${id}/messages`);
          const body = await messages.text();
          assert.equal(messages.status, (allowed as readonly string[]).includes(id) ? 200 : 404, body);
          assert.equal(body.includes(`${P}-secret-${id}`), (allowed as readonly string[]).includes(id));
        }
        if (!(allowed as readonly string[]).includes("b")) {
          const cursor = Buffer.from(`${P}-chat-b`).toString("base64url");
          const response = await get(user, `/api/whatsapp/chats?cursor=${cursor}`);
          assert.equal(response.status, 400);
          assert.ok(!(await response.text()).includes(`${P}-chat-b`));
        }
      }
    } finally { delete process.env.WHATSAPP_CHAT_IDENTITY_ENABLED; }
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
