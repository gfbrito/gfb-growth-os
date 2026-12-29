/**
 * HUB.20 com banco, pelo app inteiro (buildApp, login por cookie): registro e confirmação semanal, papéis e isolamento
 * por organização, por carteira do gestor e por módulo.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/routes/hubEpisodes.routes.db.test.ts
 */
import { test, after } from "node:test";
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
const ENV = ["HUB_BASELINE_ENABLED", "HUB_DISABLED"] as const;
const guardado = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const orgs: string[] = [];

async function db() {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../services/db.js")).prisma;
}

after(async () => {
  for (const k of ENV) { if (guardado[k] === undefined) delete process.env[k]; else process.env[k] = guardado[k]; }
  if (!f) return;
  const p = await db();
  await p.hubEpisodeLedger.deleteMany({ where: { organizationId: { in: orgs } } });
  await p.hubEpisodeWeekly.deleteMany({ where: { organizationId: { in: orgs } } });
  await p.adsAccount.deleteMany({ where: { clientId: { startsWith: f.prefixo } } });
  await f.limpar();
  await p.$disconnect();
});

async function comServidor(fn: (url: string) => Promise<void>): Promise<void> {
  assertTestDatabase(process.env.DATABASE_URL);
  const { buildApp } = await import("../app.js");
  const server = http.createServer(buildApp());
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try { await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`); }
  finally { await new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); }); }
}
async function logar(url: string, email: string): Promise<string> {
  const r = await fetch(`${url}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: SENHA }) });
  assert.equal(r.status, 200, `login ${email}`);
  return r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
}
async function pessoa(role: string, o: { clientIds?: string[]; organizationId: string; modules?: string[] }) {
  return f!.usuario({ role, clientIds: o.clientIds ?? [], modules: o.modules, organizationId: o.organizationId, extra: { passwordHash: await bcrypt.hash(SENHA, 4) } });
}
const chamar = async (url: string, cookie: string, method: string, path: string, body?: unknown) => {
  const r = await fetch(`${url}${path}`, { method, headers: { "content-type": "application/json", cookie }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, json: (await r.json().catch(() => ({}))) as any };
};

test("HUB.20 rotas: chave, registro, papéis, carteira, organização, conta de anúncio e semana", { skip }, async () => {
  const p = await db();
  const cliA: any = await f!.cliente();
  const cliA2: any = await f!.cliente({ id: cliA.organizationId });
  const cliB: any = await f!.cliente();
  orgs.push(cliA.organizationId, cliB.organizationId);
  await p.adsAccount.create({ data: { clientId: cliA.id, adAccountId: "act_a" } });
  await p.adsAccount.create({ data: { clientId: cliA2.id, adAccountId: "act_a2" } });
  const gestor = await pessoa("GESTOR", { organizationId: cliA.organizationId, clientIds: [cliA.id], modules: ["traffic"] });
  const semTrafego = await pessoa("GESTOR", { organizationId: cliA.organizationId, clientIds: [cliA.id], modules: ["reports"] });
  const colab = await pessoa("COLLABORATOR", { organizationId: cliA.organizationId, clientIds: [cliA.id], modules: ["traffic"] });
  const dono = await pessoa("CLIENT", { organizationId: cliA.organizationId, clientIds: [cliA.id], modules: ["traffic"] });
  const donoB = await pessoa("OWNER", { organizationId: cliB.organizationId });

  await comServidor(async (url) => {
    const [cG, cS, cC, cK, cB] = [
      await logar(url, gestor.email), await logar(url, semTrafego.email), await logar(url, colab.email),
      await logar(url, dono.email), await logar(url, donoB.email),
    ];
    const corpo = { clientId: cliA.id, categoria: "SALDO_PAGAMENTO", comoDescobri: "CLIENTE", corrigido: false };
    const registrar = (c: string, extra: object = {}, path = "/api/hub/episodes") => chamar(url, c, "POST", path, { ...corpo, ...extra });
    const semana = (c: string, answer?: unknown) =>
      chamar(url, c, answer === undefined ? "GET" : "POST", "/api/hub/episodes/weekly", answer === undefined ? undefined : { answer });
    const gravados = () => p.hubEpisodeLedger.count({ where: { organizationId: { in: orgs } } });

    delete process.env.HUB_DISABLED;
    delete process.env.HUB_BASELINE_ENABLED;
    assert.equal((await registrar(cG)).status, 404);
    assert.equal((await registrar(cG, {}, "/api/Hub/episodes")).status, 404, "caixa diferente não fura a chave");
    assert.equal((await registrar(cB, { clientId: cliB.id }, "/api/Hub/Episodes")).status, 404);
    assert.equal((await semana(cG, "NADA")).status, 404);
    assert.equal(await gravados(), 0);

    process.env.HUB_BASELINE_ENABLED = "1";
    const criado = await registrar(cG, { adAccountId: "act_a", chaveEnvio: "rota-envio-1" });
    assert.equal(criado.status, 201, JSON.stringify(criado.json));
    assert.equal(criado.json.episode.clientId, cliA.id);
    assert.equal(criado.json.episode.category, "SALDO");
    const outraVez = await registrar(cG, { adAccountId: "act_a", chaveEnvio: "rota-envio-1" });
    assert.deepEqual([outraVez.status, outraVez.json.repetido, outraVez.json.episode.id], [200, true, criado.json.episode.id]);
    assert.deepEqual([(await registrar(cG, { adAccountId: "act_a2" })).json.code, (await registrar(cG, { categoria: "X" })).json.code], ["INVALID_AD_ACCOUNT", "INVALID_CATEGORY"]);

    // carteira do gestor, módulo, papel e organização
    assert.equal((await registrar(cG, { clientId: cliA2.id })).status, 403);
    assert.equal((await registrar(cG, { clientId: cliB.id })).status, 403);
    assert.equal((await registrar(cS)).status, 403);
    assert.equal((await registrar(cC)).status, 403);
    assert.equal((await registrar(cK)).status, 403);
    assert.equal((await registrar(cB)).status, 404);
    for (const c of [cC, cK]) assert.equal((await semana(c, "NADA")).status, 403);
    assert.equal(await gravados(), 1);

    // semana: cada um vê a sua; o gestor sem o módulo de tráfego também confirma
    assert.equal((await semana(cG)).json.answer, null);
    assert.equal((await semana(cG, "TALVEZ")).json.code, "INVALID_ANSWER");
    assert.equal((await semana(cG, "REGISTREI")).json.answer, "REGISTREI");
    assert.equal((await semana(cG)).json.answer, "REGISTREI");
    assert.equal((await semana(cB)).json.answer, null);
    assert.equal((await semana(cS, "NADA")).json.answer, "NADA");

    process.env.HUB_DISABLED = "1";
    assert.equal((await registrar(cG)).status, 404);
    assert.equal((await semana(cG)).status, 404);
  });
});
