/**
 * Resumo da carteira de clientes (GET /api/agency/portfolio).
 * Só OWNER/ADMIN (agência sem restrição de cliente). Reaproveita ads_*, organic_stores e tasks.
 */
import { Request, Response } from "express";
import { prisma } from "../../services/db.js";
import { isScopedUser } from "../../middlewares/access.js";
import { logger } from "../../utils/logger.js";
import { igIds, loadMainMetric, mapLimit, normAct, type MainMetric, type SinaisEntrega } from "./portfolio.metric.js";
import { carregarPoliticaFrescor, carregarUltimasColetas, estadosDoCliente, NOME_CLASSE, problemasDeFrescor, type Fontes } from "./portfolio.estados.js";
import type { ClasseDado } from "../governance/estadoDado.js";
import { ownedWhere } from "../traffic/leadRouting.js";

export type PortfolioTokenState = "ok" | "expiring" | "invalid" | "missing";

export interface PortfolioAlert {
  code: "TOKEN_INVALID" | "TOKEN_EXPIRING" | "SYNC_ERROR" | "SYNC_STALE" | "SYNC_NEVER";
  message: string;
}

export interface PortfolioInput {
  hasToken: boolean;
  metaTokenValid: boolean;
  /** organic_stores: null = nunca verificado */
  organicTokenValid: boolean | null;
  organicTokenNeverExpires: boolean;
  organicTokenExpiresAt: Date | null;
  organicSyncError: boolean;
  adsSyncError: boolean;
  lastSyncAt: Date | null;
  hasSyncTarget: boolean;
  now: Date;
  /** GT.16: presente só com GOV_PORTFOLIO_STATES_ENABLED; substitui a regra das 48 h sobre lastSyncAt. */
  frescor?: { nunca: ClasseDado[]; velhas: Array<{ classe: ClasseDado; maxIdadeMs: number }> };
}

const DAY = 86_400_000;
const EXPIRING_DAYS = 7;
const STALE_HOURS = 48;
const METRIC_CONCURRENCY = 4;

/** Estado do token e alertas críticos de um cliente (função pura). */
export function evaluateClientHealth(i: PortfolioInput): { token: PortfolioTokenState; tokenDaysLeft: number | null; alerts: PortfolioAlert[] } {
  const alerts: PortfolioAlert[] = [];
  let token: PortfolioTokenState = "ok";
  let tokenDaysLeft: number | null = null;

  if (!i.hasToken) {
    token = "missing";
  } else if (i.organicTokenValid === false || (i.organicTokenValid === null && !i.metaTokenValid)) {
    token = "invalid";
    alerts.push({ code: "TOKEN_INVALID", message: "Token da Meta inválido ou expirado" });
  } else if (!i.organicTokenNeverExpires && i.organicTokenExpiresAt) {
    tokenDaysLeft = Math.floor((i.organicTokenExpiresAt.getTime() - i.now.getTime()) / DAY);
    if (tokenDaysLeft <= 0) {
      token = "invalid";
      alerts.push({ code: "TOKEN_INVALID", message: "Token da Meta expirado" });
    } else if (tokenDaysLeft <= EXPIRING_DAYS) {
      token = "expiring";
      alerts.push({ code: "TOKEN_EXPIRING", message: `Token da Meta vence em ${tokenDaysLeft} ${tokenDaysLeft === 1 ? "dia" : "dias"}` });
    }
  }

  if (i.organicSyncError || i.adsSyncError) {
    alerts.push({ code: "SYNC_ERROR", message: "Última sincronização com erro" });
  } else if (i.frescor) {
    const { nunca, velhas } = i.frescor;
    if (nunca.length) alerts.push({ code: "SYNC_NEVER", message: `Nunca sincronizou: ${nunca.map((c) => NOME_CLASSE[c]).join(", ")}` });
    if (velhas.length) {
      const lista = velhas.map((v) => `${NOME_CLASSE[v.classe]} (limite de ${Math.round(v.maxIdadeMs / 3_600_000)} h)`).join(", ");
      alerts.push({ code: "SYNC_STALE", message: `Dados desatualizados: ${lista}` });
    }
  } else if (token !== "missing" && i.hasSyncTarget && i.lastSyncAt && i.now.getTime() - i.lastSyncAt.getTime() > STALE_HOURS * 3_600_000) {
    alerts.push({ code: "SYNC_STALE", message: `Sem sincronizar há mais de ${STALE_HOURS} horas` });
  }
  return { token, tokenDaysLeft, alerts };
}

function todayBrt(now: Date): string {
  return new Date(now.getTime() - 3 * 3_600_000).toISOString().slice(0, 10);
}

function maxDate(...ds: Array<Date | null | undefined>): Date | null {
  let best: Date | null = null;
  for (const d of ds) if (d && (!best || d > best)) best = d;
  return best;
}

const contasDe = (c: { selectedAdAccountIds: string[] }): string[] =>
  [...new Set((c.selectedAdAccountIds ?? []).map(normAct).filter((x): x is string => !!x))];

/**
 * GT.16: o que deveria ser coletado para o cliente. Conta vinculada sem linha em ads_accounts (ou
 * perfil sem organic_stores) é "nunca sincronizou"; conta desvinculada não envelhece o cartão.
 */
function fontesDoCliente(
  c: { id: string; selectedAdAccountIds: string[]; selectedInstagramAccounts: unknown },
  stores: Array<{ igUserId: string; syncStatus: string; lastSyncedAt: Date | null }>,
  accounts: Array<{ adAccountId: string; lastInsightsSyncAt: Date | null; lastLeadsSyncAt: Date | null }>,
  ultimaColeta: Map<string, string>,
): Fontes {
  const fontes: Fontes = {};
  const contas = contasDe(c);
  if (contas.length) {
    const fonte = (act: string, classe: "insights" | "leads") => {
      const row = accounts.find((a) => a.adAccountId === act);
      const status = ultimaColeta.get(`${c.id}|${act}|${classe}`);
      return {
        ultimoSync: (classe === "leads" ? row?.lastLeadsSyncAt : row?.lastInsightsSyncAt) ?? null,
        erro: status === "erro",
        parcial: status === "parcial",
        semResultado: status === undefined,
      };
    };
    fontes.insights = contas.map((a) => fonte(a, "insights"));
    fontes.leads = contas.map((a) => fonte(a, "leads"));
  }
  const vinculados = igIds(c.selectedInstagramAccounts);
  const perfis = vinculados.length ? vinculados : stores.map((s) => s.igUserId);
  if (perfis.length) {
    fontes.organico = perfis.map((id) => {
      const s = stores.find((x) => x.igUserId === id);
      return { ultimoSync: s?.lastSyncedAt ?? null, erro: s?.syncStatus === "ERROR" };
    });
  }
  return fontes;
}

export async function getPortfolio(req: Request, res: Response): Promise<void> {
  const user = req.user as any;
  const role = String(user?.role ?? "");
  if (!["SUPER_ADMIN", "OWNER", "ADMIN"].includes(role) || isScopedUser(user)) {
    res.status(403).json({ error: "Apenas OWNER/ADMIN podem ver a carteira", code: "FORBIDDEN" });
    return;
  }
  const organizationId: string | undefined = user?.organizationId;
  if (!organizationId) {
    res.status(403).json({ error: "Usuário sem organização", code: "FORBIDDEN" });
    return;
  }
  const now = new Date();
  const since24 = new Date(now.getTime() - DAY);
  const since7d = new Date(now.getTime() - 7 * DAY);
  const estadosLigados = process.env.GOV_PORTFOLIO_STATES_ENABLED === "1";

  const clients = await prisma.client.findMany({
    where: { organizationId },
    select: {
      id: true, status: true, metaToken: true, metaTokenValid: true,
      mainResultType: true, targetCplCents: true, targetRoas: true, monthlyFollowersGoal: true, goalProducts: true,
      selectedAdAccountIds: true, selectedInstagramAccounts: true,
    },
  });
  const ids = clients.map((c) => c.id);
  if (ids.length === 0) {
    res.json({ generatedAt: now.toISOString(), clients: [], totals: { overdueTasks: 0, criticalAlerts: 0 } });
    return;
  }

  // Métrica principal (Meta Ads/orgânico) por cliente: no máximo 4 em paralelo; falha de um cliente vira null
  const sinaisBy = new Map<string, SinaisEntrega>();
  const metricsP = mapLimit(clients, METRIC_CONCURRENCY, (c) => {
    const sinais = estadosLigados ? { entregaEsperada: false, gastoSemana: 0, gastoMes: 0 } : undefined;
    if (sinais) sinaisBy.set(c.id, sinais);
    return loadMainMetric(c, now.getTime(), sinais).catch((err): MainMetric | null => {
      logger.warn({ clientId: c.id, err: err instanceof Error ? err.message.slice(0, 300) : String(err) }, "[portfolio] métrica principal indisponível");
      return null;
    });
  });

  const [stores, accounts, leads7, leads24, overdue, adsErrors, metrics] = await Promise.all([
    prisma.organicStore.findMany({
      where: { clientId: { in: ids } },
      select: {
        clientId: true, igUserId: true, syncStatus: true, lastSyncedAt: true, tokenIsValid: true,
        tokenNeverExpires: true, tokenExpiresAt: true,
      },
    }),
    prisma.adsAccount.findMany({
      where: { clientId: { in: ids } },
      select: { clientId: true, adAccountId: true, lastInsightsSyncAt: true, lastLeadsSyncAt: true },
    }),
    prisma.adsLead.groupBy({ by: ["clientId"], where: { clientId: { in: ids }, createdTime: { gte: since7d }, ...ownedWhere() }, _count: { _all: true } }),
    prisma.adsLead.groupBy({ by: ["clientId"], where: { clientId: { in: ids }, createdTime: { gte: since24 }, ...ownedWhere() }, _count: { _all: true } }),
    prisma.task.groupBy({
      by: ["clientId"],
      where: { clientId: { in: ids }, deletedAt: null, status: { not: "DONE" }, dueDate: { gt: "", lt: todayBrt(now) } },
      _count: { _all: true },
    }),
    // Clientes cujo último job de sync de cada conta terminou em erro
    prisma.adsSyncLog.findMany({
      where: { clientId: { in: ids }, startedAt: { gte: new Date(now.getTime() - 3 * DAY) } },
      orderBy: { startedAt: "desc" },
      select: { clientId: true, adAccountId: true, job: true, status: true },
      take: 2000,
    }),
    metricsP,
  ]);
  const metricBy = new Map(clients.map((c, i) => [c.id, metrics[i]]));

  // Último status por (cliente, conta, job): erro só conta se for o mais recente
  const seen = new Set<string>();
  const adsErrorClients = new Set<string>();
  for (const l of adsErrors) {
    const k = `${l.clientId}|${l.adAccountId}|${l.job}`;
    if (seen.has(k)) continue;
    seen.add(k);
    if (l.status === "erro") adsErrorClients.add(l.clientId);
  }

  const by = <T extends { clientId: string | null }>(rows: T[]) => {
    const m = new Map<string, T[]>();
    for (const r of rows) if (r.clientId) (m.get(r.clientId) ?? m.set(r.clientId, []).get(r.clientId)!).push(r);
    return m;
  };
  const politica = estadosLigados ? await carregarPoliticaFrescor(organizationId) : null;
  // GT.16: último resultado por (cliente, conta, classe), sem o corte global da consulta acima
  const ultimaColeta = estadosLigados
    ? await carregarUltimasColetas(clients.flatMap((c) => contasDe(c).map((adAccountId) => ({ clientId: c.id, adAccountId }))))
    : new Map<string, string>();

  const storesBy = by(stores);
  const accountsBy = by(accounts);
  const n = (rows: Array<{ clientId: string | null; _count: { _all: number } }>) =>
    new Map(rows.map((r) => [r.clientId as string, r._count._all]));
  const l7 = n(leads7 as any);
  const l24 = n(leads24 as any);
  const od = n(overdue as any);

  let totalOverdue = 0;
  let totalAlerts = 0;
  const out = clients.map((c) => {
    const st = storesBy.get(c.id) ?? [];
    const ac = accountsBy.get(c.id) ?? [];
    const lastSyncAt = maxDate(...st.map((s) => s.lastSyncedAt), ...ac.map((a) => a.lastInsightsSyncAt), ...ac.map((a) => a.lastLeadsSyncAt));
    const worstStore = st.find((s) => s.tokenIsValid === false) ?? st[0];
    const ctx = politica ? { politica, agora: now, pausado: c.status === "PAUSADO" || c.status === "CANCELADO" } : null;
    const fontes: Fontes | null = ctx ? fontesDoCliente(c, st, ac, ultimaColeta) : null;
    const h = evaluateClientHealth({
      hasToken: Boolean(c.metaToken),
      metaTokenValid: c.metaTokenValid,
      organicTokenValid: worstStore ? worstStore.tokenIsValid : null,
      organicTokenNeverExpires: worstStore?.tokenNeverExpires ?? false,
      organicTokenExpiresAt: worstStore?.tokenExpiresAt ?? null,
      // GT.16 (só ligada): pausa suprime erro de coleta; erro fora da janela de 3 dias continua alertando
      organicSyncError: !ctx?.pausado && st.some((s) => s.syncStatus === "ERROR"),
      adsSyncError: !ctx?.pausado && (adsErrorClients.has(c.id) || Boolean(fontes && [...(fontes.insights ?? []), ...(fontes.leads ?? [])].some((f) => f.erro))),
      lastSyncAt,
      hasSyncTarget: st.length + ac.length > 0,
      now,
      ...(ctx && fontes ? { frescor: problemasDeFrescor(fontes, ctx) } : {}),
    });
    const overdueTasks = od.get(c.id) ?? 0;
    totalOverdue += overdueTasks;
    totalAlerts += h.alerts.length;
    return {
      id: c.id,
      token: h.token,
      tokenDaysLeft: h.tokenDaysLeft,
      lastSyncAt: lastSyncAt ? lastSyncAt.toISOString() : null,
      leads24h: l24.get(c.id) ?? 0,
      leads7d: l7.get(c.id) ?? 0,
      criticalAlerts: h.alerts.length,
      alerts: h.alerts,
      overdueTasks,
      mainMetric: metricBy.get(c.id) ?? null,
      ...(ctx && fontes
        ? estadosDoCliente({ fontes, leads24h: l24.get(c.id) ?? 0, metrica: metricBy.get(c.id) ?? null, sinais: sinaisBy.get(c.id) ?? null, ctx })
        : {}),
    };
  });

  res.json({ generatedAt: now.toISOString(), clients: out, totals: { overdueTasks: totalOverdue, criticalAlerts: totalAlerts } });
}
