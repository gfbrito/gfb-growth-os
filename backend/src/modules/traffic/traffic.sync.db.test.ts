/**
 * Prova no Postgres de teste: a busca de leads não desfaz a exclusão (0.1c) e guarda a primeira chegada (V1a).
 * Só chama upsertLeadRows. Sem ALLOW_DB_TESTS=1 pula; com ele, banco fora do padrão fica vermelho.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import type { Col } from "./traffic.sync.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const P = `t01cdb${Date.now().toString(36)}`;
const ERASED = "[removido]";

// Mesmas colunas do jobLeads.
const cols: Col[] = [
  { name: "client_id" }, { name: "id" }, { name: "ad_account_id" }, { name: "form_id" }, { name: "page_id" }, { name: "created_time", cast: "timestamptz" },
  { name: "ad_id" }, { name: "adset_id" }, { name: "campaign_id" }, { name: "ad_name" }, { name: "adset_name" }, { name: "campaign_name" },
  { name: "is_organic", cast: "boolean" }, { name: "platform" }, { name: "field_data", cast: "jsonb" }, { name: "name" }, { name: "email" }, { name: "phone" }, { name: "synced_at", cast: "timestamptz" },
];

function linha(clientId: string, id: string, o: { name?: string; email?: string; phone?: string; syncedAt?: Date } = {}): unknown[] {
  const fd = [{ name: "full_name", values: [o.name ?? "Maria"] }, { name: "email", values: [o.email ?? "maria@exemplo.com"] }];
  return [clientId, id, "act_1", `${P}-form`, "page_1", new Date("2026-01-01T10:00:00Z"), null, null, null, null, null, null, false, "fb", JSON.stringify(fd),
    o.name ?? "Maria", o.email ?? "maria@exemplo.com", o.phone ?? "+5511999990000", o.syncedAt ?? new Date("2026-01-01T10:00:00Z")];
}

const orgId = `${P}-org`;
const clienteA = `${P}-a`;
const clienteB = `${P}-b`;

async function db() {
  return (await import("../../services/db.js")).prisma;
}
async function sync() {
  return await import("./traffic.sync.js");
}
async function ler(clientId: string, id: string) {
  return (await db()).adsLead.findUniqueOrThrow({ where: { clientId_id: { clientId, id } } });
}
async function anonimizar(clientId: string, ids: string[]) {
  return (await db()).adsLead.updateMany({
    where: { clientId, id: { in: ids } },
    data: { name: ERASED, email: null, phone: null, fieldData: [], crmLeadId: null },
  });
}

async function preparar() {
  const prisma = await db();
  await prisma.organization.create({ data: { id: orgId, name: P, slug: orgId } });
  for (const id of [clienteA, clienteB]) await prisma.client.create({ data: { id, organizationId: orgId, name: id, slug: id, createdAt: new Date(), updatedAt: new Date() } });
}

after(async () => {
  if (!enabled) return;
  const prisma = await db();
  await prisma.adsLead.deleteMany({ where: { clientId: { in: [clienteA, clienteB] } } });
  await prisma.client.deleteMany({ where: { id: { in: [clienteA, clienteB] } } });
  await prisma.organization.deleteMany({ where: { id: orgId } });
  await prisma.$disconnect();
});

test("prepara cliente e organização", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  await preparar();
});

test("lead anonimizado não volta na busca seguinte", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { upsertLeadRows } = await sync();
  await upsertLeadRows(clienteA, cols, [linha(clienteA, `${P}-l1`)]);
  assert.equal((await anonimizar(clienteA, [`${P}-l1`])).count, 1);
  await upsertLeadRows(clienteA, cols, [linha(clienteA, `${P}-l1`)]);
  const l = await ler(clienteA, `${P}-l1`);
  assert.equal(l.name, ERASED);
  assert.equal(l.email, null);
  assert.equal(l.phone, null);
  assert.deepEqual(l.fieldData, []);
});

test("lead normal é atualizado na segunda gravação", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { upsertLeadRows } = await sync();
  await upsertLeadRows(clienteA, cols, [linha(clienteA, `${P}-l2`)]);
  await upsertLeadRows(clienteA, cols, [linha(clienteA, `${P}-l2`, { name: "Maria Silva", email: "nova@exemplo.com" })]);
  const l = await ler(clienteA, `${P}-l2`);
  assert.equal(l.name, "Maria Silva");
  assert.equal(l.email, "nova@exemplo.com");
});

test("synced_at da primeira chegada não muda na segunda gravação", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { upsertLeadRows } = await sync();
  const primeira = new Date("2026-02-01T08:00:00Z");
  await upsertLeadRows(clienteA, cols, [linha(clienteA, `${P}-l3`, { syncedAt: primeira })]);
  await upsertLeadRows(clienteA, cols, [linha(clienteA, `${P}-l3`, { name: "Outro Nome", syncedAt: new Date("2026-03-01T08:00:00Z") })]);
  const l = await ler(clienteA, `${P}-l3`);
  assert.equal(l.syncedAt.toISOString(), primeira.toISOString());
  assert.equal(l.name, "Outro Nome");
});

test("lote de 500 com 3 anonimizados: só os 3 ficam como estavam", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { upsertLeadRows } = await sync();
  const ids = Array.from({ length: 500 }, (_, i) => `${P}-m${i}`);
  await upsertLeadRows(clienteA, cols, ids.map((id) => linha(clienteA, id)));
  const apagados = [ids[0], ids[250], ids[499]];
  await anonimizar(clienteA, apagados);
  await upsertLeadRows(clienteA, cols, ids.map((id) => linha(clienteA, id, { name: "Atualizado" })));
  const todos = await (await db()).adsLead.findMany({ where: { clientId: clienteA, id: { in: ids } } });
  assert.equal(todos.length, 500);
  for (const l of todos) {
    if (apagados.includes(l.id)) {
      assert.equal(l.name, ERASED, l.id);
      assert.equal(l.email, null);
      assert.equal(l.phone, null);
    } else {
      assert.equal(l.name, "Atualizado", l.id);
    }
  }
});

test("mesmo id em outro cliente: a exclusão de um não afeta o outro", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { upsertLeadRows } = await sync();
  const id = `${P}-same`;
  await upsertLeadRows(clienteA, cols, [linha(clienteA, id)]);
  await upsertLeadRows(clienteB, cols, [linha(clienteB, id)]);
  await anonimizar(clienteA, [id]);
  await upsertLeadRows(clienteA, cols, [linha(clienteA, id, { name: "Volta" })]);
  await upsertLeadRows(clienteB, cols, [linha(clienteB, id, { name: "Novo B" })]);
  assert.equal((await ler(clienteA, id)).name, ERASED);
  const b = await ler(clienteB, id);
  assert.equal(b.name, "Novo B");
  assert.equal(b.email, "maria@exemplo.com");
});
