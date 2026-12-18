/**
 * IG.7b/2 (revisão): rotas do link rastreado e da lista de domínios pelo app inteiro (buildApp): login por cookie,
 * papéis, escopo, limite por IP, chave desligada e o log HTTP de verdade (req.log do requestId). Nada chama a Meta.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/routes/automationsLinks.routes.db.test.ts
 */
import { test, after, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import bcrypt from "bcryptjs";
import { assertTestDatabase } from "../test/dbGuard.js";
import { novaFabrica } from "../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const f = enabled ? novaFabrica() : null;
const SENHA = "Senha-de-teste-123";
const ENV = ["IG_FLOW_STEPS_V1B_ENABLED", "IG_FLOW_STEPS_V1_ENABLED"] as const;
const guardado = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const orgs = new Set<string>();
let seq = 0;

type Prisma = (typeof import("../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../services/db.js")).prisma;
}

const ligar = () => {
  process.env.IG_FLOW_STEPS_V1_ENABLED = "1";
  process.env.IG_FLOW_STEPS_V1B_ENABLED = "1";
};
afterEach(() => {
  for (const k of ENV) {
    if (guardado[k] === undefined) delete process.env[k];
    else process.env[k] = guardado[k];
  }
});

after(async () => {
  if (!f) return;
  const p = await db();
  const like = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM automation_link_clicks WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_runs WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_links WHERE client_id LIKE ${like}`;
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = NULL WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_flow_versions WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_flows WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM channel_contacts WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_allowed_domains WHERE organization_id = ANY(${[...orgs]}::text[])`;
  await f.limpar();
  await p.$disconnect();
});

async function comServidor(fn: (url: string) => Promise<void>): Promise<void> {
  assertTestDatabase(process.env.DATABASE_URL);
  const { buildApp } = await import("../app.js");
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
  assert.equal(r.status, 200, `login ${email}`);
  return r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
}

async function pessoa(role: string, o: { clientIds?: string[]; organizationId?: string }) {
  return f!.usuario({ role, clientIds: o.clientIds ?? [], organizationId: o.organizationId, extra: { passwordHash: await bcrypt.hash(SENHA, 4) } });
}

/** Link gravado como a publicação grava, com o domínio liberado e o fluxo no ar. */
async function linkNoAr() {
  const p = await db();
  const cli = await f!.cliente();
  orgs.add(cli.organizationId);
  const n = ++seq;
  const conta = `${f!.prefixo}-ca-${n}`;
  const flow = `${f!.prefixo}-fl-${n}`;
  const versao = `${flow}-v1`;
  const contato = `${f!.prefixo}-ct-${n}`;
  const run = `${f!.prefixo}-run-${n}`;
  const { novoTokenLink, urlRastreada } = await import("../modules/automations/linkRastreado.js");
  const token = novoTokenLink();
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${conta}, 'instagram', ${`79${Date.now()}${n}`}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'instagram', 'instagram')`;
  await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name, status)
    VALUES (${flow}, ${cli.id}, ${cli.organizationId}, ${conta}, 'fluxo', 'no_ar')`;
  await p.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash, published_at)
    VALUES (${versao}, ${flow}, ${cli.id}, ${cli.organizationId}, 1, 1, '{"nos":[]}'::jsonb, 'h1', now())`;
  await p.$executeRaw`INSERT INTO channel_contacts (id, channel_account_id, client_id, organization_id, channel, external_id)
    VALUES (${contato}, ${conta}, ${cli.id}, ${cli.organizationId}, 'instagram', '5550100200300')`;
  await p.$executeRaw`INSERT INTO automation_runs (id, client_id, organization_id, flow_id, flow_version_id, channel_account_id, channel_contact_id, status, updated_at)
    VALUES (${run}, ${cli.id}, ${cli.organizationId}, ${flow}, ${versao}, ${conta}, ${contato}, 'concluida', now())`;
  await p.$executeRaw`INSERT INTO automation_links (id, client_id, organization_id, flow_id, flow_version_id, node_id, token, destination_url)
    VALUES (${`${f!.prefixo}-lk-${n}`}, ${cli.id}, ${cli.organizationId}, ${flow}, ${versao}, 'm1', ${token}, 'https://loja.exemplo.com.br/p')`;
  await p.$executeRaw`INSERT INTO automation_allowed_domains (id, organization_id, domain) VALUES (${`${f!.prefixo}-dom-${n}`}, ${cli.organizationId}, 'exemplo.com.br')`;
  const caminho = new URL(urlRastreada(token, run, { ...process.env, PUBLIC_BASE_URL: "https://painel.exemplo.com" })).pathname;
  return { cli, token, run, caminho, sig: caminho.split(".").at(-1)! };
}

/** Captura tudo o que o app loga (req.log é filho do logger; o handler loga direto). */
async function capturarLogs() {
  const { logger } = await import("../utils/logger.js");
  const linhas: unknown[] = [];
  const falso: Record<string, unknown> = {};
  for (const lvl of ["trace", "debug", "info", "warn", "error", "fatal"]) falso[lvl] = (...a: unknown[]) => void linhas.push(a);
  falso.child = () => falso;
  const mocks = [
    mock.method(logger, "child", () => falso),
    ...["info", "warn", "error"].map((lvl) => mock.method(logger, lvl as "info", (...a: unknown[]) => void linhas.push(a))),
  ];
  return { linhas, restaurar: () => mocks.forEach((m) => m.mock.restore()) };
}

test("F1: log HTTP do app inteiro mascara token, execução e assinatura (302, 404 e caminho malformado)", { skip }, async () => {
  ligar();
  const l = await linkNoAr();
  const cap = await capturarLogs();
  try {
    await comServidor(async (url) => {
      const r = await fetch(`${url}${l.caminho}`, { redirect: "manual", headers: { "user-agent": "Mozilla/5.0 Instagram" } });
      assert.equal(r.status, 302);
      assert.equal(r.headers.get("location"), "https://loja.exemplo.com.br/p");
      assert.equal(r.headers.get("cache-control"), "no-store");
      assert.equal(r.headers.get("referrer-policy"), "no-referrer");
      assert.equal((await fetch(`${url}/r/${l.token}/quebrado`, { redirect: "manual" })).status, 404);
      // 3 segmentos não é o link (cai no SPA do app), mas o caminho também sai mascarado do log.
      await fetch(`${url}/r/${l.token}/${l.run}.${"A".repeat(22)}/extra`, { redirect: "manual" });
      delete process.env.IG_FLOW_STEPS_V1B_ENABLED;
      assert.equal((await fetch(`${url}${l.caminho}`, { redirect: "manual" })).status, 404);
      await new Promise((r) => setTimeout(r, 50));
    });
  } finally {
    cap.restaurar();
  }
  const tudo = JSON.stringify(cap.linhas);
  for (const segredo of [l.token, l.run, l.sig]) assert.ok(!tudo.includes(segredo), `log com ${segredo.slice(0, 6)}...`);
  const http = cap.linhas.filter((a) => (a as unknown[])[1] === "HTTP Request").map((a) => ((a as unknown[])[0] as { path: string; status: number }));
  assert.deepEqual(http.map((h) => h.path), ["/r/[token]/[ref]", "/r/[token]/[ref]", "/r/[token]/[ref]", "/r/[token]/[ref]"]);
  assert.deepEqual([http[0]!.status, http[1]!.status, http[3]!.status], [302, 404, 404]);
  const [{ n }] = await (await db()).$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM automation_link_clicks WHERE run_id = ${l.run}`;
  assert.equal(n, 1);
});

test("chave desligada: 404 antes do limite por IP (61 pedidos, nenhum 429); ligada, o 61º do minuto recebe 429", { skip }, async () => {
  const l = await linkNoAr();
  await comServidor(async (url) => {
    const off: number[] = [];
    for (let i = 0; i < 61; i++) off.push((await fetch(`${url}${l.caminho}`, { redirect: "manual" })).status);
    assert.deepEqual([...new Set(off)], [404]);
    ligar();
    const on: number[] = [];
    for (let i = 0; i < 61; i++) on.push((await fetch(`${url}${l.caminho}`, { redirect: "manual", headers: { "user-agent": "facebookexternalhit/1.1" } })).status);
    assert.equal(on.at(-1), 429);
    const antes = on.slice(0, on.indexOf(429));
    assert.ok(antes.length > 0 && antes.every((s) => s === 302), JSON.stringify(on.slice(0, 5)));
  });
});

test("lista de domínios: login, papéis, escopo e organização pelo pipeline (401, 403, 404 da chave, DELETE de outra org)", { skip }, async () => {
  ligar();
  const cliA = await f!.cliente();
  const cliB = await f!.cliente();
  orgs.add(cliA.organizationId);
  orgs.add(cliB.organizationId);
  const donoA = await pessoa("OWNER", { organizationId: cliA.organizationId });
  const adminA = await pessoa("ADMIN", { organizationId: cliA.organizationId });
  const gestorA = await pessoa("GESTOR", { clientIds: [cliA.id] });
  const colabA = await pessoa("COLLABORATOR", { organizationId: cliA.organizationId });
  const donoB = await pessoa("OWNER", { organizationId: cliB.organizationId });
  await comServidor(async (url) => {
    const api = (cookie: string | null, method: string, path = "", body?: unknown) =>
      fetch(`${url}/api/automations/link-domains${path}`, {
        method,
        headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    assert.equal((await api(null, "GET")).status, 401);
    const cA = await logar(url, donoA.email as string);
    const cAdm = await logar(url, adminA.email as string);
    const cG = await logar(url, gestorA.email as string);
    const cC = await logar(url, colabA.email as string);
    const cB = await logar(url, donoB.email as string);

    const criado = await api(cA, "POST", "", { domain: "Exemplo.com.br" });
    assert.equal(criado.status, 201);
    const { id } = (await criado.json()) as { id: string };
    assert.equal((await api(cAdm, "POST", "", { domain: "café.exemplo.com" })).status, 201);
    for (const domain of ["https://exemplo.com.br", "exemplo.com.br/x", "bit.ly", "exemplo"]) {
      assert.equal((await api(cA, "POST", "", { domain })).status, 400, domain);
    }
    const lista = (await (await api(cA, "GET")).json()) as { dominios: Array<{ dominio: string }> };
    assert.deepEqual(lista.dominios.map((d) => d.dominio), ["exemplo.com.br", "xn--caf-dma.exemplo.com"]);
    assert.equal((await api(cG, "GET")).status, 403, "restrito a cliente");
    assert.equal((await api(cC, "GET")).status, 403, "papel sem permissão");
    assert.equal((await api(cC, "POST", "", { domain: "x.exemplo.com" })).status, 403);
    // Outra organização não vê nem apaga.
    assert.deepEqual(((await (await api(cB, "GET")).json()) as { dominios: unknown[] }).dominios, []);
    assert.equal((await api(cB, "DELETE", `/${id}`)).status, 404);
    const [{ n }] = await (await db()).$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM automation_allowed_domains WHERE id = ${id}`;
    assert.equal(n, 1);
    assert.equal((await api(cA, "DELETE", `/${id}`)).status, 200);
    delete process.env.IG_FLOW_STEPS_V1B_ENABLED;
    assert.equal((await api(cA, "GET")).status, 404, "chave desligada");
  });
});
