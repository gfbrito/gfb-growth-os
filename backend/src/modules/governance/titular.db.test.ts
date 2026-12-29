/**
 * GT.11 contra Postgres real: `titularVigente` (vigência, papel, "titular em D") e GET /api/dashboard/agency
 * com GOV_ASSIGNMENT_READ_ENABLED desligada (campo legado, como antes) e ligada (gov_assignments), com paridade
 * quando os dados batem. O handoff do IG está em instagram/handoff.db.test.ts.
 * As linhas ficam no banco descartável (gov_assignments não apaga; FKs RESTRICT).
 */
import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";
import type { Ator } from "./atribuicao.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const MOTIVO = "inicio_atendimento";

const CHAVES = ["GOV_ASSIGNMENT_READ_ENABLED", "GOV_ASSIGNMENT_WRITE_ENABLED", "GOV_AUDIT_PERSIST_ENABLED"] as const;
const ORIGINAL = Object.fromEntries(CHAVES.map((k) => [k, process.env[k]]));
afterEach(() => {
  for (const k of CHAVES) {
    if (ORIGINAL[k] === undefined) delete process.env[k];
    else process.env[k] = ORIGINAL[k];
  }
});
after(async () => {
  if (!enabled) return;
  await (await db()).$disconnect();
});

async function db() {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}

function leitura(ligada: boolean): void {
  if (ligada) process.env.GOV_ASSIGNMENT_READ_ENABLED = "1";
  else delete process.env.GOV_ASSIGNMENT_READ_ENABLED;
}
/** A escrita pela GT.8 (com escrita dupla no legado) é o que deixa os dados batendo. */
async function escrita() {
  process.env.GOV_ASSIGNMENT_WRITE_ENABLED = "1";
  process.env.GOV_AUDIT_PERSIST_ENABLED = "1";
  return import("./atribuicao.js");
}

async function cenario() {
  const f = novaFabrica();
  const org = await f.organizacao();
  const pessoa = (role: string) => f.usuario({ role, clientIds: [], organizationId: org.id });
  const [dono, a, b] = [await pessoa("OWNER"), await pessoa("GESTOR"), await pessoa("GESTOR")];
  const ator: Ator = { userId: dono.id, role: "OWNER", organizationId: org.id, requestId: "req-gt11" };
  const cliente = async (nome: string, extra: Record<string, unknown> = {}) =>
    (await f.cliente(org, { name: nome, ...extra })).id as string;
  return { f, org: org.id as string, dono, a, b, ator, cliente };
}

/** Atribuição crua, para montar dado que NÃO bate com o legado ou tem vigência no passado. */
async function atribuicao(org: string, cli: string, user: string, por: string, role: string, de: string, ate: string | null): Promise<void> {
  await (await db()).$executeRawUnsafe(
    `INSERT INTO gov_assignments (id, organization_id, client_id, user_id, role, valid_from, valid_until, modules, motivo, created_by)
     VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7::timestamptz, ARRAY['traffic'], 'teste GT.11', $8)`,
    `ga_gt11_${cli}_${role}_${de}`, org, cli, user, role, de, ate, por,
  );
}

async function painel(c: Awaited<ReturnType<typeof cenario>>): Promise<any> {
  const { getAgencyDashboard } = await import("../dashboard/dashboard.controller.js");
  let status = 200;
  let corpo: any;
  const res = { status(s: number) { status = s; return this; }, json(x: unknown) { corpo = x; return this; } };
  await getAgencyDashboard({ user: { id: c.dono.id, role: "OWNER", organizationId: c.org } } as any, res as any);
  assert.equal(status, 200);
  return JSON.parse(JSON.stringify(corpo));
}
const gestores = (r: any) => Object.fromEntries(r.clients.map((x: any) => [x.name, x.assignedGestor]));

test("titularVigente: início incluso, fim excluído, só TITULAR, histórico por data e por cliente", { skip }, async () => {
  const { titularVigente, titularesVigentes } = await import("./titular.js");
  await db();
  const c = await cenario();
  const cli = await c.cliente("historico");
  const vazio = await c.cliente("sem titular", { managerId: c.a.id, assignedGestorId: c.a.id });
  const d = (dia: string) => `2026-11-${dia}T12:00:00.000Z`;
  await atribuicao(c.org, cli, c.a.id, c.dono.id, "TITULAR", d("01"), d("10"));
  await atribuicao(c.org, cli, c.b.id, c.dono.id, "TITULAR", d("10"), null);
  await atribuicao(c.org, vazio, c.b.id, c.dono.id, "SUBSTITUTO", d("01"), d("28"));
  await atribuicao(c.org, vazio, c.b.id, c.dono.id, "APOIO", d("01"), null);
  const em = async (quando: string) => (await titularVigente(cli, new Date(quando)))?.userId ?? null;
  assert.equal(await em("2026-11-01T11:59:59.999Z"), null);
  assert.equal(await em(d("01")), c.a.id);
  assert.equal(await em("2026-11-10T11:59:59.999Z"), c.a.id);
  assert.equal(await em(d("10")), c.b.id);
  assert.equal(await em(d("28")), c.b.id);
  assert.equal(await titularVigente(vazio, new Date(d("15"))), null, "substituto, apoio e legado não são titular");
  const mapa = await titularesVigentes([cli, vazio], new Date(d("05")));
  assert.deepEqual([...mapa.values()].map((t) => [t.clientId, t.userId]), [[cli, c.a.id]]);
});

test("/api/dashboard/agency: dados batendo, a resposta é a mesma com a chave desligada e ligada", { skip }, async () => {
  await db();
  const c = await cenario();
  const s = await escrita();
  const um = await c.cliente("1 atribuido");
  const dois = await c.cliente("2 transferido");
  await c.cliente("3 sem gestor");
  await s.atribuirTitular(await db(), c.ator, { clientId: um, userId: c.a.id, motivo: MOTIVO });
  const primeira = await s.atribuirTitular(await db(), c.ator, { clientId: dois, userId: c.a.id, motivo: MOTIVO });
  await s.transferirTitular(await db(), c.ator, { clientId: dois, userId: c.b.id, motivo: MOTIVO, expectedTitularId: primeira.atribuicao.id });
  leitura(false);
  const desligada = await painel(c);
  leitura(true);
  const ligada = await painel(c);
  assert.deepEqual(ligada, desligada);
  assert.deepEqual(gestores(ligada), { "1 atribuido": c.a.name, "2 transferido": c.b.name, "3 sem gestor": "Não atribuído" });
});

test("/api/dashboard/agency: dados divergentes, desligada lê o legado e ligada lê gov_assignments", { skip }, async () => {
  await db();
  const c = await cenario();
  await c.cliente("1 so legado", { assignedGestorId: c.a.id });
  const troca = await c.cliente("2 divergente", { assignedGestorId: c.a.id });
  const novo = await c.cliente("3 so atribuicao");
  const vencido = await c.cliente("4 vencido", { assignedGestorId: c.a.id });
  await atribuicao(c.org, troca, c.b.id, c.dono.id, "TITULAR", "2026-01-01T00:00:00.000Z", null);
  await atribuicao(c.org, novo, c.b.id, c.dono.id, "TITULAR", "2026-01-01T00:00:00.000Z", null);
  await atribuicao(c.org, vencido, c.b.id, c.dono.id, "TITULAR", "2026-01-01T00:00:00.000Z", "2026-02-01T00:00:00.000Z");
  leitura(false);
  assert.deepEqual(gestores(await painel(c)), {
    "1 so legado": c.a.name, "2 divergente": c.a.name, "3 so atribuicao": "Não atribuído", "4 vencido": c.a.name,
  });
  leitura(true);
  assert.deepEqual(gestores(await painel(c)), {
    "1 so legado": "Não atribuído", "2 divergente": c.b.name, "3 so atribuicao": c.b.name, "4 vencido": "Não atribuído",
  });
});
