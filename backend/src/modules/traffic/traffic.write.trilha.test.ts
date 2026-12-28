/**
 * GT.6a: trilha persistente de ligar/desligar (traffic.write.ts) com GOV_AUDIT_PERSIST_ENABLED.
 * Meta e banco são falsos; a trilha é um gravador falso (o insert real está em trilhaAcoesSensiveis.db.test.ts).
 *   cd backend && node --import tsx --test src/modules/traffic/traffic.write.trilha.test.ts
 */
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
process.env.NODE_ENV ||= "test";

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init?: any) => {
  const url = String(input instanceof URL ? input.href : input?.url ?? input);
  if (/graph\.facebook\.com/i.test(url)) throw new Error(`chamada real à Meta bloqueada no teste: ${url}`);
  return realFetch(input, init);
}) as typeof fetch;

const express = (await import("express")).default;
const { createTrafficWriteRoutes } = await import("./traffic.write.routes.js");
const { ERRO_TRILHA } = await import("./traffic.write.js");
const { AdsGraphError } = await import("./traffic.graph.js");
const { requestIdMiddleware } = await import("../../middlewares/requestId.js");
const { redigir } = await import("../governance/eventos.js");
type StatusDeps = import("./traffic.write.js").StatusDeps;
type EventoSensivel = import("../governance/eventos.js").EventoSensivel;

const ORIGINAL = process.env.GOV_AUDIT_PERSIST_ENABLED;
afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.GOV_AUDIT_PERSIST_ENABLED;
  else process.env.GOV_AUDIT_PERSIST_ENABLED = ORIGINAL;
});

const CLIENT = "cli1";
const CONTA = "act_111222";
const camp = { id: "123", nome: "Campanha da Maria 11987654321", status: "ACTIVE", effectiveStatus: "ACTIVE" };

function fakeDeps(o: { postError?: unknown; trilhaFalha?: (ev: EventoSensivel) => boolean; semTrilha?: boolean } = {}) {
  const calls = { post: [] as string[], save: 0, audit: [] as Record<string, unknown>[], trilha: [] as EventoSensivel[] };
  const deps: StatusDeps = {
    async find(c, conta, nivel, id) { return c === CLIENT && conta === CONTA && nivel === "campanha" && id === camp.id ? { ...camp } : null; },
    async postStatus(_c, id, status) { calls.post.push(`${id}:${status}`); if (o.postError) throw o.postError; },
    async getStatus() { return { status: "PAUSED", effective_status: "PAUSED" }; },
    async save() { calls.save++; },
    audit(f) { calls.audit.push(f); },
  };
  if (!o.semTrilha) {
    deps.trilha = async (ev) => {
      calls.trilha.push(ev);
      if (o.trilhaFalha?.(ev)) throw new Error("banco fora");
    };
  }
  return { deps, calls };
}

async function chamar(deps: StatusDeps, user: { id: string; role: string }, body: unknown = { nivel: "campanha", id: "123", status: "PAUSED" }) {
  const app = express();
  app.use(requestIdMiddleware);
  app.use(express.json());
  app.use((req, res, next) => {
    (req as any).user = { ...user, organizationId: "org1", access: null };
    res.locals.traffic = { clientId: CLIENT, organizationId: "org1", contas: [{ id: CONTA, nome: null }], fallback: { metaTokenOk: true } };
    next();
  });
  app.use(createTrafficWriteRoutes(deps));
  const server = app.listen(0);
  await new Promise<void>((r) => server.once("listening", () => r()));
  try {
    const res = await realFetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/traffic/${CLIENT}/campanhas/status?conta=${CONTA}`, {
      method: "POST", headers: { "content-type": "application/json", "x-request-id": "req-gt6a-1" }, body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
}

const GESTOR = { id: "g1", role: "GESTOR" };

test("desligada = igual: mesma resposta, mesmo log e a trilha nunca é chamada", async () => {
  delete process.env.GOV_AUDIT_PERSIST_ENABLED;
  const com = fakeDeps();
  const sem = fakeDeps({ semTrilha: true });
  const a = await chamar(com.deps, GESTOR);
  const b = await chamar(sem.deps, GESTOR);
  assert.equal(a.status, 200);
  assert.deepEqual(a, b);
  assert.equal(com.calls.trilha.length, 0);
  assert.deepEqual(com.calls.post, ["123:PAUSED"]);
  assert.deepEqual(com.calls.audit, sem.calls.audit);
  // erro da Meta com a chave desligada também não toca na trilha
  const err = fakeDeps({ postError: new AdsGraphError("down", { status: 503 }) });
  const r = await chamar(err.deps, GESTOR);
  assert.equal(r.status, 502);
  assert.equal(err.calls.trilha.length, 0);
});

test("ligada: pausa grava solicitado antes da Meta e ok depois, com o mesmo request_id, ator, papel e organização", async () => {
  process.env.GOV_AUDIT_PERSIST_ENABLED = "1";
  const { deps, calls } = fakeDeps();
  const r = await chamar(deps, GESTOR);
  assert.equal(r.status, 200);
  assert.equal(r.body.status_config, "PAUSED");
  assert.deepEqual(calls.trilha.map((e) => e.result), ["solicitado", "ok"]);
  for (const e of calls.trilha) {
    assert.equal(e.kind, "campanha_status");
    assert.equal(e.requestId, "req-gt6a-1");
    assert.equal(e.organizationId, "org1");
    assert.equal(e.clientId, CLIENT);
    assert.equal(e.actorUserId, "g1");
    assert.equal(e.actorRole, "GESTOR");
    assert.equal(e.target, "trafego_status:campanha:123");
    assert.equal(e.motivo, "pausa_manual");
  }
  assert.deepEqual(redigir("campanha_status", calls.trilha[1].after), { conta: CONTA, nivel: "campanha", id: "123", de: "ACTIVE", para: "PAUSED", efetivo: "PAUSED" });
  // o log de hoje continua
  assert.equal(calls.audit.length, 1);
  // o nome da campanha (texto livre) não sobrevive à redaction
  assert.doesNotMatch(JSON.stringify(calls.trilha.map((e) => [redigir(e.kind, e.before), redigir(e.kind, e.after)])), /Maria|1198765/);
});

test("ligada: trilha fora = pausa não acontece (503, Meta não chamada, banco e log intocados)", async () => {
  process.env.GOV_AUDIT_PERSIST_ENABLED = "1";
  const { deps, calls } = fakeDeps({ trilhaFalha: () => true });
  const r = await chamar(deps, GESTOR);
  assert.equal(r.status, 503);
  assert.deepEqual(r.body, { error: ERRO_TRILHA, code: "TRILHA_INDISPONIVEL" });
  assert.deepEqual(calls.post, []);
  assert.equal(calls.save, 0);
  assert.equal(calls.audit.length, 0);
  // ativação também
  const at = fakeDeps({ trilhaFalha: () => true });
  (at.deps as any).find = async () => ({ ...camp, status: "PAUSED", effectiveStatus: "PAUSED" });
  const r2 = await chamar(at.deps, GESTOR, { nivel: "campanha", id: "123", status: "ACTIVE" });
  assert.equal(r2.status, 503);
  assert.equal(at.calls.trilha[0].motivo, "ativacao_manual");
  assert.deepEqual(at.calls.post, []);
});

test("ligada sem escritor de trilha: fail-closed", async () => {
  process.env.GOV_AUDIT_PERSIST_ENABLED = "1";
  const { deps, calls } = fakeDeps({ semTrilha: true });
  const r = await chamar(deps, GESTOR);
  assert.equal(r.status, 503);
  assert.deepEqual(calls.post, []);
});

test("ligada: Meta recusa → solicitado + falhou com o código (sem a mensagem da Meta)", async () => {
  process.env.GOV_AUDIT_PERSIST_ENABLED = "1";
  const { deps, calls } = fakeDeps({ postError: new AdsGraphError("Invalid OAuth access_token EAAB123456789012", { status: 400, code: 190 }) });
  const r = await chamar(deps, GESTOR);
  assert.equal(r.status, 409);
  assert.deepEqual(calls.trilha.map((e) => e.result), ["solicitado", "falhou"]);
  const after = redigir("campanha_status", calls.trilha[1].after);
  assert.equal(after?.code, "TOKEN_INVALIDO");
  assert.doesNotMatch(JSON.stringify(after), /EAAB|OAuth/);
});

test("ligada: Meta mudou mas o 'ok' não grava → resposta mantida (reconciliação acha o solicitado sem par)", async () => {
  process.env.GOV_AUDIT_PERSIST_ENABLED = "1";
  const { deps, calls } = fakeDeps({ trilhaFalha: (ev) => ev.result === "ok" });
  const r = await chamar(deps, GESTOR);
  assert.equal(r.status, 200);
  assert.deepEqual(calls.post, ["123:PAUSED"]);
  assert.equal(calls.save, 1);
});

test("ligada: já no status pedido não chama a Meta nem grava trilha", async () => {
  process.env.GOV_AUDIT_PERSIST_ENABLED = "1";
  const { deps, calls } = fakeDeps();
  const r = await chamar(deps, GESTOR, { nivel: "campanha", id: "123", status: "ACTIVE" });
  assert.equal(r.status, 200);
  assert.equal(r.body.mudou, false);
  assert.equal(calls.trilha.length, 0);
});

test("permissão inalterada com a chave ligada: CLIENT e COLLABORATOR recebem 403, sem Meta e sem trilha", async () => {
  process.env.GOV_AUDIT_PERSIST_ENABLED = "1";
  for (const role of ["CLIENT", "COLLABORATOR"]) {
    const { deps, calls } = fakeDeps();
    const r = await chamar(deps, { id: "c1", role });
    assert.equal(r.status, 403);
    assert.deepEqual(calls.post, []);
    assert.equal(calls.trilha.length, 0);
  }
});
