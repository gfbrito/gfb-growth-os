import { Router } from "express";
import { logger } from "../../utils/logger.js";
import type { Request, Response, NextFunction, RequestHandler } from "express";
import { prisma } from "../../services/prisma.js";
import { rateLimit } from "../../middlewares/rateLimit.js";
import { isScopedUser, canAccessClient } from "../../middlewares/access.js";
import { readOrganicData, patchOrganicData } from "./organic.store.js";
import type { OrganicStoreData } from "./organic.store.js";
import {
  listDailyMetrics,
  getDailyCoverage,
  getPeriodTotals,
  listStories,
  getStoriesCoverage,
  listComments,
  getComment,
  getCommentStats,
  setCommentStatus,
  getTokenStatus,
  getLastStoriesSyncAt,
} from "./organic.repo.js";
import { GRAPH_API_VERSION, GraphError, replyToComment } from "./organic.graph.js";
import { igConnectionStatus } from "../instagram/igConnection.js";
import { getSyncStatus, syncInstagramAccount, isSyncRunning } from "./organic.sync.js";
import {
  PERIOD_KEYS,
  isPeriodKey,
  resolvePeriod,
  todayBRT,
  addDays,
  brtDate,
  diffDays,
  median,
  round,
  lastDayOfMonth,
  prevMonth,
  rangeLabel,
  computeKpis,
  buildPeriodoInfo,
} from "./organic.metrics.js";
import type { PeriodKey, PeriodRange } from "./organic.metrics.js";
import { resolvePreferences, TEMAS_SALVOS_EM } from "./organic.service.js";
import {
  ehPublicacao,
  toPostDTO,
  toReelDTO,
  toComentarioDTO,
  toStorySequencias,
  retencaoMediaStories,
  toTokenStatusDTO,
  STATUS_DOMINIO,
} from "./organic.dto.js";
import {
  janela90,
  postNaJanela,
  elegivel,
  montarRanking,
  formatosTotais,
  melhorHorario,
  descreverMelhor,
  resumoReels,
  resumoStories,
  compararFormatos,
  curvaSeguidores,
  metasDTO,
  ultimasSemanas,
  resumoSemanas,
  avaliarSemana,
  inicioSemana,
  temaCampeao,
} from "./organic.analytics.js";
import type { FormatoHorario } from "./organic.analytics.js";
import type {
  ApiErrorCode,
  ApiErrorBody,
  IgMidia,
  OrganicPreferences,
  DailyMetricRow,
  PostDTO,
  OrganicKpisDTO,
  PeriodoInfo,
  AcaoDTO,
  SerieDiariaItem,
  VisaoGeralResponse,
  ConteudosResponse,
  ConteudoDetalheResponse,
  RankingResponse,
  ReelsResponse,
  StoriesResponse,
  PublicoResponse,
  DemografiaFatia,
  ComentariosResponse,
  ComentariosResumo,
  ComentarioStatus,
  FilaResponse,
  ResponderResponse,
  StatusComentarioResponse,
  DesempenhoResponse,
  BoletimResponse,
  BoletimExtras,
  DiagnosticoResponse,
  TokenStatusDTO,
  SyncStatusResponse,
  SyncStartResponse,
  MelhorHorarioResponse,
  FormatosResponse,
  CurvaSeguidoresResponse,
  PreferenciasTemasResponse,
  TemaConfigDTO,
  CategoriaComentario,
  ReplyStatus,
  CommentRow,
  ComentarioDTO,
} from "./organic.types.js";

const router = Router();

const asyncHandler =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    fn(req, res, next).catch(next);
  };

function fail(res: Response, status: number, code: ApiErrorCode, error: string, extra?: Partial<ApiErrorBody>): void {
  const body: ApiErrorBody = { error, code, ...extra };
  res.status(status).json(body);
}

// ==========================================
// Contexto comum: cliente, organização, conta do Instagram
// ==========================================
export interface OrganicCtx {
  clientId: string;
  igUserId: string;
  igUsername: string;
}
const ctxOf = (res: Response): OrganicCtx => res.locals.organic as OrganicCtx;

const CLIENT_GROWTH_ROLES = ["CLIENT_OWNER", "CLIENT_ATTENDANT"];
const IG_RE = /^\d{5,20}$/;
const BASE = "/api/organic/:clientId";

router.use(
  BASE,
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const user = req.user;
    const clientId = String(req.params.clientId);
    // Usuário restrito (cliente, colaborador ou GESTOR) só acessa os clientes liberados
    const scoped = isScopedUser(user);
    const denied = scoped
      ? !canAccessClient(user, clientId)
      : Boolean(user && CLIENT_GROWTH_ROLES.includes(user.growthRole || "") && user.clientId !== clientId);
    if (denied) {
      return fail(res, 403, "ACESSO_NEGADO", "Acesso negado a este cliente.");
    }
    const client = await prisma.client.findUnique({
      where: { id: clientId },
      select: { id: true, organizationId: true, selectedInstagramAccounts: true },
    });
    if (!client) return fail(res, 404, "CLIENTE_NAO_ENCONTRADO", "Cliente não encontrado.");
    if (
      user &&
      user.role !== "SUPER_ADMIN" &&
      user.organizationId !== client.organizationId
    ) {
      return fail(res, 404, "CLIENTE_NAO_ENCONTRADO", "Cliente não encontrado.");
    }
    const igRaw = req.query.ig;
    if (igRaw == null || igRaw === "") return fail(res, 400, "IG_OBRIGATORIA", "Informe a conta do Instagram (?ig=).");
    const ig = String(igRaw);
    if (!IG_RE.test(ig)) return fail(res, 400, "IG_INVALIDA", "Conta do Instagram inválida.");
    const contas = Array.isArray(client.selectedInstagramAccounts) ? (client.selectedInstagramAccounts as any[]) : [];
    const conta = contas.find((a) => a && String(a.id) === ig);
    if (!conta) return fail(res, 404, "IG_NAO_VINCULADA", "Conta do Instagram não vinculada a este cliente.");
    const ctx: OrganicCtx = { clientId, igUserId: ig, igUsername: typeof conta.username === "string" ? conta.username : "" };
    res.locals.organic = ctx;
    next();
  }),
);

function periodoKey(req: Request, res: Response): PeriodKey | null {
  const raw = req.query.periodo;
  if (raw == null || raw === "") return "30d";
  if (isPeriodKey(raw)) return raw;
  fail(res, 400, "PERIODO_INVALIDO", "Período inválido.", { aceitos: [...PERIOD_KEYS, "AAAA-MM-DD~AAAA-MM-DD (personalizado, até hoje)"] });
  return null;
}

// ==========================================
// Carregamento
// ==========================================
export interface Base {
  ctx: OrganicCtx;
  data: OrganicStoreData | null;
  prefs: OrganicPreferences;
  today: string;
  now: number;
  midias: IgMidia[]; // só publicações (sem stories/anúncios)
  posts: PostDTO[]; // todas as publicações guardadas
}

async function carregarBase(res: Response): Promise<Base> {
  return loadOrganicBase(ctxOf(res));
}

/** Base do orgânico (dados guardados + preferências) de uma conta já validada. Usada também pelo relatório mensal. */
export async function loadOrganicBase(ctx: OrganicCtx): Promise<Base> {
  const data = await readOrganicData(ctx.clientId, ctx.igUserId);
  const prefs = resolvePreferences(data?.preferencias);
  const now = Date.now();
  const midias = (data?.midias ?? []).filter(ehPublicacao);
  return { ctx, data, prefs, today: todayBRT(), now, midias, posts: midias.map((m) => toPostDTO(m, prefs, now)) };
}

interface Periodo extends Base {
  range: PeriodRange;
  rows: DailyMetricRow[]; // [from, to]
  prevRows: DailyMetricRow[];
  periodo: PeriodoInfo;
  postsPeriodo: PostDTO[];
}

async function earliestDe(b: Base): Promise<string | null> {
  const cov = await getDailyCoverage(b.ctx.clientId, b.ctx.igUserId);
  const datas = b.midias.map((m) => brtDate(m.timestamp));
  if (cov.first) datas.push(cov.first);
  return datas.length ? datas.reduce((a, c) => (c < a ? c : a)) : null;
}

async function carregarRange(b: Base, range: PeriodRange): Promise<Periodo> {
  const ini = range.prev && range.prev.from < range.from ? range.prev.from : range.from;
  const todas = await listDailyMetrics(b.ctx.clientId, b.ctx.igUserId, ini, range.to);
  const rows = todas.filter((r) => r.date >= range.from && r.date <= range.to);
  const prev = range.prev;
  const prevRows = prev ? todas.filter((r) => r.date >= prev.from && r.date <= prev.to) : [];
  const postsPeriodo = range.key === "todo" ? b.posts : b.posts.filter((p) => postNaJanela(p, range.from, range.to));
  return { ...b, range, rows, prevRows, periodo: buildPeriodoInfo(range, rows), postsPeriodo };
}

async function carregarPeriodo(res: Response, key: PeriodKey): Promise<Periodo> {
  const b = await carregarBase(res);
  const earliest = key === "todo" ? await earliestDe(b) : null;
  return carregarRange(b, resolvePeriod(key, earliest, b.today));
}

function kpisDe(p: Periodo): OrganicKpisDTO {
  const { range, data } = p;
  return computeKpis({
    range,
    rows: p.rows,
    prevRows: p.prevRows,
    totals: data ? getPeriodTotals(data, range.from, range.to) : null,
    prevTotals: data && range.prev ? getPeriodTotals(data, range.prev.from, range.prev.to) : null,
    posts: p.postsPeriodo.map((x) => ({ id: x.id, permalink: x.permalink, reach: x.reach })),
    followersCount: data?.followersCount ?? null,
    followersCountAt: data?.perfilColetadoEm ?? null,
    today: p.today,
  });
}

function posts90(b: Base): { posts: PostDTO[]; janela: { de: string; ate: string } } {
  const janela = janela90(b.today);
  return { posts: b.posts.filter((p) => postNaJanela(p, janela.de, janela.ate)), janela };
}

function midiaMap(b: Base): Map<string, IgMidia> {
  return new Map((b.data?.midias ?? []).map((m) => [m.id, m]));
}

async function tokenDTO(ctx: OrganicCtx): Promise<TokenStatusDTO> {
  return toTokenStatusDTO(await getTokenStatus(ctx.clientId, ctx.igUserId));
}

function iso(d: Date | null | undefined): string | null {
  return d ? new Date(d).toISOString() : null;
}

// ==========================================
// Fila de comentários (compartilhada com as Ações)
// ==========================================
const CATEGORIAS: CategoriaComentario[] = ["possivel_lead", "pergunta", "critica", "elogio", "marcou_alguem", "outros"];
const CATEGORIAS_FILA: CategoriaComentario[] = ["possivel_lead", "pergunta", "critica"];

/** Fila considera só comentários dos últimos N dias; os mais antigos continuam na lista de Comentários. */
export const FILA_JANELA_DIAS = 90;
/** Campo extra (fora do bloco canônico): janela da fila em dias. */
type FilaResponseApi = FilaResponse & { janelaDias: number };

/** Categoria principal na fila (mutuamente exclusiva): a categoria do comentário, ou o sinal quando a categoria está fora da fila. */
function categoriaFila(c: ComentarioDTO): "possivel_lead" | "critica" | "pergunta" {
  if (c.categoria === "possivel_lead" || c.categoria === "critica" || c.categoria === "pergunta") return c.categoria;
  return c.sinais.critica ? "critica" : "possivel_lead";
}

async function montarFila(b: Base, podeResponder: boolean): Promise<FilaResponseApi> {
  const rows: CommentRow[] = [];
  const LOTE = 500;
  for (let offset = 0; offset < 10_000; offset += LOTE) {
    const r = await listComments(b.ctx.clientId, b.ctx.igUserId, {
      status: "PENDING",
      topLevelOnly: true,
      excludeFromProfile: true,
      excludeHidden: true,
      order: "asc",
      limit: LOTE,
      offset,
    });
    rows.push(...r.rows);
    if (r.rows.length < LOTE || rows.length >= r.total) break;
  }
  const mm = midiaMap(b);
  const itens = rows
    .filter((c) => !c.deletedAt) // removidos no Instagram (o repo já exclui por padrão)
    .filter((c) => b.now - Date.parse(c.postedAt) <= FILA_JANELA_DIAS * 86400_000)
    .map((c) => toComentarioDTO(c, mm, b.prefs, b.now))
    .filter((c) => !c.doPerfil && c.parentId == null && (CATEGORIAS_FILA.includes(c.categoria) || c.sinais.lead || c.sinais.critica))
    .sort((x, y) => Date.parse(x.timestamp) - Date.parse(y.timestamp));
  return {
    itens,
    total: itens.length,
    totalLeads: itens.filter((c) => categoriaFila(c) === "possivel_lead").length,
    totalCriticas: itens.filter((c) => categoriaFila(c) === "critica").length,
    totalPerguntas: itens.filter((c) => categoriaFila(c) === "pergunta").length,
    maisAntigoHoras: itens.length ? Math.max(...itens.map((c) => c.idadeHoras)) : null,
    podeResponderPeloPainel: podeResponder,
    janelaDias: FILA_JANELA_DIAS,
  };
}

const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`;

// ==========================================
// 1. Visão Geral
// ==========================================
router.get(`${BASE}/conexao-automacoes`, asyncHandler(async (_req, res) => {
  res.json(await igConnectionStatus(prisma, ctxOf(res).clientId));
}));

router.get(`${BASE}/visao-geral`, asyncHandler(async (req, res) => {
  const key = periodoKey(req, res);
  if (!key) return;
  const p = await carregarPeriodo(res, key);
  const { ctx, data } = p;

  const stories = data
    ? await listStories(ctx.clientId, ctx.igUserId, key === "todo" ? {} : { from: p.range.from, to: p.range.to })
    : [];

  // Série diária: um item por dia do período
  const porData = new Map(p.rows.map((r) => [r.date, r]));
  const serieDiaria: SerieDiariaItem[] = [];
  for (let d = p.range.from, g = 0; d <= p.range.to && g < 4000; d = addDays(d, 1), g++) {
    const r = porData.get(d);
    const novos = r?.newFollowers ?? null;
    const perdidos = r?.lostFollowers ?? null;
    serieDiaria.push({
      data: d,
      alcance: r?.reach ?? null,
      views: r?.views ?? null,
      interacoes: r?.interactions ?? null,
      contasEngajadas: r?.engagedAccounts ?? null,
      toquesPerfil: r?.profileLinksTaps ?? null,
      foraDaBolhaPct: r && r.reach != null && r.reach > 0 && r.reachNonFollower != null ? round((r.reachNonFollower / r.reach) * 100, 1) : null,
      alcancePago: r?.reachPaid ?? null,
      viewsPago: r?.viewsPaid ?? null,
      seguidoresTotal: r?.followersCount ?? null,
      novosSeguidores: novos,
      perdidos,
      saldo: novos != null && perdidos != null ? novos - perdidos : null,
      provisorio: r ? r.isProvisional : diffDays(d, p.today) <= 2,
    });
  }

  const top3 = p.postsPeriodo
    .filter((x) => elegivel(x, p.prefs.alcanceMinimoRanking))
    .sort((a, b) => (b.intencaoPorMil ?? 0) - (a.intencaoPorMil ?? 0))
    .slice(0, 3);

  const body: VisaoGeralResponse = {
    sincronizado: data != null,
    perfil: {
      username: data?.username || ctx.igUsername,
      followersCount: data?.followersCount ?? null,
      mediaCount: data?.mediaCount ?? null,
    },
    periodo: p.periodo,
    kpis: kpisDe(p),
    acoes: await gerarAcoes(p),
    serieDiaria,
    formatos: formatosTotais(p.postsPeriodo, stories),
    top3,
  };
  res.json(body);
}));

async function gerarAcoes(b: Base): Promise<AcaoDTO[]> {
  const acoes: AcaoDTO[] = [];
  const token = await tokenDTO(b.ctx);

  if (token.nivel === "critico" || token.nivel === "alerta") {
    acoes.push({
      id: "acao_token",
      prioridade: 1,
      tipo: "token",
      titulo: token.nivel === "critico" ? "Reconectar o acesso ao Instagram" : "Acesso ao Instagram perto de vencer",
      descricao: token.mensagem ?? "Verifique o token no diagnóstico.",
      badge: token.diasRestantes != null ? (token.diasRestantes < 0 ? "Vencido" : plural(token.diasRestantes, "dia", "dias")) : null,
      rota: "diagnostico",
    });
  }

  if (b.data) {
    const fila = await montarFila(b, token.podeResponderComentarios);
    if (fila.total > 0) {
      const partes: string[] = [];
      if (fila.totalLeads) partes.push(plural(fila.totalLeads, "possível lead", "possíveis leads"));
      if (fila.totalCriticas) partes.push(plural(fila.totalCriticas, "crítica", "críticas"));
      if (fila.totalPerguntas) partes.push(plural(fila.totalPerguntas, "pergunta", "perguntas"));
      if (fila.maisAntigoHoras != null) partes.push(fila.maisAntigoHoras >= 48 ? `mais antigo há ${Math.floor(fila.maisAntigoHoras / 24)} dias` : `mais antigo há ${fila.maisAntigoHoras} h`);
      partes.push(`últimos ${fila.janelaDias} dias`);
      acoes.push({
        id: "acao_comentarios",
        prioridade: fila.totalLeads > 0 || fila.totalCriticas > 0 ? 1 : 2,
        tipo: "comentarios",
        titulo: `Responder ${plural(fila.total, "comentário", "comentários")}`,
        descricao: partes.join(" · "),
        badge: String(fila.total),
        rota: "comentarios",
      });
    }
  }

  const sync = await getSyncStatus(b.ctx.clientId, b.ctx.igUserId);
  const last = sync.lastSyncedAt ? new Date(sync.lastSyncedAt).getTime() : null;
  if (last == null || b.now - last > 24 * 3600_000) {
    acoes.push({
      id: "acao_sync",
      prioridade: 2,
      tipo: "sync",
      titulo: last == null ? "Conta ainda não sincronizada" : "Dados desatualizados",
      descricao:
        last == null
          ? "Rode a primeira sincronização para trazer os dados do Instagram."
          : `A última sincronização foi há ${plural(Math.floor((b.now - last) / 3600_000), "hora", "horas")}.`,
      badge: null,
      rota: "diagnostico",
    });
  }

  // Cadência: dias desde a última publicação de feed/reels/carrossel
  if (b.midias.length) {
    const ultima = b.midias.reduce((a, m) => (Date.parse(m.timestamp) > Date.parse(a.timestamp) ? m : a));
    const dias = diffDays(brtDate(ultima.timestamp), b.today);
    if (dias >= 3) {
      const { posts, janela } = posts90(b);
      const mh = melhorHorario(posts, "TODOS", janela);
      acoes.push({
        id: "acao_cadencia",
        prioridade: 3,
        tipo: "cadencia",
        titulo: `Sem publicar há ${dias} dias`,
        // Só cita a janela quando ela fica acima do normal (índice > 1)
        descricao: mh.melhor && mh.melhor.medianaIndice > 1
          ? `Janela com melhor resultado: ${descreverMelhor(mh.melhor)}`
          : "Publique no feed para manter a constância.",
        badge: null,
        rota: "conteudos",
      });
    }
  }

  const { posts, janela } = posts90(b);
  const rk = montarRanking([], posts, b.prefs, janela);
  const nCand = rk.candidatosAnuncio.posts.length;
  if (nCand > 0) {
    acoes.push({
      id: "acao_candidatos_ad",
      prioridade: 4,
      tipo: "candidato_ad",
      titulo: plural(nCand, "candidato a anúncio", "candidatos a anúncio"),
      descricao: "Intenção (salvos + compartilhamentos por mil) acima do P75 dos últimos 90 dias",
      badge: null,
      rota: "ranking",
    });
  }

  return acoes.sort((a, b2) => a.prioridade - b2.prioridade).slice(0, 5);
}

// ==========================================
// 2. Conteúdos
// ==========================================
router.get(`${BASE}/conteudos`, asyncHandler(async (req, res) => {
  const key = periodoKey(req, res);
  if (!key) return;
  const p = await carregarPeriodo(res, key);
  const posts = [...p.postsPeriodo].sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
  const ref = posts.filter((x) => !x.maturando && x.reach != null && x.reach > 0);
  const body: ConteudosResponse = {
    periodo: p.periodo,
    posts,
    total: posts.length,
    temasDisponiveis: p.prefs.temas.map((t) => t.nome),
    referencia: {
      medianaTaxaEngajamento: round(median(ref.map((x) => x.taxaEngajamento).filter((v): v is number => v != null)), 2),
      medianaIntencaoPorMil: round(median(ref.map((x) => x.intencaoPorMil).filter((v): v is number => v != null)), 1),
      medianaAlcance: median(ref.map((x) => x.reach!)),
      n: ref.length,
    },
  };
  res.json(body);
}));

router.get(`${BASE}/conteudos/:id`, asyncHandler(async (req, res) => {
  const b = await carregarBase(res);
  const id = String(req.params.id);
  const m = b.midias.find((x) => x.id === id);
  if (!m) return fail(res, 404, "NAO_ENCONTRADO", "Publicação não encontrada.");
  const r = await listComments(b.ctx.clientId, b.ctx.igUserId, {
    mediaId: id,
    topLevelOnly: true,
    excludeFromProfile: false,
    excludeHidden: true,
    order: "desc",
    limit: 200,
  });
  const mm = midiaMap(b);
  const body: ConteudoDetalheResponse = {
    post: toPostDTO(m, b.prefs, b.now),
    comentarios: r.rows.map((c) => toComentarioDTO(c, mm, b.prefs, b.now)),
  };
  res.json(body);
}));

// ==========================================
// 3. Ranking
// ==========================================
router.get(`${BASE}/ranking`, asyncHandler(async (req, res) => {
  const key = periodoKey(req, res);
  if (!key) return;
  const p = await carregarPeriodo(res, key);
  const { posts, janela } = posts90(p);
  const body: RankingResponse = { periodo: p.periodo, ...montarRanking(p.postsPeriodo, posts, p.prefs, janela) };
  res.json(body);
}));

// ==========================================
// 4. Reels e Stories
// ==========================================
router.get(`${BASE}/reels`, asyncHandler(async (req, res) => {
  const key = periodoKey(req, res);
  if (!key) return;
  const p = await carregarPeriodo(res, key);
  const ids = new Set(p.postsPeriodo.filter((x) => x.formato === "REELS").map((x) => x.id));
  const reels = p.midias
    .filter((m) => ids.has(m.id))
    .map((m) => toReelDTO(m, p.prefs, p.now))
    .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
  const vals = (f: (r: (typeof reels)[number]) => number | null) => reels.map(f).filter((v): v is number => v != null);
  const body: ReelsResponse = {
    periodo: p.periodo,
    reels,
    resumo: {
      n: reels.length,
      nComTempo: vals((r) => r.avgWatchTimeS).length,
      medianaAvgWatchS: round(median(vals((r) => r.avgWatchTimeS)), 1),
      medianaAlcance: median(vals((r) => r.reach)),
      medianaIntencaoPorMil: round(median(vals((r) => r.intencaoPorMil)), 1),
      medianaTaxaEngajamento: round(median(vals((r) => r.taxaEngajamento)), 2),
    },
  };
  res.json(body);
}));

router.get(`${BASE}/stories`, asyncHandler(async (req, res) => {
  const key = periodoKey(req, res);
  if (!key) return;
  const p = await carregarPeriodo(res, key);
  const { clientId, igUserId } = p.ctx;
  const [stories, cov, ultima] = await Promise.all([
    listStories(clientId, igUserId, key === "todo" ? {} : { from: p.range.from, to: p.range.to }),
    getStoriesCoverage(clientId, igUserId),
    getLastStoriesSyncAt(clientId, igUserId),
  ]);
  const sequencias = toStorySequencias(stories);
  const ret = retencaoMediaStories(sequencias);
  const body: StoriesResponse = {
    periodo: p.periodo,
    sequencias,
    retencaoMediaPct: ret.pct,
    sequenciasRetencao: ret.sequencias,
    total: stories.length,
    comMetricas: stories.filter((s) => !s.lessThan5 && s.reach != null).length,
    historicoDesde: cov.first,
    ultimaColeta: ultima,
  };
  res.json(body);
}));

// ==========================================
// 5. Público
// ==========================================
const ROTULO_GENERO: Record<string, string> = { F: "Feminino", M: "Masculino", U: "Não informado" };

function nomePais(code: string): string {
  try {
    return new Intl.DisplayNames(["pt-BR"], { type: "region" }).of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
}

router.get(`${BASE}/publico`, asyncHandler(async (_req, res) => {
  const { data } = await carregarBase(res);
  const demo = (data?.demografia ?? []).filter((d) => d.metrica === "follower_demographics");
  const fatias = (bd: "age" | "gender" | "city" | "country", rotulo: (k: string) => string): DemografiaFatia[] => {
    const itens = demo.filter((d) => d.breakdown === bd && Number.isFinite(d.valor));
    const total = itens.reduce((a, d) => a + d.valor, 0);
    return itens.map((d) => ({ chave: d.chave, rotulo: rotulo(d.chave), valor: d.valor, pct: total > 0 ? round((d.valor / total) * 100, 1)! : 0 }));
  };
  const porValor = (a: DemografiaFatia, b: DemografiaFatia) => b.valor - a.valor;
  const idadeNum = (k: string) => parseInt(k, 10) || 0;

  const online = (data?.onlineFollowers ?? []).filter((h) => Number.isFinite(h.hora) && Number.isFinite(h.valor));
  const horas = [...online].sort((a, b) => a.hora - b.hora);
  const pico = horas.length ? horas.reduce((a, h) => (h.valor > a.valor ? h : a)) : null;

  const body: PublicoResponse = {
    demografia: demo.length
      ? {
          genero: fatias("gender", (k) => ROTULO_GENERO[k] ?? k).sort(porValor),
          faixasEtarias: fatias("age", (k) => k).sort((a, b) => idadeNum(a.chave) - idadeNum(b.chave)),
          cidades: fatias("city", (k) => k).sort(porValor).slice(0, 10),
          paises: fatias("country", nomePais).sort(porValor).slice(0, 10),
          coletadoEm: data?.demografiaColetadaEm ?? null,
        }
      : null,
    online: horas.length
      ? {
          horas,
          diaReferencia: data?.onlineFollowersDia ?? null,
          horaPico: pico && pico.valor > 0 ? pico.hora : null,
          coletadoEm: data?.onlineFollowersColetadoEm ?? null,
        }
      : null,
  };
  res.json(body);
}));

// ==========================================
// 6. Comentários, fila, resposta e status
// ==========================================
const STATUS_QUERY: Record<string, ReplyStatus | "ALL"> = { pendente: "PENDING", respondido: "ANSWERED", ignorado: "IGNORED", todos: "ALL" };

function intParam(v: unknown, def: number, min: number, max: number): number | null {
  if (v == null || v === "") return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) return null;
  return n;
}

async function resumoComentarios(b: Base): Promise<ComentariosResumo> {
  const s = await getCommentStats(b.ctx.clientId, b.ctx.igUserId);
  const med = median(s.firstReplyMinutes);
  return {
    base: s.base,
    respondidos: s.answered,
    pctRespondidos: s.base > 0 ? round((s.answered / s.base) * 100, 1) : null,
    pendentes: s.pending,
    pendentesLeads: s.pendingByCategory.possivel_lead ?? 0,
    pendentesCriticas: s.pendingByCategory.critica ?? 0,
    medianaPrimeiraRespostaMin: med != null ? Math.round(med) : null,
    nAmostraTempo: s.firstReplyMinutes.length,
    pctRespondidosEm2h: s.base > 0 ? round((s.answeredWithin2h / s.base) * 100, 1) : null,
  };
}

router.get(`${BASE}/comentarios`, asyncHandler(async (req, res) => {
  const { categoria, status, busca } = req.query;
  if (categoria != null && categoria !== "" && !CATEGORIAS.includes(categoria as CategoriaComentario)) {
    return fail(res, 400, "PARAMETRO_INVALIDO", "Categoria inválida.", { aceitos: CATEGORIAS });
  }
  const stKey = String(status ?? "");
  const st = stKey === "" ? "ALL" : Object.hasOwn(STATUS_QUERY, stKey) ? STATUS_QUERY[stKey] : undefined;
  if (!st) return fail(res, 400, "PARAMETRO_INVALIDO", "Status inválido.", { aceitos: Object.keys(STATUS_QUERY) });
  const limit = intParam(req.query.limit, 50, 1, 200);
  const offset = intParam(req.query.offset, 0, 0, 1_000_000);
  if (limit == null || offset == null) return fail(res, 400, "PARAMETRO_INVALIDO", "Paginação inválida (limit 1–200, offset ≥ 0).");
  if (busca != null && typeof busca !== "string") return fail(res, 400, "PARAMETRO_INVALIDO", "Busca inválida.");

  const b = await carregarBase(res);
  const [lista, resumo, token] = await Promise.all([
    listComments(b.ctx.clientId, b.ctx.igUserId, {
      status: st,
      categories: categoria ? [categoria as CategoriaComentario] : undefined,
      search: busca ? busca.slice(0, 100) : undefined,
      topLevelOnly: true,
      excludeFromProfile: true,
      excludeHidden: true,
      order: "desc",
      limit,
      offset,
    }),
    resumoComentarios(b),
    tokenDTO(b.ctx),
  ]);
  const mm = midiaMap(b);
  const body: ComentariosResponse = {
    comentarios: lista.rows.map((c) => toComentarioDTO(c, mm, b.prefs, b.now)),
    total: lista.total,
    offset,
    limit,
    resumo,
    podeResponderPeloPainel: token.podeResponderComentarios,
  };
  res.json(body);
}));

router.get(`${BASE}/fila`, asyncHandler(async (_req, res) => {
  const b = await carregarBase(res);
  const token = await tokenDTO(b.ctx);
  res.json(await montarFila(b, token.podeResponderComentarios));
}));

const respostaLimiter = rateLimit({
  windowMs: 60_000,
  max: 30,
  key: (req) => `organic-reply:${req.user?.id ?? ""}`,
});

router.post(`${BASE}/comentarios/:id/responder`, respostaLimiter, asyncHandler(async (req, res) => {
  const ctx = ctxOf(res);
  const id = String(req.params.id);
  const textoRaw = req.body?.texto;
  if (textoRaw != null && typeof textoRaw !== "string") return fail(res, 400, "PARAMETRO_INVALIDO", "Texto inválido.");
  const texto = typeof textoRaw === "string" ? textoRaw.trim() : "";
  if (texto.length > 2200) return fail(res, 400, "PARAMETRO_INVALIDO", "A resposta pode ter no máximo 2.200 caracteres.");

  const atual = await getComment(ctx.clientId, ctx.igUserId, id);
  if (!atual) return fail(res, 404, "NAO_ENCONTRADO", "Comentário não encontrado.");

  let respostaId: string | null = null;
  if (texto) {
    const token = await tokenDTO(ctx);
    if (!token.podeResponderComentarios) {
      return fail(res, 409, "SEM_PERMISSAO_RESPOSTA", "O token não tem permissão para responder comentários: responda pelo Instagram.");
    }
    try {
      respostaId = (await replyToComment(ctx.clientId, id, texto)).id ?? null;
    } catch (e) {
      if (e instanceof GraphError) {
        if (e.kind === "token") return fail(res, 409, "TOKEN_INVALIDO", "O acesso ao Instagram expirou ou foi revogado. Reconecte o token no cadastro do cliente.");
        if (e.kind === "permission") return fail(res, 409, "SEM_PERMISSAO_RESPOSTA", "A Meta recusou a resposta por falta de permissão: responda pelo Instagram.");
        return fail(res, 502, "META_ERRO", `A Meta recusou a resposta: ${e.message}`);
      }
      throw e;
    }
  }

  const r = await setCommentStatus(ctx.clientId, ctx.igUserId, id, "ANSWERED", {
    source: texto ? "painel" : "manual",
    userId: req.user?.id,
  });
  if (r == null || r === "LOCKED") return fail(res, 404, "NAO_ENCONTRADO", "Comentário não encontrado.");
  const b = await carregarBase(res);
  const body: ResponderResponse = {
    ok: true,
    comentario: toComentarioDTO(r, midiaMap(b), b.prefs, b.now),
    publicadoNoInstagram: !!texto,
    respostaId,
  };
  res.json(body);
}));

router.post(`${BASE}/comentarios/:id/status`, asyncHandler(async (req, res) => {
  const ctx = ctxOf(res);
  const id = String(req.params.id);
  const status = req.body?.status as ComentarioStatus | undefined;
  if (typeof status !== "string" || !Object.hasOwn(STATUS_DOMINIO, status)) {
    return fail(res, 400, "PARAMETRO_INVALIDO", "Status inválido.", { aceitos: Object.keys(STATUS_DOMINIO) });
  }
  const atual = await getComment(ctx.clientId, ctx.igUserId, id);
  if (!atual) return fail(res, 404, "NAO_ENCONTRADO", "Comentário não encontrado.");
  const alvo = STATUS_DOMINIO[status];
  if (atual.answeredSource === "meta" && alvo !== "ANSWERED") {
    return fail(res, 409, "STATUS_BLOQUEADO", "Este comentário foi respondido pelo Instagram e não pode ser reaberto.");
  }
  const r = await setCommentStatus(ctx.clientId, ctx.igUserId, id, alvo, alvo === "ANSWERED" ? { source: "manual", userId: req.user?.id } : undefined);
  if (r === "LOCKED") return fail(res, 409, "STATUS_BLOQUEADO", "Este comentário foi respondido pelo Instagram e não pode ser reaberto.");
  if (r == null) return fail(res, 404, "NAO_ENCONTRADO", "Comentário não encontrado.");
  const b = await carregarBase(res);
  const body: StatusComentarioResponse = { ok: true, comentario: toComentarioDTO(r, midiaMap(b), b.prefs, b.now) };
  res.json(body);
}));

// ==========================================
// 7. Desempenho
// ==========================================
async function storiesParaSemanas(b: Base, desde: string) {
  const [stories, cov] = await Promise.all([
    b.data ? listStories(b.ctx.clientId, b.ctx.igUserId, { from: desde, to: b.today }) : Promise.resolve([]),
    getStoriesCoverage(b.ctx.clientId, b.ctx.igUserId),
  ]);
  return { stories, desde: cov.first };
}

router.get(`${BASE}/desempenho`, asyncHandler(async (req, res) => {
  const key = periodoKey(req, res);
  if (!key) return;
  const p = await carregarPeriodo(res, key);
  const alcMin = p.prefs.alcanceMinimoRanking;

  // Posts do período contra a mediana dos 90 dias anteriores a `de`
  const refJanela = { de: addDays(p.range.from, -90), ate: addDays(p.range.from, -1) };
  const ref = p.posts.filter((x) => postNaJanela(x, refJanela.de, refJanela.ate) && elegivel(x, alcMin));
  const medRef = ref.length >= 5 ? median(ref.map((x) => x.intencaoPorMil!)) : null;
  const elegPer = p.postsPeriodo.filter((x) => elegivel(x, alcMin));
  const acima = medRef != null ? elegPer.filter((x) => x.intencaoPorMil! >= medRef).length : 0;

  const kpis = kpisDe(p);
  const alcance = kpis.alcance.valor;
  const porMil = (v: number | null) => (v != null && alcance != null && alcance > 0 ? round((v / alcance) * 1000, 1) : null);

  const metas = metasDTO(p.prefs);
  const iniSemanas = addDays(inicioSemana(p.today), -21);
  const st = await storiesParaSemanas(p, iniSemanas);
  const semanas = ultimasSemanas(p.today, p.posts, st.stories, st.desde, metas);

  const body: DesempenhoResponse = {
    periodo: p.periodo,
    postsAcimaDoNormal: {
      pct: medRef != null && elegPer.length > 0 ? round((acima / elegPer.length) * 100, 1) : null,
      acima,
      n: elegPer.length,
      medianaReferencia: round(medRef, 1),
      nReferencia: ref.length,
      janelaReferencia: refJanela,
    },
    conversaoPerfil: {
      seguidoresPorMil: porMil(kpis.seguidores.ganhos),
      toquesPerfilPorMil: porMil(kpis.toquesPerfil.valor),
      metodoAlcance: kpis.alcance.metodo,
    },
    metasSemanais: metas,
    semanas,
    resumoSemanas: resumoSemanas(semanas),
  };
  res.json(body);
}));

// ==========================================
// 8. Boletim mensal
// ==========================================
const MES_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

router.get(`${BASE}/boletim/:mes`, asyncHandler(async (req, res) => {
  const mes = String(req.params.mes);
  const b = await carregarBase(res);
  const mesAtual = b.today.slice(0, 7);
  if (!MES_RE.test(mes) || mes > mesAtual) return fail(res, 400, "MES_INVALIDO", "Mês inválido (use AAAA-MM, até o mês atual).");
  res.json(await buildBoletim(b, mes));
}));

/** Recorte do boletim: o mês (até hoje, no mês corrente) contra os mesmos dias do mês anterior. */
export function boletimRange(mes: string, today: string): PeriodRange {
  const mesAtual = today.slice(0, 7);
  const de = `${mes}-01`;
  const fimMes = lastDayOfMonth(mes);
  const ate = fimMes < today ? fimMes : today;
  const pm = prevMonth(mes);
  const nDias = Number(ate.slice(8, 10));
  const pmFim = lastDayOfMonth(pm);
  const prevAte = mes === mesAtual ? `${pm}-${String(Math.min(nDias, Number(pmFim.slice(8, 10)))).padStart(2, "0")}` : pmFim;
  return {
    key: mes === mesAtual ? "este_mes" : "mes_passado",
    from: de,
    to: ate,
    days: diffDays(de, ate) + 1,
    prev: { from: `${pm}-01`, to: prevAte },
    label: rangeLabel(de, ate),
    prevLabel: rangeLabel(`${pm}-01`, prevAte),
  };
}

/** KPIs da conta num intervalo [from, to] sem comparação (base do comparativo do relatório mensal). */
export async function kpisDoIntervalo(b: Base, from: string, to: string): Promise<OrganicKpisDTO> {
  const range: PeriodRange = { key: "mes_passado", from, to, days: diffDays(from, to) + 1, prev: null, label: rangeLabel(from, to), prevLabel: null };
  return kpisDe(await carregarRange(b, range));
}

/** Boletim mensal (mes AAAA-MM já validado, até o mês atual). Mesma resposta da rota GET /boletim/:mes. */
export async function buildBoletim(b: Base, mes: string): Promise<BoletimResponse> {
  const range = boletimRange(mes, b.today);
  const de = range.from;
  const ate = range.to;
  const fimMes = lastDayOfMonth(mes);
  const p = await carregarRange(b, range);

  const top3 = p.postsPeriodo
    .filter((x) => elegivel(x, p.prefs.alcanceMinimoRanking))
    .sort((a, c) => (c.intencaoPorMil ?? 0) - (a.intencaoPorMil ?? 0))
    .slice(0, 3);
  const campeao = temaCampeao(p.postsPeriodo);

  // Semanas ISO (seg–dom) inteiramente dentro do mês
  const metas = metasDTO(p.prefs);
  const st = await storiesParaSemanas(p, de);
  const semanasMes = [];
  for (let ini = inicioSemana(de) < de ? addDays(inicioSemana(de), 7) : de; addDays(ini, 6) <= fimMes; ini = addDays(ini, 7)) {
    if (ini > p.today) break;
    semanasMes.push(avaliarSemana(ini, p.today, p.posts, st.stories, st.desde, metas, ""));
  }

  const [y, m] = mes.split("-").map(Number);
  const rotuloMes = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, 15)));

  const stMes = st.stories.filter((s) => brtDate(s.postedAt) >= de && brtDate(s.postedAt) <= ate);
  const { posts: p90, janela: j90 } = posts90(p);
  const mh = melhorHorario(p90, "TODOS", j90);
  const kp = kpisDe(p);
  const avisos: string[] = [];
  if (kp.alcance.metodo === "soma_diaria" && range.days > 30) {
    avisos.push(
      `Mês de ${range.days} dias: a Meta só calcula alcance único em janelas de até 30 dias. O alcance mostrado é a soma dos alcances diários (a mesma pessoa conta mais de uma vez) e não é comparado com o mês anterior. Para o resultado do mês, use as visualizações.`
    );
  }
  if (kp.pago) avisos.push("Alcance e visualizações da conta incluem anúncios; veja a divisão entre orgânico e pago nos indicadores.");
  const extras: BoletimExtras = {
    topAlcance: p.postsPeriodo
      .filter((x) => x.reach != null && x.reach > 0)
      .sort((a, c) => (c.reach ?? 0) - (a.reach ?? 0))
      .slice(0, 3),
    reels: resumoReels(p.postsPeriodo),
    stories: resumoStories(stMes),
    melhorHorario: mh.melhor ? { descricao: descreverMelhor(mh.melhor), n: mh.melhor.n } : null,
    avisos,
  };

  const body: BoletimResponse = {
    mes,
    rotuloMes,
    perfil: p.data?.username || p.ctx.igUsername,
    periodo: p.periodo,
    kpis: kp,
    top3,
    temaCampeao: campeao,
    motivoSemTema: campeao
      ? null
      : p.prefs.temas.length === 0
        ? "Nenhum tema configurado para este perfil."
        : "Nenhum tema teve 3 ou mais posts no mês.",
    semanas: resumoSemanas(semanasMes),
    extras,
    emitidoEm: new Date().toISOString(),
  };
  return body;
}

// ==========================================
// 9. Diagnóstico, token e sincronização
// ==========================================
router.get(`${BASE}/diagnostico`, asyncHandler(async (_req, res) => {
  const ctx = ctxOf(res);
  const [st, token] = await Promise.all([getSyncStatus(ctx.clientId, ctx.igUserId), tokenDTO(ctx)]);
  const etapas = (st.checks ?? []).map((c) => ({ nome: c.nome, status: c.status, detalhes: c.detalhes }));
  const nunca = !st.lastSyncedAt && etapas.length === 0;
  const body: DiagnosticoResponse = {
    status: nunca
      ? "NUNCA_SINCRONIZADO"
      : etapas.some((e) => e.status === "ERRO")
        ? "COM_ERROS"
        : etapas.some((e) => e.status === "PARCIAL")
          ? "PARCIAL"
          : "OK",
    versaoApi: GRAPH_API_VERSION,
    ultimaSincronizacao: iso(st.lastSyncedAt),
    ultimaSincronizacaoStories: iso(st.lastStoriesSyncAt),
    etapas,
    token,
  };
  res.json(body);
}));

router.get(`${BASE}/token-status`, asyncHandler(async (_req, res) => {
  res.json(await tokenDTO(ctxOf(res)));
}));

const SYNC_COOLDOWN_MS = 5 * 60_000;

function proximaSyncEm(st: { startedAt: Date | null; lastSyncedAt: Date | null }, now: number): number | null {
  const marcas = [st.startedAt, st.lastSyncedAt].filter((d): d is Date => !!d).map((d) => new Date(d).getTime());
  if (!marcas.length) return null;
  const libera = Math.max(...marcas) + SYNC_COOLDOWN_MS;
  return libera > now ? libera : null;
}

router.get(`${BASE}/sync-status`, asyncHandler(async (_req, res) => {
  const ctx = ctxOf(res);
  const st = await getSyncStatus(ctx.clientId, ctx.igUserId);
  const prox = proximaSyncEm(st, Date.now());
  const body: SyncStatusResponse = {
    status: st.status,
    stage: st.stage,
    progress: st.progress,
    total: st.total,
    startedAt: iso(st.startedAt),
    lastSyncedAt: iso(st.lastSyncedAt),
    lastStoriesSyncAt: iso(st.lastStoriesSyncAt),
    lastError: st.lastError,
    checks: (st.checks ?? []).map((c) => ({ nome: c.nome, status: c.status, detalhes: c.detalhes })),
    proximaSyncPermitidaEm: prox != null ? new Date(prox).toISOString() : null,
  };
  res.json(body);
}));

const naoAtendente: RequestHandler = (req, res, next) => {
  if (req.user?.growthRole === "CLIENT_ATTENDANT") return fail(res, 403, "ACESSO_NEGADO", "Seu perfil não pode executar esta ação.");
  next();
};

const syncLimiter = rateLimit({
  windowMs: 10 * 60_000,
  max: 3,
  key: (req) => `organic-sync:${String(req.params.clientId ?? "")}|${String(req.query.ig ?? "")}`,
});

router.post(`${BASE}/sync`, naoAtendente, asyncHandler(async (req, res) => {
  const ctx = ctxOf(res);
  const st = await getSyncStatus(ctx.clientId, ctx.igUserId);
  if (isSyncRunning(ctx.clientId, ctx.igUserId) || st.status === "RUNNING") {
    return fail(res, 409, "SYNC_EM_ANDAMENTO", "Já existe uma sincronização em andamento.");
  }
  const now = Date.now();
  const prox = proximaSyncEm(st, now);
  if (prox != null) {
    const retryAfterS = Math.max(1, Math.ceil((prox - now) / 1000));
    res.setHeader("Retry-After", String(retryAfterS));
    return fail(res, 429, "SYNC_COOLDOWN", "Aguarde alguns minutos antes de sincronizar de novo.", { retryAfterS });
  }
  // Rate limit só consome cota de pedidos que de fato iniciariam um sync (depois de 409/cooldown)
  let liberado = false;
  syncLimiter(req, res, () => {
    liberado = true;
  });
  if (!liberado) return;
  syncInstagramAccount(ctx.clientId, ctx.igUserId, { trigger: "manual" }).catch((e) => {
    logger.error({ err: e instanceof Error ? e.message : e }, "[organic] sync manual falhou");
  });
  const body: SyncStartResponse = { started: true };
  res.status(202).json(body);
}));

// ==========================================
// 10. Melhor horário, formatos, curva de seguidores
// ==========================================
const FORMATOS_HORARIO: FormatoHorario[] = ["TODOS", "REELS", "CAROUSEL", "IMAGE"];

router.get(`${BASE}/melhor-horario`, asyncHandler(async (req, res) => {
  const raw = req.query.formato;
  const formato = (raw == null || raw === "" ? "TODOS" : String(raw)) as FormatoHorario;
  if (!FORMATOS_HORARIO.includes(formato)) return fail(res, 400, "PARAMETRO_INVALIDO", "Formato inválido.", { aceitos: FORMATOS_HORARIO });
  const b = await carregarBase(res);
  const { posts, janela } = posts90(b);
  const body: MelhorHorarioResponse = melhorHorario(posts, formato, janela);
  res.json(body);
}));

router.get(`${BASE}/formatos`, asyncHandler(async (req, res) => {
  const key = periodoKey(req, res);
  if (!key) return;
  const jr = req.query.janela;
  const origem = jr == null || jr === "" || jr === "90d" ? "90d" : jr === "periodo" ? "periodo" : null;
  if (!origem) return fail(res, 400, "PARAMETRO_INVALIDO", "Janela inválida.", { aceitos: ["90d", "periodo"] });
  let posts: PostDTO[];
  let janela: { de: string; ate: string };
  if (origem === "90d") {
    const b = await carregarBase(res);
    ({ posts, janela } = posts90(b));
  } else {
    const p = await carregarPeriodo(res, key);
    posts = p.postsPeriodo;
    janela = { de: p.range.from, ate: p.range.to };
  }
  const body: FormatosResponse = { janela, origem, formatos: compararFormatos(posts) };
  res.json(body);
}));

router.get(`${BASE}/seguidores-curva`, asyncHandler(async (req, res) => {
  const key = periodoKey(req, res);
  if (!key) return;
  const p = await carregarPeriodo(res, key);
  const ate = p.range.to;
  const posteriores = ate < p.today ? await listDailyMetrics(p.ctx.clientId, p.ctx.igUserId, addDays(ate, 1), p.today) : [];
  const c = curvaSeguidores([...p.rows, ...posteriores], p.range.from, ate, p.today, p.data?.followersCount ?? null);
  const body: CurvaSeguidoresResponse = {
    periodo: p.periodo,
    pontos: c.pontos,
    atual: { total: p.data?.followersCount ?? null, em: p.data?.perfilColetadoEm ?? null },
    variacao: c.variacao,
    aviso: c.aviso,
    divergencia: c.divergencia,
  };
  res.json(body);
}));

// ==========================================
// 11. Preferências: temas
// ==========================================
router.get(`${BASE}/preferencias/temas`, asyncHandler(async (_req, res) => {
  const b = await carregarBase(res);
  const body: PreferenciasTemasResponse = { temas: b.prefs.temas.map((t) => ({ nome: t.nome, palavras: [...t.palavras] })) };
  res.json(body);
}));

function validarTemas(raw: unknown): TemaConfigDTO[] | string {
  if (!Array.isArray(raw)) return "Envie a lista de temas.";
  if (raw.length > 20) return "No máximo 20 temas.";
  const out: TemaConfigDTO[] = [];
  const nomes = new Set<string>();
  for (const t of raw) {
    if (!t || typeof t !== "object") return "Tema inválido.";
    const nome = typeof t.nome === "string" ? t.nome.trim() : "";
    if (nome.length < 1 || nome.length > 40) return "O nome do tema deve ter de 1 a 40 caracteres.";
    if (nomes.has(nome.toLowerCase())) return `Tema repetido: ${nome}.`;
    nomes.add(nome.toLowerCase());
    if (!Array.isArray(t.palavras) || t.palavras.length < 1 || t.palavras.length > 30) return `O tema "${nome}" deve ter de 1 a 30 palavras.`;
    const palavras: string[] = [];
    for (const pw of t.palavras) {
      const s = typeof pw === "string" ? pw.trim() : "";
      if (s.length < 2 || s.length > 30) return `Palavras do tema "${nome}" devem ter de 2 a 30 caracteres.`;
      if (!palavras.includes(s)) palavras.push(s);
    }
    out.push({ nome, palavras });
  }
  return out;
}

router.put(`${BASE}/preferencias/temas`, naoAtendente, asyncHandler(async (req, res) => {
  const temas = validarTemas(req.body?.temas);
  if (typeof temas === "string") return fail(res, 400, "PARAMETRO_INVALIDO", temas);
  const ctx = ctxOf(res);
  const data = await readOrganicData(ctx.clientId, ctx.igUserId);
  if (!data) return fail(res, 404, "NAO_ENCONTRADO", "Sincronize a conta antes de configurar temas.");
  const preferencias = { ...(data.preferencias ?? {}), temas, [TEMAS_SALVOS_EM]: new Date().toISOString() };
  await patchOrganicData(ctx.clientId, ctx.igUserId, { preferencias: preferencias as OrganicPreferences });
  const body: PreferenciasTemasResponse = { temas };
  res.json(body);
}));

export const organicRoutes = router;
