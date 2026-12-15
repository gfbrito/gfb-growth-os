/**
 * 0.29-s: linha do pedido do titular, sem banco.
 *   cd backend && node --import tsx --test src/modules/crm/privacyRequests.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { PRAZO_DIAS, filtroDaSituacao, linhaDoPedido, registrarPedido } from "./privacyRequests.js";

const agora = new Date("2026-12-15T12:00:00.000Z");
const base = { kind: "apagar_titular" as const, organizationId: "org1", clientId: "c1", subjectRef: "L1", agora };

test("prazo de 15 dias exatos a partir de agora", () => {
  assert.equal(PRAZO_DIAS, 15);
  const l = linhaDoPedido({ ...base, result: {} });
  assert.equal(l.requestedAt.getTime(), agora.getTime());
  assert.equal(l.dueAt.toISOString(), "2026-12-30T12:00:00.000Z");
});

test("result só com números: string, objeto, nulo e NaN saem", () => {
  const l = linhaDoPedido({
    ...base,
    result: { leads: 1, orders: 0, telefone: "+5564999990001", email: "a@b.c", obj: { x: 1 }, nada: null, ruim: Number.NaN },
  });
  assert.deepEqual(l.result, { leads: 1, orders: 0 });
});

test("status concluido com completedAt preenchido (CHECK privacy_requests_completed_chk)", () => {
  const l = linhaDoPedido({ ...base, result: {} });
  assert.equal(l.status, "concluido");
  assert.equal(l.completedAt?.getTime(), agora.getTime());
  assert.ok(l.dueAt > l.requestedAt, "CHECK privacy_requests_due_chk");
});

test("quem pediu fica nulo quando não passado", () => {
  assert.equal(linhaDoPedido({ ...base, result: {} }).requestedByUserId, null);
  assert.equal(linhaDoPedido({ ...base, result: {}, requestedByUserId: "u1" }).requestedByUserId, "u1");
  assert.equal(linhaDoPedido({ ...base, subjectRef: null, result: {} }).subjectRef, null);
});

test("registrarPedido grava a linha com privacyRequest.create", async () => {
  const dados: unknown[] = [];
  const tx = { privacyRequest: { create: async (a: { data: unknown }) => (dados.push(a.data), a.data) } };
  const l = linhaDoPedido({ ...base, result: { leads: 1 } });
  await registrarPedido(tx as never, l);
  assert.deepEqual(dados, [l]);
});

test("filtroDaSituacao: todos, abertos, vencidos e erro no resto", () => {
  assert.deepEqual(filtroDaSituacao("todos", agora), {});
  assert.deepEqual(filtroDaSituacao("abertos", agora), { status: "aberto" });
  assert.deepEqual(filtroDaSituacao("vencidos", agora), { status: "aberto", dueAt: { lt: agora } });
  assert.throws(() => filtroDaSituacao("outro", agora));
});
