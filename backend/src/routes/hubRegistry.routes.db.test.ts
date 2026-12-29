/**
 * HUB.14 com banco, pelo app inteiro: chave desligada, login, papéis, isolamento por organização, visão do gestor,
 * formatos do número, conflitos, grupo econômico e desempenho com 2.000 unidades.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/routes/hubRegistry.routes.db.test.ts
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import bcrypt from "bcryptjs";
import { assertTestDatabase } from "../test/dbGuard.js";
import { novaFabrica } from "../test/factory.js";
import * as reg from "../modules/hub/registry/registry.store.js";
import { eraseHubRegistryClient } from "../modules/hub/registry/registry.erase.js";
import { listarConflitos, quemEhODono } from "../modules/hub/registry/identityIndex.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const SENHA = "Senha-de-teste-123";
const ENV = ["HUB_REGISTRY_ENABLED", "HUB_DISABLED"] as const;
const guardado = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const fabricas: Array<ReturnType<typeof novaFabrica>> = [];
const criados: string[] = [];

type P = (typeof import("../services/db.js"))["prisma"];
async function db(): Promise<P> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../services/db.js")).prisma;
}

after(async () => {
  for (const k of ENV) { if (guardado[k] === undefined) delete process.env[k]; else process.env[k] = guardado[k]; }
  if (!enabled) return;
  const p = await db();
  await p.$transaction(async (tx) => { for (const id of criados) await eraseHubRegistryClient(tx, id); }, { timeout: 60_000 });
  for (const f of fabricas) await f.limpar();
  await p.$disconnect();
});

function fabrica() {
  const f = novaFabrica();
  fabricas.push(f);
  return f;
}

async function cliente(f: ReturnType<typeof novaFabrica>, org: { id: string }, name: string) {
  const c = await f.cliente(org, { name });
  criados.push(c.id);
  return { id: c.id, name, scope: { organizationId: org.id, clientId: c.id } };
}

async function loja(p: P, s: reg.HubScope, name: string, numero: string, extra: Partial<reg.IdentityInput> = {}) {
  const unit = await reg.createUnit(p, s, { name });
  await reg.upsertIdentity(p, s, { unitId: unit.id, kind: "WHATSAPP", value: numero, trust: 40, bestSource: "CONFIRMADO_GESTOR", ...extra });
  return unit;
}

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
const chamar = async (url: string, cookie: string | null, method: string, path: string, body?: unknown) => {
  const r = await fetch(`${url}${path}`, { method, headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, cache: r.headers.get("cache-control"), json: (await r.json().catch(() => ({}))) as any };
};

test("rotas: chave, login, papéis, isolamento entre organizações, visão do gestor, formatos e conflitos", { skip }, async () => {
  const p = await db();
  const f = fabrica();
  const org = await f.organizacao();
  const outra = await f.organizacao();
  const norte = await cliente(f, org, "Loja Norte Ltda");
  const sul = await cliente(f, org, "Loja Sul Ltda");
  const alheia = await cliente(f, outra, "Loja de Outra Agência");
  const unidadeNorte = await loja(p, norte.scope, "Norte Centro", "(71) 99999-1401");
  await reg.upsertIdentity(p, norte.scope, { unitId: unidadeNorte.id, kind: "PHONE", value: "71999991401", trust: 20, bestSource: "MIGRADO_CLIENT" });
  await loja(p, alheia.scope, "Alheia", "(71) 99999-1401", { trust: 90 });
  await loja(p, alheia.scope, "Alheia 2", "(71) 99999-1402", { trust: 90 });
  await loja(p, norte.scope, "Norte Praia", "(71) 99999-1403");
  await loja(p, sul.scope, "Sul Centro", "(71) 99999-1403");

  const pessoa = async (role: string, organizationId: string, clientIds: string[] = [], modules?: string[]) =>
    f.usuario({ role, organizationId, clientIds, modules, extra: { passwordHash: await bcrypt.hash(SENHA, 4) } });
  const dono = await pessoa("OWNER", org.id);
  const gestorSul = await pessoa("GESTOR", org.id, [sul.id], ["traffic"]);
  const colab = await pessoa("COLLABORATOR", org.id, [norte.id], ["traffic", "crm"]);
  const clienteUser = await pessoa("CLIENT", org.id, [norte.id], ["traffic"]);
  const donoOutra = await pessoa("OWNER", outra.id);

  await comServidor(async (url) => {
    const [cD, cG, cC, cK, cO] = await Promise.all([dono, gestorSul, colab, clienteUser, donoOutra].map((u) => logar(url, u.email as string)));
    const numero = (c: string | null, n: unknown, path = "/api/hub/registry/numero") => chamar(url, c, "POST", path, { numero: n });
    const conflitos = (c: string | null) => chamar(url, c, "GET", "/api/hub/registry/conflitos");

    // desligada (padrão): 404 com ou sem login, em qualquer caixa; HUB_DISABLED vence a chave
    delete process.env.HUB_DISABLED;
    delete process.env.HUB_REGISTRY_ENABLED;
    for (const r of [await numero(cD, "71999991401"), await numero(null, "71999991401"), await conflitos(cD), await conflitos(cG), await numero(cD, "71999991401", "/api/hub/Registry/NUMERO")]) {
      assert.deepEqual([r.status, r.json.code], [404, "NOT_FOUND"]);
    }
    process.env.HUB_REGISTRY_ENABLED = "1";
    process.env.HUB_DISABLED = "1";
    assert.equal((await numero(cD, "71999991401")).status, 404);
    delete process.env.HUB_DISABLED;

    assert.equal((await numero(null, "71999991401")).status, 401);
    for (const c of [cC, cK]) {
      assert.equal((await numero(c, "71999991401")).status, 403, "cliente e atendente não consultam");
      assert.equal((await conflitos(c)).status, 403);
    }
    const invalido = await numero(cD, "12345");
    assert.deepEqual([invalido.status, invalido.json.code], [400, "INVALID_NUMBER"]);
    assert.equal((await numero(cD, 71999991401)).status, 400);

    // o mesmo número escrito de vários jeitos acha a mesma loja; a outra organização não aparece
    for (const n of ["(71) 99999-1401", "+55 71 99999-1401", "5571999991401", "71 9999-1401", "https://wa.me/5571999991401"]) {
      const r = await numero(cD, n);
      assert.equal(r.status, 200, n);
      assert.equal(r.cache, "no-store");
      assert.deepEqual([r.json.situacao, r.json.numero, r.json.outrosClientes], ["UM_DONO", "+5571999991401", 0], n);
      assert.deepEqual(r.json.donos.map((d: any) => [d.cliente, d.loja, d.canais, d.nivel]), [["Loja Norte Ltda", "Norte Centro", ["WHATSAPP", "PHONE"], 40]]);
      assert.ok(!JSON.stringify(r.json).includes(alheia.id) && !JSON.stringify(r.json).includes("Alheia"));
    }
    // número que só a outra organização tem: sem dono, sem pista nenhuma
    const so = await numero(cD, "71999991402");
    assert.deepEqual([so.json.situacao, so.json.donos, so.json.outrosClientes, so.json.anteriores, so.json.negadoPor], ["SEM_DONO", [], 0, [], []]);
    assert.deepEqual((await numero(cO, "71999991401")).json.donos.map((d: any) => d.cliente), ["Loja de Outra Agência"]);

    // gestor do Sul: sabe que o número é de outro cliente da agência, sem o nome
    const g1 = await numero(cG, "71999991401");
    assert.deepEqual([g1.json.situacao, g1.json.donos, g1.json.outrosClientes], ["UM_DONO", [], 1]);
    assert.ok(!JSON.stringify(g1.json).includes("Norte") && !JSON.stringify(g1.json).includes(norte.id));
    const g2 = await numero(cG, "71999991403");
    assert.deepEqual([g2.json.situacao, g2.json.donos.map((d: any) => d.loja), g2.json.outrosClientes], ["CONFLITO", ["Sul Centro"], 1]);
    assert.ok(!JSON.stringify(g2.json).includes("Norte"));

    const todos = await conflitos(cD);
    assert.equal(todos.cache, "no-store");
    assert.deepEqual([todos.json.temMais, todos.json.conflitos.map((c: any) => [c.tipo, c.valor, c.donos.map((d: any) => d.cliente).sort(), c.outrosClientes])],
      [false, [["TELEFONE", "+5571999991403", ["Loja Norte Ltda", "Loja Sul Ltda"], 0]]]);
    const doGestor = await conflitos(cG);
    assert.deepEqual(doGestor.json.conflitos.map((c: any) => [c.donos.map((d: any) => d.cliente), c.outrosClientes]), [[["Loja Sul Ltda"], 1]]);
    assert.ok(!JSON.stringify(doGestor.json).includes(norte.id));
    assert.deepEqual((await conflitos(cO)).json.conflitos, []);
  });
});

test("conflitos seguem as mesmas regras da consulta: nível, revogado, negado, grupo, compartilhado e tipos", { skip }, async () => {
  const p = await db();
  const f = fabrica();
  const org = await f.organizacao();
  const a = await cliente(f, org, "Cliente A");
  const b = await cliente(f, org, "Cliente B");
  const escopo = { organizationId: org.id };
  const par = async (numero: string, extraB: Partial<reg.IdentityInput>, extraA: Partial<reg.IdentityInput> = {}) => {
    for (const [s, extra] of [[a.scope, extraA], [b.scope, extraB]] as const) {
      await reg.upsertIdentity(p, s, { kind: "WHATSAPP", value: numero, trust: 40, bestSource: "CONFIRMADO_GESTOR", ...extra });
    }
  };
  await par("(71) 99999-1411", { trust: 10 });
  await par("(71) 99999-1412", { revokedAt: new Date("2026-11-01T00:00:00Z") });
  await par("(71) 99999-1413", {}, { negatedByClientIds: [b.id] });
  await par("(71) 99999-1414", { shared: true }, { shared: true });
  for (const s of [a.scope, b.scope]) await reg.upsertIdentity(p, s, { kind: "PAGE", value: "123456", trust: 20, bestSource: "MIGRADO_CLIENT" });
  // WhatsApp em um e voz no outro é o mesmo número
  await reg.upsertIdentity(p, a.scope, { kind: "WHATSAPP", value: "(71) 99999-1415", trust: 40, bestSource: "CONFIRMADO_GESTOR" });
  await reg.upsertIdentity(p, b.scope, { kind: "PHONE", value: "(71) 99999-1415", trust: 40, bestSource: "CONFIRMADO_GESTOR" });

  const lista = async () => (await listarConflitos(p, escopo)).conflitos.map((c) => `${c.tipo} ${c.valor}`);
  assert.deepEqual(await lista(), ["PAGE 123456", "TELEFONE +5571999991415"]);
  for (const [n, s] of [["1411", "UM_DONO"], ["1412", "UM_DONO"], ["1413", "UM_DONO"], ["1414", "COMPARTILHADO"], ["1415", "CONFLITO"]] as const) {
    assert.equal((await quemEhODono(p, escopo, `71 99999-${n}`))!.situacao, s, n);
  }
  const anterior = (await quemEhODono(p, escopo, "71 99999-1412"))!;
  assert.deepEqual(anterior.anteriores.map((x) => [x.cliente, x.revogadoEm.toISOString()]), [["Cliente B", "2026-11-01T00:00:00.000Z"]]);
  assert.deepEqual((await quemEhODono(p, escopo, "71 99999-1413"))!.negadoPor.map((x) => x.cliente), ["Cliente B"]);
  // usuário restrito sem cliente nenhum não recebe conflito nem nome
  assert.deepEqual((await listarConflitos(p, { ...escopo, clientIds: [] })).conflitos, []);
  assert.deepEqual((await quemEhODono(p, { ...escopo, clientIds: [] }, "71 99999-1415"))!.donos, []);
  assert.deepEqual((await listarConflitos(p, escopo, 2)).conflitos, []);

  await reg.createEconomicGroup(p, org.id, { name: "Rede", clientIds: [a.id, b.id] });
  assert.deepEqual(await lista(), []);
  assert.equal((await quemEhODono(p, escopo, "71 99999-1415"))!.situacao, "MESMO_GRUPO");
});

test("desempenho: 2.000 unidades, mediana da consulta abaixo de 50 ms e pelo índice", { skip }, async () => {
  const p = await db();
  const f = fabrica();
  const org = await f.organizacao();
  const clientes = [];
  for (let i = 0; i < 40; i++) clientes.push(await cliente(f, org, `Rede ${i}`));
  const unidades: any[] = [];
  const identidades: any[] = [];
  for (let u = 0; u < 2000; u++) {
    const c = clientes[u % 40];
    const unitId = `${f.prefixo}-u${u}`;
    // uma unidade em cada 100 repete o número da anterior (que é de outro cliente): 20 conflitos
    const n = `71 98${String(u % 100 === 99 ? u - 1 : u).padStart(3, "0").slice(-3)}-${String(Math.floor((u % 100 === 99 ? u - 1 : u) / 1000)).padStart(4, "0")}`;
    const chave = `M5571${n.replace(/\D/g, "").slice(3)}`;
    unidades.push({ id: unitId, organizationId: org.id, clientId: c.id, name: `Unidade ${u}` });
    for (const kind of ["WHATSAPP", "PHONE"]) {
      identidades.push({ organizationId: org.id, clientId: c.id, unitId, kind, valueNorm: chave, displayValue: `+55719${chave.slice(5)}`, trust: 40, bestSource: "CONFIRMADO_GESTOR" });
    }
    identidades.push({ organizationId: org.id, clientId: c.id, unitId, kind: "PAGE", valueNorm: `pag-${u}`, trust: 20, bestSource: "MIGRADO_CLIENT" });
  }
  await p.hubStoreUnit.createMany({ data: unidades });
  await p.hubIdentity.createMany({ data: identidades });
  await p.$executeRawUnsafe("ANALYZE hub_identities");
  await p.$executeRawUnsafe("ANALYZE hub_store_units");

  const escopo = { organizationId: org.id };
  await quemEhODono(p, escopo, "71 98000-0000"); // aquece a conexão
  const tempos: number[] = [];
  for (let i = 0; i < 100; i++) {
    const u = (i * 19) % 2000;
    const numero = `71 98${String(u).padStart(3, "0").slice(-3)}-${String(Math.floor(u / 1000)).padStart(4, "0")}`;
    const t = performance.now();
    const r = await quemEhODono(p, escopo, numero);
    tempos.push(performance.now() - t);
    if (u % 100 !== 99) assert.ok(r!.donos.length >= 1, numero);
  }
  tempos.sort((x, y) => x - y);
  const t0 = performance.now();
  const c = await listarConflitos(p, escopo);
  const msConflitos = performance.now() - t0;
  console.log(`HUB.14: 2.000 unidades, 100 consultas: mediana ${tempos[50].toFixed(1)} ms, p95 ${tempos[94].toFixed(1)} ms, máx ${tempos[99].toFixed(1)} ms; conflitos ${msConflitos.toFixed(1)} ms`);
  assert.equal(c.conflitos.length, 20);
  // A meta de 50 ms vale para a consulta típica (mediana). A VPS dos testes é compartilhada e carregada: a cauda
  // mede a fila de CPU, então o p95 só tem um teto folgado contra regressão. O índice é conferido no EXPLAIN.
  assert.ok(tempos[49] < 50, `mediana ${tempos[49]} ms`);
  assert.ok(tempos[94] < 500, `p95 ${tempos[94]} ms`);

  const plano = await p.$queryRawUnsafe<Array<{ "QUERY PLAN": string }>>(
    `EXPLAIN SELECT * FROM hub_identities WHERE organization_id = '${org.id}' AND kind IN ('WHATSAPP','PHONE') AND value_norm = 'M557180000000'`,
  );
  assert.match(plano.map((l) => l["QUERY PLAN"]).join("\n"), /hub_identities_valor_cliente_key/);
});
