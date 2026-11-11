/**
 * Sincronização real com a API do Instagram (Graph API da Meta).
 *
 * Baixa, para cada conta do Instagram vinculada a um cliente:
 *  - perfil (seguidores, seguindo, nº de publicações)
 *  - publicações/Reels/carrosséis + métricas por publicação
 *  - stories ativos (últimas 24h) + métricas
 *  - comentários das publicações recentes (e se o perfil já respondeu)
 *  - métricas diárias da conta (alcance, views, interações, contas engajadas,
 *    cliques no link, alcance de não seguidores, seguidores ganhos/perdidos)
 *  - público (idade, gênero, cidade, país) e horários online
 *  - marcações (posts de terceiros que marcam o perfil)
 *
 * O progresso fica nas colunas sync* de OrganicStore para a tela mostrar
 * "Sincronizando…". Cada etapa é independente: se a Meta recusar uma
 * (permissão faltando, métrica indisponível), as outras seguem e o motivo
 * fica registrado em syncChecks (tela Diagnóstico).
 */
import { Prisma } from "@prisma/client";
import { prisma } from "../../services/prisma.js";
import { env } from "../../config/env.js";
import { logger } from "../../utils/logger.js";
import { toJson } from "../../services/db.js";
import { getOrganicData, saveOrganicData, OrganicStoreData } from "./organic.store.js";
import { classificarComentario } from "./organic.service.js";
import type { IgMidia, IgStory, IgComentario, IgDemografiaItem, MediaProductType, MediaType } from "./organic.types.js";

const GRAPH = `https://graph.facebook.com/${env.META_GRAPH_API_VERSION || "v20.0"}`;
const TZ_OFFSET_H = -3; // America/Sao_Paulo (sem horário de verão desde 2019)
const FIRST_SYNC_DAYS = 30;
const REFRESH_DAYS = 3; // dias recentes que a Meta ainda pode corrigir
const MAX_MEDIA = 150;
const COMMENTS_MEDIA = 25;

export interface SyncCheck {
  nome: string;
  status: "OK" | "PARCIAL" | "ERRO";
  detalhes: string;
}

class GraphError extends Error {
  constructor(message: string, public code?: number, public subcode?: number) {
    super(message);
  }
}

async function graph<T = any>(path: string, token: string, params: Record<string, string | number> = {}): Promise<T> {
  const url = new URL(path.startsWith("http") ? path : `${GRAPH}/${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  if (!url.searchParams.has("access_token")) url.searchParams.set("access_token", token);
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok || body.error) {
    const e = body.error || {};
    throw new GraphError(e.error_user_msg || e.message || `HTTP ${res.status}`, e.code, e.error_subcode);
  }
  return body as T;
}

/** Percorre a paginação (paging.next) até `limit` itens. */
async function graphAll<T = any>(path: string, token: string, params: Record<string, string | number>, limit: number): Promise<T[]> {
  const out: T[] = [];
  let page: any = await graph(path, token, params);
  while (page) {
    out.push(...(page.data || []));
    if (out.length >= limit || !page.paging?.next) break;
    page = await graph(page.paging.next, token);
  }
  return out.slice(0, limit);
}

/**
 * Busca insights tentando primeiro a lista completa de métricas; se a Meta
 * recusar alguma (varia por tipo de mídia/versão), tenta conjuntos menores.
 */
async function insightsWithFallback(id: string, token: string, metricSets: string[][], extra: Record<string, string> = {}) {
  let lastErr: unknown;
  for (const metrics of metricSets) {
    try {
      const r = await graph(`${id}/insights`, token, { metric: metrics.join(","), ...extra });
      const out: Record<string, number> = {};
      for (const m of r.data || []) {
        const v = m.total_value?.value ?? m.values?.[0]?.value;
        if (typeof v === "number") out[m.name] = v;
      }
      return out;
    } catch (err) {
      lastErr = err;
      // Mídia sem insights (ex: publicada antes de virar conta profissional): não insiste
      if (err instanceof GraphError && /not available|before the business|does not support/i.test(err.message)) break;
    }
  }
  throw lastErr;
}

// ---------------------------------------------------------------------------
// Datas no fuso de Brasília
// ---------------------------------------------------------------------------
function brtDateStr(d: Date): string {
  return new Date(d.getTime() + TZ_OFFSET_H * 3600_000).toISOString().slice(0, 10);
}
/** Início do dia (00:00 BRT) em segundos Unix. */
function brtDayStartUnix(dateStr: string): number {
  return Math.floor(new Date(`${dateStr}T00:00:00.000Z`).getTime() / 1000) - TZ_OFFSET_H * 3600;
}
function addDays(dateStr: string, n: number): string {
  const d = new Date(`${dateStr}T12:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Progresso
// ---------------------------------------------------------------------------
type Key = { clientId: string; igUserId: string };

async function setProgress(key: Key, stage: string, progress: number, total: number) {
  await prisma.organicStore.update({
    where: { clientId_igUserId: key },
    data: { syncStage: stage, syncProgress: progress, syncTotal: total },
  });
}

const running = new Set<string>();

export function isSyncRunning(clientId: string, igUserId: string) {
  return running.has(`${clientId}|${igUserId}`);
}

// ---------------------------------------------------------------------------
// Sincronização de uma conta
// ---------------------------------------------------------------------------
export async function syncInstagramAccount(clientId: string, igUserId: string): Promise<void> {
  const lockKey = `${clientId}|${igUserId}`;
  if (running.has(lockKey)) return;
  running.add(lockKey);
  const key: Key = { clientId, igUserId };
  const checks: SyncCheck[] = [];
  const ok = (nome: string, detalhes: string) => checks.push({ nome, status: "OK", detalhes });
  const fail = (nome: string, err: unknown) =>
    checks.push({ nome, status: "ERRO", detalhes: err instanceof Error ? err.message : String(err) });

  try {
    const client = await prisma.client.findUnique({ where: { id: clientId } });
    const token = client?.metaToken?.trim();
    const acc = ((client?.selectedInstagramAccounts as any[]) || []).find((a) => a.id === igUserId);

    // Garante a linha (e o documento) antes de marcar o progresso
    const data: OrganicStoreData = await getOrganicData(clientId, igUserId, acc?.username || "");
    await prisma.organicStore.update({
      where: { clientId_igUserId: key },
      data: { syncStatus: "RUNNING", syncStage: "Conectando à Meta", syncProgress: 0, syncTotal: 0, syncStartedAt: new Date(), lastError: null },
    });

    if (!client || !token) throw new Error("Cliente sem token da Meta. Cadastre o token no cadastro do cliente.");
    if (!acc) throw new Error("Esta conta do Instagram não está mais vinculada ao cliente.");

    // 1. Perfil -------------------------------------------------------------
    const perfil = await graph(igUserId, token, {
      fields: "id,username,name,followers_count,follows_count,media_count,profile_picture_url",
    }).catch((err) => {
      throw new Error(`A Meta recusou o acesso ao perfil: ${err.message}`);
    });
    data.username = perfil.username || data.username;
    data.followersCount = perfil.followers_count ?? 0;
    data.followsCount = perfil.follows_count ?? 0;
    data.mediaCount = perfil.media_count ?? 0;
    ok("Perfil Básico", `@${perfil.username} · ${data.followersCount} seguidores`);

    // 2. Publicações + métricas -------------------------------------------
    await setProgress(key, "Lendo publicações", 0, 0);
    try {
      const raw = await graphAll(
        `${igUserId}/media`,
        token,
        {
          fields:
            "id,caption,media_type,media_product_type,permalink,media_url,thumbnail_url,timestamp,like_count,comments_count",
          limit: 50,
        },
        MAX_MEDIA
      );
      const anteriores = new Map(data.midias.map((m) => [m.id, m]));
      const midias: IgMidia[] = [];
      let semInsights = 0;
      for (let i = 0; i < raw.length; i++) {
        const m = raw[i];
        if (i % 5 === 0) await setProgress(key, `Publicações ${i}/${raw.length}`, i, raw.length);
        const mediaType = m.media_type as MediaType;
        const productType: MediaProductType = mediaType === "CAROUSEL_ALBUM" ? "CAROUSEL" : (m.media_product_type as MediaProductType) || "FEED";
        const prev = anteriores.get(m.id);
        const item: IgMidia = {
          ...(prev || {}),
          id: m.id,
          mediaType,
          mediaProductType: productType,
          legenda: m.caption || "",
          permalink: m.permalink,
          timestamp: m.timestamp,
          likeCount: m.like_count ?? 0,
          commentsCount: m.comments_count ?? 0,
          mediaUrl: m.media_url || m.thumbnail_url || "",
          thumbnailUrl: m.thumbnail_url || m.media_url || undefined,
        };
        try {
          const sets =
            productType === "REELS"
              ? [
                  ["reach", "views", "saved", "shares", "total_interactions", "likes", "comments", "ig_reels_avg_watch_time", "ig_reels_video_view_total_time"],
                  ["reach", "views", "saved", "shares", "total_interactions"],
                  ["reach", "saved", "total_interactions"],
                ]
              : [
                  ["reach", "views", "saved", "shares", "total_interactions", "profile_visits", "follows"],
                  ["reach", "views", "saved", "shares", "total_interactions"],
                  ["reach", "saved", "total_interactions"],
                ];
          const ins = await insightsWithFallback(m.id, token, sets);
          item.reach = ins.reach ?? null;
          item.views = ins.views ?? null;
          item.saved = ins.saved ?? null;
          item.shares = ins.shares ?? null;
          item.totalInteractions = ins.total_interactions ?? (item.likeCount + item.commentsCount);
          item.profileVisits = ins.profile_visits ?? null;
          item.follows = ins.follows ?? null;
          item.avgWatchTimeMs = ins.ig_reels_avg_watch_time ?? null;
          item.totalWatchTimeMs = ins.ig_reels_video_view_total_time ?? null;
        } catch {
          semInsights++;
          item.totalInteractions = item.likeCount + item.commentsCount;
        }
        midias.push(item);
      }
      data.midias = midias;
      checks.push({
        nome: "Publicações & Métricas",
        status: semInsights === 0 ? "OK" : semInsights < raw.length ? "PARCIAL" : "ERRO",
        detalhes:
          `${raw.length} publicações baixadas` +
          (semInsights ? ` · ${semInsights} sem métricas (a Meta não fornece para posts antigos ou sem permissão instagram_manage_insights)` : " com métricas"),
      });
    } catch (err) {
      fail("Publicações & Métricas", err);
    }

    // 3. Stories ativos ---------------------------------------------------
    await setProgress(key, "Lendo stories", 0, 0);
    try {
      const raw = await graphAll(`${igUserId}/stories`, token, { fields: "id,media_type,permalink,media_url,thumbnail_url,timestamp" }, 100);
      const anteriores = new Map(data.stories.map((s) => [s.id, s]));
      const novos: IgStory[] = [];
      for (const s of raw) {
        const item: IgStory = {
          ...(anteriores.get(s.id) || {}),
          id: s.id,
          mediaType: s.media_type,
          timestamp: s.timestamp,
          permalink: s.permalink,
          mediaUrl: s.media_url || s.thumbnail_url || "",
          thumbnailUrl: s.thumbnail_url || undefined,
        };
        try {
          const ins = await insightsWithFallback(s.id, token, [["reach", "views", "replies", "shares"], ["reach", "replies"]]);
          item.reach = ins.reach ?? null;
          item.views = ins.views ?? null;
          item.replies = ins.replies ?? null;
          item.shares = ins.shares ?? null;
          item.menosDe5 = false;
        } catch {
          // A Meta não devolve métricas de story com menos de 5 visualizações
          item.menosDe5 = true;
        }
        novos.push(item);
      }
      // Stories somem da API após 24h: mantém o histórico dos que já foram baixados
      const ids = new Set(novos.map((s) => s.id));
      data.stories = [...novos, ...data.stories.filter((s) => !ids.has(s.id))]
        .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
        .slice(0, 500);
      ok("Stories", `${raw.length} stories ativos agora · ${data.stories.length} no histórico`);
    } catch (err) {
      fail("Stories", err);
    }

    // 4. Comentários das publicações recentes ----------------------------
    try {
      const recentes = data.midias.filter((m) => m.commentsCount > 0).slice(0, COMMENTS_MEDIA);
      const anteriores = new Map(data.comentarios.map((c) => [c.id, c]));
      const coletados: IgComentario[] = [];
      for (let i = 0; i < recentes.length; i++) {
        const m = recentes[i];
        await setProgress(key, `Comentários ${i + 1}/${recentes.length}`, i, recentes.length);
        const lista = await graphAll(
          `${m.id}/comments`,
          token,
          { fields: "id,text,username,timestamp,like_count,from{id,username},replies{id,username,timestamp}", limit: 50 },
          200
        );
        for (const c of lista) {
          const prev = anteriores.get(c.id);
          const respostaDoPerfil = (c.replies?.data || []).find((r: any) => r.username === data.username);
          const doPerfil = c.username === data.username;
          coletados.push({
            id: c.id,
            midiaId: m.id,
            midiaTitulo: (m.legenda || "").slice(0, 80),
            midiaThumbnail: m.thumbnailUrl || m.mediaUrl,
            origem: "organico",
            paiId: null,
            texto: c.text || "",
            usuario: c.username || c.from?.username || "",
            usuarioId: c.from?.id,
            timestamp: c.timestamp,
            likeCount: c.like_count ?? 0,
            doPerfil,
            respondidoEm: respostaDoPerfil?.timestamp || prev?.respondidoEm || null,
            categoria: prev?.categoria || classificarComentario(c.text || "", data.preferencias),
          });
        }
      }
      data.comentarios = coletados.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
      ok("Comentários", `${coletados.length} comentários de ${recentes.length} publicações`);
    } catch (err) {
      fail("Comentários", err);
    }

    // 5. Métricas diárias da conta ---------------------------------------
    try {
      const hoje = brtDateStr(new Date());
      const porData = new Map(data.historicoDiario.map((d) => [d.data, d]));
      const dias: string[] = [];
      for (let i = FIRST_SYNC_DAYS; i >= 0; i--) {
        const dia = addDays(hoje, -i);
        // Primeira vez: 30 dias. Depois: só o que falta + os últimos dias (a Meta ainda ajusta)
        if (!porData.has(dia) || i <= REFRESH_DAYS) dias.push(dia);
      }

      // Seguidores ganhos por dia (série dos últimos 30 dias, sem o dia de hoje)
      const ganhosPorDia = new Map<string, number>();
      try {
        const fc = await graph(`${igUserId}/insights`, token, {
          metric: "follower_count",
          period: "day",
          since: brtDayStartUnix(addDays(hoje, -29)),
          until: brtDayStartUnix(hoje),
        });
        for (const v of fc.data?.[0]?.values || []) ganhosPorDia.set(brtDateStr(new Date(new Date(v.end_time).getTime() - 3600_000)), v.value);
      } catch {
        /* contas com menos de 100 seguidores não têm esta métrica */
      }

      let falhasDia = 0;
      let metricasConta = ["views", "total_interactions", "accounts_engaged", "profile_links_taps"];
      for (let i = 0; i < dias.length; i++) {
        const dia = dias[i];
        await setProgress(key, `Métricas diárias ${i + 1}/${dias.length}`, i, dias.length);
        const janela = { since: brtDayStartUnix(dia), until: brtDayStartUnix(addDays(dia, 1)) };
        const registro: any = { ...(porData.get(dia) || { data: dia, alcance: 0, interacoes: 0, views: 0, novosSeguidores: 0, foraDaBolhaPct: 0 }) };
        try {
          // Total do dia (views, interações, contas engajadas, cliques no link)
          let tot: Record<string, number> = {};
          try {
            tot = await insightsWithFallback(igUserId, token, [metricasConta, ["views", "total_interactions", "accounts_engaged"], ["total_interactions"]], {
              period: "day",
              metric_type: "total_value",
              ...janela,
            } as any);
            metricasConta = Object.keys(tot).length ? metricasConta.filter((m) => m in tot) : metricasConta;
          } catch {
            /* segue com o alcance */
          }
          // Alcance do dia separado entre seguidores e não seguidores
          const reach = await graph(`${igUserId}/insights`, token, {
            metric: "reach",
            period: "day",
            metric_type: "total_value",
            breakdown: "follow_type",
            ...janela,
          });
          const tv = reach.data?.[0]?.total_value;
          const resultados: any[] = tv?.breakdowns?.[0]?.results || [];
          const naoSeg = resultados.find((r) => r.dimension_values?.[0] === "NON_FOLLOWER")?.value ?? 0;
          const alcance = tv?.value ?? resultados.reduce((a, r) => a + (r.value || 0), 0);

          registro.alcance = alcance;
          registro.views = tot.views ?? registro.views ?? 0;
          registro.interacoes = tot.total_interactions ?? registro.interacoes ?? 0;
          registro.contasEngajadas = tot.accounts_engaged ?? registro.contasEngajadas ?? 0;
          registro.cliquesBio = tot.profile_links_taps ?? registro.cliquesBio ?? 0;
          registro.foraDaBolhaPct = alcance > 0 ? Number(((naoSeg / alcance) * 100).toFixed(1)) : 0;

          // Seguidores ganhos e perdidos no dia
          try {
            const fu = await graph(`${igUserId}/insights`, token, {
              metric: "follows_and_unfollows",
              period: "day",
              metric_type: "total_value",
              breakdown: "follow_type",
              ...janela,
            });
            const res: any[] = fu.data?.[0]?.total_value?.breakdowns?.[0]?.results || [];
            registro.novosSeguidores = res.find((r) => r.dimension_values?.[0] === "FOLLOWER")?.value ?? ganhosPorDia.get(dia) ?? 0;
            registro.perdidos = res.find((r) => r.dimension_values?.[0] === "NON_FOLLOWER")?.value ?? 0;
          } catch {
            registro.novosSeguidores = ganhosPorDia.get(dia) ?? registro.novosSeguidores ?? 0;
          }
          registro.podeMudar = dia >= addDays(hoje, -2);
          porData.set(dia, registro);
        } catch (err) {
          falhasDia++;
          if (falhasDia === 1) logger.warn({ clientId, igUserId, err: (err as Error).message }, "Falha nas métricas diárias");
        }
      }
      data.historicoDiario = [...porData.values()].sort((a, b) => a.data.localeCompare(b.data)).slice(-400);
      checks.push({
        nome: "Insights da Conta (diário)",
        status: falhasDia === 0 ? "OK" : falhasDia < dias.length ? "PARCIAL" : "ERRO",
        detalhes:
          falhasDia === 0
            ? `${dias.length} dias atualizados · ${data.historicoDiario.length} dias no histórico`
            : `${dias.length - falhasDia} de ${dias.length} dias atualizados (verifique a permissão instagram_manage_insights)`,
      });
    } catch (err) {
      fail("Insights da Conta (diário)", err);
    }

    // 6. Público e horários online ---------------------------------------
    await setProgress(key, "Lendo público", 0, 0);
    try {
      const demografia: IgDemografiaItem[] = [];
      for (const breakdown of ["age", "gender", "city", "country"] as const) {
        const r = await graph(`${igUserId}/insights`, token, {
          metric: "follower_demographics",
          period: "lifetime",
          metric_type: "total_value",
          breakdown,
        });
        for (const it of r.data?.[0]?.total_value?.breakdowns?.[0]?.results || []) {
          demografia.push({ metrica: "follower_demographics", breakdown, chave: it.dimension_values?.[0], valor: it.value });
        }
      }
      data.demografia = demografia;
      ok("Demografia do Público", `${demografia.length} faixas (idade, gênero, cidade, país)`);
    } catch (err) {
      fail("Demografia do Público", err);
    }
    try {
      const r = await graph(`${igUserId}/insights`, token, { metric: "online_followers", period: "lifetime" });
      // A Meta devolve alguns dias; os mais recentes podem vir vazios — usa o mais completo
      const dias: any[] = r.data?.[0]?.values || [];
      const valores: Record<string, number> =
        dias.map((d) => d.value || {}).sort((a, b) => Object.keys(b).length - Object.keys(a).length)[0] || {};
      // A Meta devolve as horas no fuso do Pacífico; converte para Brasília
      const agora = new Date();
      const pacificoH = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", hourCycle: "h23" }).format(agora));
      const brtH = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", hour: "numeric", hourCycle: "h23" }).format(agora));
      const diff = (brtH - pacificoH + 24) % 24;
      data.onlineFollowers = Object.entries(valores)
        .map(([h, v]) => ({ hora: (Number(h) + diff) % 24, valor: v }))
        .sort((a, b) => a.hora - b.hora);
      ok("Horários Online", data.onlineFollowers.length ? "Horários de pico atualizados" : "A Meta ainda não tem dados de horário");
    } catch (err) {
      fail("Horários Online", err);
    }

    // 7. Marcações ---------------------------------------------------------
    try {
      const tags = await graphAll(
        `${igUserId}/tags`,
        token,
        { fields: "id,username,caption,media_type,permalink,timestamp,like_count,comments_count", limit: 50 },
        100
      );
      data.marcacoes = tags.map((t: any) => ({
        id: t.id,
        username: t.username || "",
        caption: t.caption || "",
        mediaType: t.media_type,
        permalink: t.permalink,
        timestamp: t.timestamp,
        likeCount: t.like_count ?? 0,
        commentsCount: t.comments_count ?? 0,
      }));
      ok("Marcações", `${data.marcacoes.length} publicações que marcam o perfil`);
    } catch (err) {
      fail("Marcações", err);
    }

    await saveOrganicData(clientId, igUserId, data);
    const erros = checks.filter((c) => c.status === "ERRO").length;
    await prisma.organicStore.update({
      where: { clientId_igUserId: key },
      data: {
        syncStatus: "DONE",
        syncStage: null,
        syncProgress: 0,
        syncTotal: 0,
        lastSyncedAt: new Date(),
        lastError: erros ? `${erros} etapa(s) com erro — veja Diagnóstico API` : null,
        syncChecks: toJson(checks),
      },
    });
    logger.info({ clientId, igUserId, midias: data.midias.length, erros }, "Instagram sincronizado");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn({ clientId, igUserId, err: message }, "Falha na sincronização do Instagram");
    checks.push({ nome: "Sincronização", status: "ERRO", detalhes: message });
    await prisma.organicStore
      .update({
        where: { clientId_igUserId: key },
        data: { syncStatus: "ERROR", syncStage: null, lastError: message, syncChecks: toJson(checks) },
      })
      .catch(() => {});
  } finally {
    running.delete(lockKey);
  }
}

/** Sincroniza todas as contas do Instagram de um cliente (em sequência). */
export async function syncClientInstagram(clientId: string): Promise<void> {
  const client = await prisma.client.findUnique({ where: { id: clientId } });
  const contas = ((client?.selectedInstagramAccounts as any[]) || []).filter((a) => a?.id);
  for (const conta of contas) await syncInstagramAccount(clientId, conta.id);
}

/** Dispara a sincronização sem esperar (para usar em rotas HTTP). */
export function triggerClientSync(clientId: string): void {
  syncClientInstagram(clientId).catch((err) => logger.error({ clientId, err: err.message }, "Erro ao sincronizar cliente"));
}

// ---------------------------------------------------------------------------
// Agendador: a cada 6h sincroniza todos os clientes com token e Instagram
// ---------------------------------------------------------------------------
const INTERVAL_MS = 6 * 60 * 60 * 1000;

async function syncAll() {
  const clientes = await prisma.client.findMany({
    where: { metaToken: { not: null }, isActive: true },
    select: { id: true, selectedInstagramAccounts: true },
  });
  for (const c of clientes) {
    if (Array.isArray(c.selectedInstagramAccounts) && c.selectedInstagramAccounts.length) {
      await syncClientInstagram(c.id).catch(() => {});
    }
  }
}

export function startOrganicSyncScheduler(): void {
  // Destrava sincronizações que ficaram "RUNNING" num restart do container
  prisma.organicStore
    .updateMany({ where: { syncStatus: "RUNNING" }, data: { syncStatus: "ERROR", syncStage: null, lastError: "Interrompida (servidor reiniciado)" } })
    .catch(() => {});
  // Primeira rodada 1 min após subir; depois a cada 6h
  setTimeout(() => {
    syncAll().catch((err) => logger.error({ err: err.message }, "Erro no agendador do Instagram"));
    setInterval(() => syncAll().catch((err) => logger.error({ err: err.message }, "Erro no agendador do Instagram")), INTERVAL_MS);
  }, 60_000);
}

export async function getSyncStatus(clientId: string, igUserId: string) {
  const row = await prisma.organicStore.findUnique({
    where: { clientId_igUserId: { clientId, igUserId } },
    select: {
      syncStatus: true,
      syncStage: true,
      syncProgress: true,
      syncTotal: true,
      syncStartedAt: true,
      lastSyncedAt: true,
      lastError: true,
      syncChecks: true,
    },
  });
  if (!row) {
    return { status: "IDLE", stage: null, progress: 0, total: 0, startedAt: null, lastSyncedAt: null, lastError: null, checks: [] };
  }
  return {
    status: isSyncRunning(clientId, igUserId) ? "RUNNING" : row.syncStatus,
    stage: row.syncStage,
    progress: row.syncProgress,
    total: row.syncTotal,
    startedAt: row.syncStartedAt,
    lastSyncedAt: row.lastSyncedAt,
    lastError: row.lastError,
    checks: (row.syncChecks as Prisma.JsonArray | null) ?? [],
  };
}
