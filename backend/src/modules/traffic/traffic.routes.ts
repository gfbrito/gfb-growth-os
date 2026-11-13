/**
 * Rotas /api/traffic/:clientId/* (contrato §4). Login, cliente e módulo `traffic` já são
 * garantidos pelos middlewares globais; aqui validamos cliente/organização, a conta (?conta=)
 * e todos os parâmetros. Erros: { error, code }.
 */
import { Router } from "express";
import type { Request, Response, NextFunction, RequestHandler, ErrorRequestHandler } from "express";
import fs from "node:fs";
import { UserRole } from "@prisma/client";
import { prisma } from "../../services/prisma.js";
import { rateLimit } from "../../middlewares/rateLimit.js";
import { isScopedUser, canAccessClient, isUnrestrictedRole } from "../../middlewares/access.js";
import * as repo from "./traffic.repo.js";
import type { LeadRowDb } from "./traffic.repo.js";
import { refreshToday, syncAdAccount, isAdsSyncRunning } from "./traffic.sync.js";
import { thumbAbsolutePath, getVideoSourceUrl } from "./traffic.media.js";
import {
  buildVisaoGeral, buildAlertas, buildCampanhas, buildCriativos, buildCriativoDetalhe, buildPublicos, buildStatus,
  resolveMetas, contaInfo, safeMessage, LiveUnavailable,
} from "./traffic.analytics.js";
import type { TrafficCtx, ClientFallback, NivelArvore } from "./traffic.analytics.js";
import { isPeriodKey, PERIOD_KEYS, resolvePeriodo, isResultType, isValidDate, todayBRT, addDays } from "./traffic.metrics.js";
import { accountStatusLabel } from "./traffic.alerts.js";
import { toCsv, fmtDateTimeBRT } from "./traffic.csv.js";
import type {
  TrafficPeriodKey, ContaDTO, ContasResponse, LeadDTO, LeadsResponse, LeadDetalheResponse, Recorte, SyncResponse, ConfigResponse,
} from "./traffic.types.js";

export const trafficRoutes: Router = Router();
const router = trafficRoutes;
const BASE = "/api/traffic/:clientId";

const ACT_RE = /^act_\d{3,25}$/;
const NUM_ID_RE = /^\d{1,30}$/;
const CREATIVE_KEY_RE = /^(video|image|creative):[A-Za-z0-9_.\-]{1,128}$/;
const CURSOR_RE = /^[A-Za-z0-9_\-=:.|+/]{1,300}$/;
const MARKER_ID_RE = /^[A-Za-z0-9_-]{6,64}$/;
const CLIENT_GROWTH_ROLES = ["CLIENT_OWNER", "CLIENT_ATTENDANT"];

const asyncHandler =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
    (req, res, next) => {
      fn(req, res, next).catch(next);
    };

function fail(res: Response, status: number, code: string, error: string, extra?: Record<string, unknown>): void {
  res.status(status).json({ error, code, ...extra });
}

interface ClientLocals {
  clientId: string;
  contas: Array<{ id: string; nome: string | null }>;
  fallback: ClientFallback;
}
const clientOf = (res: Response): ClientLocals => res.locals.traffic as ClientLocals;
const ctxOf = (res: Response): TrafficCtx => res.locals.trafficCtx as TrafficCtx;

function normAct(v: unknown): string | null {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const s = String(v).trim();
  const id = /^\d+$/.test(s) ? `act_${s}` : s;
  return ACT_RE.test(id) ? id : null;
}

export function podeEditar(user: Request["user"]): boolean {
  if (!user) return false;
  return isUnrestrictedRole(user.role) || user.role === UserRole.GESTOR;
}

// ==========================================
// Cliente
// ==========================================
router.use(
  BASE,
  asyncHandler(async (req, res, next) => {
    const user = req.user;
    const clientId = String(req.params.clientId);
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(clientId)) return fail(res, 404, "CLIENTE_NAO_ENCONTRADO", "Cliente não encontrado.");
    const scoped = isScopedUser(user);
    const denied = scoped
      ? !canAccessClient(user, clientId)
      : Boolean(user && CLIENT_GROWTH_ROLES.includes(user.growthRole || "") && user.clientId !== clientId);
    if (denied) return fail(res, 403, "ACESSO_NEGADO", "Acesso negado a este cliente.");
    const client = await prisma.client.findUnique({
      where: { id: clientId },
      select: {
        id: true, organizationId: true, selectedAdAccountIds: true, selectedAdAccounts: true, metaToken: true, metaTokenValid: true,
        targetCplCents: true, adBudgetCents: true, monthlyLeadsGoal: true,
      },
    });
    if (!client) return fail(res, 404, "CLIENTE_NAO_ENCONTRADO", "Cliente não encontrado.");
    if (user && user.role !== "SUPER_ADMIN" && user.organizationId !== client.organizationId) {
      return fail(res, 404, "CLIENTE_NAO_ENCONTRADO", "Cliente não encontrado.");
    }
    const nomes = new Map<string, string>();
    if (Array.isArray(client.selectedAdAccounts)) {
      for (const a of client.selectedAdAccounts as any[]) {
        const id = normAct(a?.id ?? a?.account_id);
        if (id && typeof a?.name === "string") nomes.set(id, a.name);
      }
    }
    const ids = [...new Set((client.selectedAdAccountIds ?? []).map(normAct).filter((x): x is string => !!x))];
    const locals: ClientLocals = {
      clientId,
      contas: ids.map((id) => ({ id, nome: nomes.get(id) ?? null })),
      fallback: {
        targetCplCents: client.targetCplCents,
        adBudgetCents: client.adBudgetCents,
        monthlyLeadsGoal: client.monthlyLeadsGoal,
        metaTokenOk: Boolean(client.metaToken) && client.metaTokenValid,
      },
    };
    res.locals.traffic = locals;
    next();
  }),
);

/** Exige ?conta= entre as contas vinculadas ao cliente. */
const withConta: RequestHandler = (req, res, next) => {
  const c = clientOf(res);
  const raw = req.query.conta;
  if (raw == null || raw === "") return fail(res, 400, "CONTA_OBRIGATORIA", "Informe a conta de anúncios (?conta=act_...).");
  const conta = typeof raw === "string" ? normAct(raw) : null;
  if (!conta || !c.contas.some((x) => x.id === conta)) return fail(res, 404, "CONTA_NAO_ENCONTRADA", "Conta de anúncios não vinculada a este cliente.");
  const ctx: TrafficCtx = { clientId: c.clientId, conta, client: c.fallback };
  res.locals.trafficCtx = ctx;
  next();
};

const somenteEditor: RequestHandler = (req, res, next) => {
  if (!podeEditar(req.user)) return fail(res, 403, "ACESSO_NEGADO", "Seu perfil não pode executar esta ação.");
  next();
};

function periodoKey(req: Request, res: Response): TrafficPeriodKey | null {
  const raw = req.query.periodo;
  if (raw == null || raw === "") return "30d";
  if (isPeriodKey(raw)) return raw;
  fail(res, 400, "PERIODO_INVALIDO", "Período inválido.", { aceitos: [...PERIOD_KEYS] });
  return null;
}

function strParam(req: Request, name: string): string | null | undefined {
  const v = req.query[name];
  if (v == null || v === "") return null;
  if (typeof v !== "string") return undefined; // inválido (array/objeto)
  return v;
}

// ==========================================
// Contas
// ==========================================
router.get(`${BASE}/contas`, asyncHandler(async (req, res) => {
  const c = clientOf(res);
  const contas: ContaDTO[] = await Promise.all(c.contas.map(async (x) => {
    const info = await contaInfo(c.clientId, x.id, x.nome);
    return {
      id: x.id,
      nome: info.nome,
      moeda: info.account?.currency ?? null,
      status: info.account?.accountStatus ?? null,
      status_label: accountStatusLabel(info.account?.accountStatus ?? null),
      sincronizada: Boolean(info.account?.lastFullSyncAt || info.account?.backfilledFrom),
      ultima_sync: info.sync?.lastOkAt ?? info.account?.lastFullSyncAt ?? null,
      sincronizando: isAdsSyncRunning(c.clientId, x.id) || Boolean(info.sync?.running),
    };
  }));
  const body: ContasResponse = { contas, token_ok: c.fallback.metaTokenOk, pode_editar: podeEditar(req.user) };
  res.json(body);
}));

// ==========================================
// Visão geral, alertas
// ==========================================
router.get(`${BASE}/visao-geral`, withConta, asyncHandler(async (req, res) => {
  const key = periodoKey(req, res);
  if (!key) return;
  res.json(await buildVisaoGeral(ctxOf(res), key));
}));

router.get(`${BASE}/alertas`, withConta, asyncHandler(async (_req, res) => {
  res.json(await buildAlertas(ctxOf(res)));
}));

// ==========================================
// Campanhas
// ==========================================
router.get(`${BASE}/campanhas`, withConta, asyncHandler(async (req, res) => {
  const key = periodoKey(req, res);
  if (!key) return;
  const nivelRaw = strParam(req, "nivel") ?? "campanha";
  if (!["campanha", "conjunto", "anuncio"].includes(nivelRaw)) return fail(res, 400, "PARAMETRO_INVALIDO", "Nível inválido.", { aceitos: ["campanha", "conjunto", "anuncio"] });
  const nivel = nivelRaw as NivelArvore;
  const pai = strParam(req, "pai");
  if (pai === undefined || (pai != null && !NUM_ID_RE.test(pai))) return fail(res, 400, "PARAMETRO_INVALIDO", "Parâmetro pai inválido.");
  if (nivel !== "campanha" && !pai) return fail(res, 400, "PARAMETRO_INVALIDO", "Informe ?pai= (campanha ou conjunto).");
  const st = strParam(req, "status") ?? "ativos";
  if (st !== "ativos" && st !== "todos") return fail(res, 400, "PARAMETRO_INVALIDO", "Status inválido.", { aceitos: ["ativos", "todos"] });
  const body = await buildCampanhas(ctxOf(res), key, nivel, nivel === "campanha" ? null : pai!, st);
  if (!body) return fail(res, 404, "NAO_ENCONTRADO", nivel === "conjunto" ? "Campanha não encontrada." : "Conjunto não encontrado.");
  res.json(body);
}));

// ==========================================
// Criativos e mídia
// ==========================================
router.get(`${BASE}/criativos`, withConta, asyncHandler(async (req, res) => {
  const key = periodoKey(req, res);
  if (!key) return;
  res.json(await buildCriativos(ctxOf(res), key));
}));

router.get(`${BASE}/criativos/:key`, withConta, asyncHandler(async (req, res) => {
  const key = periodoKey(req, res);
  if (!key) return;
  const ck = String(req.params.key);
  if (!CREATIVE_KEY_RE.test(ck)) return fail(res, 400, "PARAMETRO_INVALIDO", "Criativo inválido.");
  const body = await buildCriativoDetalhe(ctxOf(res), key, ck);
  if (!body) return fail(res, 404, "CRIATIVO_NAO_ENCONTRADO", "Criativo não encontrado.");
  res.json(body);
}));

/** Tipo real pelo cabeçalho do arquivo (o nome é sempre .jpg); null se não for imagem. */
function imageMime(abs: string): string | null {
  let fd: number | null = null;
  try {
    fd = fs.openSync(abs, "r");
    const b = Buffer.alloc(12);
    fs.readSync(fd, b, 0, 12, 0);
    if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
    if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
    if (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
    if (b.subarray(0, 3).toString("latin1") === "GIF") return "image/gif";
    return null;
  } catch {
    return null;
  } finally {
    if (fd != null) fs.closeSync(fd);
  }
}

router.get(`${BASE}/midia/:key/thumb`, withConta, asyncHandler(async (req, res) => {
  const ctx = ctxOf(res);
  const ck = String(req.params.key);
  if (!CREATIVE_KEY_RE.test(ck)) return fail(res, 400, "PARAMETRO_INVALIDO", "Criativo inválido.");
  const cr = await repo.getCreativeUnique(ctx.clientId, ctx.conta, ck);
  if (!cr?.thumbPath) return fail(res, 404, "MIDIA_NAO_ENCONTRADA", "Miniatura não encontrada.");
  let abs: string;
  try {
    abs = thumbAbsolutePath(cr.thumbPath);
  } catch {
    return fail(res, 404, "MIDIA_NAO_ENCONTRADA", "Miniatura não encontrada.");
  }
  const mime = imageMime(abs);
  if (!mime) return fail(res, 404, "MIDIA_NAO_ENCONTRADA", "Miniatura não encontrada.");
  res.setHeader("Cache-Control", "private, max-age=86400");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.type(mime);
  res.sendFile(abs, (err) => {
    if (err && !res.headersSent) fail(res, 404, "MIDIA_NAO_ENCONTRADA", "Miniatura não encontrada.");
  });
}));

router.get(`${BASE}/midia/:key/video`, withConta, asyncHandler(async (req, res) => {
  const ctx = ctxOf(res);
  const ck = String(req.params.key);
  if (!CREATIVE_KEY_RE.test(ck)) return fail(res, 400, "PARAMETRO_INVALIDO", "Criativo inválido.");
  const cr = await repo.getCreativeUnique(ctx.clientId, ctx.conta, ck);
  if (!cr || cr.kind !== "video" || !cr.mediaId) return fail(res, 404, "MIDIA_NAO_ENCONTRADA", "Vídeo não encontrado.");
  let url: string | null = null;
  try {
    url = await getVideoSourceUrl(ctx.clientId, cr.mediaId);
  } catch (e) {
    console.warn("[traffic] vídeo indisponível:", safeMessage(e));
  }
  if (!url || !/^https:\/\//.test(url)) return fail(res, 404, "MIDIA_NAO_ENCONTRADA", "Vídeo indisponível no Meta.");
  res.setHeader("Cache-Control", "private, no-store");
  res.redirect(302, url);
}));

// ==========================================
// Leads
// ==========================================
interface LeadFilters { since: string; until: string; q?: string; formId?: string; campaignId?: string }

function leadFilters(req: Request, res: Response): LeadFilters | null {
  const key = periodoKey(req, res);
  if (!key) return null;
  const P = resolvePeriodo(key);
  const q = strParam(req, "q");
  if (q === undefined || (q != null && q.length > 100)) return fail(res, 400, "PARAMETRO_INVALIDO", "Busca inválida (máx. 100 caracteres)."), null;
  const f = strParam(req, "formulario");
  if (f === undefined || (f != null && !NUM_ID_RE.test(f))) return fail(res, 400, "PARAMETRO_INVALIDO", "Formulário inválido."), null;
  const c = strParam(req, "campanha");
  if (c === undefined || (c != null && !NUM_ID_RE.test(c))) return fail(res, 400, "PARAMETRO_INVALIDO", "Campanha inválida."), null;
  return { since: P.inicio, until: P.fim, q: q?.trim() || undefined, formId: f ?? undefined, campaignId: c ?? undefined };
}

function leadDTO(l: LeadRowDb): LeadDTO {
  return {
    id: l.id, criado_em: l.createdTime, nome: l.name, email: l.email, telefone: l.phone, formulario: l.formName ?? l.formId,
    campanha: l.campaignName, conjunto: l.adsetName, anuncio: l.adName, organico: l.isOrganic, plataforma: l.platform,
  };
}

interface LeadScope { ids: Set<string>; forms: Array<{ id: string; nome: string }>; extra: { formIds?: string[] } }

/**
 * Leads da conta = leads dos formulários das Páginas usadas pela conta (orgânicos incluídos).
 * Todos os formulários do cliente → sem filtro; senão filtra pela lista de formulários da conta.
 */
async function leadScope(ctx: TrafficCtx): Promise<LeadScope> {
  const [acc, all] = await Promise.all([repo.listLeadForms(ctx.clientId, ctx.conta), repo.listLeadForms(ctx.clientId)]);
  const ids = new Set(acc.map((f) => f.id));
  const forms = acc.map((f) => ({ id: f.id, nome: f.name ?? f.id }));
  const allIds = new Set(all.map((f) => f.id));
  const extra: LeadScope["extra"] = ids.size === allIds.size && [...allIds].every((id) => ids.has(id)) ? {} : { formIds: [...ids] };
  return { ids, forms, extra };
}

/** Aplica o escopo da conta aos filtros; null quando o formulário pedido não é da conta (resultado vazio). */
function scoped(f: LeadFilters, sc: LeadScope): (LeadFilters & { adAccountId?: string }) | null {
  if (f.formId) return sc.ids.has(f.formId) ? f : null;
  if (sc.ids.size === 0) return null;
  return { ...f, ...sc.extra };
}

router.get(`${BASE}/leads`, withConta, asyncHandler(async (req, res) => {
  const f = leadFilters(req, res);
  if (!f) return;
  const cursor = strParam(req, "cursor");
  if (cursor === undefined || (cursor != null && !CURSOR_RE.test(cursor))) return fail(res, 400, "PARAMETRO_INVALIDO", "Cursor inválido.");
  const ctx = ctxOf(res);
  const sc = await leadScope(ctx);
  const q = scoped(f, sc);
  const page = q ? await repo.listLeads(ctx.clientId, { ...q, cursor, limit: 50 }) : { rows: [], nextCursor: null, total: 0 };
  const body: LeadsResponse = { leads: page.rows.map(leadDTO), proximo: page.nextCursor, total: page.total, formularios: sc.forms };
  res.setHeader("Cache-Control", "private, no-store");
  res.json(body);
}));

const csvLimiter = rateLimit({ windowMs: 60_000, max: 10, key: (req) => `traffic-csv:${req.user?.id ?? ""}` });
const CSV_MAX = 20_000;

router.get(`${BASE}/leads.csv`, withConta, csvLimiter, asyncHandler(async (req, res) => {
  const f = leadFilters(req, res);
  if (!f) return;
  const ctx = ctxOf(res);
  const q = scoped(f, await leadScope(ctx));
  const rows: LeadRowDb[] = [];
  let cursor: string | null = null;
  if (q) do {
    const page = await repo.listLeads(ctx.clientId, { ...q, cursor, limit: 500 });
    rows.push(...page.rows);
    cursor = page.nextCursor;
  } while (cursor && rows.length < CSV_MAX);
  const BASE_FIELDS = new Set(["full_name", "first_name", "last_name", "email", "phone_number", "phone"]);
  const extra: string[] = [];
  for (const r of rows) for (const fd of r.fieldData ?? []) if (fd?.name && !BASE_FIELDS.has(fd.name) && !extra.includes(fd.name)) extra.push(fd.name);
  const header = ["Data", "Nome", "E-mail", "Telefone", "Formulário", "Campanha", "Conjunto", "Anúncio", "Orgânico", "Plataforma", ...extra];
  const lines = rows.slice(0, CSV_MAX).map((r) => {
    const fdm = new Map((r.fieldData ?? []).map((x) => [x.name, (x.values ?? []).join(", ")]));
    return [fmtDateTimeBRT(r.createdTime), r.name, r.email, r.phone, r.formName ?? r.formId, r.campaignName, r.adsetName, r.adName,
      r.isOrganic ? "Sim" : "Não", r.platform, ...extra.map((e) => fdm.get(e) ?? "")];
  });
  const file = `leads-${ctx.conta}-${f.since}-a-${f.until}.csv`;
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${file}"`);
  res.setHeader("Cache-Control", "private, no-store");
  res.send(toCsv(header, lines));
}));

router.get(`${BASE}/leads/:id`, withConta, asyncHandler(async (req, res) => {
  const id = String(req.params.id);
  if (!NUM_ID_RE.test(id)) return fail(res, 400, "PARAMETRO_INVALIDO", "Lead inválido.");
  const ctx = ctxOf(res);
  const [l, sc] = await Promise.all([repo.getLead(ctx.clientId, id), leadScope(ctx)]);
  if (!l || !sc.ids.has(l.formId)) return fail(res, 404, "LEAD_NAO_ENCONTRADO", "Lead não encontrado.");
  const origem = l.isOrganic ? "orgânico (sem anúncio)" : l.adName ? `pelo anúncio "${l.adName}"` : "por anúncio";
  const linha: LeadDetalheResponse["linha_tempo"] = [
    { em: l.createdTime, texto: `Preencheu o formulário "${l.formName ?? l.formId}" ${origem}${l.platform ? ` no ${l.platform === "ig" ? "Instagram" : l.platform === "fb" ? "Facebook" : l.platform}` : ""}.` },
  ];
  const body: LeadDetalheResponse = {
    lead: { ...leadDTO(l), campos: (l.fieldData ?? []).map((x) => ({ nome: x.name, valor: (x.values ?? []).join(", ") })) },
    linha_tempo: linha,
  };
  res.setHeader("Cache-Control", "private, no-store");
  res.json(body);
}));

// ==========================================
// Públicos, status
// ==========================================
const RECORTES: Recorte[] = ["estado", "posicionamento", "idade_genero"];
router.get(`${BASE}/publicos`, withConta, asyncHandler(async (req, res) => {
  const key = periodoKey(req, res);
  if (!key) return;
  const r = strParam(req, "recorte") ?? "estado";
  if (!RECORTES.includes(r as Recorte)) return fail(res, 400, "PARAMETRO_INVALIDO", "Recorte inválido.", { aceitos: RECORTES });
  try {
    res.json(await buildPublicos(ctxOf(res), key, r as Recorte));
  } catch (e) {
    console.warn("[traffic] públicos indisponível:", safeMessage(e));
    return fail(res, 502, "META_INDISPONIVEL", "Não foi possível consultar o Meta agora. Tente de novo em alguns minutos.");
  }
}));

router.get(`${BASE}/status`, withConta, asyncHandler(async (_req, res) => {
  res.json(await buildStatus(ctxOf(res)));
}));

// ==========================================
// Sync
// ==========================================
const syncLimiter = rateLimit({
  windowMs: 60_000,
  max: 1,
  key: (req) => `traffic-sync:${String(req.params.clientId ?? "")}|${normAct(typeof req.query.conta === "string" ? req.query.conta : "") ?? "?"}`,
  code: "SYNC_LIMITE",
  message: "Os números de hoje acabaram de ser atualizados. Tente de novo em 1 minuto.",
});

router.post(`${BASE}/sync`, withConta, somenteEditor, asyncHandler(async (req, res) => {
  const ctx = ctxOf(res);
  if (isAdsSyncRunning(ctx.clientId, ctx.conta)) {
    const body: SyncResponse = { iniciado: false, motivo: "Já existe uma sincronização em andamento." };
    return res.status(409).json({ ...body, error: body.motivo, code: "SYNC_EM_ANDAMENTO" });
  }
  if (!ctx.client.metaTokenOk) return fail(res, 409, "TOKEN_INVALIDO", "Token do Meta ausente ou inválido. Reconecte no cadastro do cliente.");
  // account never synced: start the first sync (90 days) in the background
  const acc = await repo.getAccount(ctx.clientId, ctx.conta);
  if (!acc?.backfilledFrom) {
    syncAdAccount(ctx.clientId, ctx.conta, { reason: "primeira" }).catch((e) => console.error("[traffic] primeira sincronização falhou:", safeMessage(e)));
    const body: SyncResponse = { iniciado: true, motivo: null };
    return res.status(202).json(body);
  }
  let liberado = false;
  syncLimiter(req, res, () => { liberado = true; });
  if (!liberado) return;
  // "Atualizar agora" = today's numbers again (the stored history is kept up to date by the scheduler)
  try {
    await refreshToday(ctx.clientId, ctx.conta);
  } catch (e) {
    return fail(res, 502, "META_FALHOU", `A Meta não respondeu agora: ${safeMessage(e)}`);
  }
  const body: SyncResponse = { iniciado: true, motivo: null };
  res.status(200).json(body);
}));

// ==========================================
// Config (metas)
// ==========================================
router.get(`${BASE}/config`, withConta, asyncHandler(async (_req, res) => {
  const ctx = ctxOf(res);
  const account = await repo.getAccount(ctx.clientId, ctx.conta);
  const body: ConfigResponse = { metas: resolveMetas(account?.settings, ctx.client) };
  res.json(body);
}));

function numOrNull(v: unknown, opts: { int?: boolean; max: number }): { ok: true; v: number | null } | { ok: false } {
  if (v === null || v === undefined || v === "") return { ok: true, v: null };
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+([.,]\d{1,2})?$/.test(v.trim()) ? Number(v.trim().replace(",", ".")) : NaN;
  if (!Number.isFinite(n) || n <= 0 || n > opts.max) return { ok: false };
  if (opts.int && !Number.isInteger(n)) return { ok: false };
  return { ok: true, v: opts.int ? n : Math.round(n * 100) / 100 };
}

router.put(`${BASE}/config`, withConta, somenteEditor, asyncHandler(async (req, res) => {
  const ctx = ctxOf(res);
  const b = req.body;
  if (!b || typeof b !== "object" || Array.isArray(b)) return fail(res, 400, "CORPO_INVALIDO", "Corpo inválido.");
  if (b.reset === true) {
    // Volta às metas do cadastro do cliente: apaga as metas do painel
    const acc = await repo.getAccount(ctx.clientId, ctx.conta);
    if (!acc) return fail(res, 409, "CONTA_NAO_SINCRONIZADA", "A conta ainda não foi sincronizada. Aguarde a primeira sincronização.");
    await repo.saveAccountSettings(ctx.clientId, ctx.conta, {});
    const body: ConfigResponse = { metas: resolveMetas({}, ctx.client) };
    return res.json(body);
  }
  const tipo = b.tipo_resultado ?? "auto";
  if (tipo !== "auto" && !isResultType(tipo)) return fail(res, 400, "PARAMETRO_INVALIDO", "Tipo de resultado inválido.", { aceitos: ["auto", "leads", "mensagens", "compras", "cadastros", "cliques"] });
  const custo = numOrNull(b.custo_meta, { max: 1_000_000 });
  const verba = numOrNull(b.verba_mes, { max: 100_000_000 });
  const meta = numOrNull(b.meta_resultados_mes, { int: true, max: 10_000_000 });
  if (!custo.ok) return fail(res, 400, "PARAMETRO_INVALIDO", "Custo meta inválido (número maior que zero ou vazio).", { campo: "custo_meta" });
  if (!verba.ok) return fail(res, 400, "PARAMETRO_INVALIDO", "Verba do mês inválida (número maior que zero ou vazio).", { campo: "verba_mes" });
  if (!meta.ok) return fail(res, 400, "PARAMETRO_INVALIDO", "Meta de resultados inválida (número inteiro maior que zero ou vazio).", { campo: "meta_resultados_mes" });
  const account = await repo.getAccount(ctx.clientId, ctx.conta);
  if (!account) return fail(res, 409, "CONTA_NAO_SINCRONIZADA", "A conta ainda não foi sincronizada. Aguarde a primeira sincronização.");
  const settings = { ...(account.settings ?? {}), tipoResultado: tipo, custoMeta: custo.v, verbaMes: verba.v, metaResultadosMes: meta.v };
  await repo.saveAccountSettings(ctx.clientId, ctx.conta, settings);
  const body: ConfigResponse = { metas: resolveMetas(settings, ctx.client) };
  res.json(body);
}));

// ==========================================
// Marcos
// ==========================================
router.get(`${BASE}/marcos`, withConta, asyncHandler(async (_req, res) => {
  const ctx = ctxOf(res);
  const rows = await repo.listMarkers(ctx.clientId, ctx.conta);
  res.json({ marcos: rows.map((m) => ({ id: m.id, data: m.date, texto: m.text })) });
}));

router.post(`${BASE}/marcos`, withConta, somenteEditor, asyncHandler(async (req, res) => {
  const ctx = ctxOf(res);
  const b = req.body ?? {};
  const data = b.data;
  const today = todayBRT();
  if (!isValidDate(data) || data > today || data < addDays(today, -3 * 366)) return fail(res, 400, "PARAMETRO_INVALIDO", "Data inválida (AAAA-MM-DD, até hoje).", { campo: "data" });
  const texto = typeof b.texto === "string" ? b.texto.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim() : "";
  if (!texto || texto.length > 140) return fail(res, 400, "PARAMETRO_INVALIDO", "Texto obrigatório, até 140 caracteres.", { campo: "texto" });
  const m = await repo.addMarker(ctx.clientId, ctx.conta, data, texto, req.user!.id);
  res.status(201).json({ marco: { id: m.id, data: m.date, texto: m.text } });
}));

router.delete(`${BASE}/marcos/:id`, withConta, somenteEditor, asyncHandler(async (req, res) => {
  const ctx = ctxOf(res);
  const id = String(req.params.id);
  if (!MARKER_ID_RE.test(id)) return fail(res, 400, "PARAMETRO_INVALIDO", "Marco inválido.");
  const ok = await repo.deleteMarker(ctx.clientId, id);
  if (!ok) return fail(res, 404, "MARCO_NAO_ENCONTRADO", "Marco não encontrado.");
  res.json({ ok: true });
}));

// ==========================================
// Erros
// ==========================================
const onError: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof LiveUnavailable) return fail(res, 503, "AO_VIVO_INDISPONIVEL", "Os dados de hoje vêm direto do Meta e não estão disponíveis agora. Tente de novo em instantes.");
  console.error("[traffic] erro:", safeMessage(err));
  fail(res, 500, "ERRO_INTERNO", "Erro ao montar os dados de tráfego.");
};
router.use(BASE, onError);
