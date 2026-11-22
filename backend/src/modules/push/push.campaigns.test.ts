/**
 * Mensagens manuais/agendadas: público, permissão do autor, validação e envio sem duplicar. Sem banco.
 *   cd backend && node --import tsx --test src/modules/push/push.campaigns.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const { UserRole } = await import("@prisma/client");
const aud = await import("./push.audience.js");
const camp = await import("./push.campaigns.js");
type AudienceMember = import("./push.audience.js").AudienceMember;
type CampaignDeps = import("./push.campaigns.js").CampaignDeps;
type Audience = import("./push.audience.js").Audience;

const MEMBERS: AudienceMember[] = [
  { userId: "owner", role: UserRole.OWNER, isActive: true, clientIds: [] },
  { userId: "gestor", role: UserRole.GESTOR, isActive: true, clientIds: ["c1"] },
  { userId: "cli1", role: UserRole.CLIENT, isActive: true, clientIds: ["c1"] },
  { userId: "att1", role: UserRole.COLLABORATOR, isActive: true, clientIds: ["c1"] },
  { userId: "cli2", role: UserRole.CLIENT, isActive: true, clientIds: ["c2"] },
  { userId: "semVinculo", role: UserRole.CLIENT, isActive: true, clientIds: [] },
  { userId: "inativo", role: UserRole.CLIENT, isActive: false, clientIds: ["c1"] },
];
const A = (a: Partial<Audience> & { tipo: Audience["tipo"] }): Audience => ({ clientIds: null, userIds: [], ...a });
const res = (a: Audience) => aud.resolveAudience(a, MEMBERS).sort();

test("público: equipe, clientes, todos e usuários", () => {
  assert.deepEqual(res(A({ tipo: "equipe" })), ["gestor", "owner"]);
  assert.deepEqual(res(A({ tipo: "clientes" })), ["att1", "cli1", "cli2"]);
  assert.deepEqual(res(A({ tipo: "clientes", clientIds: ["c2"] })), ["cli2"]);
  assert.deepEqual(res(A({ tipo: "todos", clientIds: ["c1"] })), ["att1", "cli1", "gestor", "owner"]);
  assert.deepEqual(res(A({ tipo: "usuarios", userIds: ["cli2", "inativo", "fantasma"] })), ["cli2"]);
});

test("público: validação do formato", () => {
  assert.equal(aud.parseAudience({ tipo: "x" }).ok, false);
  assert.equal(aud.parseAudience({ tipo: "usuarios", userIds: [] }).ok, false);
  assert.equal(aud.parseAudience({ tipo: "clientes", clientIds: [] }).ok, false);
  assert.equal(aud.parseAudience({ tipo: "clientes", clientIds: "c1" }).ok, false);
  const ok = aud.parseAudience({ tipo: "equipe", clientIds: ["c1"], userIds: ["x"] });
  assert.ok(ok.ok);
  if (ok.ok) assert.deepEqual(ok.value, { tipo: "equipe", clientIds: null, userIds: [] });
});

test("permissão: OWNER tudo; GESTOR só clientes seus; CLIENT nunca", () => {
  const owner = { id: "owner", role: UserRole.OWNER, organizationId: "o1", access: null };
  const gestor = { id: "gestor", role: UserRole.GESTOR, organizationId: "o1", access: { c1: ["traffic" as const] } };
  const cliente = { id: "cli1", role: UserRole.CLIENT, organizationId: "o1", access: { c1: ["traffic" as const] } };
  assert.equal(aud.checkAudienceFor(owner, A({ tipo: "todos" }), MEMBERS), null);
  assert.ok(aud.checkAudienceFor(owner, A({ tipo: "usuarios", userIds: ["fora"] }), MEMBERS));
  assert.equal(aud.checkAudienceFor(gestor, A({ tipo: "clientes", clientIds: ["c1"] }), MEMBERS), null);
  assert.ok(aud.checkAudienceFor(gestor, A({ tipo: "clientes", clientIds: ["c2"] }), MEMBERS));
  assert.ok(aud.checkAudienceFor(gestor, A({ tipo: "clientes" }), MEMBERS));
  assert.ok(aud.checkAudienceFor(gestor, A({ tipo: "equipe" }), MEMBERS));
  assert.equal(aud.checkAudienceFor(gestor, A({ tipo: "usuarios", userIds: ["cli1", "gestor"] }), MEMBERS), null);
  assert.ok(aud.checkAudienceFor(gestor, A({ tipo: "usuarios", userIds: ["cli2"] }), MEMBERS));
  assert.ok(aud.checkAudienceFor(gestor, A({ tipo: "usuarios", userIds: ["owner"] }), MEMBERS));
  assert.ok(aud.checkAudienceFor(cliente, A({ tipo: "clientes", clientIds: ["c1"] }), MEMBERS));
  assert.equal(aud.canManagePush(cliente), false);
});

test("mensagem: validação de título, texto, link e agendamento", () => {
  const now = new Date("2026-11-22T12:00:00Z");
  const base = { title: "Oi", body: "Texto", audience: { tipo: "equipe" } };
  const ok = camp.parseCampaignBody(base, now);
  assert.ok(ok.ok && ok.value.sendAt === null && ok.value.url === "/");
  assert.equal(camp.parseCampaignBody({ ...base, title: "x".repeat(61) }, now).ok, false);
  assert.equal(camp.parseCampaignBody({ ...base, body: "x".repeat(201) }, now).ok, false);
  assert.equal(camp.parseCampaignBody({ ...base, url: "http://x.com" }, now).ok, false);
  assert.equal(camp.parseCampaignBody({ ...base, url: "//x.com" }, now).ok, false);
  assert.ok(camp.parseCampaignBody({ ...base, url: "https://gfb.com.br/aula" }, now).ok);
  const later = camp.parseCampaignBody({ ...base, sendAt: "2026-11-23T09:00:00-03:00" }, now);
  assert.ok(later.ok && later.value.sendAt?.toISOString() === "2026-11-23T12:00:00.000Z");
  const past = camp.parseCampaignBody({ ...base, sendAt: "2026-11-01T09:00:00Z" }, now);
  assert.ok(past.ok && past.value.sendAt === null); // passado = agora
  assert.equal(camp.parseCampaignBody({ ...base, sendAt: "2027-06-01T00:00:00Z" }, now).ok, false);
  assert.equal(camp.parseCampaignBody({ ...base, sendAt: "amanhã" }, now).ok, false);
});

/** Banco falso com a mesma semântica do UPDATE condicional (status = 'agendada' e vencida). */
function fakeDb(rows: Array<{ id: string; sendAt: Date | null; status: string; claimedAt?: Date | null }>, now: Date) {
  const state = { rows: rows.map((r) => ({ claimedAt: null as Date | null, ...r, organizationId: "o1", createdBy: "owner", title: "T", body: "B", url: "/", audience: { tipo: "equipe" } })), sends: [] as string[][], finished: [] as Array<{ id: string; status: string }> };
  const d: CampaignDeps = {
    claim: async (id, at) => {
      await new Promise((r) => setImmediate(r)); // intercala chamadas concorrentes
      const r = state.rows.find((x) => x.id === id);
      if (!r || r.status !== "agendada" || (r.sendAt && r.sendAt > at)) return false;
      r.status = "enviando";
      r.claimedAt = at;
      return true;
    },
    dueIds: async (at) => state.rows.filter((r) => r.status === "agendada" && (!r.sendAt || r.sendAt <= at)).map((r) => r.id),
    load: async (id) => state.rows.find((r) => r.id === id) ?? null,
    finish: async (id, data) => {
      const r = state.rows.find((x) => x.id === id)!;
      if (r.status !== "enviando") return;
      r.status = data.status;
      state.finished.push({ id, status: data.status });
    },
    failStale: async (before) => {
      let n = 0;
      for (const r of state.rows) if (r.status === "enviando" && r.claimedAt && r.claimedAt < before) { r.status = "falhou"; n++; }
      return n;
    },
    members: async () => MEMBERS,
    send: async (userIds) => {
      state.sends.push(userIds);
      return { sent: userIds.length, failed: 0, removed: 0 };
    },
    now: () => now,
  };
  return { d, state };
}

test("agendador: envia só as vencidas, uma vez, mesmo com dois ciclos ao mesmo tempo", async () => {
  const now = new Date("2026-11-22T12:00:00Z");
  const { d, state } = fakeDb([
    { id: "agora", sendAt: new Date(now.getTime() - 1000), status: "agendada" },
    { id: "depois", sendAt: new Date(now.getTime() + 3600_000), status: "agendada" },
    { id: "cancelada", sendAt: null, status: "cancelada" },
  ], now);
  const [a, b] = await Promise.all([camp.runCampaignsOnce(d), camp.runCampaignsOnce(d)]);
  assert.equal(a.sent + b.sent, 1);
  assert.equal(state.sends.length, 1);
  assert.deepEqual(state.sends[0].sort(), ["gestor", "owner"]);
  assert.equal(state.rows.find((r) => r.id === "agora")!.status, "enviada");
  assert.equal(state.rows.find((r) => r.id === "depois")!.status, "agendada");
  // Próximo ciclo: nada de novo
  await camp.runCampaignsOnce(d);
  assert.equal(state.sends.length, 1);
  // Envio imediato concorrente com o agendador
  const r = await Promise.all([camp.dispatchCampaign("agora", d), camp.dispatchCampaign("agora", d)]);
  assert.deepEqual(r, [false, false]);
});

test("agendador: presa em 'enviando' vira falhou sem reenviar", async () => {
  const now = new Date("2026-11-22T12:00:00Z");
  const { d, state } = fakeDb([{ id: "presa", sendAt: null, status: "enviando", claimedAt: new Date(now.getTime() - camp.STALE_MS - 1) }], now);
  const r = await camp.runCampaignsOnce(d);
  assert.equal(r.stale, 1);
  assert.equal(state.rows[0].status, "falhou");
  assert.equal(state.sends.length, 0);
});

test("agendador: erro no envio marca falhou e não lança", async () => {
  const now = new Date("2026-11-22T12:00:00Z");
  const { d, state } = fakeDb([{ id: "x", sendAt: null, status: "agendada" }], now);
  d.send = async () => {
    throw new Error("rede");
  };
  assert.equal(await camp.dispatchCampaign("x", d), true);
  assert.equal(state.rows[0].status, "falhou");
});
