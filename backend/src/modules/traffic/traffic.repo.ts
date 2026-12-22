/**
 * Read side of the "Tráfego pago" module (B2 reads data only through these).
 * Sums are done in SQL (GROUP BY); money comes back as number in account currency.
 * Dates are "YYYY-MM-DD" (ad account day), timestamps ISO-8601.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "../../services/db.js";
import { coverageOf } from "./traffic.sync.js";
import { guardaDesligada, isReleased, ownedWhere } from "./leadRouting.js";

export interface InsightRow {
  date: string;
  adAccountId: string;
  campaignId: string;
  adsetId: string;
  adId: string;
  spend: number;
  impressions: number;
  reach: number;
  clicks: number;
  inlineLinkClicks: number;
  leads: number;
  leadsForm: number;
  leadsSite: number;
  messages: number;
  purchases: number;
  purchaseValue: number;
  registrations: number;
  landingPageViews: number;
  video3s: number;
  thruplays: number;
  videoP25: number;
  videoP50: number;
  videoP75: number;
  videoP100: number;
  videoPlays: number;
}
export interface AdsAccountRow {
  clientId: string;
  adAccountId: string;
  name: string | null;
  currency: string | null;
  timezoneName: string | null;
  accountStatus: number | null;
  disableReason: number | null;
  spendCap: number | null;
  amountSpent: number | null;
  settings: Record<string, unknown>;
  lastFullSyncAt: string | null;
  backfilledFrom: string | null;
}
export interface CampaignRow {
  id: string;
  name: string;
  status: string | null;
  effectiveStatus: string | null;
  objective: string | null;
  dailyBudget: number | null;
  lifetimeBudget: number | null;
  bidStrategy: string | null;
  startTime: string | null;
  stopTime: string | null;
  issuesInfo: unknown;
}
export interface AdsetRow {
  id: string;
  campaignId: string;
  name: string;
  status: string | null;
  effectiveStatus: string | null;
  optimizationGoal: string | null;
  promotedObject: unknown;
  dailyBudget: number | null;
  lifetimeBudget: number | null;
  learningStage: "LEARNING" | "SUCCESS" | "FAIL" | null;
  startTime: string | null;
  endTime: string | null;
  issuesInfo: unknown;
}
export interface AdRow {
  id: string;
  campaignId: string;
  adsetId: string;
  name: string;
  status: string | null;
  effectiveStatus: string | null;
  creativeId: string | null;
  creativeKey: string | null;
  reviewFeedback: unknown;
  issuesInfo: unknown;
  createdTime: string | null;
}
export interface CreativeUniqueRow {
  key: string;
  kind: "video" | "imagem" | "carrossel" | "outro";
  mediaId: string | null;
  durationS: number | null;
  thumbPath: string | null;
  title: string | null;
  body: string | null;
  cta: string | null;
  isDynamic: boolean;
  assetCount: number;
  firstSeen: string | null;
  lastSeen: string | null;
  texts: Array<{ title: string | null; body: string | null; cta: string | null }>;
}
export interface LeadRowDb {
  id: string;
  createdTime: string;
  formId: string;
  formName: string | null;
  pageId: string | null;
  campaignId: string | null;
  campaignName: string | null;
  adsetId: string | null;
  adsetName: string | null;
  adId: string | null;
  adName: string | null;
  isOrganic: boolean;
  platform: string | null;
  name: string | null;
  email: string | null;
  phone: string | null;
  fieldData: Array<{ name: string; values: string[] }>;
  // ---- funil (traffic.pipeline.ts) ----
  stage: string;
  stageChangedAt: string | null;
  stageChangedBy: string | null;
  disqualifyReason: string | null;
  disqualifyNote: string | null;
  /** Decimal → number */
  saleValue: number | null;
  saleCurrency: string | null;
  // ---- aviso de novo lead (notifications/leadNotify.ts) ----
  notifiedAt: string | null;
  notifyStatus: string;
  notifyAttempts: number;
  notifyNextAt: string | null;
  notifyError: string | null;
}

type Sums = Omit<InsightRow, "date" | "adAccountId" | "campaignId" | "adsetId" | "adId">;

const num = (v: unknown): number => {
  if (v === null || v === undefined) return 0;
  const n = typeof v === "object" ? Number(String(v)) : Number(v);
  return Number.isFinite(n) ? n : 0;
};
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : num(v));
const day = (d: Date | null | undefined): string | null => (d ? d.toISOString().slice(0, 10) : null);
const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
/** validated "YYYY-MM-DD" (raw SQL uses `${ds(x)}::date`, never a JS Date → no session-timezone shift) */
const ds = (s: string): string => {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s) || !Number.isFinite(Date.parse(`${s}T00:00:00Z`))) throw new Error(`Data inválida: ${s}`);
  return s;
};
const D = (s: string) => new Date(`${ds(s)}T00:00:00Z`);

/** SUM columns (same order/names as Sums). */
const SUM_SQL = Prisma.raw(`
  COALESCE(SUM(spend),0) AS spend, COALESCE(SUM(impressions),0) AS impressions, COALESCE(SUM(reach),0) AS reach,
  COALESCE(SUM(clicks),0) AS clicks, COALESCE(SUM(inline_link_clicks),0) AS inline_link_clicks,
  COALESCE(SUM(leads),0) AS leads, COALESCE(SUM(leads_form),0) AS leads_form, COALESCE(SUM(leads_site),0) AS leads_site,
  COALESCE(SUM(messages),0) AS messages, COALESCE(SUM(purchases),0) AS purchases, COALESCE(SUM(purchase_value),0) AS purchase_value,
  COALESCE(SUM(registrations),0) AS registrations, COALESCE(SUM(landing_page_views),0) AS landing_page_views,
  COALESCE(SUM(video_3s),0) AS video_3s, COALESCE(SUM(thruplays),0) AS thruplays,
  COALESCE(SUM(video_p25),0) AS video_p25, COALESCE(SUM(video_p50),0) AS video_p50, COALESCE(SUM(video_p75),0) AS video_p75,
  COALESCE(SUM(video_p100),0) AS video_p100, COALESCE(SUM(video_plays),0) AS video_plays`);

const COLS_SQL = Prisma.raw(`
  spend, impressions, reach, clicks, inline_link_clicks, leads, leads_form, leads_site, messages, purchases, purchase_value,
  registrations, landing_page_views, video_3s, thruplays, video_p25, video_p50, video_p75, video_p100, video_plays`);

function sums(r: any): Sums {
  return {
    spend: Math.round(num(r.spend) * 100) / 100,
    impressions: num(r.impressions),
    reach: num(r.reach),
    clicks: num(r.clicks),
    inlineLinkClicks: num(r.inline_link_clicks),
    leads: num(r.leads),
    leadsForm: num(r.leads_form),
    leadsSite: num(r.leads_site),
    messages: num(r.messages),
    purchases: num(r.purchases),
    purchaseValue: Math.round(num(r.purchase_value) * 100) / 100,
    registrations: num(r.registrations),
    landingPageViews: num(r.landing_page_views),
    video3s: num(r.video_3s),
    thruplays: num(r.thruplays),
    videoP25: num(r.video_p25),
    videoP50: num(r.video_p50),
    videoP75: num(r.video_p75),
    videoP100: num(r.video_p100),
    videoPlays: num(r.video_plays),
  };
}

// ---------------------------------------------------------------------------
// Insights
// ---------------------------------------------------------------------------
export async function listInsights(
  clientId: string,
  adAccountId: string,
  since: string,
  until: string,
  filter: { campaignId?: string; adsetId?: string; adId?: string; adIds?: string[] } = {}
): Promise<InsightRow[]> {
  const conds: Prisma.Sql[] = [Prisma.sql`client_id = ${clientId}`, Prisma.sql`ad_account_id = ${adAccountId}`, Prisma.sql`date BETWEEN ${ds(since)}::date AND ${ds(until)}::date`];
  if (filter.campaignId) conds.push(Prisma.sql`campaign_id = ${filter.campaignId}`);
  if (filter.adsetId) conds.push(Prisma.sql`adset_id = ${filter.adsetId}`);
  if (filter.adId) conds.push(Prisma.sql`ad_id = ${filter.adId}`);
  if (filter.adIds) {
    if (!filter.adIds.length) return [];
    conds.push(Prisma.sql`ad_id = ANY(${filter.adIds}::text[])`);
  }
  const rows = await prisma.$queryRaw<any[]>`
    SELECT date, ad_account_id, campaign_id, adset_id, ad_id, ${COLS_SQL}
    FROM ads_insights_daily WHERE ${Prisma.join(conds, " AND ")}
    ORDER BY date, ad_id`;
  return rows.map((r) => ({ date: day(r.date)!, adAccountId: r.ad_account_id, campaignId: r.campaign_id, adsetId: r.adset_id, adId: r.ad_id, ...sums(r) }));
}

export async function sumInsightsByDay(
  clientId: string,
  adAccountId: string,
  since: string,
  until: string,
  filter: { campaignIds?: string[] } = {}
): Promise<Array<Omit<InsightRow, "adAccountId" | "campaignId" | "adsetId" | "adId">>> {
  const conds: Prisma.Sql[] = [Prisma.sql`client_id = ${clientId}`, Prisma.sql`ad_account_id = ${adAccountId}`, Prisma.sql`date BETWEEN ${ds(since)}::date AND ${ds(until)}::date`];
  if (filter.campaignIds) {
    if (!filter.campaignIds.length) return [];
    conds.push(Prisma.sql`campaign_id = ANY(${filter.campaignIds}::text[])`);
  }
  const rows = await prisma.$queryRaw<any[]>`
    SELECT date, ${SUM_SQL} FROM ads_insights_daily WHERE ${Prisma.join(conds, " AND ")}
    GROUP BY date ORDER BY date`;
  return rows.map((r) => ({ date: day(r.date)!, ...sums(r) }));
}

/** Soma por mês (YYYY-MM) e campanha; base do histórico mensal por tipo de resultado. */
export async function sumInsightsByMonthCampaign(
  clientId: string,
  adAccountId: string,
  since: string,
  until: string
): Promise<Array<{ month: string; campaignId: string; sums: Sums }>> {
  const rows = await prisma.$queryRaw<any[]>`
    SELECT to_char(date, 'YYYY-MM') AS month, campaign_id, ${SUM_SQL} FROM ads_insights_daily
    WHERE client_id = ${clientId} AND ad_account_id = ${adAccountId} AND date BETWEEN ${ds(since)}::date AND ${ds(until)}::date
    GROUP BY 1, 2 ORDER BY 1, 2`;
  return rows.map((r) => ({ month: String(r.month), campaignId: String(r.campaign_id), sums: sums(r) }));
}

export async function sumInsightsBy(
  clientId: string,
  adAccountId: string,
  since: string,
  until: string,
  groupBy: "campaignId" | "adsetId" | "adId"
): Promise<Array<{ id: string } & Sums>> {
  const col = Prisma.raw(groupBy === "campaignId" ? "campaign_id" : groupBy === "adsetId" ? "adset_id" : "ad_id");
  const rows = await prisma.$queryRaw<any[]>`
    SELECT ${col} AS id, ${SUM_SQL} FROM ads_insights_daily
    WHERE client_id = ${clientId} AND ad_account_id = ${adAccountId} AND date BETWEEN ${ds(since)}::date AND ${ds(until)}::date
    GROUP BY ${col}`;
  return rows.map((r) => ({ id: String(r.id), ...sums(r) }));
}

// ---------------------------------------------------------------------------
// Account
// ---------------------------------------------------------------------------
export async function getAccount(clientId: string, adAccountId: string): Promise<AdsAccountRow | null> {
  const a = await prisma.adsAccount.findUnique({ where: { clientId_adAccountId: { clientId, adAccountId } } });
  if (!a) return null;
  return {
    clientId: a.clientId,
    adAccountId: a.adAccountId,
    name: a.name,
    currency: a.currency,
    timezoneName: a.timezoneName,
    accountStatus: a.accountStatus,
    disableReason: a.disableReason,
    spendCap: numOrNull(a.spendCap),
    amountSpent: numOrNull(a.amountSpent),
    settings: a.settings && typeof a.settings === "object" && !Array.isArray(a.settings) ? (a.settings as Record<string, unknown>) : {},
    lastFullSyncAt: iso(a.lastFullSyncAt),
    backfilledFrom: day(a.backfilledFrom),
  };
}

export async function saveAccountSettings(clientId: string, adAccountId: string, settings: Record<string, unknown>): Promise<void> {
  await prisma.adsAccount.upsert({
    where: { clientId_adAccountId: { clientId, adAccountId } },
    create: { clientId, adAccountId, settings: settings as Prisma.InputJsonValue },
    update: { settings: settings as Prisma.InputJsonValue },
  });
}

// ---------------------------------------------------------------------------
// Structure
// ---------------------------------------------------------------------------
export async function listCampaigns(clientId: string, adAccountId: string): Promise<CampaignRow[]> {
  const rows = await prisma.adsCampaign.findMany({
    where: { clientId, adAccountId },
    orderBy: { name: "asc" },
    // explicit select: never the raw Meta JSON (`raw`), which the screens do not use
    select: { id: true, name: true, status: true, effectiveStatus: true, objective: true, dailyBudget: true, lifetimeBudget: true, bidStrategy: true, startTime: true, stopTime: true, issuesInfo: true },
  });
  return rows.map((c) => ({
    id: c.id,
    name: c.name,
    status: c.status,
    effectiveStatus: c.effectiveStatus,
    objective: c.objective,
    dailyBudget: numOrNull(c.dailyBudget),
    lifetimeBudget: numOrNull(c.lifetimeBudget),
    bidStrategy: c.bidStrategy,
    startTime: iso(c.startTime),
    stopTime: iso(c.stopTime),
    issuesInfo: c.issuesInfo ?? null,
  }));
}

export async function listAdsets(clientId: string, adAccountId: string, campaignId?: string): Promise<AdsetRow[]> {
  const rows = await prisma.adsAdset.findMany({
    where: { clientId, adAccountId, ...(campaignId ? { campaignId } : {}) },
    orderBy: { name: "asc" },
    select: {
      id: true, campaignId: true, name: true, status: true, effectiveStatus: true, optimizationGoal: true, promotedObject: true,
      dailyBudget: true, lifetimeBudget: true, learningStage: true, startTime: true, endTime: true, issuesInfo: true,
    },
  });
  return rows.map((s) => ({
    id: s.id,
    campaignId: s.campaignId,
    name: s.name,
    status: s.status,
    effectiveStatus: s.effectiveStatus,
    optimizationGoal: s.optimizationGoal,
    promotedObject: s.promotedObject ?? null,
    dailyBudget: numOrNull(s.dailyBudget),
    lifetimeBudget: numOrNull(s.lifetimeBudget),
    learningStage: s.learningStage === "LEARNING" || s.learningStage === "SUCCESS" || s.learningStage === "FAIL" ? s.learningStage : null,
    startTime: iso(s.startTime),
    endTime: iso(s.endTime),
    issuesInfo: s.issuesInfo ?? null,
  }));
}

export async function listAds(clientId: string, adAccountId: string, filter: { adsetId?: string; creativeKey?: string } = {}): Promise<AdRow[]> {
  const rows = await prisma.adsAd.findMany({
    where: { clientId, adAccountId, ...(filter.adsetId ? { adsetId: filter.adsetId } : {}), ...(filter.creativeKey ? { creativeKey: filter.creativeKey } : {}) },
    orderBy: { name: "asc" },
    select: {
      id: true, campaignId: true, adsetId: true, name: true, status: true, effectiveStatus: true, creativeId: true, creativeKey: true,
      reviewFeedback: true, issuesInfo: true, createdTime: true,
    },
  });
  return rows.map((a) => ({
    id: a.id,
    campaignId: a.campaignId,
    adsetId: a.adsetId,
    name: a.name,
    status: a.status,
    effectiveStatus: a.effectiveStatus,
    creativeId: a.creativeId,
    creativeKey: a.creativeKey,
    reviewFeedback: a.reviewFeedback ?? null,
    issuesInfo: a.issuesInfo ?? null,
    createdTime: iso(a.createdTime),
  }));
}

// ---------------------------------------------------------------------------
// Creatives
// ---------------------------------------------------------------------------
async function textsByKey(clientId: string, adAccountId: string, key?: string): Promise<Map<string, Array<{ title: string | null; body: string | null; cta: string | null }>>> {
  const rows = await prisma.$queryRaw<Array<{ key: string; title: string | null; body: string | null; cta: string | null }>>`
    SELECT a.creative_key AS key, c.title, c.body, c.cta_type AS cta, MAX(a.created_time) AS last
    FROM ads_ads a JOIN ads_creatives c ON c.client_id = a.client_id AND c.id = a.creative_id
    WHERE a.client_id = ${clientId} AND a.ad_account_id = ${adAccountId} AND a.creative_key IS NOT NULL
      ${key ? Prisma.sql`AND a.creative_key = ${key}` : Prisma.empty}
    GROUP BY a.creative_key, c.title, c.body, c.cta_type
    ORDER BY a.creative_key, last DESC NULLS LAST`;
  const out = new Map<string, Array<{ title: string | null; body: string | null; cta: string | null }>>();
  for (const r of rows) {
    if (r.title === null && r.body === null && r.cta === null) continue;
    const list = out.get(r.key) ?? [];
    list.push({ title: r.title, body: r.body, cta: r.cta });
    out.set(r.key, list);
  }
  return out;
}

type UniqueDb = Awaited<ReturnType<typeof prisma.adsCreativeUnique.findMany>>[number];
function uniqueRow(u: UniqueDb, texts: Array<{ title: string | null; body: string | null; cta: string | null }>): CreativeUniqueRow {
  const kind = u.kind === "video" || u.kind === "imagem" || u.kind === "carrossel" ? u.kind : "outro";
  return {
    key: u.key,
    kind,
    mediaId: u.mediaId,
    durationS: u.durationS,
    thumbPath: u.thumbPath,
    title: u.title,
    body: u.body,
    cta: u.cta,
    isDynamic: u.isDynamic,
    assetCount: u.assetCount,
    firstSeen: iso(u.firstSeen),
    lastSeen: iso(u.lastSeen),
    texts,
  };
}

export async function listCreativeUniques(clientId: string, adAccountId: string): Promise<CreativeUniqueRow[]> {
  const [rows, texts] = await Promise.all([prisma.adsCreativeUnique.findMany({ where: { clientId, adAccountId }, orderBy: { lastSeen: { sort: "desc", nulls: "last" } } }), textsByKey(clientId, adAccountId)]);
  return rows.map((u) => uniqueRow(u, texts.get(u.key) ?? []));
}

export async function getCreativeUnique(clientId: string, adAccountId: string, key: string): Promise<CreativeUniqueRow | null> {
  const u = await prisma.adsCreativeUnique.findUnique({ where: { clientId_adAccountId_key: { clientId, adAccountId, key } } });
  if (!u) return null;
  const texts = await textsByKey(clientId, adAccountId, key);
  return uniqueRow(u, texts.get(key) ?? []);
}

// ---------------------------------------------------------------------------
// Leads
// ---------------------------------------------------------------------------
type LeadDb = Awaited<ReturnType<typeof prisma.adsLead.findMany>>[number];
function leadRow(l: LeadDb, formName: string | null): LeadRowDb {
  const fd = Array.isArray(l.fieldData) ? (l.fieldData as any[]) : [];
  return {
    id: l.id,
    createdTime: l.createdTime.toISOString(),
    formId: l.formId,
    formName,
    pageId: l.pageId,
    campaignId: l.campaignId,
    campaignName: l.campaignName,
    adsetId: l.adsetId,
    adsetName: l.adsetName,
    adId: l.adId,
    adName: l.adName,
    isOrganic: l.isOrganic,
    platform: l.platform,
    name: l.name,
    email: l.email,
    phone: l.phone,
    fieldData: fd.map((f) => ({ name: String(f?.name ?? ""), values: Array.isArray(f?.values) ? f.values.map(String) : [] })),
    stage: l.stage,
    stageChangedAt: l.stageChangedAt ? l.stageChangedAt.toISOString() : null,
    stageChangedBy: l.stageChangedBy,
    disqualifyReason: l.disqualifyReason,
    disqualifyNote: l.disqualifyNote,
    saleValue: numOrNull(l.saleValue),
    saleCurrency: l.saleCurrency,
    notifiedAt: l.notifiedAt ? l.notifiedAt.toISOString() : null,
    notifyStatus: l.notifyStatus,
    notifyAttempts: l.notifyAttempts,
    notifyNextAt: l.notifyNextAt ? l.notifyNextAt.toISOString() : null,
    notifyError: l.notifyError,
  };
}

/** BRT day bounds → timestamptz (UTC−3 fixed). */
const brtStart = (d: string) => new Date(`${D(d).toISOString().slice(0, 10)}T03:00:00.000Z`);
const brtEndExcl = (d: string) => new Date(brtStart(d).getTime() + 86400_000);

/** Cursor = base64url("<createdTime ISO>|<id>"), newest first. */
const encCursor = (t: Date, id: string) => Buffer.from(`${t.toISOString()}|${id}`).toString("base64url");
function decCursor(c: string | null | undefined): { t: Date; id: string } | null {
  if (!c) return null;
  try {
    const [t, id] = Buffer.from(c, "base64url").toString("utf8").split("|");
    const d = new Date(t);
    return Number.isFinite(d.getTime()) && id ? { t: d, id } : null;
  } catch {
    return null;
  }
}

export interface LeadQuery {
  adAccountId?: string;
  since?: string;
  until?: string;
  q?: string;
  formId?: string;
  formIds?: string[];
  campaignId?: string;
  adId?: string;
  /** etapa do funil (NOVO, CONTATO, ...) */
  stage?: string;
}

/**
 * FIX-lead-cliente: só linha com prova de dono (routing_state OWNED) entra em leitura do cliente (lista, contagem,
 * CSV, detalhe, etapa); a sem estado, de outro dono ou em quarentena fica retida. Nada é apagado.
 */
function leadWhere(clientId: string, opts: LeadQuery): Prisma.AdsLeadWhereInput {
  const where: Prisma.AdsLeadWhereInput = { clientId, ...ownedWhere() };
  if (opts.adAccountId) where.adAccountId = opts.adAccountId;
  if (opts.since || opts.until) where.createdTime = { ...(opts.since ? { gte: brtStart(opts.since) } : {}), ...(opts.until ? { lt: brtEndExcl(opts.until) } : {}) };
  if (opts.formId) where.formId = opts.formId;
  else if (opts.formIds) where.formId = { in: opts.formIds };
  if (opts.campaignId) where.campaignId = opts.campaignId;
  if (opts.adId) where.adId = opts.adId;
  if (opts.stage) where.stage = opts.stage;
  const q = opts.q?.trim();
  if (q) {
    const digits = q.replace(/\D/g, "");
    where.OR = [
      { name: { contains: q, mode: "insensitive" } },
      { email: { contains: q, mode: "insensitive" } },
      ...(digits.length >= 3 ? [{ phone: { contains: digits } }] : []),
      { phone: { contains: q } },
      { campaignName: { contains: q, mode: "insensitive" } },
      { adName: { contains: q, mode: "insensitive" } },
    ];
  }
  return where;
}

export async function listLeads(
  clientId: string,
  opts: LeadQuery & { cursor?: string | null; limit: number }
): Promise<{ rows: LeadRowDb[]; nextCursor: string | null; total: number }> {
  const where = leadWhere(clientId, opts);
  const limit = Math.max(1, Math.min(500, Math.floor(opts.limit) || 50));
  const cur = decCursor(opts.cursor);
  const pageWhere: Prisma.AdsLeadWhereInput = cur ? { AND: [where, { OR: [{ createdTime: { lt: cur.t } }, { createdTime: cur.t, id: { lt: cur.id } }] }] } : where;
  const [rows, total] = await Promise.all([
    prisma.adsLead.findMany({ where: pageWhere, orderBy: [{ createdTime: "desc" }, { id: "desc" }], take: limit + 1 }),
    prisma.adsLead.count({ where }),
  ]);
  const page = rows.slice(0, limit);
  const forms = await formNames(clientId, [...new Set(page.map((l) => l.formId))]);
  const last = page[page.length - 1];
  return { rows: page.map((l) => leadRow(l, forms.get(l.formId) ?? null)), nextCursor: rows.length > limit && last ? encCursor(last.createdTime, last.id) : null, total };
}

/** Leads por etapa com os mesmos filtros (o filtro de etapa, se vier, é ignorado). */
export async function countLeadsByStage(clientId: string, opts: LeadQuery): Promise<Map<string, number>> {
  const { stage: _ignored, ...rest } = opts;
  const g = await prisma.adsLead.groupBy({ by: ["stage"], where: leadWhere(clientId, rest), _count: { _all: true } });
  return new Map(g.map((r) => [r.stage, r._count._all]));
}

/** Soma dos valores de venda (etapa VENDA) com os mesmos filtros. */
export async function sumSaleValue(clientId: string, opts: LeadQuery): Promise<number> {
  const a = await prisma.adsLead.aggregate({ where: leadWhere(clientId, { ...opts, stage: "VENDA" }), _sum: { saleValue: true } });
  return num(a._sum.saleValue);
}

export interface LeadStageEventRow {
  id: string;
  fromStage: string;
  toStage: string;
  userId: string | null;
  userName: string | null;
  createdAt: string;
  metaEvent: string | null;
  metaStatus: string;
  metaError: string | null;
  metaSentAt: string | null;
  reason: string | null;
  note: string | null;
  value: number | null;
  currency: string | null;
}

/** Histórico de etapas do lead, do mais antigo para o mais novo. */
export async function listLeadStageEvents(clientId: string, leadId: string): Promise<LeadStageEventRow[]> {
  const rows = await prisma.adsLeadStageEvent.findMany({ where: { clientId, leadId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 500 });
  return rows.map((e) => ({
    id: e.id,
    fromStage: e.fromStage,
    toStage: e.toStage,
    userId: e.userId,
    userName: e.userName,
    createdAt: e.createdAt.toISOString(),
    metaEvent: e.metaEvent,
    metaStatus: e.metaStatus,
    metaError: e.metaError,
    metaSentAt: e.metaSentAt ? e.metaSentAt.toISOString() : null,
    reason: e.reason,
    note: e.note,
    value: numOrNull(e.value),
    currency: e.currency,
  }));
}

/** Formulário de cada lead pedido (para conferir o escopo da conta). */
export async function leadFormsByIds(clientId: string, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const rows = await prisma.adsLead.findMany({ where: { clientId, id: { in: ids }, ...ownedWhere() }, select: { id: true, formId: true } });
  return new Map(rows.map((r) => [r.id, r.formId]));
}

async function formNames(clientId: string, ids: string[]): Promise<Map<string, string | null>> {
  if (!ids.length) return new Map();
  const f = await prisma.adsLeadForm.findMany({ where: { clientId, id: { in: ids } }, select: { id: true, name: true } });
  return new Map(f.map((x) => [x.id, x.name]));
}

/** Lead forms of the client (optionally only those on pages used by the account's ads). */
export async function listLeadForms(
  clientId: string,
  adAccountId?: string
): Promise<Array<{ id: string; name: string | null; pageId: string | null; status: string | null; leadsCount: number | null }>> {
  let pageIds: string[] | null = null;
  if (adAccountId) {
    const rows = await prisma.$queryRaw<Array<{ page_id: string }>>`
      SELECT DISTINCT promoted_object->>'page_id' AS page_id FROM ads_adsets
        WHERE client_id = ${clientId} AND ad_account_id = ${adAccountId} AND promoted_object->>'page_id' IS NOT NULL
      UNION
      SELECT DISTINCT page_id FROM ads_creatives WHERE client_id = ${clientId} AND ad_account_id = ${adAccountId} AND page_id IS NOT NULL
      UNION
      SELECT DISTINCT page_id FROM ads_leads WHERE client_id = ${clientId} AND ad_account_id = ${adAccountId} AND page_id IS NOT NULL AND (${guardaDesligada()} OR routing_state = 'OWNED')`;
    pageIds = rows.map((r) => r.page_id);
    if (!pageIds.length) return [];
  }
  const forms = await prisma.adsLeadForm.findMany({ where: { clientId, ...(pageIds ? { pageId: { in: pageIds } } : {}) }, orderBy: [{ name: "asc" }, { id: "asc" }] });
  return forms.map((f) => ({ id: f.id, name: f.name, pageId: f.pageId, status: f.status, leadsCount: f.leadsCount }));
}

export async function getLead(clientId: string, leadId: string): Promise<LeadRowDb | null> {
  const l = await prisma.adsLead.findUnique({ where: { clientId_id: { clientId, id: leadId } } });
  if (!l || !isReleased(l.routingState)) return null;
  const forms = await formNames(clientId, [l.formId]);
  return leadRow(l, forms.get(l.formId) ?? null);
}

/** Form leads per BRT weekday (0 = domingo) and hour. */
export async function countLeadsByHour(clientId: string, adAccountId: string, since: string, until: string): Promise<Array<{ dow: number; hour: number; count: number }>> {
  const rows = await prisma.$queryRaw<Array<{ dow: number; hour: number; count: bigint }>>`
    SELECT EXTRACT(DOW FROM (created_time AT TIME ZONE 'America/Sao_Paulo'))::int AS dow,
           EXTRACT(HOUR FROM (created_time AT TIME ZONE 'America/Sao_Paulo'))::int AS hour,
           COUNT(*) AS count
    FROM ads_leads
    WHERE client_id = ${clientId} AND ad_account_id = ${adAccountId}
      AND created_time >= ${brtStart(since)} AND created_time < ${brtEndExcl(until)}
      AND (${guardaDesligada()} OR routing_state = 'OWNED')
    GROUP BY 1, 2 ORDER BY 1, 2`;
  return rows.map((r) => ({ dow: Number(r.dow), hour: Number(r.hour), count: Number(r.count) }));
}

/** Pages used by the account's ads: forms, Meta lifetime leads_count and leads stored here. */
export async function countLeadsByPage(clientId: string, adAccountId: string): Promise<Array<{ pageId: string; pageName: string | null; forms: number; leadsMeta: number | null; leadsBaixados: number }>> {
  const rows = await prisma.$queryRaw<Array<{ page_id: string; page_name: string | null; forms: bigint; leads_meta: bigint | null; leads_baixados: bigint }>>`
    WITH pages AS (
      SELECT DISTINCT promoted_object->>'page_id' AS page_id FROM ads_adsets
        WHERE client_id = ${clientId} AND ad_account_id = ${adAccountId} AND promoted_object->>'page_id' IS NOT NULL
      UNION
      SELECT DISTINCT page_id FROM ads_creatives WHERE client_id = ${clientId} AND ad_account_id = ${adAccountId} AND page_id IS NOT NULL
    )
    SELECT p.page_id,
           (SELECT MAX(f.page_name) FROM ads_lead_forms f WHERE f.client_id = ${clientId} AND f.page_id = p.page_id) AS page_name,
           (SELECT COUNT(*) FROM ads_lead_forms f WHERE f.client_id = ${clientId} AND f.page_id = p.page_id) AS forms,
           (SELECT SUM(f.leads_count) FROM ads_lead_forms f WHERE f.client_id = ${clientId} AND f.page_id = p.page_id) AS leads_meta,
           (SELECT COUNT(*) FROM ads_leads l WHERE l.client_id = ${clientId} AND l.page_id = p.page_id AND (${guardaDesligada()} OR l.routing_state = 'OWNED')) AS leads_baixados
    FROM pages p ORDER BY leads_baixados DESC, p.page_id`;
  return rows.map((r) => ({
    pageId: r.page_id,
    pageName: r.page_name,
    forms: Number(r.forms),
    leadsMeta: r.leads_meta === null ? null : Number(r.leads_meta),
    leadsBaixados: Number(r.leads_baixados),
  }));
}

// ---------------------------------------------------------------------------
// Markers
// ---------------------------------------------------------------------------
export async function listMarkers(clientId: string, adAccountId: string, since?: string, until?: string): Promise<Array<{ id: string; date: string; text: string }>> {
  const rows = await prisma.adsMarker.findMany({
    where: { clientId, adAccountId, ...(since || until ? { date: { ...(since ? { gte: D(since) } : {}), ...(until ? { lte: D(until) } : {}) } } : {}) },
    orderBy: [{ date: "asc" }, { createdAt: "asc" }],
  });
  return rows.map((m) => ({ id: m.id, date: day(m.date)!, text: m.text }));
}

export async function addMarker(clientId: string, adAccountId: string, date: string, text: string, userId: string): Promise<{ id: string; date: string; text: string }> {
  const m = await prisma.adsMarker.create({ data: { clientId, adAccountId, date: D(date), text: text.slice(0, 140), createdBy: userId || null } });
  return { id: m.id, date: day(m.date)!, text: m.text };
}

export async function deleteMarker(clientId: string, id: string): Promise<boolean> {
  const r = await prisma.adsMarker.deleteMany({ where: { clientId, id } });
  return r.count > 0;
}

// ---------------------------------------------------------------------------
// Cache, monthly history, coverage
// ---------------------------------------------------------------------------
export async function getCache<T>(clientId: string, adAccountId: string, key: string): Promise<{ payload: T; fetchedAt: string } | null> {
  const r = await prisma.adsInsightPeriodCache.findUnique({ where: { clientId_adAccountId_cacheKey: { clientId, adAccountId, cacheKey: key } } });
  if (!r || r.expiresAt.getTime() <= Date.now()) return null;
  return { payload: r.payload as T, fetchedAt: r.fetchedAt.toISOString() };
}

/** Complete months (up to 24) from the account-level monthly report; the current month is not included. */
export async function getMonthlyHistory(
  clientId: string,
  adAccountId: string
): Promise<Array<{ month: string; spend: number; impressions: number; reach: number | null; inlineLinkClicks: number; leads: number; messages: number; purchases: number; purchaseValue: number; registrations: number }>> {
  // read even when "expired": it is history, refreshed by the daily insights job
  const r = await prisma.adsInsightPeriodCache.findUnique({ where: { clientId_adAccountId_cacheKey: { clientId, adAccountId, cacheKey: "mensal" } } });
  const p = Array.isArray(r?.payload) ? (r!.payload as any[]) : [];
  return p
    .filter((m) => typeof m?.month === "string")
    .map((m) => ({
      month: m.month,
      spend: num(m.spend),
      impressions: num(m.impressions),
      reach: numOrNull(m.reach),
      inlineLinkClicks: num(m.inlineLinkClicks),
      leads: num(m.leads),
      messages: num(m.messages),
      purchases: num(m.purchases),
      purchaseValue: num(m.purchaseValue),
      registrations: num(m.registrations),
    }));
}

/** Days fully fetched from Meta (first..last) and the days in between / until yesterday that were not. */
export async function getDataCoverage(clientId: string, adAccountId: string): Promise<{ firstDay: string | null; lastDay: string | null; missingDays: string[] }> {
  const c = await coverageOf(clientId, adAccountId);
  return { firstDay: c.firstDay, lastDay: c.lastDay, missingDays: c.missingDays };
}
