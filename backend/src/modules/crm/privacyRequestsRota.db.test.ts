/**
 * 0.29-r: rota de pedidos do titular, quem pediu e fechamento do pedido apagar_cliente (Postgres real).
 *   ALLOW_DB_TESTS=1 DATABASE_URL=.../growthos_029r_test node --import tsx --test src/modules/crm/privacyRequestsRota.db.test.ts
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const f = enabled ? novaFabrica() : null;

type Prisma = (typeof import("../../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}

after(async () => {
  if (!f) return;
  await f.limpar();
  await (await db()).$disconnect();
});

const DIA = 86_400_000;

function chamar(handler: (req: any, res: any) => Promise<void>, user: unknown, extra: Record<string, unknown> = {}) {
  const out: { status: number; body: any } = { status: 200, body: undefined };
  const res: any = {
    status(c: number) { out.status = c; return res; },
    json(b: unknown) { out.body = b; return res; },
    setHeader() { return res; },
  };
  return handler({ user, query: {}, params: {}, body: {}, ...extra }, res).then(() => out);
}

const dono = (u: { id: string }, organizationId: string, role = "OWNER") => ({ id: u.id, role, organizationId });

async function pedido(clientId: string, organizationId: string, extra: Record<string, unknown> = {}) {
  const p = await db();
  const id = `${f!.prefixo}-pr-${Math.random().toString(36).slice(2, 8)}`;
  const agora = Date.now();
  await p.privacyRequest.create({
    data: { id, organizationId, clientId, kind: "apagar_cliente", requestedAt: new Date(agora - 20 * DIA), dueAt: new Date(agora - 5 * DIA), ...extra } as never,
  });
  return id;
}

test("lista: OWNER vê a própria org; vencidos só abertos com prazo passado; 403 e 404 e 400", { skip }, async () => {
  const { listPrivacyRequests } = await import("./crm.controller.js");
  const x = await f!.cliente();
  const y = await f!.cliente();
  const dx = await f!.usuario({ role: "OWNER", clientIds: [], organizationId: x.organizationId });
  const venc = await pedido(x.id, x.organizationId);
  const emDia = await pedido(x.id, x.organizationId, { dueAt: new Date(Date.now() + 5 * DIA) });
  const feito = await pedido(x.id, x.organizationId, { status: "concluido", completedAt: new Date() });
  const outraOrg = await pedido(y.id, y.organizationId);

  const todos = await chamar(listPrivacyRequests, dono(dx, x.organizationId));
  assert.equal(todos.status, 200);
  const ids = todos.body.requests.map((r: any) => r.id);
  assert.deepEqual(ids.filter((i: string) => i.startsWith(f!.prefixo)).sort(), [venc, emDia, feito].sort());
  assert.ok(!ids.includes(outraOrg));
  const r0 = todos.body.requests.find((r: any) => r.id === venc);
  assert.equal(r0.vencido, true);
  assert.equal(r0.clientName, x.name);
  assert.ok(!JSON.stringify(todos.body).includes("@teste.local"));

  const v = await chamar(listPrivacyRequests, dono(dx, x.organizationId), { query: { situacao: "vencidos" } });
  assert.deepEqual(v.body.requests.map((r: any) => r.id), [venc]);

  const ab = await chamar(listPrivacyRequests, dono(dx, x.organizationId), { query: { situacao: "abertos" } });
  assert.deepEqual(ab.body.requests.map((r: any) => r.id).sort(), [venc, emDia].sort());

  for (const role of ["COLLABORATOR", "CLIENT"]) {
    const u = await f!.usuario({ role, clientIds: [x.id], organizationId: x.organizationId });
    const r = await chamar(listPrivacyRequests, { id: u.id, role, organizationId: x.organizationId, access: { [x.id]: [] } });
    assert.equal(r.status, 403, role);
  }

  const outro = await chamar(listPrivacyRequests, dono(dx, x.organizationId), { query: { clientId: y.id } });
  assert.equal(outro.status, 404);
  const ruim = await chamar(listPrivacyRequests, dono(dx, x.organizationId), { query: { situacao: "xis" } });
  assert.equal(ruim.status, 400);
});

test("deleteLead e exportLeadData gravam quem pediu", { skip }, async () => {
  const { deleteLead, exportLeadData } = await import("./crm.controller.js");
  const x = await f!.cliente();
  const u = await f!.usuario({ role: "OWNER", clientIds: [], organizationId: x.organizationId });
  const a = await f!.lead(x);
  const b = await f!.lead(x);
  const p = await db();

  const e = await chamar(exportLeadData, dono(u, x.organizationId), { params: { id: a.id } });
  assert.equal(e.status, 200);
  const d = await chamar(deleteLead, dono(u, x.organizationId), { params: { id: b.id } });
  assert.equal(d.status, 200);

  const ls = await p.privacyRequest.findMany({ where: { clientId: x.id } });
  assert.equal(ls.length, 2);
  assert.ok(ls.every((l) => l.requestedByUserId === u.id));
});

test("offboard fecha o apagar_cliente aberto e deixa o de outro cliente", { skip }, async () => {
  const { offboardClientData } = await import("./crm.controller.js");
  const x = await f!.cliente(null, { status: "CANCELADO" });
  const y = await f!.cliente(x.organizationId ? { id: x.organizationId } : null, { status: "CANCELADO" });
  const u = await f!.usuario({ role: "OWNER", clientIds: [], organizationId: x.organizationId });
  const aberto = await pedido(x.id, x.organizationId);
  const outro = await pedido(y.id, y.organizationId);
  const p = await db();

  const r = await chamar(offboardClientData, dono(u, x.organizationId), { body: { clientId: x.id, confirm: x.name } });
  assert.equal(r.status, 200);
  assert.equal(r.body.pedidosFechados, 1);

  const a = await p.privacyRequest.findUniqueOrThrow({ where: { id: aberto } });
  assert.equal(a.status, "concluido");
  assert.ok(a.completedAt instanceof Date);
  const o = await p.privacyRequest.findUniqueOrThrow({ where: { id: outro } });
  assert.equal(o.status, "aberto");
  assert.equal(o.completedAt, null);
});
