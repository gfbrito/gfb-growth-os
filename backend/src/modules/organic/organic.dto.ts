/**
 * Mapeadores puros domínio → DTO da API do orgânico.
 */
import type {
  IgMidia,
  CommentRow,
  StoryRow,
  TokenStatusRow,
  OrganicPreferences,
  PostDTO,
  ReelDTO,
  FormatoKey,
  ComentarioDTO,
  ComentarioStatus,
  FonteResposta,
  StoryDTO,
  StorySequencia,
  TokenStatusDTO,
  TokenNivel,
  ReplyStatus,
} from "./organic.types.js";
import { brtDate, brtParts, round, fmtDate } from "./organic.metrics.js";
import { detectarSinais, temaAutomatico, verificarPtPt } from "./organic.service.js";

const HORA_MS = 3600_000;

export const ROTULO_FORMATO: Record<FormatoKey, string> = {
  REELS: "Reels",
  CAROUSEL: "Carrossel",
  IMAGE: "Foto",
  FEED_VIDEO: "Vídeo no feed",
  STORY: "Stories",
};

/** Publicações do feed (exclui stories e anúncios). */
export function ehPublicacao(m: IgMidia): boolean {
  return m.mediaProductType !== "STORY" && m.mediaProductType !== "AD";
}

export function formatoDe(m: Pick<IgMidia, "mediaProductType" | "mediaType">): FormatoKey {
  if (m.mediaProductType === "STORY") return "STORY";
  if (m.mediaProductType === "REELS") return "REELS";
  if (m.mediaProductType === "CAROUSEL" || m.mediaType === "CAROUSEL_ALBUM") return "CAROUSEL";
  return m.mediaType === "VIDEO" ? "FEED_VIDEO" : "IMAGE";
}

export function thumbSegura(m: Pick<IgMidia, "thumbnailUrl" | "mediaType" | "mediaUrl">): string | null {
  const u = m.thumbnailUrl ?? (m.mediaType !== "VIDEO" ? m.mediaUrl : null);
  return typeof u === "string" && u.startsWith("https://") ? u : null;
}

const nn = (v: number | null | undefined): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function porMil(num: number | null, reach: number | null): number | null {
  if (num == null || reach == null || !(reach > 0)) return null;
  return round((num / reach) * 1000, 1);
}

export function intencaoPorMil(saved: number | null | undefined, shares: number | null | undefined, reach: number | null | undefined): number | null {
  const s = nn(saved);
  const sh = nn(shares);
  const r = nn(reach);
  // Exige as DUAS métricas: com o conjunto reduzido da Meta (sem shares) a conta usaria só salvos e o post
  // ficaria artificialmente abaixo dos demais no ranking e nos candidatos a anúncio.
  if (s == null || sh == null || r == null || !(r > 0)) return null;
  return round(((s + sh) / r) * 1000, 1);
}

export function idadeHoras(iso: string, now: number = Date.now()): number {
  return Math.max(0, Math.floor((now - Date.parse(iso)) / HORA_MS));
}

export function toPostDTO(m: IgMidia, prefs: OrganicPreferences, now: number = Date.now()): PostDTO {
  const formato = formatoDe(m);
  const reach = nn(m.reach);
  const ti = nn(m.totalInteractions);
  const idade = idadeHoras(m.timestamp, now);
  return {
    id: m.id,
    formato,
    mediaType: m.mediaType,
    legenda: m.legenda ?? "",
    permalink: m.permalink || null,
    timestamp: m.timestamp,
    thumbnailUrl: thumbSegura(m),
    reach,
    views: nn(m.views),
    likes: nn(m.likeCount),
    comments: nn(m.commentsCount),
    saved: nn(m.saved),
    shares: nn(m.shares),
    totalInteractions: ti,
    profileVisits: nn(m.profileVisits),
    follows: nn(m.follows),
    avgWatchTimeS: formato === "REELS" && nn(m.avgWatchTimeMs) != null ? round(m.avgWatchTimeMs! / 1000, 1) : null,
    taxaEngajamento: ti != null && reach != null && reach > 0 ? round((ti / reach) * 100, 2) : null,
    intencaoPorMil: intencaoPorMil(m.saved, m.shares, reach),
    visitasPerfilPorMil: porMil(nn(m.profileVisits), reach),
    seguidoresPorMil: porMil(nn(m.follows), reach),
    tema: m.temaManual ? m.tema ?? null : temaAutomatico(m.legenda ?? "", prefs.temas),
    temaManual: !!m.temaManual,
    maturando: idade < (formato === "REELS" ? 168 : 72),
    idadeHoras: idade,
    impulsionado: m.adsConhecido ? (m.adsJson?.length ?? 0) > 0 : null,
    avisosPtPt: verificarPtPt(m.legenda ?? ""),
  };
}

export function toReelDTO(m: IgMidia, prefs: OrganicPreferences, now: number = Date.now()): ReelDTO {
  const t = nn(m.totalWatchTimeMs);
  return { ...toPostDTO(m, prefs, now), totalWatchTimeS: t != null ? round(t / 1000, 1) : null };
}

// ==== Comentários ====

function slaDe(horas: number): "ok" | "atencao" | "atrasado" {
  return horas < 2 ? "ok" : horas <= 24 ? "atencao" : "atrasado";
}

const STATUS_DTO: Record<ReplyStatus, ComentarioStatus> = { PENDING: "PENDENTE", ANSWERED: "RESPONDIDO", IGNORED: "IGNORADO" };
export const STATUS_DOMINIO: Record<ComentarioStatus, ReplyStatus> = { PENDENTE: "PENDING", RESPONDIDO: "ANSWERED", IGNORADO: "IGNORED" };

export function toComentarioDTO(
  c: CommentRow,
  midias: Map<string, IgMidia>,
  prefs: OrganicPreferences,
  now: number = Date.now(),
): ComentarioDTO {
  const m = midias.get(c.mediaId);
  const status = STATUS_DTO[c.replyStatus] ?? "PENDENTE";
  const idade = idadeHoras(c.postedAt, now);
  const legenda = (m?.legenda ?? "").replace(/\s+/g, " ").trim();
  const fonte: FonteResposta | null = c.answeredSource == null ? null : c.answeredSource === "legacy" ? "legado" : c.answeredSource;
  return {
    id: c.id,
    midiaId: c.mediaId,
    midiaPermalink: m?.permalink || null,
    midiaThumbnail: m ? thumbSegura(m) : null,
    midiaLegenda: legenda.length > 80 ? `${legenda.slice(0, 79)}…` : legenda,
    parentId: c.parentId,
    texto: c.text,
    usuario: c.username,
    timestamp: c.postedAt,
    likeCount: c.likeCount,
    doPerfil: c.fromProfile,
    categoria: c.category,
    sinais: detectarSinais(c.text, prefs),
    status,
    respondidoEm: c.answeredAt,
    fonteResposta: fonte,
    idadeHoras: idade,
    sla: status !== "PENDENTE" ? null : slaDe((now - Date.parse(c.postedAt)) / HORA_MS),
  };
}

// ==== Stories ====

function pct(a: number | null, b: number | null, casas = 1): number | null {
  if (a == null || b == null || !(a > 0) || !(b > 0)) return null;
  return round((a / b) * 100, casas);
}

export function toStorySequencias(stories: StoryRow[]): StorySequencia[] {
  const porDia = new Map<string, StoryRow[]>();
  for (const s of stories) {
    const d = brtDate(s.postedAt);
    const arr = porDia.get(d) ?? [];
    arr.push(s);
    porDia.set(d, arr);
  }
  const out: StorySequencia[] = [];
  for (const [data, lista] of porDia) {
    lista.sort((a, b) => Date.parse(a.postedAt) - Date.parse(b.postedAt));
    const primeiroReach = lista[0]?.reach ?? null;
    const dtos: StoryDTO[] = lista.map((s, i) => {
      const p = brtParts(s.postedAt);
      const anterior = i > 0 ? lista[i - 1].reach : null;
      return {
        id: s.id,
        ordem: i + 1,
        timestamp: s.postedAt,
        horaBRT: `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`,
        mediaType: s.mediaType,
        thumbnailUrl: thumbSegura({ thumbnailUrl: s.thumbnailUrl ?? undefined, mediaType: s.mediaType, mediaUrl: s.mediaUrl ?? "" }),
        permalink: s.permalink,
        views: s.views, reach: s.reach, replies: s.replies, shares: s.shares,
        follows: s.follows, profileVisits: s.profileVisits,
        navegacao: { tapForward: s.tapForward, tapBack: s.tapBack, swipeForward: s.swipeForward, tapExit: s.tapExit, total: s.navigationTotal },
        retencaoVsAnteriorPct: i > 0 ? pct(s.reach, anterior) : null,
        retencaoVsPrimeiroPct: i > 0 ? pct(s.reach, primeiroReach) : null,
        taxaSaidaPct: s.tapExit != null && s.reach != null && s.reach > 0 ? round((s.tapExit / s.reach) * 100, 1) : null,
        menosDe5: s.lessThan5,
        metricasFinais: s.metricsFinal,
        coletadoEm: s.lastFetchedAt,
      };
    });
    let maiorQueda: StorySequencia["maiorQueda"] = null;
    for (const s of dtos) {
      if (s.retencaoVsAnteriorPct == null) continue;
      const perda = round(100 - s.retencaoVsAnteriorPct, 1)!;
      if (perda > 0 && (!maiorQueda || perda > maiorQueda.pct)) maiorQueda = { ordem: s.ordem, pct: perda };
    }
    const ultimo = lista[lista.length - 1];
    out.push({
      data,
      stories: dtos,
      reachPrimeiro: primeiroReach,
      reachUltimo: ultimo?.reach ?? null,
      retencaoFinalPct: lista.length > 1 ? pct(ultimo.reach, primeiroReach) : null,
      maiorQueda,
    });
  }
  return out.sort((a, b) => (a.data < b.data ? 1 : -1));
}

/**
 * Retenção média das sequências do dia (último story ÷ primeiro). Só entram dias com 2+ stories e
 * alcance do primeiro e do último; média simples entre dias (cada dia pesa igual).
 */
export function retencaoMediaStories(seqs: Array<{ retencaoFinalPct: number | null }>): { pct: number | null; sequencias: number } {
  const v = seqs.map((s) => s.retencaoFinalPct).filter((x): x is number => x != null);
  return { pct: v.length ? round(v.reduce((a, c) => a + c, 0) / v.length, 0) : null, sequencias: v.length };
}

// ==== Token ====

export const ESCOPOS_OBRIGATORIOS = ["instagram_basic", "instagram_manage_insights", "instagram_manage_comments"];

const DIA_MS = 86400_000;

function diasAte(iso: string | null, now: number): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  return Math.floor((t - now) / DIA_MS);
}

function ddmm(iso: string): string {
  return fmtDate(brtDate(iso)).slice(0, 5);
}

export function toTokenStatusDTO(t: TokenStatusRow, now: number = Date.now()): TokenStatusDTO {
  const checado = t.checkedAt != null;
  if (!checado) {
    return {
      nivel: "desconhecido",
      valido: null,
      tipo: t.type,
      permanente: false,
      expiraEm: null,
      acessoDadosExpiraEm: null,
      diasRestantes: null,
      escoposFaltando: [],
      podeResponderComentarios: false,
      verificadoEm: null,
      mensagem: "O token ainda não foi verificado. Rode uma sincronização para verificar.",
    };
  }
  const expiraEm = t.neverExpires ? null : t.expiresAt;
  const candidatos: Array<{ dias: number; iso: string }> = [];
  for (const iso of [expiraEm, t.dataAccessExpiresAt]) {
    const d = diasAte(iso, now);
    if (d != null && iso) candidatos.push({ dias: d, iso });
  }
  const proximo = candidatos.sort((a, b) => a.dias - b.dias)[0] ?? null;
  const dias = proximo?.dias ?? null;
  const faltando = ESCOPOS_OBRIGATORIOS.filter((s) => !t.scopes.includes(s));

  let nivel: TokenNivel;
  if (t.isValid === false || (dias != null && dias <= 3)) nivel = "critico";
  else if (dias != null && dias <= 7) nivel = "alerta";
  else if ((dias != null && dias <= 14) || faltando.length > 0) nivel = "aviso";
  else nivel = "ok";

  const msgs: string[] = [];
  if (t.isValid === false) {
    msgs.push("O token de acesso ao Instagram é inválido ou foi revogado. Reconecte o token no cadastro do cliente.");
  } else if (proximo && dias != null && dias < 0) {
    msgs.push(`O acesso ao Instagram venceu em ${ddmm(proximo.iso)}. Reconecte o token no cadastro do cliente.`);
  } else if (proximo && dias != null && dias <= 14) {
    const quando = dias === 0 ? "vence hoje" : `vence em ${dias} ${dias === 1 ? "dia" : "dias"}`;
    msgs.push(`O acesso ao Instagram ${quando} (${ddmm(proximo.iso)}). Reconecte o token no cadastro do cliente.`);
  } else if (t.neverExpires && !t.dataAccessExpiresAt) {
    msgs.push(t.type === "SYSTEM_USER" ? "Token permanente (usuário de sistema)." : "Token permanente.");
  } else if (proximo) {
    msgs.push(`Token válido até ${fmtDate(brtDate(proximo.iso))}.`);
  }
  if (faltando.includes("instagram_manage_comments")) {
    msgs.push("Falta a permissão instagram_manage_comments: respostas só pelo Instagram.");
  }
  const outras = faltando.filter((s) => s !== "instagram_manage_comments");
  if (outras.length) msgs.push(`${outras.length === 1 ? "Falta a permissão" : "Faltam as permissões"} ${outras.join(", ")}.`);

  return {
    nivel,
    valido: t.isValid,
    tipo: t.type,
    permanente: t.neverExpires,
    expiraEm,
    acessoDadosExpiraEm: t.dataAccessExpiresAt,
    diasRestantes: dias,
    escoposFaltando: faltando,
    podeResponderComentarios: t.isValid !== false && t.scopes.includes("instagram_manage_comments"),
    verificadoEm: t.checkedAt,
    mensagem: msgs.length ? msgs.join(" ") : null,
  };
}
