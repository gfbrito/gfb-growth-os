/**
 * HUB.6 no Postgres de teste: gravação idempotente por (conta, dia, hora), progresso retomável, token decifrado
 * pelo mecanismo existente e lista de contas com o critério do agendador. Graph falso (sem rede).
 * Sem ALLOW_DB_TESTS=1 pula; com ele, banco fora do padrão fica vermelho.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../../test/dbGuard.js";
import type { FetchLike } from "./retro.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const P = `hub6db${Date.now().toString(36)}`;
const ORG = `${P}-org`;
const CA = `${P}-a`;
const CB = `${P}-b`;
const CX = `${P}-x`;
const ACT1 = `act_9${Date.now() % 1_000_000_000}1`;
const ACT2 = `act_9${Date.now() % 1_000_000_000}2`;
const TOKEN = `EAAhub6${P}tokenquenuncaaparece`;
const JOB = `t${P}`.slice(0, 40);

let prisma: any;
let prismaBase: any;

before(async () => {
  if (!enabled) return;
  assertTestDatabase(process.env.DATABASE_URL);
  ({ prisma, prismaBase } = await import("../../../services/prisma.js"));
  const now = new Date();
  await prisma.organization.create({ data: { id: ORG, name: `${P} org`, slug: ORG } });
  const cli = (id: string, data: Record<string, unknown>) =>
    prisma.client.create({ data: { id, organizationId: ORG, name: id, slug: id, createdAt: now, updatedAt: now, isActive: true, ...data } });
  await cli(CA, { metaToken: TOKEN, metaTokenValid: true, selectedAdAccountIds: [ACT1, ACT2.replace("act_", "")] });
  await cli(CB, { metaToken: `${TOKEN}b`, metaTokenValid: true, selectedAdAccountIds: [ACT1] });
  // token inválido: fica de fora como no agendador
  await cli(CX, { metaToken: `${TOKEN}x`, metaTokenValid: false, selectedAdAccountIds: [ACT2] });
});

after(async () => {
  if (!enabled || !prisma) return;
  await prisma.hubRetroAccountHour.deleteMany({ where: { clientId: { in: [CA, CB, CX] } } });
  await prisma.hubBackfillProgress.deleteMany({ where: { clientId: { in: [CA, CB, CX] } } });
  await prisma.client.deleteMany({ where: { id: { in: [CA, CB, CX] } } });
  await prisma.organization.deleteMany({ where: { id: ORG } });
  await prisma.$disconnect();
});

function fakeFetch(seen: Array<{ method: string; url: URL }>): FetchLike {
  return async (url, init) => {
    seen.push({ method: init.method, url });
    const parts = url.pathname.split("/").filter(Boolean);
    let body: unknown;
    if (parts.length === 2) body = { timezone_name: "America/Sao_Paulo", currency: "BRL" };
    else if (!url.searchParams.get("breakdowns")) body = { data: [{ date_start: "2025-11-28", date_stop: "2025-11-28", spend: "50" }, { date_start: "2025-11-29", date_stop: "2025-11-29", spend: "0" }] };
    else
      body = {
        data: [0, 1, 23].map((h) => ({
          date_start: "2025-11-28",
          date_stop: "2025-11-28",
          hourly_stats_aggregated_by_advertiser_time_zone: `${String(h).padStart(2, "0")}:00:00 - ${String(h).padStart(2, "0")}:59:59`,
          spend: "12.345",
          impressions: "1000",
          clicks: "10",
          inline_link_clicks: "7",
          actions: [{ action_type: "onsite_conversion.messaging_conversation_started_7d", value: "2" }],
        })),
      };
    return { status: 200, ok: true, headers: { get: (k: string) => (k === "x-app-usage" ? JSON.stringify({ call_count: 3, total_time: 2, total_cputime: 1 }) : null) }, text: async () => JSON.stringify(body) };
  };
}

test("lista de contas: critério do agendador, conta em dois clientes vira uma entrada, --contas filtra", { skip }, async () => {
  const { listBackfillAccounts } = await import("./retro.store.js");
  const all = await listBackfillAccounts(prisma);
  const a1 = all.accounts.find((a) => a.adAccountId === ACT1);
  const a2 = all.accounts.find((a) => a.adAccountId === ACT2);
  assert.deepEqual(a1?.clientIds, [CA, CB]);
  assert.deepEqual(a2?.clientIds, [CA], "cliente com token inválido fica de fora; id sem act_ é normalizado");
  const only = await listBackfillAccounts(prisma, [ACT2.replace("act_", ""), "act_000"]);
  assert.deepEqual(only.accounts.map((a) => a.adAccountId), [ACT2]);
  assert.deepEqual(only.notFound, ["act_000"]);
});

test("token: cifrado no banco, decifrado pelo store", { skip }, async () => {
  const { prismaRetroStore } = await import("./retro.store.js");
  const raw = await prismaBase.client.findUnique({ where: { id: CA }, select: { metaToken: true } });
  const { encryptionKeyRing, isEncrypted } = await import("../../../utils/crypto.js");
  // com chave configurada (produção) o banco guarda cifrado; sem chave (CI) guarda como veio
  if (encryptionKeyRing().current) assert.ok(isEncrypted(raw.metaToken), "em repouso não é texto puro");
  assert.equal(await prismaRetroStore(prisma).getToken(CA), TOKEN);
  assert.equal(await prismaRetroStore(prisma).getToken(`${P}-nao-existe`), null);
});

test("rodada completa no banco: grava horas por (conta, dia, hora), progresso ok, rodar de novo não duplica nem chama a Meta", { skip }, async () => {
  const { runBackfill } = await import("./retro.js");
  const { prismaRetroStore } = await import("./retro.store.js");
  const store = prismaRetroStore(prisma);
  const seen: Array<{ method: string; url: URL }> = [];
  const logs: string[] = [];
  const deps = { fetch: fakeFetch(seen), store, sleep: async () => {}, log: (m: string, x?: unknown) => void logs.push(`${m} ${JSON.stringify(x ?? {})}`) };
  const opts = { job: JOB, since: "2025-11-10", until: "2026-01-10", accounts: [{ adAccountId: ACT1, clientIds: [CA, CB] }], apiVersion: "v23.0" };

  const r1 = await runBackfill(deps, opts);
  assert.equal(r1.accounts[0].status, "ok");
  assert.ok(seen.every((s) => s.method === "GET"));
  const rows = await prisma.hubRetroAccountHour.findMany({ where: { adAccountId: ACT1 }, orderBy: { hour: "asc" } });
  assert.deepEqual(rows.map((r: any) => r.hour), [0, 1, 23]);
  assert.equal(rows[0].date.toISOString().slice(0, 10), "2025-11-28");
  assert.equal(String(rows[0].spend), "12.35");
  assert.equal(rows[0].clientId, CA);
  assert.equal(rows[0].timezoneName, "America/Sao_Paulo");
  assert.equal(rows[0].attributionWindows, '["7d_click","1d_view"]');
  assert.equal(rows[0].job, JOB);
  const p = await prisma.hubBackfillProgress.findUnique({ where: { job_adAccountId: { job: JOB, adAccountId: ACT1 } } });
  assert.equal(p.status, "ok");
  assert.deepEqual(p.spendDays, ["2025-11-28"]);
  assert.deepEqual(p.covered, [["2025-11-28", "2025-11-28"]]);
  assert.equal(p.firstHourlyDay.toISOString().slice(0, 10), "2025-11-28");
  assert.equal(p.rows, 3);
  assert.equal(p.calls, 3);
  assert.equal(p.maxUsagePct, 3);

  // de novo: conta já ok, nenhuma chamada
  const n = seen.length;
  const r2 = await runBackfill(deps, opts);
  assert.equal(r2.accounts[0].status, "ja_ok");
  assert.equal(seen.length, n);

  // refazer: mesmas chaves, sem duplicar
  const r3 = await runBackfill(deps, { ...opts, refazer: true });
  assert.equal(r3.accounts[0].status, "ok");
  assert.equal(await prisma.hubRetroAccountHour.count({ where: { adAccountId: ACT1 } }), 3);
  assert.ok(!logs.join("\n").includes(TOKEN), "token nunca no log");
});

test("progresso parado volta do banco igual (retomada) e a chave primária recusa duplicata", { skip }, async () => {
  const { prismaRetroStore } = await import("./retro.store.js");
  const store = prismaRetroStore(prisma);
  const p = {
    job: JOB, adAccountId: ACT2, clientId: CA, status: "parado_cota" as const, since: "2025-11-10", until: "2026-01-10", timezoneName: "America/Sao_Paulo",
    spendDays: ["2025-11-10", "2025-11-11"], covered: [["2025-11-10", "2025-11-10"]] as Array<[string, string]>, firstHourlyDay: "2025-11-10",
    daysOutOfWindow: [], rows: 24, calls: 4, maxUsagePct: 51, lastError: "uso do app em 51% (> 50%)", startedAt: new Date("2026-12-24T04:00:00Z"), finishedAt: null,
  };
  await store.saveProgress(p);
  assert.deepEqual(await store.getProgress(JOB, ACT2), p);
  await assert.rejects(
    prisma.hubRetroAccountHour.createMany({
      data: [0, 0].map(() => ({ adAccountId: ACT2, date: new Date("2025-11-10T00:00:00Z"), hour: 5, clientId: CA, attributionWindows: "[]", apiVersion: "v23.0", job: JOB })),
    })
  );
});

test("R5: trava consultiva impede a segunda cópia; o guard para com sync rodando e com a trava perdida", { skip }, async () => {
  const { tomarTrava, backfillGuard } = await import("./retro.store.js");
  const a = await tomarTrava(process.env.DATABASE_URL!);
  const b = await tomarTrava(process.env.DATABASE_URL!);
  try {
    assert.equal(a.ok, true);
    assert.equal(b.ok, false, "segunda cópia não pega a trava");
    assert.equal(await b.confere(), false);
    const guard = backfillGuard(prisma, a);
    assert.equal(await guard(), null);
    const log = await prisma.adsSyncLog.create({ data: { clientId: CA, adAccountId: ACT1, job: "insights", status: "rodando" } });
    try {
      assert.match((await guard()) ?? "", /sync do Meta Ads rodando/);
    } finally {
      await prisma.adsSyncLog.delete({ where: { id: log.id } });
    }
    assert.match((await backfillGuard(prisma, b)()) ?? "", /trava/);
  } finally {
    await a.soltar();
    await b.soltar();
  }
  const c = await tomarTrava(process.env.DATABASE_URL!);
  assert.equal(c.ok, true, "solta ao fim");
  await c.soltar();
});
