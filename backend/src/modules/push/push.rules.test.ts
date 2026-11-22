/**
 * Regras de alerta personalizadas (push.rules.ts), sem banco e sem rede.
 *   cd backend && node --import tsx --test src/modules/push/push.rules.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const R = await import("./push.rules.js");
const { emptySums } = await import("../traffic/traffic.metrics.js");
type RuleRow = import("./push.rules.js").RuleRow;
type RuleData = import("./push.rules.js").RuleData;
type RulesDeps = import("./push.rules.js").RulesDeps;
type MainMetric = import("../dashboard/portfolio.metric.js").MainMetric;

// 2026-11-22 15:00 UTC = 12:00 BRT
const NOON = new Date("2026-11-22T15:00:00Z");
const AT9 = new Date("2026-11-22T12:00:00Z"); // 09:00 BRT
const NIGHT = new Date("2026-11-22T05:00:00Z"); // 02:00 BRT

const CLIENT = {
  id: "c1", name: "Cliente Um", tradeName: "Loja Um", organizationId: "o1",
  mainResultType: null, targetCplCents: null, targetRoas: null, monthlyFollowersGoal: null, goalProducts: [],
  selectedAdAccountIds: ["act_123"], selectedInstagramAccounts: [],
};

function metric(o: { custo?: number | null; roas?: number | null; tipo?: MainMetric["tipo"] } = {}): MainMetric {
  const w = { inicio: "2026-11-15", fim: "2026-11-21", investimento: 1000, resultados: 10, custo: o.custo ?? 100, faturamento: null, roas: o.roas ?? null, status: "bom" as const };
  return {
    objetivo: "compras", objetivoLabel: "Vendas", tipo: o.tipo === undefined ? "compras" : o.tipo, label: "Compras", labelSingular: "compra", custoLabel: "Custo por compra",
    auto: false, targetCost: null, targetRoas: null, metaSeguidoresMes: null, semana: w, mes: null, produtos: [], outros: null,
  };
}

function fakeData(o: { m?: MainMetric | null; day?: Partial<ReturnType<typeof emptySums>> | null; lastLead?: Date | null; followers?: number | null } = {}): RuleData & { days: string[] } {
  const days: string[] = [];
  return {
    days,
    mainMetric: async () => (o.m === undefined ? metric() : o.m),
    dayTotals: async (_c, day) => {
      days.push(day);
      return o.day === null ? null : { ...emptySums(), ...(o.day ?? {}) };
    },
    lastLeadAt: async () => (o.lastLead === undefined ? null : o.lastLead),
    followersWeek: async () => (o.followers === undefined ? null : o.followers),
  };
}

// ---------------------------------------------------------------------------
// Validação
// ---------------------------------------------------------------------------

test("parseRuleBody: completo com padrões", () => {
  const r = R.parseRuleBody({ clientId: "c1", name: "  CPA alto ", metric: "custo_resultado", threshold: "350,5" });
  assert.ok(r.ok);
  assert.deepEqual(r.value, { clientId: "c1", name: "CPA alto", metric: "custo_resultado", operator: ">", threshold: 350.5, window: null, enabled: true, recipients: null, cooldownHours: 24 });
});

test("parseRuleBody: operador padrão por métrica e 'hoje' vira 'ontem'", () => {
  for (const [m, op] of Object.entries(R.DEFAULT_OPERATOR)) {
    const r = R.parseRuleBody({ clientId: "c1", name: "x", metric: m, threshold: 1 });
    assert.ok(r.ok && r.value.operator === op, m);
  }
  const h = R.parseRuleBody({ clientId: "c1", name: "x", metric: "custo_resultado", threshold: 1, window: "hoje" });
  assert.ok(h.ok && h.value.window === "ontem");
});

test("parseRuleBody: recusas", () => {
  const base = { clientId: "c1", name: "x", metric: "roas", threshold: 2 };
  assert.equal(R.parseRuleBody({ ...base, metric: "cpm" }).ok, false);
  assert.equal(R.parseRuleBody({ ...base, operator: "!=" }).ok, false);
  assert.equal(R.parseRuleBody({ ...base, threshold: -1 }).ok, false);
  assert.equal(R.parseRuleBody({ ...base, threshold: "abc" }).ok, false);
  assert.equal(R.parseRuleBody({ ...base, name: "" }).ok, false);
  assert.equal(R.parseRuleBody({ ...base, name: "a".repeat(81) }).ok, false);
  assert.equal(R.parseRuleBody({ ...base, clientId: "" }).ok, false);
  assert.equal(R.parseRuleBody({ ...base, window: "30d" }).ok, false);
  assert.equal(R.parseRuleBody({ ...base, cooldownHours: 0 }).ok, false);
  assert.equal(R.parseRuleBody({ ...base, cooldownHours: 200 }).ok, false);
  assert.equal(R.parseRuleBody({ ...base, recipients: { tipo: "outros" } }).ok, false);
  assert.equal(R.parseRuleBody(null).ok, false);
});

test("parseRuleBody: parcial só com o que veio; recipients com público", () => {
  const r = R.parseRuleBody({ threshold: 5, enabled: false }, true);
  assert.ok(r.ok);
  assert.deepEqual(r.value, { threshold: 5, enabled: false });
  const a = R.parseRuleBody({ recipients: { tipo: "equipe" } }, true);
  assert.ok(a.ok && a.value.recipients?.tipo === "equipe");
});

test("effectiveWindow: só custo_resultado tem janela (padrão 7d)", () => {
  assert.equal(R.effectiveWindow("custo_resultado", null), "7d");
  assert.equal(R.effectiveWindow("custo_resultado", "hoje"), "ontem");
  assert.equal(R.effectiveWindow("roas", "ontem"), null);
});

// ---------------------------------------------------------------------------
// Avaliação
// ---------------------------------------------------------------------------

test("evaluateRule: operadores e valor nulo", () => {
  assert.equal(R.evaluateRule({ operator: ">", threshold: 350 }, 467).wouldFire, true);
  assert.equal(R.evaluateRule({ operator: ">", threshold: 350 }, 350).wouldFire, false);
  assert.equal(R.evaluateRule({ operator: ">=", threshold: 350 }, 350).wouldFire, true);
  assert.equal(R.evaluateRule({ operator: "<", threshold: 2 }, 1.5).wouldFire, true);
  assert.equal(R.evaluateRule({ operator: "<=", threshold: 2 }, 2).wouldFire, true);
  assert.equal(R.evaluateRule({ operator: "<", threshold: 2 }, 2).wouldFire, false);
  assert.equal(R.evaluateRule({ operator: "<", threshold: 2 }, null).wouldFire, false);
  assert.equal(R.evaluateRule({ operator: "??", threshold: 2 }, 1).wouldFire, false);
});

test("computeMetric + evaluateRule: as 6 métricas com fixtures", async () => {
  const ev = async (metricName: string, data: RuleData, threshold: number, window: string | null = null, now = NOON) => {
    const m = metricName as import("./push.rules.js").RuleMetric;
    const v = await R.computeMetric({ metric: m, window }, CLIENT, data, now);
    return { v, fire: R.evaluateRule({ operator: R.DEFAULT_OPERATOR[m], threshold }, v).wouldFire };
  };
  // custo_resultado 7d: semana.custo da métrica principal
  assert.deepEqual(await ev("custo_resultado", fakeData({ m: metric({ custo: 467 }) }), 350, "7d"), { v: 467, fire: true });
  // custo_resultado ontem: gasto / compras do dia anterior
  const d1 = fakeData({ day: { spend: 900, purchases: 3 } });
  assert.deepEqual(await ev("custo_resultado", d1, 350, "ontem"), { v: 300, fire: false });
  assert.deepEqual(d1.days, ["2026-11-21"]);
  // sem resultado ontem: custo indefinido → não dispara
  assert.deepEqual(await ev("custo_resultado", fakeData({ day: { spend: 900, purchases: 0 } }), 350, "ontem"), { v: null, fire: false });
  // gasto_dia (ontem)
  assert.deepEqual(await ev("gasto_dia", fakeData({ day: { spend: 1234.567 } }), 1000), { v: 1234.57, fire: true });
  assert.deepEqual(await ev("gasto_dia", fakeData({ day: null }), 1000), { v: null, fire: false });
  // sem_leads_horas
  assert.deepEqual(await ev("sem_leads_horas", fakeData({ lastLead: new Date(NOON.getTime() - 13.5 * 3600_000) }), 12), { v: 13, fire: true });
  assert.deepEqual(await ev("sem_leads_horas", fakeData({ lastLead: new Date(NOON.getTime() - 2 * 3600_000) }), 12), { v: 2, fire: false });
  assert.deepEqual(await ev("sem_leads_horas", fakeData({ lastLead: null }), 12), { v: null, fire: false });
  // roas 7d
  assert.deepEqual(await ev("roas", fakeData({ m: metric({ roas: 1.8 }) }), 2.5), { v: 1.8, fire: true });
  assert.deepEqual(await ev("roas", fakeData({ m: null }), 2.5), { v: null, fire: false });
  // resultados_dia: compras de ontem
  assert.deepEqual(await ev("resultados_dia", fakeData({ day: { purchases: 2, leads: 50 } }), 5), { v: 2, fire: true });
  assert.deepEqual(await ev("resultados_dia", fakeData({ m: metric({ tipo: "leads" }), day: { purchases: 2, leads: 50 } }), 5), { v: 50, fire: false });
  // seguidores_semana
  assert.deepEqual(await ev("seguidores_semana", fakeData({ followers: -12 }), 0), { v: -12, fire: true });
  assert.deepEqual(await ev("seguidores_semana", fakeData({ followers: 40 }), 30), { v: 40, fire: false });
});

test("formatMetricValue e payload", () => {
  assert.equal(R.formatMetricValue("custo_resultado", 467), "R$ 467,00");
  assert.equal(R.formatMetricValue("roas", 2.4), "2,4x");
  assert.equal(R.formatMetricValue("sem_leads_horas", 13.9), "13 h");
  assert.equal(R.formatMetricValue("seguidores_semana", -12), "-12");
  assert.equal(R.formatMetricValue("gasto_dia", null), "sem dado");
  const p = R.buildRulePayload({ id: "r1", name: "CPA alto", metric: "custo_resultado", threshold: 350, clientId: "c1" }, "Loja Um", 467);
  assert.deepEqual(p, {
    title: "🔔 CPA alto",
    body: "Loja Um: Custo por resultado = R$ 467,00 (limite R$ 350,00)",
    url: "/?cliente=c1&aba=traffic&sub=visao_geral",
    tag: "regra-r1",
  });
  assert.equal(R.buildRulePayload({ id: "r2", name: "x", metric: "seguidores_semana", threshold: 0, clientId: "c1" }, "L", -1).url, "/?cliente=c1&aba=organic");
});

test("cooldown", () => {
  assert.equal(R.cooldownPassed(null, 24, NOON), true);
  assert.equal(R.cooldownPassed(new Date(NOON.getTime() - 23 * 3600_000), 24, NOON), false);
  assert.equal(R.cooldownPassed(new Date(NOON.getTime() - 24 * 3600_000), 24, NOON), true);
  assert.equal(R.cooldownPassed(new Date(NOON.getTime() - 2 * 3600_000), 1, NOON), true);
});

test("horário: 07–23 BRT; resultados_dia só às 9h e 1x por dia", () => {
  assert.equal(R.inRuleHours(NIGHT), false);
  assert.equal(R.inRuleHours(new Date("2026-11-22T10:00:00Z")), true); // 07:00 BRT
  assert.equal(R.inRuleHours(new Date("2026-11-23T02:59:00Z")), true); // 23:59 BRT
  assert.equal(R.inRuleHours(new Date("2026-11-23T03:00:00Z")), false); // 00:00 BRT
  assert.equal(R.ruleDueNow({ metric: "roas", lastFiredAt: null }, NOON), true);
  assert.equal(R.ruleDueNow({ metric: "sem_leads_horas", lastFiredAt: null }, NIGHT), false);
  assert.equal(R.ruleDueNow({ metric: "resultados_dia", lastFiredAt: null }, NOON), false);
  assert.equal(R.ruleDueNow({ metric: "resultados_dia", lastFiredAt: null }, AT9), true);
  assert.equal(R.ruleDueNow({ metric: "resultados_dia", lastFiredAt: new Date("2026-11-22T12:00:00Z") }, new Date("2026-11-22T12:30:00Z")), false);
  // disparou ontem às 9h BRT → hoje pode
  assert.equal(R.ruleDueNow({ metric: "resultados_dia", lastFiredAt: new Date("2026-11-21T12:00:00Z") }, AT9), true);
});

// ---------------------------------------------------------------------------
// Ciclo
// ---------------------------------------------------------------------------

function rule(o: Partial<RuleRow> = {}): RuleRow {
  return {
    id: "r1", organizationId: "o1", createdBy: "u1", clientId: "c1", name: "CPA alto", metric: "custo_resultado", operator: ">", threshold: 350,
    window: "7d", recipients: null, cooldownHours: 24, lastFiredAt: null, client: CLIENT, ...o,
  };
}

function fakeDeps(rules: RuleRow[], data: RuleData = fakeData({ m: metric({ custo: 467 }) })) {
  const sends: Array<{ userIds: string[]; title: string; body: string }> = [];
  const checks: Array<{ id: string; value: number | null }> = [];
  const fired = new Map<string, Date>();
  const deps: RulesDeps = {
    listRules: async () => rules,
    data,
    // Igual ao SQL: só um vence; respeita o cooldown pelo last_fired_at gravado
    claimFire: async (r, _v, now) => {
      const last = fired.get(r.id) ?? r.lastFiredAt;
      if (last && now.getTime() - last.getTime() < r.cooldownHours * 3600_000) return false;
      fired.set(r.id, now);
      return true;
    },
    recordCheck: async (id, value) => void checks.push({ id, value }),
    recipients: async (r) => (r.createdBy ? [r.createdBy] : []),
    send: async (userIds, p) => {
      sends.push({ userIds, title: p.title, body: p.body });
      return { sent: userIds.length, failed: 0, removed: 0 };
    },
  };
  return { deps, sends, checks };
}

test("runPushRulesOnce: dispara uma vez e respeita o cooldown no ciclo seguinte", async () => {
  const f = fakeDeps([rule()]);
  const s1 = await R.runPushRulesOnce(NOON, f.deps);
  assert.deepEqual(s1, { checked: 1, fired: 1, skipped: 0, errors: 0 });
  assert.deepEqual(f.sends, [{ userIds: ["u1"], title: "🔔 CPA alto", body: "Loja Um: Custo por resultado = R$ 467,00 (limite R$ 350,00)" }]);
  // 30 min depois: ainda verdadeiro, mas a trava (cooldown 24 h) segura
  const s2 = await R.runPushRulesOnce(new Date(NOON.getTime() + 30 * 60_000), f.deps);
  assert.equal(s2.fired, 0);
  assert.equal(f.sends.length, 1);
});

test("runPushRulesOnce: regra em cooldown não envia e grava o valor", async () => {
  const f = fakeDeps([rule({ lastFiredAt: new Date(NOON.getTime() - 3600_000) })]);
  const s = await R.runPushRulesOnce(NOON, f.deps);
  assert.equal(s.fired, 0);
  assert.equal(f.sends.length, 0);
  assert.deepEqual(f.checks, [{ id: "r1", value: 467 }]);
});

test("runPushRulesOnce: condição falsa não envia; fora do horário nem avalia", async () => {
  const f = fakeDeps([rule({ threshold: 500 })]);
  await R.runPushRulesOnce(NOON, f.deps);
  assert.equal(f.sends.length, 0);
  assert.deepEqual(f.checks, [{ id: "r1", value: 467 }]);
  const g = fakeDeps([rule()]);
  assert.deepEqual(await R.runPushRulesOnce(NIGHT, g.deps), { checked: 0, fired: 0, skipped: 0, errors: 0 });
  assert.equal(g.sends.length, 0);
});

test("runPushRulesOnce: duas réplicas → só uma envia (trava compartilhada)", async () => {
  const f = fakeDeps([rule()]);
  await Promise.all([R.runPushRulesOnce(NOON, f.deps), R.runPushRulesOnce(NOON, f.deps)]);
  assert.equal(f.sends.length, 1);
});

test("runPushRulesOnce: erro numa regra não derruba as outras", async () => {
  const data = fakeData({ m: metric({ custo: 467 }) });
  const boom: RuleData = { ...data, lastLeadAt: async () => { throw new Error("db fora"); } };
  const f = fakeDeps([rule({ id: "r-bad", metric: "sem_leads_horas", clientId: "c2", client: { ...CLIENT, id: "c2" } }), rule()], boom);
  const s = await R.runPushRulesOnce(NOON, f.deps);
  assert.equal(s.errors, 1);
  assert.equal(s.fired, 1);
});

test("runPushRulesOnce: resultados_dia só no tick das 9h", async () => {
  const data = fakeData({ day: { purchases: 1 } });
  const f = fakeDeps([rule({ metric: "resultados_dia", operator: "<", threshold: 5, window: null })], data);
  await R.runPushRulesOnce(NOON, f.deps);
  assert.equal(f.sends.length, 0);
  await R.runPushRulesOnce(AT9, f.deps);
  assert.equal(f.sends.length, 1);
});
