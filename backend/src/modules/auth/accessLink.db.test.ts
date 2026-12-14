/**
 * Link de definir senha com banco (1.25-a): rota de admin, check, use e login.
 * Pilha real (buildApp + listen(0) + fetch), dados com prefixo único, apagados no fim.
 * Sem ALLOW_DB_TESTS=1 pula.
 */
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { assertTestDatabase } from "../../test/dbGuard.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
delete process.env.PUBLIC_INGEST_ENABLED;
process.env.PUBLIC_BASE_URL = "https://painel.teste.invalid";

const P = `al125a${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
const S = {
  org: `${P}-org`,
  org2: `${P}-org2`,
  client: `${P}-cli`,
  admin: `${P}-admin`,
  admin2: `${P}-admin2`,
  owner: `${P}-owner`,
  gestor: `${P}-gestor`,
  collab: `${P}-collab`,
  inativo: `${P}-inativo`,
};
const NEW_EMAIL = `${P}-novo@teste.invalid`;
const SENHA = "senha-nova-123456";
const LINK_INVALID = { error: "Este link não vale mais. Peça um link novo a quem te enviou.", code: "LINK_INVALID" };

describe("link de definir senha (banco)", { skip: enabled ? false : "sem ALLOW_DB_TESTS=1" }, () => {
  let prisma: typeof import("../../services/prisma.js").prisma;
  let server: http.Server;
  let base = "";
  const tokens: Record<string, string> = {};
  const logs: string[] = [];
  const segredos: string[] = [];
  let restoreLog: () => void = () => {};
  let novoId = "";

  async function call(method: string, path: string, body?: unknown, quem?: string) {
    const r = await fetch(base + path, {
      method,
      headers: {
        "content-type": "application/json",
        ...(quem ? { authorization: `Bearer ${tokens[quem]}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
    return { status: r.status, body: json };
  }

  async function gerar(userId: string, kind: "invite" | "reset" = "invite", quem = "admin") {
    const r = await call("POST", `/api/admin/users/${userId}/access-link`, { kind }, quem);
    if (r.status === 200) segredos.push(r.body.url, String(r.body.url).split("#t=")[1]);
    return r;
  }
  const tokenDe = (url: string) => url.split("#t=")[1];

  before(async () => {
    assertTestDatabase(process.env.DATABASE_URL);
    ({ prisma } = await import("../../services/prisma.js"));
    const { buildApp } = await import("../../app.js");
    const { env } = await import("../../config/env.js");
    const jwt = (await import("jsonwebtoken")).default;
    const { logger } = await import("../../utils/logger.js");

    // Captura o que vai para o log (audit usa logger.info)
    const orig = { info: logger.info, warn: logger.warn, error: logger.error };
    for (const lvl of ["info", "warn", "error"] as const) {
      (logger as any)[lvl] = function (this: unknown, ...args: unknown[]) {
        logs.push(JSON.stringify(args));
        return (orig[lvl] as any).apply(logger, args);
      };
    }
    restoreLog = () => Object.assign(logger, orig);

    await prisma.organization.create({ data: { id: S.org, name: `${P} org`, slug: S.org } });
    await prisma.organization.create({ data: { id: S.org2, name: `${P} org2`, slug: S.org2 } });
    const agora = new Date();
    await prisma.client.create({ data: { id: S.client, organizationId: S.org, name: `${P} cli`, slug: S.client, createdAt: agora, updatedAt: agora } });
    const pessoas: Array<[string, string, string, boolean]> = [
      [S.admin, S.org, "ADMIN", true],
      [S.admin2, S.org2, "ADMIN", true],
      [S.owner, S.org, "OWNER", true],
      [S.gestor, S.org, "GESTOR", true],
      [S.collab, S.org, "COLLABORATOR", true],
      [S.inativo, S.org, "CLIENT", false],
    ];
    for (const [id, org, role, ativo] of pessoas) {
      await prisma.user.create({ data: { id, email: `${id}@teste.invalid`, name: id, passwordHash: "x", isActive: ativo } });
      await prisma.organizationMember.create({ data: { organizationId: org, userId: id, role: role as any } });
      tokens[id === S.admin ? "admin" : id === S.admin2 ? "admin2" : id] = jwt.sign({ sub: id, sv: 0 }, env.JWT_ACCESS_SECRET, {
        algorithm: "HS256",
        expiresIn: 600,
      });
    }
    await prisma.clientMember.create({ data: { clientId: S.client, userId: S.collab, modules: ["organic"] } });

    server = http.createServer(buildApp());
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    restoreLog();
    if (server) {
      await new Promise<void>((r) => {
        server.close(() => r());
        server.closeAllConnections();
      });
    }
    if (!prisma) return;
    const ids = [...Object.values(S), novoId].filter(Boolean);
    await prisma.clientMember.deleteMany({ where: { clientId: S.client } });
    await prisma.organizationMember.deleteMany({ where: { organizationId: { in: [S.org, S.org2] } } });
    await prisma.user.deleteMany({ where: { OR: [{ id: { in: ids } }, { email: NEW_EMAIL }] } });
    await prisma.client.deleteMany({ where: { id: S.client } });
    await prisma.organization.deleteMany({ where: { id: { in: [S.org, S.org2] } } });
    await prisma.$disconnect();
  });

  test("convite: cria CLIENT sem senha, gera link, check, use, login e não reusa", async () => {
    const criado = await call(
      "POST",
      "/api/admin/users",
      { name: "Cliente Novo", email: NEW_EMAIL, role: "CLIENT", access: [{ clientId: S.client, modules: ["organic"] }] },
      "admin",
    );
    assert.equal(criado.status, 201, JSON.stringify(criado.body));
    assert.equal(criado.body.needsAccessLink, true);
    novoId = criado.body.user.id;

    // Sem senha, ninguém entra (nem com a senha que vai ser usada)
    const antes = await call("POST", "/api/auth/login", { email: NEW_EMAIL, password: SENHA });
    assert.equal(antes.status, 401);

    const t0 = Date.now();
    const link = await gerar(novoId, "invite");
    assert.equal(link.status, 200, JSON.stringify(link.body));
    assert.equal(link.body.kind, "invite");
    assert.match(link.body.url, /^https:\/\/painel\.teste\.invalid\/definir-senha#t=[\w-]+\.[\w-]+\.[\w-]+$/);
    const venceEm = Date.parse(link.body.expiresAt) - t0;
    assert.ok(venceEm > 71 * 3600_000 && venceEm <= 72 * 3600_000 + 5000, `prazo ${venceEm}`);
    const token = tokenDe(link.body.url);

    const check = await call("POST", "/api/auth/access-link/check", { token });
    assert.equal(check.status, 200);
    assert.deepEqual(check.body, { kind: "invite", name: "Cliente Novo" });

    const curta = await call("POST", "/api/auth/access-link/use", { token, password: "curta" });
    assert.equal(curta.status, 400);

    const usar = await call("POST", "/api/auth/access-link/use", { token, password: SENHA });
    assert.equal(usar.status, 200);
    assert.deepEqual(usar.body, { ok: true });

    const login = await call("POST", "/api/auth/login", { email: NEW_EMAIL, password: SENHA });
    assert.equal(login.status, 200);

    // Mesmo link de novo: 410 no check e no use; a senha não muda
    const denovo = await call("POST", "/api/auth/access-link/check", { token });
    assert.equal(denovo.status, 410);
    assert.deepEqual(denovo.body, LINK_INVALID);
    const reuso = await call("POST", "/api/auth/access-link/use", { token, password: "outra-senha-999999" });
    assert.equal(reuso.status, 410);
    assert.deepEqual(reuso.body, LINK_INVALID);
    const ainda = await call("POST", "/api/auth/login", { email: NEW_EMAIL, password: SENHA });
    assert.equal(ainda.status, 200);
  });

  test("link novo anula o anterior; usar dois ao mesmo tempo, só um passa", async () => {
    const a = await gerar(S.collab, "reset");
    const b = await gerar(S.collab, "reset");
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    const antigo = await call("POST", "/api/auth/access-link/check", { token: tokenDe(a.body.url) });
    assert.equal(antigo.status, 410);
    assert.deepEqual(antigo.body, LINK_INVALID);
    const novo = await call("POST", "/api/auth/access-link/check", { token: tokenDe(b.body.url) });
    assert.equal(novo.status, 200);
    assert.equal(novo.body.kind, "reset");

    const t = tokenDe(b.body.url);
    const [r1, r2] = await Promise.all([
      call("POST", "/api/auth/access-link/use", { token: t, password: "senha-um-1234567" }),
      call("POST", "/api/auth/access-link/use", { token: t, password: "senha-dois-123456" }),
    ]);
    assert.deepEqual([r1.status, r2.status].sort(), [200, 410]);
  });

  test("gerar link derruba as sessões da pessoa", async () => {
    const { env } = await import("../../config/env.js");
    const jwt = (await import("jsonwebtoken")).default;
    const u = await prisma.user.findUniqueOrThrow({ where: { id: S.collab }, select: { sessionVersion: true } });
    tokens.collabSessao = jwt.sign({ sub: S.collab, sv: u.sessionVersion }, env.JWT_ACCESS_SECRET, { algorithm: "HS256", expiresIn: 600 });
    assert.equal((await call("GET", "/api/auth/me", undefined, "collabSessao")).status, 200);
    assert.equal((await gerar(S.collab, "reset")).status, 200);
    assert.equal((await call("GET", "/api/auth/me", undefined, "collabSessao")).status, 401);
  });

  test("usuário inativo: link dá 410 e gerar dá 400", async () => {
    const r = await gerar(S.collab, "invite");
    assert.equal(r.status, 200);
    await prisma.user.update({ where: { id: S.collab }, data: { isActive: false } });
    try {
      const check = await call("POST", "/api/auth/access-link/check", { token: tokenDe(r.body.url) });
      assert.equal(check.status, 410);
      assert.deepEqual(check.body, LINK_INVALID);
      const use = await call("POST", "/api/auth/access-link/use", { token: tokenDe(r.body.url), password: SENHA });
      assert.equal(use.status, 410);
    } finally {
      await prisma.user.update({ where: { id: S.collab }, data: { isActive: true } });
    }
    assert.equal((await gerar(S.inativo)).status, 400);
  });

  test("papéis fora da lista, a si mesmo e outra organização", async () => {
    for (const id of [S.owner, S.gestor]) {
      assert.equal((await gerar(id)).status, 400, id);
    }
    // ADMIN da mesma organização como alvo
    await prisma.user.create({ data: { id: `${P}-admin3`, email: `${P}-admin3@teste.invalid`, name: "a3", passwordHash: "x" } });
    await prisma.organizationMember.create({ data: { organizationId: S.org, userId: `${P}-admin3`, role: "ADMIN" } });
    try {
      assert.equal((await gerar(`${P}-admin3`, "reset", "admin")).status, 400);
    } finally {
      await prisma.organizationMember.deleteMany({ where: { userId: `${P}-admin3` } });
      await prisma.user.delete({ where: { id: `${P}-admin3` } });
    }
    const self = await gerar(S.admin, "reset", "admin");
    assert.equal(self.status, 400);
    const outraOrg = await gerar(S.collab, "invite", "admin2");
    assert.equal(outraOrg.status, 404);
    assert.equal((await call("POST", `/api/admin/users/${S.collab}/access-link`, { kind: "outro" }, "admin")).status, 400);
    // Sem login a rota de admin fecha
    assert.equal((await call("POST", `/api/admin/users/${S.collab}/access-link`, { kind: "invite" })).status, 401);
    // COLLABORATOR logado não gera link
    const { env } = await import("../../config/env.js");
    const jwt = (await import("jsonwebtoken")).default;
    const u = await prisma.user.findUniqueOrThrow({ where: { id: S.collab }, select: { sessionVersion: true } });
    tokens.collabAgora = jwt.sign({ sub: S.collab, sv: u.sessionVersion }, env.JWT_ACCESS_SECRET, { algorithm: "HS256", expiresIn: 600 });
    assert.equal((await gerar(S.collab, "invite", "collabAgora")).status, 403);
  });

  test("criar sem senha só vale para CLIENT e COLLABORATOR", async () => {
    const r = await call("POST", "/api/admin/users", { name: "Gestor Sem Senha", email: `${P}-gs@teste.invalid`, role: "GESTOR" }, "admin");
    assert.equal(r.status, 400);
    assert.equal(await prisma.user.count({ where: { email: `${P}-gs@teste.invalid` } }), 0);
  });

  test("token de sessão não vale como link; link não vale como sessão; adulterado dá 410", async () => {
    const sessao = await call("POST", "/api/auth/access-link/check", { token: tokens.admin });
    assert.equal(sessao.status, 410);
    assert.deepEqual(sessao.body, LINK_INVALID);

    const r = await gerar(S.collab, "invite");
    const t = tokenDe(r.body.url);
    tokens.link = t;
    assert.equal((await call("GET", "/api/auth/me", undefined, "link")).status, 401);
    const me = await fetch(base + "/api/auth/me", { headers: { cookie: `access_token=${t}` } });
    assert.equal(me.status, 401);

    const [h, p, s] = t.split(".");
    const payload = JSON.parse(Buffer.from(p, "base64url").toString());
    payload.pur = "reset";
    const trocado = [h, Buffer.from(JSON.stringify(payload)).toString("base64url"), s].join(".");
    for (const ruim of [trocado, `${t}x`, "", "lixo", undefined]) {
      const c = await call("POST", "/api/auth/access-link/check", { token: ruim });
      assert.equal(c.status, 410);
      assert.deepEqual(c.body, LINK_INVALID);
    }
  });

  test("nenhum token nem URL vai para o log; a auditoria tem os três eventos", () => {
    assert.ok(segredos.length > 0);
    const tudo = logs.join("\n");
    for (const s of segredos) assert.equal(tudo.includes(s), false, "token ou URL no log");
    assert.equal(tudo.includes("definir-senha"), false);
    assert.match(tudo, /auth\.link\.created/);
    assert.match(tudo, /auth\.link\.used/);
    assert.match(tudo, /auth\.link\.refused/);
  });
});
