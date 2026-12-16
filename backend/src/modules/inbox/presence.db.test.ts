/**
 * 3.2d com banco: POST /api/whatsapp/presence e o evento presence no SSE, pela pilha real.
 * Outra organização e outro cliente não recebem; chave desligada = 404 e nenhum evento. Sem ALLOW_DB_TESTS=1 pula.
 */
import { describe, test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { assertTestDatabase } from "../../test/dbGuard.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
delete process.env.EVOLUTION_API_URL;
delete process.env.EVOLUTION_API_KEY;

const P = `pres32d${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
const S = { org: `${P}-org`, org2: `${P}-org2`, A: `${P}-A`, B: `${P}-B`, C2: `${P}-C2`, ua: `${P}-ua`, ua2: `${P}-ua2`, ub: `${P}-ub`, sem: `${P}-sem`, owner: `${P}-owner`, owner2: `${P}-owner2` };
const CV = { a: `${P}-chat-a`, b: `${P}-chat-b`, c2: `${P}-chat-c2` };
const USERS = [S.ua, S.ua2, S.ub, S.sem, S.owner, S.owner2];

describe("presença com banco: escopo por organização e cliente", { skip: enabled ? false : "sem ALLOW_DB_TESTS=1" }, () => {
  let prisma: typeof import("../../services/prisma.js").prisma;
  let resetPresencaParaTeste: typeof import("./presence.js").resetPresencaParaTeste;
  let server: http.Server;
  let base = "";
  const tokens: Record<string, string> = {};

  before(async () => {
    assertTestDatabase(process.env.DATABASE_URL);
    ({ prisma } = await import("../../services/prisma.js"));
    ({ resetPresencaParaTeste } = await import("./presence.js"));
    const { buildApp } = await import("../../app.js");
    const { env } = await import("../../config/env.js");
    const jwt = (await import("jsonwebtoken")).default;

    await prisma.organization.create({ data: { id: S.org, name: S.org, slug: S.org } });
    await prisma.organization.create({ data: { id: S.org2, name: S.org2, slug: S.org2 } });
    for (const [id, org] of [[S.A, S.org], [S.B, S.org], [S.C2, S.org2]] as const) {
      await prisma.client.create({ data: { id, organizationId: org, name: id, slug: id, createdAt: new Date(), updatedAt: new Date() } });
    }
    // sem: mesmo cliente A, mas só com o módulo reports
    for (const [id, cliente, modules] of [[S.ua, S.A, ["whatsapp"]], [S.ua2, S.A, ["whatsapp"]], [S.ub, S.B, ["whatsapp"]], [S.sem, S.A, ["reports"]]] as const) {
      await prisma.user.create({ data: { id, email: `${id}@teste.invalid`, name: id, passwordHash: "x" } });
      await prisma.organizationMember.create({ data: { organizationId: S.org, userId: id, role: "COLLABORATOR" } });
      await prisma.clientMember.create({ data: { clientId: cliente, userId: id, modules: [...modules] } });
    }
    for (const [id, org] of [[S.owner, S.org], [S.owner2, S.org2]] as const) {
      await prisma.user.create({ data: { id, email: `${id}@teste.invalid`, name: id, passwordHash: "x" } });
      await prisma.organizationMember.create({ data: { organizationId: org, userId: id, role: "OWNER" } });
    }
    for (const id of USERS) tokens[id] = jwt.sign({ sub: id, sv: 0 }, env.JWT_ACCESS_SECRET, { algorithm: "HS256", expiresIn: 600 });
    for (const [id, clientId] of [[CV.a, S.A], [CV.b, S.B], [CV.c2, S.C2]] as const) {
      await prisma.chatConversation.create({ data: { id, clientId, phone: id, contactName: id, contactPhone: id, chipKey: "test", stage: "Atendimento" } });
    }
    server = http.createServer(buildApp());
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    delete process.env.INBOX_SSE_ENABLED;
    delete process.env.INBOX_PRESENCE_ENABLED;
    if (server) await new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); });
    if (!prisma) return;
    await prisma.chatConversation.deleteMany({ where: { id: { in: Object.values(CV) } } });
    await prisma.user.deleteMany({ where: { id: { in: USERS } } });
    await prisma.client.deleteMany({ where: { id: { in: [S.A, S.B, S.C2] } } });
    await prisma.organization.deleteMany({ where: { id: { in: [S.org, S.org2] } } });
    await prisma.$disconnect();
  });

  beforeEach(() => {
    resetPresencaParaTeste?.();
    process.env.INBOX_SSE_ENABLED = "1";
    process.env.INBOX_PRESENCE_ENABLED = "1";
  });

  const bater = (user: string, body: Record<string, unknown>) =>
    fetch(`${base}/api/whatsapp/presence`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens[user]}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });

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
  const esperarAbertos = async (cs: { texto: string }[]) => {
    for (let i = 0; i < 100 && !cs.every((c) => c.texto.includes("retry: 5000")); i++) await new Promise((r) => setTimeout(r, 10));
  };

  test("chave desligada: 404 com sessão válida e nenhum evento", async () => {
    const ac = new AbortController();
    try {
      const a = await abrir(S.ua2, ac);
      await esperarAbertos([a]);
      delete process.env.INBOX_PRESENCE_ENABLED;
      const r = await bater(S.ua, { clientId: S.A, conversationId: CV.a, tipo: "vendo" });
      assert.equal(r.status, 404);
      await new Promise((r) => setTimeout(r, 200));
      assert.ok(!a.texto.includes("event: presence"), a.texto);
    } finally {
      ac.abort();
    }
  });

  test("batida em A chega a quem vê A; outro cliente e outra organização não recebem", async () => {
    const ac = new AbortController();
    try {
      const [a2, owner, b, owner2] = await Promise.all([S.ua2, S.owner, S.ub, S.owner2].map((u) => abrir(u, ac)));
      await esperarAbertos([a2, owner, b, owner2]);
      const r = await bater(S.ua, { clientId: S.A, conversationId: CV.a, tipo: "vendo" });
      assert.equal(r.status, 204);
      await new Promise((r) => setTimeout(r, 300));
      const esperado = `event: presence\ndata: {"clientId":"${S.A}","conversationId":"${CV.a}","userId":"${S.ua}","tipo":"vendo","ttlMs":30000}\n\n`;
      assert.ok(a2.texto.includes(esperado), a2.texto);
      assert.ok(owner.texto.includes(esperado), owner.texto);
      assert.ok(!b.texto.includes("event: presence"), b.texto);
      assert.ok(!owner2.texto.includes("event: presence"), owner2.texto);
      // sem linha id: não mexe no cursor
      assert.ok(!/id: [^\n]*\nevent: presence/.test(a2.texto), a2.texto);
    } finally {
      ac.abort();
    }
  });

  test("cliente ou conversa fora do escopo: 404; outra organização não publica", async () => {
    const ac = new AbortController();
    try {
      const a2 = await abrir(S.ua2, ac);
      await esperarAbertos([a2]);
      // OWNER de outra organização no cliente A
      assert.equal((await bater(S.owner2, { clientId: S.A, conversationId: CV.a, tipo: "vendo" })).status, 404);
      // restrito em cliente que não é dele: enforceAccess barra antes
      assert.equal((await bater(S.ub, { clientId: S.A, conversationId: CV.a, tipo: "vendo" })).status, 403);
      // conversa de B dita como de A
      assert.equal((await bater(S.owner, { clientId: S.A, conversationId: CV.b, tipo: "vendo" })).status, 404);
      // conversa de outra organização
      assert.equal((await bater(S.owner, { clientId: S.A, conversationId: CV.c2, tipo: "vendo" })).status, 404);
      await new Promise((r) => setTimeout(r, 200));
      assert.ok(!a2.texto.includes("event: presence"), a2.texto);
    } finally {
      ac.abort();
    }
  });

  test("presença ligada sem o canal SSE: 404 e nenhum evento guardado", async () => {
    const { totalPresencas } = await import("./presence.js");
    delete process.env.INBOX_SSE_ENABLED;
    assert.equal((await bater(S.ua, { clientId: S.A, conversationId: CV.a, tipo: "vendo" })).status, 404);
    assert.equal(totalPresencas(), 0);
  });

  test("mesmo cliente sem o módulo whatsapp: não publica nem recebe", async () => {
    const ac = new AbortController();
    try {
      const [sem, a2] = await Promise.all([S.sem, S.ua2].map((u) => abrir(u, ac)));
      await esperarAbertos([sem, a2]);
      // enforceAccess barra o restrito sem o módulo antes do handler
      assert.equal((await bater(S.sem, { clientId: S.A, conversationId: CV.a, tipo: "vendo" })).status, 403);
      await new Promise((r) => setTimeout(r, 200));
      assert.ok(!a2.texto.includes("event: presence"), a2.texto);
      // batida válida de outro usuário em A não chega a quem não tem o módulo
      assert.equal((await bater(S.ua, { clientId: S.A, conversationId: CV.a, tipo: "vendo" })).status, 204);
      await new Promise((r) => setTimeout(r, 300));
      assert.ok(a2.texto.includes("event: presence"), a2.texto);
      assert.ok(!sem.texto.includes("event: presence"), sem.texto);
    } finally {
      ac.abort();
    }
  });

  test("tipo fora da D39 provisória e corpo inválido: 400", async () => {
    assert.equal((await bater(S.ua, { clientId: S.A, conversationId: CV.a, tipo: "digitando" })).status, 400);
    assert.equal((await bater(S.ua, { clientId: S.A, conversationId: "", tipo: "vendo" })).status, 400);
    assert.equal((await bater(S.ua, { clientId: S.A, conversationId: "x".repeat(65), tipo: "vendo" })).status, 400);
  });

  test("limite por usuário: a 21ª batida no minuto dá 429; outro usuário segue", async () => {
    for (let i = 0; i < 20; i++) assert.equal((await bater(S.ua, { clientId: S.A, conversationId: CV.a, tipo: "vendo" })).status, 204, `batida ${i + 1}`);
    const r = await bater(S.ua, { clientId: S.A, conversationId: CV.a, tipo: "vendo" });
    assert.equal(r.status, 429);
    assert.ok(Number(r.headers.get("retry-after")) >= 1);
    assert.equal(((await r.json()) as { code?: string }).code, "RATE_LIMITED");
    assert.equal((await bater(S.ua2, { clientId: S.A, conversationId: CV.a, tipo: "vendo" })).status, 204);
  });

  test("nada de presença no banco: nenhuma tabela com presença no nome", async () => {
    const rows: { n: number }[] = await prisma.$queryRawUnsafe(
      "SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = current_schema() AND (table_name ILIKE '%presen%')",
    );
    assert.equal(rows[0].n, 0);
  });
});
