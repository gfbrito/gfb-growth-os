/**
 * Regras de alerta personalizadas (push_rules): métrica de um cliente comparada a um limite.
 *
 * - Avaliadas a cada 30 min, só das 07:00 às 23:59 BRT (fora disso o tick não avalia nada).
 * - Métricas (dados do banco; os insights da Meta vão até ONTEM, não há "hoje" ao vivo):
 *     custo_resultado    custo por resultado principal do cliente; janela "ontem" ("hoje" é aceito como
 *                        apelido de "ontem") ou "7d" (semana D-7..D-1 da métrica principal da carteira)
 *     gasto_dia          investimento de ONTEM (soma das contas selecionadas)
 *     sem_leads_horas    horas desde o último lead do Meta Lead Ads (cliente sem nenhum lead → sem valor, não dispara)
 *     roas               ROAS da semana (D-7..D-1)
 *     resultados_dia     resultados (tipo principal) de ONTEM; avaliada só no tick das 9h BRT e no máximo 1x por dia
 *     seguidores_semana  saldo de seguidores na semana (D-7..D-1)
 * - Dispara quando a condição é verdadeira e o intervalo mínimo (cooldown_hours) passou. A trava é atômica
 *   (UPDATE ... WHERE last_fired_at IS NULL OR last_fired_at <= corte): duas réplicas não mandam em dobro.
 * - Destinatários: recipients null = só quem criou; senão o público (push.audience.ts). "clientes" sem
 *   lista de clientes = usuários do cliente da regra. Ignora preferências de evento (alerta pedido pela agência).
 * - PUSH_RULES_DISABLED=1 ou PUSH_DISABLED=1 desligam o agendador; NODE_ENV=test nunca roda.
 */
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { trackTimer } from "../../utils/shutdown.js";
import { beatFail, beatOk, beatStart, registerScheduler } from "../ops/heartbeat.js";
import * as trafficRepo from "../traffic/traffic.repo.js";
import { addDays, addInto, emptySums, resultsOf, todayBRT, type Sums } from "../traffic/traffic.metrics.js";
import { followersGain, loadMainMetric, metricWindows, type MainMetric, type MetricClient, type OrganicDay } from "../dashboard/portfolio.metric.js";
import { loadAudienceMembers, parseAudience, resolveAudience, type Audience } from "./push.audience.js";
import { sendToUsers, type SendOpts, type SendSummary } from "./push.service.js";
import { pushUrls, type ParseResult, type PushPayload } from "./push.validation.js";
import { ownedWhere } from "../traffic/leadRouting.js";

// ---------------------------------------------------------------------------
// Contrato
// ---------------------------------------------------------------------------

export const RULE_METRICS = ["custo_resultado", "gasto_dia", "sem_leads_horas", "roas", "resultados_dia", "seguidores_semana"] as const;
export type RuleMetric = (typeof RULE_METRICS)[number];
export const RULE_OPERATORS = [">", "<", ">=", "<="] as const;
export type RuleOperator = (typeof RULE_OPERATORS)[number];
export const RULE_WINDOWS = ["ontem", "7d"] as const;
export type RuleWindow = (typeof RULE_WINDOWS)[number];

export const DEFAULT_OPERATOR: Record<RuleMetric, RuleOperator> = {
  custo_resultado: ">",
  gasto_dia: ">",
  sem_leads_horas: ">=",
  roas: "<",
  resultados_dia: "<",
  seguidores_semana: "<",
};

export const METRIC_LABELS: Record<RuleMetric, string> = {
  custo_resultado: "Custo por resultado",
  gasto_dia: "Investimento de ontem",
  sem_leads_horas: "Horas sem lead",
  roas: "ROAS (7 dias)",
  resultados_dia: "Resultados de ontem",
  seguidores_semana: "Seguidores na semana",
};

export const isRuleMetric = (v: unknown): v is RuleMetric => typeof v === "string" && (RULE_METRICS as readonly string[]).includes(v);
export const isRuleOperator = (v: unknown): v is RuleOperator => typeof v === "string" && (RULE_OPERATORS as readonly string[]).includes(v);

export const DEFAULT_COOLDOWN_HOURS = 24;
export const MAX_COOLDOWN_HOURS = 168;
export const RULE_TICK_MS = 30 * 60_000;
export const RULE_FIRST_TICK_MS = 3 * 60_000;
export const RULE_HOUR_FROM = 7;
export const RULE_HOUR_TO = 23;
export const RESULTADOS_DIA_HOUR = 9;
export const RULE_CONCURRENCY = 3;

export interface RuleInput {
  clientId: string;
  name: string;
  metric: RuleMetric;
  operator: RuleOperator;
  threshold: number;
  window: RuleWindow | null;
  enabled: boolean;
  recipients: Audience | null;
  cooldownHours: number;
}

// ---------------------------------------------------------------------------
// Validação
// ---------------------------------------------------------------------------

/** Corpo do POST (completo) ou PUT (partial = só os campos enviados). */
export function parseRuleBody(body: unknown, partial = false): ParseResult<Partial<RuleInput>> {
  const b = (body && typeof body === "object" && !Array.isArray(body) ? body : null) as Record<string, unknown> | null;
  if (!b) return { ok: false, error: "Regra inválida" };
  const out: Partial<RuleInput> = {};
  const has = (k: string) => Object.hasOwn(b, k) && b[k] !== undefined;

  if (has("clientId") || !partial) {
    if (typeof b.clientId !== "string" || !b.clientId || b.clientId.length > 64) return { ok: false, error: "Escolha o cliente da regra" };
    out.clientId = b.clientId;
  }
  if (has("name") || !partial) {
    const n = typeof b.name === "string" ? b.name.replace(/\s+/g, " ").trim() : "";
    if (!n || n.length > 80) return { ok: false, error: "Nome da regra deve ter de 1 a 80 caracteres" };
    out.name = n;
  }
  if (has("metric") || !partial) {
    if (!isRuleMetric(b.metric)) return { ok: false, error: "Métrica inválida" };
    out.metric = b.metric;
  }
  if (has("operator")) {
    if (!isRuleOperator(b.operator)) return { ok: false, error: "Operador inválido (>, <, >= ou <=)" };
    out.operator = b.operator;
  } else if (!partial && out.metric) out.operator = DEFAULT_OPERATOR[out.metric];
  if (has("threshold") || !partial) {
    const t = typeof b.threshold === "string" && b.threshold.trim() !== "" ? Number(b.threshold.replace(",", ".")) : b.threshold;
    if (typeof t !== "number" || !Number.isFinite(t) || t < 0 || t > 1e9) return { ok: false, error: "Limite deve ser um número maior ou igual a zero" };
    out.threshold = t;
  }
  if (has("window") && b.window !== null) {
    const w = b.window === "hoje" ? "ontem" : b.window;
    if (!(RULE_WINDOWS as readonly unknown[]).includes(w)) return { ok: false, error: "Janela inválida (ontem ou 7d)" };
    out.window = w as RuleWindow;
  } else if (has("window") || !partial) out.window = null;
  if (has("enabled")) {
    if (typeof b.enabled !== "boolean") return { ok: false, error: "Campo enabled inválido" };
    out.enabled = b.enabled;
  } else if (!partial) out.enabled = true;
  if (has("recipients") || !partial) {
    if (b.recipients === null || b.recipients === undefined) out.recipients = null;
    else {
      const a = parseAudience(b.recipients);
      if (!a.ok) return a;
      out.recipients = a.value;
    }
  }
  if (has("cooldownHours")) {
    const c = b.cooldownHours;
    if (typeof c !== "number" || !Number.isInteger(c) || c < 1 || c > MAX_COOLDOWN_HOURS) return { ok: false, error: `Intervalo mínimo deve ser de 1 a ${MAX_COOLDOWN_HOURS} horas` };
    out.cooldownHours = c;
  } else if (!partial) out.cooldownHours = DEFAULT_COOLDOWN_HOURS;
  return { ok: true, value: out };
}

/** Janela efetiva: só custo_resultado usa janela (padrão 7d); as outras não têm. */
export function effectiveWindow(metric: RuleMetric, w: string | null | undefined): RuleWindow | null {
  if (metric !== "custo_resultado") return null;
  return w === "ontem" || w === "hoje" ? "ontem" : "7d";
}

// ---------------------------------------------------------------------------
// Avaliação (pura)
// ---------------------------------------------------------------------------

export function compare(value: number, op: RuleOperator, threshold: number): boolean {
  switch (op) {
    case ">": return value > threshold;
    case "<": return value < threshold;
    case ">=": return value >= threshold;
    case "<=": return value <= threshold;
  }
}

/**
 * Condição da regra. Sem valor (null) nunca dispara — inclusive em sem_leads_horas quando o cliente
 * nunca teve lead: não há "desde quando" para contar, e avisar todo dia um cliente sem formulário seria ruído.
 */
export function evaluateRule(rule: { operator: string; threshold: number }, value: number | null): { value: number | null; wouldFire: boolean } {
  if (value === null || !Number.isFinite(value) || !isRuleOperator(rule.operator)) return { value, wouldFire: false };
  return { value, wouldFire: compare(value, rule.operator, rule.threshold) };
}

export function cooldownPassed(lastFiredAt: Date | null | undefined, cooldownHours: number, now: Date): boolean {
  if (!lastFiredAt) return true;
  return now.getTime() - lastFiredAt.getTime() >= Math.max(1, cooldownHours) * 3600_000;
}

const BRT_OFFSET_MS = -3 * 3600_000;
export function brtClock(now: Date): { date: string; hour: number } {
  const b = new Date(now.getTime() + BRT_OFFSET_MS);
  return { date: b.toISOString().slice(0, 10), hour: b.getUTCHours() };
}

/** O tick avalia regras agora? (07–23 BRT) */
export function inRuleHours(now: Date): boolean {
  const { hour } = brtClock(now);
  return hour >= RULE_HOUR_FROM && hour <= RULE_HOUR_TO;
}

/** A regra deve ser avaliada neste tick? (horário geral + resultados_dia só às 9h e 1x por dia) */
export function ruleDueNow(rule: { metric: string; lastFiredAt: Date | null }, now: Date): boolean {
  if (!inRuleHours(now)) return false;
  if (rule.metric === "resultados_dia") {
    const { hour, date } = brtClock(now);
    if (hour !== RESULTADOS_DIA_HOUR) return false;
    if (rule.lastFiredAt && brtClock(rule.lastFiredAt).date === date) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Formatação
// ---------------------------------------------------------------------------

const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const int = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 0 });
const dec1 = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 2 });

/** Valor no formato da métrica ("R$ 467,00", "2,4x", "13 h", "42"). */
export function formatMetricValue(metric: RuleMetric, v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "sem dado";
  switch (metric) {
    case "custo_resultado":
    case "gasto_dia":
      return brl.format(v).replace(/ /g, " ");
    case "roas":
      return `${dec1.format(v)}x`;
    case "sem_leads_horas":
      return `${int.format(Math.floor(v))} h`;
    default:
      return int.format(v);
  }
}

export function buildRulePayload(rule: { id: string; name: string; metric: RuleMetric; threshold: number; clientId: string }, clientName: string, value: number): PushPayload {
  return {
    title: `🔔 ${rule.name}`,
    body: `${clientName}: ${METRIC_LABELS[rule.metric]} = ${formatMetricValue(rule.metric, value)} (limite ${formatMetricValue(rule.metric, rule.threshold)})`,
    url: rule.metric === "seguidores_semana" ? pushUrls.organic(rule.clientId) : pushUrls.trafficOverview(rule.clientId),
    tag: `regra-${rule.id}`,
  };
}

// ---------------------------------------------------------------------------
// Dados
// ---------------------------------------------------------------------------

export interface RuleClient extends MetricClient {
  name: string;
  tradeName: string | null;
  organizationId: string;
}

export interface RuleData {
  mainMetric(c: RuleClient): Promise<MainMetric | null>;
  /** Somas do dia (YYYY-MM-DD) em todas as contas selecionadas do cliente. */
  dayTotals(c: RuleClient, day: string): Promise<Sums | null>;
  lastLeadAt(clientId: string): Promise<Date | null>;
  followersWeek(c: RuleClient, now: Date): Promise<number | null>;
}

const ACT_RE = /^act_\d{3,25}$/;
function normAct(v: unknown): string | null {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const s = String(v).trim();
  const id = /^\d+$/.test(s) ? `act_${s}` : s;
  return ACT_RE.test(id) ? id : null;
}

function igIds(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return [...new Set(v.map((a) => (a && typeof a === "object" ? String((a as { id?: unknown }).id ?? "") : "")).filter((id) => /^\d{5,20}$/.test(id)))];
}

export const prismaRuleData: RuleData = {
  mainMetric: (c) => loadMainMetric(c),
  dayTotals: async (c, day) => {
    const contas = [...new Set((c.selectedAdAccountIds ?? []).map(normAct).filter((x): x is string => !!x))];
    if (!contas.length) return null;
    const total = emptySums();
    for (const conta of contas) {
      for (const r of await trafficRepo.sumInsightsBy(c.id, conta, day, day, "campaignId")) addInto(total, r);
    }
    return total;
  },
  lastLeadAt: async (clientId) => {
    const r = await prisma.adsLead.aggregate({ where: { clientId, ...ownedWhere() }, _max: { createdTime: true } });
    return r._max.createdTime ?? null;
  },
  followersWeek: async (c, now) => {
    const ids = igIds(c.selectedInstagramAccounts);
    if (!ids.length) return null;
    const { semana } = metricWindows(todayBRT(now.getTime()));
    const rows = await prisma.organicDailyMetric.findMany({
      where: { clientId: c.id, igUserId: { in: ids }, date: { gte: new Date(`${addDays(semana.inicio, -8)}T00:00:00Z`), lte: new Date(`${semana.fim}T00:00:00Z`) } },
      select: { igUserId: true, date: true, newFollowers: true, lostFollowers: true, followersCount: true },
    });
    const days: OrganicDay[] = rows.map((r) => ({
      igUserId: r.igUserId, date: r.date.toISOString().slice(0, 10), newFollowers: r.newFollowers, lostFollowers: r.lostFollowers, followersCount: r.followersCount,
    }));
    return followersGain(days, semana);
  },
};

const round2 = (v: number) => Math.round(v * 100) / 100;

/** Valor atual da métrica da regra. null = sem dado (não dispara). */
export async function computeMetric(
  rule: { metric: RuleMetric; window: string | null },
  c: RuleClient,
  data: RuleData,
  now: Date,
): Promise<number | null> {
  const ontem = addDays(todayBRT(now.getTime()), -1);
  switch (rule.metric) {
    case "custo_resultado": {
      const m = await data.mainMetric(c);
      if (!m || !m.tipo) return null;
      if (effectiveWindow(rule.metric, rule.window) === "7d") return m.semana.custo;
      const s = await data.dayTotals(c, ontem);
      if (!s) return null;
      const r = resultsOf(s, m.tipo);
      if (r <= 0) return null; // sem resultado: custo indefinido (para isso, use gasto_dia ou resultados_dia)
      return round2(m.tipo === "alcance" ? (s.spend / r) * 1000 : s.spend / r);
    }
    case "gasto_dia": {
      const s = await data.dayTotals(c, ontem);
      return s ? round2(s.spend) : null;
    }
    case "resultados_dia": {
      const m = await data.mainMetric(c);
      if (!m || !m.tipo) return null;
      const s = await data.dayTotals(c, ontem);
      return s ? resultsOf(s, m.tipo) : null;
    }
    case "roas": {
      const m = await data.mainMetric(c);
      return m ? m.semana.roas : null;
    }
    case "sem_leads_horas": {
      const last = await data.lastLeadAt(c.id);
      if (!last) return null;
      return Math.max(0, Math.floor((now.getTime() - last.getTime()) / 3600_000));
    }
    case "seguidores_semana":
      return data.followersWeek(c, now);
  }
}

// ---------------------------------------------------------------------------
// Execução
// ---------------------------------------------------------------------------

export interface RuleRow {
  id: string;
  organizationId: string;
  createdBy: string | null;
  clientId: string;
  name: string;
  metric: string;
  operator: string;
  threshold: number;
  window: string | null;
  recipients: unknown;
  cooldownHours: number;
  lastFiredAt: Date | null;
  client: RuleClient;
}

export interface RulesDeps {
  listRules(): Promise<RuleRow[]>;
  data: RuleData;
  /** Trava atômica do disparo; true = este processo dispara. */
  claimFire(rule: RuleRow, value: number, now: Date): Promise<boolean>;
  recordCheck(ruleId: string, value: number | null, now: Date): Promise<void>;
  recipients(rule: RuleRow): Promise<string[]>;
  send(userIds: string[], payload: PushPayload, opts: SendOpts): Promise<SendSummary>;
}

const RULE_CLIENT_SELECT = {
  id: true, name: true, tradeName: true, organizationId: true,
  mainResultType: true, targetCplCents: true, targetRoas: true, monthlyFollowersGoal: true, goalProducts: true,
  selectedAdAccountIds: true, selectedInstagramAccounts: true,
} as const;

/** Destinatários da regra (null = só quem criou). */
export async function ruleRecipients(rule: Pick<RuleRow, "organizationId" | "clientId" | "createdBy" | "recipients">): Promise<string[]> {
  if (rule.recipients === null || rule.recipients === undefined) return rule.createdBy ? [rule.createdBy] : [];
  const a = parseAudience(rule.recipients);
  if (!a.ok) return rule.createdBy ? [rule.createdBy] : [];
  const aud: Audience = a.value.tipo === "clientes" && !a.value.clientIds ? { ...a.value, clientIds: [rule.clientId] } : a.value;
  return resolveAudience(aud, await loadAudienceMembers(rule.organizationId));
}

export const prismaRulesDeps: RulesDeps = {
  listRules: async () => {
    const rows = await prisma.pushRule.findMany({
      where: { enabled: true, client: { isActive: true } },
      select: {
        id: true, organizationId: true, createdBy: true, clientId: true, name: true, metric: true, operator: true, threshold: true,
        window: true, recipients: true, cooldownHours: true, lastFiredAt: true, client: { select: RULE_CLIENT_SELECT },
      },
      orderBy: { createdAt: "asc" },
    });
    return rows as unknown as RuleRow[];
  },
  data: prismaRuleData,
  claimFire: async (rule, value, now) => {
    const cutoff = new Date(now.getTime() - Math.max(1, rule.cooldownHours) * 3600_000);
    const r = await prisma.pushRule.updateMany({
      where: { id: rule.id, enabled: true, OR: [{ lastFiredAt: null }, { lastFiredAt: { lte: cutoff } }] },
      data: { lastFiredAt: now, lastValue: value, lastCheckedAt: now },
    });
    return r.count === 1;
  },
  recordCheck: async (ruleId, value, now) => {
    await prisma.pushRule.updateMany({ where: { id: ruleId }, data: { lastValue: value, lastCheckedAt: now } });
  },
  recipients: ruleRecipients,
  send: (userIds, payload, opts) => sendToUsers(userIds, payload, opts),
};

export const RULE_SEND_OPTS: SendOpts = { ttl: 6 * 3600, urgency: "normal" };

export interface RulesStats {
  checked: number;
  fired: number;
  skipped: number;
  errors: number;
}

/** Avalia uma regra agora (sem a trava de horário). */
export async function evaluateRuleNow(rule: Pick<RuleRow, "metric" | "window" | "operator" | "threshold" | "client">, data: RuleData, now: Date) {
  if (!isRuleMetric(rule.metric)) return { value: null, wouldFire: false };
  const value = await computeMetric({ metric: rule.metric, window: rule.window }, rule.client, data, now);
  return evaluateRule(rule, value);
}

async function eachLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/** Um ciclo: avalia as regras devidas, no máximo RULE_CONCURRENCY clientes em paralelo. Não lança por regra. */
export async function runPushRulesOnce(now: Date = new Date(), deps: RulesDeps = prismaRulesDeps): Promise<RulesStats> {
  const stats: RulesStats = { checked: 0, fired: 0, skipped: 0, errors: 0 };
  if (!inRuleHours(now)) return stats;
  const rules = (await deps.listRules()).filter((r) => isRuleMetric(r.metric));
  const byClient = new Map<string, RuleRow[]>();
  for (const r of rules) (byClient.get(r.clientId) ?? (byClient.set(r.clientId, []), byClient.get(r.clientId)!)).push(r);

  await eachLimit([...byClient.values()], RULE_CONCURRENCY, async (list) => {
    for (const rule of list) {
      try {
        if (!ruleDueNow(rule, now)) {
          stats.skipped++;
          continue;
        }
        const { value, wouldFire } = await evaluateRuleNow(rule, deps.data, now);
        stats.checked++;
        if (!wouldFire || value === null || !cooldownPassed(rule.lastFiredAt, rule.cooldownHours, now)) {
          await deps.recordCheck(rule.id, value, now);
          continue;
        }
        if (!(await deps.claimFire(rule, value, now))) continue;
        const userIds = await deps.recipients(rule);
        if (!userIds.length) continue;
        const name = rule.client.tradeName || rule.client.name;
        const r = await deps.send(userIds, buildRulePayload({ ...rule, metric: rule.metric as RuleMetric }, name, value), RULE_SEND_OPTS);
        stats.fired++;
        logger.info({ ruleId: rule.id, clientId: rule.clientId, value, recipients: userIds.length, sent: r.sent, failed: r.failed }, "Regra de alerta disparada");
      } catch (err) {
        stats.errors++;
        logger.warn({ ruleId: rule.id, clientId: rule.clientId, err: (err as Error)?.message?.slice(0, 300) }, "Regra de alerta: falha ao avaliar");
      }
    }
  });
  return stats;
}

let started = false;
let ticking = false;

async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  beatStart("push-rules");
  try {
    const s = await runPushRulesOnce();
    beatOk("push-rules");
    if (s.fired || s.errors) logger.info(s, "Regras de alerta: ciclo");
  } catch (err) {
    beatFail("push-rules", err);
    logger.error({ err: (err as Error)?.message }, "Regras de alerta: falha no ciclo");
  } finally {
    ticking = false;
  }
}

/** Chamado no boot (server.ts). PUSH_RULES_DISABLED=1 ou PUSH_DISABLED=1 desligam. */
export function startPushRulesScheduler(): void {
  if (started) return;
  if (process.env.NODE_ENV === "test" || process.env.PUSH_RULES_DISABLED === "1" || process.env.PUSH_DISABLED === "1") return;
  started = true;
  registerScheduler("push-rules", { intervalMs: RULE_TICK_MS, firstDelayMs: RULE_FIRST_TICK_MS, maxRunMs: 25 * 60_000 });
  const first = trackTimer(setTimeout(() => {
    void tick();
    const iv = trackTimer(setInterval(() => void tick(), RULE_TICK_MS));
    iv.unref?.();
  }, RULE_FIRST_TICK_MS));
  first.unref?.();
}

export { RULE_CLIENT_SELECT };
