/**
 * GT.6a no Postgres de teste: registrarEvento() grava as colunas da GT.5 com redaction; a meta (PUT /config)
 * e a trilha vão na mesma transação; trilha fora = meta não muda e pausa não acontece; desligada = igual;
 * permissão inalterada. Meta sempre falsa. Sem ALLOW_DB_TESTS=1 pula.
 * As linhas de governance_events ficam no banco de teste (a tabela não deixa apagar): target e request_id com prefixo único.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { randomBytes } from "node:crypto";
import { assertTestDatabase } from "./dbGuard.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const P = `gt6a${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
const ORG = `${P}-org`;
const CLI = `${P}-cli`;
const NUM = String(Date.now()).slice(-9);
const CONTA = `act_${NUM}`;
const CAMP = `9${NUM}`;
const ORIGINAL = process.env.GOV_AUDIT_PERSIST_ENABLED;

/** Padrões que nunca podem aparecer numa linha gravada (T-04-4). */
const SEGREDOS = [/EAA[A-Za-z0-9]{10,}/, /access_token/i, /[\w.+-]+@[\w-]+\.[\w.]+/, /\d{2}\s?9\d{4}-?\d{4}/, /senha|secret/i, /Maria/];

async function db() {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../services/db.js")).prisma;
}

function liga(v: boolean) {
  if (v) process.env.GOV_AUDIT_PERSIST_ENABLED = "1";
  else delete process.env.GOV_AUDIT_PERSIST_ENABLED;
}

async function eventosDe(target: string) {
  return (await db()).$queryRaw<Array<Record<string, any>>>`
    SELECT id, organization_id, client_id, actor_user_id, kind, target, before, after, motivo, result, request_id, actor_role
    FROM governance_events WHERE target = ${target} ORDER BY id`;
}

async function settings() {
  const a = await (await db()).adsAccount.findUniqueOrThrow({ where: { clientId_adAccountId: { clientId: CLI, adAccountId: CONTA } } });
  return a.settings as Record<string, unknown>;
}

after(async () => {
  if (ORIGINAL === undefined) delete process.env.GOV_AUDIT_PERSIST_ENABLED;
  else process.env.GOV_AUDIT_PERSIST_ENABLED = ORIGINAL;
  if (!enabled) return;
  const prisma = await db();
  await prisma.adsAccount.deleteMany({ where: { clientId: CLI } });
  await prisma.client.deleteMany({ where: { id: CLI } });
  await prisma.organization.deleteMany({ where: { id: ORG } });
  await prisma.$disconnect();
});

const SETTINGS_INICIAIS = { tipoResultado: "leads", custoMeta: 10, verbaMes: 1000, metaResultadosMes: 50, observacao: "Maria maria@exemplo.com 11 98765-4321", token: "EAABsbCS1iHgBAKZCZBabcdefghijkl" };

test("prepara organização, cliente e conta", { skip }, async () => {
  const prisma = await db();
  await prisma.organization.create({ data: { id: ORG, name: P, slug: ORG } });
  await prisma.client.create({ data: { id: CLI, organizationId: ORG, name: CLI, slug: CLI, selectedAdAccountIds: [CONTA], createdAt: new Date(), updatedAt: new Date() } });
  await prisma.adsAccount.create({ data: { clientId: CLI, adAccountId: CONTA, settings: SETTINGS_INICIAIS } });
});

// --------------------------------------------------------------------------
// PUT /api/traffic/:clientId/config pela rota real
// --------------------------------------------------------------------------
async function putConfig(user: { id: string; role: string }, body: unknown, reqId: string) {
  const express = (await import("express")).default;
  const { trafficRoutes } = await import("../modules/traffic/traffic.routes.js");
  const { requestIdMiddleware } = await import("../middlewares/requestId.js");
  const app = express();
  app.use(requestIdMiddleware);
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as any).user = { ...user, organizationId: ORG, access: null, growthRole: null };
    next();
  });
  app.use(trafficRoutes);
  const server = app.listen(0);
  await new Promise<void>((r) => server.once("listening", () => r()));
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/traffic/${CLI}/config?conta=${CONTA}`, {
      method: "PUT", headers: { "content-type": "application/json", "x-request-id": reqId }, body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
}

const NOVA = { tipo_resultado: "leads", custo_meta: 12.5, verba_mes: 2000, meta_resultados_mes: 80 };

test("desligada = igual: a meta muda como hoje e nada vai para governance_events", { skip }, async () => {
  liga(false);
  const r = await putConfig({ id: `${P}-u`, role: "ADMIN" }, NOVA, `${P}-off`);
  assert.equal(r.status, 200);
  assert.equal((await settings()).custoMeta, 12.5);
  assert.equal((await eventosDe(`trafego_meta:${CONTA}`)).length, 0);
  // volta ao estado inicial para os próximos testes
  await (await db()).adsAccount.update({ where: { clientId_adAccountId: { clientId: CLI, adAccountId: CONTA } }, data: { settings: SETTINGS_INICIAIS } });
});

test("ligada: PUT /config grava meta + evento (ator, papel, request_id, result ok, antes/depois redigidos)", { skip }, async () => {
  liga(true);
  const r = await putConfig({ id: `${P}-u`, role: "GESTOR" }, NOVA, `${P}-on`);
  assert.equal(r.status, 200);
  assert.equal((await settings()).custoMeta, 12.5);
  const ev = await eventosDe(`trafego_meta:${CONTA}`);
  assert.equal(ev.length, 1);
  const e = ev[0];
  assert.equal(e.kind, "meta");
  assert.equal(e.organization_id, ORG);
  assert.equal(e.client_id, CLI);
  assert.equal(e.actor_user_id, `${P}-u`);
  assert.equal(e.actor_role, "GESTOR");
  assert.equal(e.request_id, `${P}-on`);
  assert.equal(e.result, "ok");
  assert.equal(e.motivo, "ajuste_meta");
  assert.deepEqual(e.before, { conta: CONTA, tipoResultado: "leads", custoMeta: 10, verbaMes: 1000, metaResultadosMes: 50 });
  assert.deepEqual(e.after, { conta: CONTA, tipoResultado: "leads", custoMeta: 12.5, verbaMes: 2000, metaResultadosMes: 80 });
  const linha = JSON.stringify(e, (_k, v) => (typeof v === "bigint" ? String(v) : v));
  for (const re of SEGREDOS) assert.doesNotMatch(linha, re, `vazou ${re}`);
});

test("ligada: reset também vai para a trilha (after = {conta, reset})", { skip }, async () => {
  liga(true);
  const r = await putConfig({ id: `${P}-u`, role: "ADMIN" }, { reset: true }, `${P}-reset`);
  assert.equal(r.status, 200);
  assert.deepEqual(await settings(), {});
  const ev = (await eventosDe(`trafego_meta:${CONTA}`)).find((x) => x.request_id === `${P}-reset`);
  assert.ok(ev);
  assert.deepEqual(ev.after, { conta: CONTA, reset: true });
  assert.equal(ev.motivo, "reset");
  assert.equal(ev.before.custoMeta, 12.5);
});

test("permissão inalterada com a chave ligada: perfil sem edição recebe 403, meta e trilha intocadas", { skip }, async () => {
  liga(true);
  const antes = (await eventosDe(`trafego_meta:${CONTA}`)).length;
  const s0 = await settings();
  for (const role of ["CLIENT", "COLLABORATOR"]) {
    const r = await putConfig({ id: `${P}-c`, role }, NOVA, `${P}-negado`);
    assert.equal(r.status, 403);
  }
  assert.deepEqual(await settings(), s0);
  assert.equal((await eventosDe(`trafego_meta:${CONTA}`)).length, antes);
});

test("atomicidade: trilha que falha dentro da transação desfaz a meta e o próprio evento", { skip }, async () => {
  liga(true);
  const prisma = await db();
  const { salvarMetasComTrilha } = await import("../modules/traffic/traffic.metasTrilha.js");
  const { registrarEvento } = await import("../modules/governance/eventos.js");
  const s0 = await settings();
  const base = { clientId: CLI, conta: CONTA, organizationId: ORG, userId: `${P}-u`, actorRole: "ADMIN", antes: s0, depois: { custoMeta: 99 }, reset: false };
  // 1) o insert real grava e logo depois a trilha falha: tudo volta
  await assert.rejects(salvarMetasComTrilha(prisma, { ...base, requestId: `${P}-atom1` }, async (tx, ev) => {
    await registrarEvento(tx, ev);
    throw new Error("falha simulada depois do insert");
  }));
  // 2) o insert real recusa (sem organização): tudo volta
  await assert.rejects(salvarMetasComTrilha(prisma, { ...base, organizationId: null, requestId: `${P}-atom2` }));
  assert.deepEqual(await settings(), s0);
  const ids = (await eventosDe(`trafego_meta:${CONTA}`)).map((e) => e.request_id);
  assert.ok(!ids.includes(`${P}-atom1`));
  assert.ok(!ids.includes(`${P}-atom2`));
});

// --------------------------------------------------------------------------
// Pausa/ativação: escritor real da trilha (prismaStatusDeps.trilha), Meta falsa
// --------------------------------------------------------------------------
async function depsStatus(posts: string[]) {
  const { prismaStatusDeps } = await import("../modules/traffic/traffic.write.js");
  return {
    async find() { return { id: CAMP, nome: "Campanha da Maria 11 98765-4321", status: "ACTIVE", effectiveStatus: "ACTIVE" }; },
    async postStatus(_c: string, id: string, s: string) { posts.push(`${id}:${s}`); },
    async getStatus() { return { status: "PAUSED", effective_status: "PAUSED" }; },
    async save() {},
    audit() {},
    trilha: prismaStatusDeps.trilha,
  };
}

test("ligada: pausa grava solicitado + ok no banco com o mesmo request_id, sem nome nem segredo", { skip }, async () => {
  liga(true);
  const { alterarStatus } = await import("../modules/traffic/traffic.write.js");
  const posts: string[] = [];
  const r = await alterarStatus(await depsStatus(posts), {
    clientId: CLI, conta: CONTA, userId: `${P}-u`, nivel: "campanha", id: CAMP, status: "PAUSED",
    organizationId: ORG, actorRole: "GESTOR", requestId: `${P}-pausa`,
  });
  assert.equal(r.ok, true);
  assert.deepEqual(posts, [`${CAMP}:PAUSED`]);
  const ev = (await eventosDe(`trafego_status:campanha:${CAMP}`)).filter((e) => e.request_id === `${P}-pausa`);
  assert.deepEqual(ev.map((e) => e.result), ["solicitado", "ok"]);
  for (const e of ev) {
    assert.equal(e.kind, "campanha_status");
    assert.equal(e.organization_id, ORG);
    assert.equal(e.actor_role, "GESTOR");
    assert.equal(e.motivo, "pausa_manual");
    const linha = JSON.stringify(e, (_k, v) => (typeof v === "bigint" ? String(v) : v));
    for (const re of SEGREDOS) assert.doesNotMatch(linha, re, `vazou ${re}`);
  }
  assert.deepEqual(ev[1].after, { conta: CONTA, nivel: "campanha", id: CAMP, de: "ACTIVE", para: "PAUSED", efetivo: "PAUSED" });
});

test("ligada: trilha recusada no banco = pausa não acontece (Meta não chamada)", { skip }, async () => {
  liga(true);
  const { alterarStatus } = await import("../modules/traffic/traffic.write.js");
  const posts: string[] = [];
  const r = await alterarStatus(await depsStatus(posts), {
    clientId: CLI, conta: CONTA, userId: `${P}-u`, nivel: "campanha", id: CAMP, status: "PAUSED",
    organizationId: null, actorRole: "GESTOR", requestId: `${P}-semorg`,
  });
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.http, 503);
  assert.deepEqual(posts, []);
  assert.equal((await eventosDe(`trafego_status:campanha:${CAMP}`)).filter((e) => e.request_id === `${P}-semorg`).length, 0);
});

test("desligada = igual na pausa: Meta chamada e nenhuma linha nova", { skip }, async () => {
  liga(false);
  const { alterarStatus } = await import("../modules/traffic/traffic.write.js");
  const posts: string[] = [];
  const antes = (await eventosDe(`trafego_status:campanha:${CAMP}`)).length;
  const r = await alterarStatus(await depsStatus(posts), {
    clientId: CLI, conta: CONTA, userId: `${P}-u`, nivel: "campanha", id: CAMP, status: "PAUSED",
    organizationId: ORG, actorRole: "GESTOR", requestId: `${P}-pausaoff`,
  });
  assert.equal(r.ok, true);
  assert.deepEqual(posts, [`${CAMP}:PAUSED`]);
  assert.equal((await eventosDe(`trafego_status:campanha:${CAMP}`)).length, antes);
});
