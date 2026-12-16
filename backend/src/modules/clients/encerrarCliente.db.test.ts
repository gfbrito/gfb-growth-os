/**
 * 1.22b-a: POST /api/clients/:id/encerrar contra Postgres real.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=.../growthos_122ba_test node --import tsx --test src/modules/clients/encerrarCliente.db.test.ts
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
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

let server: Server | null = null;

after(async () => {
  if (!f) return;
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  const p = await db();
  const pre = `${f.prefixo}%`;
  // governance_events é só de inserção: as linhas do teste ficam no banco descartável
  await p.$executeRaw`DELETE FROM automation_flows WHERE id LIKE ${pre}`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE id LIKE ${pre}`;
  await f.limpar();
  await p.$disconnect();
});

async function app(): Promise<string> {
  const { clientRoutes } = await import("./clients.routes.js");
  const a = express();
  a.use(express.json());
  a.use((req, _res, next) => {
    const role = String(req.headers["x-role"]);
    const cli = String(req.headers["x-cli"] || "");
    req.user = {
      id: `${f!.prefixo}-ator`,
      name: "Teste",
      role,
      organizationId: String(req.headers["x-org"]),
      clientId: cli || null,
      access: ["GESTOR", "CLIENT"].includes(role) ? { [cli]: ["crm"] } : null,
    } as any;
    next();
  });
  a.use(clientRoutes);
  server = a.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server!.once("listening", r));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

async function conta(cli: { id: string; [campo: string]: any }, n: string): Promise<string> {
  const id = `${f!.prefixo}-ca-${n}`;
  await (await db()).$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${id}, 'instagram', ${id}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'instagram', 'instagram')`;
  return id;
}

async function fluxo(cli: { id: string; [campo: string]: any }, n: string, status: string): Promise<string> {
  const id = `${f!.prefixo}-fl-${n}`;
  await (await db()).$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, name, status)
    VALUES (${id}, ${cli.id}, ${cli.organizationId}, ${id}, ${status})`;
  return id;
}

interface Foto {
  status: string;
  paused_at: Date | null;
  paused_by: string | null;
  meta_token: string | null;
  meta_token_valid: boolean;
  cancellation_reason: string | null;
  contas: string[];
  fluxos: string[];
  pedidos: number;
  eventos: number;
}

async function foto(clientId: string): Promise<Foto> {
  const p = await db();
  const [c] = await p.$queryRaw<Array<Omit<Foto, "contas" | "fluxos" | "pedidos" | "eventos">>>`
    SELECT status, whatsapp_sends_paused_at AS paused_at, whatsapp_sends_paused_by AS paused_by,
      meta_token, meta_token_valid, cancellation_reason FROM clients WHERE id = ${clientId}`;
  const contas = await p.$queryRaw<Array<{ status: string }>>`SELECT status FROM channel_accounts WHERE client_id = ${clientId} ORDER BY id`;
  const fluxos = await p.$queryRaw<Array<{ status: string }>>`SELECT status FROM automation_flows WHERE client_id = ${clientId} ORDER BY id`;
  const [{ n: pedidos }] = await p.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int n FROM privacy_requests WHERE client_id = ${clientId}`;
  const [{ n: eventos }] = await p.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int n FROM governance_events WHERE client_id = ${clientId}`;
  return { ...c, contas: contas.map((r) => r.status), fluxos: fluxos.map((r) => r.status), pedidos, eventos };
}

test("encerrar cliente: só OWNER, nome digitado, idempotente e sem tocar em outro cliente", { skip }, async () => {
  const p = await db();
  const x = await f!.cliente();
  const y = await f!.cliente({ id: x.organizationId });
  const outraOrg = await f!.organizacao();
  for (const c of [x, y]) {
    await p.$executeRaw`UPDATE clients SET status = 'ATIVO', meta_token = 'EAAtoken-teste', meta_token_valid = true WHERE id = ${c.id}`;
    await conta(c, `${c.id}-a`);
    await fluxo(c, `${c.id}-1`, "no_ar");
    await fluxo(c, `${c.id}-2`, "em_teste");
    await fluxo(c, `${c.id}-3`, "rascunho");
  }
  const base = await app();
  const post = (id: string, role: string, org: string, body: unknown, cli = "") =>
    fetch(`${base}/api/clients/${id}/encerrar`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-role": role, "x-org": org, "x-cli": cli },
      body: JSON.stringify(body),
    });
  const certo = { confirm: x.name, motivo: "fim do contrato" };
  const antesX = await foto(x.id);
  const antesY = await foto(y.id);

  // (c) papéis sem permissão: 403 e nada muda
  for (const role of ["ADMIN", "GESTOR", "CLIENT"]) {
    const r = await post(x.id, role, x.organizationId, certo, x.id);
    assert.equal(r.status, 403, role);
  }
  // (d) OWNER de outra organização: 404
  assert.equal((await post(x.id, "OWNER", outraOrg.id, certo)).status, 404);
  // (e) nome errado ou motivo curto: 400 e nada muda
  const rNome = await post(x.id, "OWNER", x.organizationId, { confirm: `${x.name} `, motivo: "fim do contrato" });
  assert.equal(rNome.status, 400);
  assert.equal(((await rNome.json()) as any).code, "NOME");
  const rMotivo = await post(x.id, "OWNER", x.organizationId, { confirm: x.name, motivo: "abc" });
  assert.equal(rMotivo.status, 400);
  assert.equal(((await rMotivo.json()) as any).code, "MOTIVO");
  assert.deepEqual(await foto(x.id), antesX);

  // (a) OWNER encerra
  const r1 = await post(x.id, "OWNER", x.organizationId, certo);
  assert.equal(r1.status, 200);
  const b1 = (await r1.json()) as any;
  assert.equal(b1.success, true);
  assert.equal(b1.contas, 1);
  assert.equal(b1.fluxos, 2);
  assert.equal(new Date(b1.apagarAte).getTime() - new Date(b1.encerradoEm).getTime(), 30 * 86_400_000);

  const depois = await foto(x.id);
  assert.equal(depois.status, "CANCELADO");
  assert.ok(depois.paused_at instanceof Date);
  assert.equal(depois.paused_by, `${f!.prefixo}-ator`);
  assert.equal(depois.meta_token, null);
  assert.equal(depois.meta_token_valid, false);
  assert.equal(depois.cancellation_reason, "fim do contrato");
  assert.deepEqual(depois.contas, ["released"]);
  assert.deepEqual(depois.fluxos, ["pausada", "pausada", "rascunho"]);
  assert.equal(depois.pedidos, 1);
  assert.equal(depois.eventos, 1);

  const [pedido] = await p.$queryRaw<Array<{ kind: string; status: string; completed_at: Date | null; subject_ref: string | null; requested_by_user_id: string; result: Record<string, number>; segundos: number }>>`
    SELECT kind, status, completed_at, subject_ref, requested_by_user_id, result, extract(epoch FROM due_at - requested_at)::int AS segundos
    FROM privacy_requests WHERE client_id = ${x.id}`;
  assert.equal(pedido.kind, "apagar_cliente");
  assert.equal(pedido.status, "aberto");
  assert.equal(pedido.completed_at, null);
  assert.equal(pedido.subject_ref, null);
  assert.equal(pedido.requested_by_user_id, `${f!.prefixo}-ator`);
  assert.deepEqual(pedido.result, { contas: 1, fluxos: 2 });
  assert.ok(Math.abs(pedido.segundos - 30 * 86_400) <= 1, String(pedido.segundos));

  const [ev] = await p.$queryRaw<Array<{ kind: string; target: string; before: unknown; after: unknown; motivo: string; actor_user_id: string; organization_id: string }>>`
    SELECT kind, target, before, after, motivo, actor_user_id, organization_id FROM governance_events WHERE client_id = ${x.id}`;
  assert.equal(ev.kind, "pausa");
  assert.equal(ev.target, "cliente.encerrar");
  assert.deepEqual(ev.before, { status: "ATIVO" });
  assert.deepEqual(ev.after, { status: "CANCELADO" });
  assert.equal(ev.motivo, "fim do contrato");
  assert.equal(ev.actor_user_id, `${f!.prefixo}-ator`);
  assert.equal(ev.organization_id, x.organizationId);

  // (b) segunda chamada: mesmo resultado, nada duplica
  const r2 = await post(x.id, "OWNER", x.organizationId, { confirm: x.name, motivo: "outro motivo qualquer" });
  assert.equal(r2.status, 200);
  assert.deepEqual(await r2.json(), b1);
  assert.deepEqual(await foto(x.id), depois);

  // (f) outro cliente da mesma organização intacto
  assert.deepEqual(await foto(y.id), antesY);

  // (g) não envia nada
  const { sendAllowed } = await import("../channels/sendAllowed.js");
  for (const channel of ["whatsapp", "instagram"] as const) {
    assert.deepEqual(await sendAllowed({ channel, clientId: x.id }), { ok: false, motivo: "CLIENTE_PAUSADO" });
    assert.deepEqual(await sendAllowed({ channel, clientId: y.id }), { ok: true });
  }
});
