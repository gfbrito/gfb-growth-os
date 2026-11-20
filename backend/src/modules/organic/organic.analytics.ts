/**
 * Análises puras do orgânico: ranking, candidatos a anúncio, melhor horário,
 * comparação por formato, curva de seguidores, semanas de constância.
 */
import type {
  PostDTO,
  RankingItem,
  RankingResponse,
  FormatoKey,
  FormatoTotais,
  FormatoComparado,
  Estatistica,
  MelhorHorarioResponse,
  MelhorHorarioCelula,
  CurvaSeguidoresPonto,
  DailyMetricRow,
  StoryRow,
  SemanaDTO,
  OrganicPreferences,
  BoletimReelsResumo,
  BoletimStoriesResumo,
} from "./organic.types.js";
import { addDays, brtDate, brtParts, diffDays, median, quantile, round, fmtDate } from "./organic.metrics.js";
import { ROTULO_FORMATO, retencaoMediaStories, toStorySequencias } from "./organic.dto.js";

export const IDADE_MINIMA_H = 72;
export const IDADE_MINIMA_REELS_H = 168;
export const JANELA_90D = 90;

export function janela90(today: string): { de: string; ate: string } {
  return { de: addDays(today, -(JANELA_90D - 1)), ate: today };
}

const soma = (v: Array<number | null | undefined>): number | null => {
  const n = v.filter((x): x is number => typeof x === "number" && Number.isFinite(x));
  return n.length ? n.reduce((a, b) => a + b, 0) : null;
};

/** Resumo dos Reels do período para o boletim (views, tempo médio assistido, Reel com mais views). */
export function resumoReels(posts: PostDTO[]): BoletimReelsResumo | null {
  const reels = posts.filter((p) => p.formato === "REELS");
  if (!reels.length) return null;
  const tempos = reels.map((p) => p.avgWatchTimeS).filter((x): x is number => x != null);
  const comViews = reels.filter((p) => p.views != null);
  return {
    n: reels.length,
    viewsTotal: soma(reels.map((p) => p.views)),
    tempoMedioAssistidoS: tempos.length ? round(tempos.reduce((a, b) => a + b, 0) / tempos.length, 1) : null,
    maisViews: comViews.length ? comViews.reduce((a, p) => ((p.views ?? 0) > (a.views ?? 0) ? p : a)) : null,
  };
}

/** Resumo dos Stories do período: alcance médio, taxa de saída (toques de saída ÷ navegação) e retenção média das sequências (último ÷ primeiro). */
export function resumoStories(stories: StoryRow[]): BoletimStoriesResumo | null {
  if (!stories.length) return null;
  const ret = retencaoMediaStories(toStorySequencias(stories));
  const alc = stories.map((s) => s.reach).filter((x): x is number => x != null);
  const nav = soma(stories.filter((s) => s.navigationTotal != null && s.tapExit != null).map((s) => s.navigationTotal));
  const saida = soma(stories.filter((s) => s.navigationTotal != null && s.tapExit != null).map((s) => s.tapExit));
  return {
    n: stories.length,
    alcanceMedio: alc.length ? Math.round(alc.reduce((a, b) => a + b, 0) / alc.length) : null,
    saidaPct: nav != null && nav > 0 && saida != null ? round((saida / nav) * 100, 1) : null,
    retencaoPct: ret.pct,
    sequenciasRetencao: ret.sequencias,
  };
}

export function postNaJanela(p: { timestamp: string }, de: string, ate: string): boolean {
  const d = brtDate(p.timestamp);
  return d >= de && d <= ate;
}

export function elegivel(p: PostDTO, alcanceMin: number): boolean {
  return !p.maturando && p.reach != null && p.reach > 0 && p.reach >= alcanceMin && p.intencaoPorMil != null;
}

const r2 = (v: number | null) => round(v, 2);
const r1 = (v: number | null) => round(v, 1);

function porIntencaoDesc(a: PostDTO, b: PostDTO): number {
  return (b.intencaoPorMil ?? -1) - (a.intencaoPorMil ?? -1) || (b.reach ?? 0) - (a.reach ?? 0);
}

/** Mediana de alcance dos elegíveis por formato (base do índice de alcance). */
export function medianasAlcancePorFormato(posts: PostDTO[]): Map<FormatoKey, number> {
  const grupos = new Map<FormatoKey, number[]>();
  for (const p of posts) {
    const arr = grupos.get(p.formato) ?? [];
    arr.push(p.reach!);
    grupos.set(p.formato, arr);
  }
  const out = new Map<FormatoKey, number>();
  for (const [k, v] of grupos) {
    const m = median(v);
    if (m != null && m > 0) out.set(k, m);
  }
  return out;
}

function toItem(p: PostDTO, i: number, medianas: Map<FormatoKey, number>): RankingItem {
  const m = medianas.get(p.formato);
  return { ...p, posicao: i + 1, indiceAlcance: m && p.reach != null ? r2(p.reach / m) : null };
}

export function candidatosAnuncio(
  posts90: PostDTO[],
  alcanceMin: number,
  janela: { de: string; ate: string },
  medianas: Map<FormatoKey, number>,
): RankingResponse["candidatosAnuncio"] {
  const base = posts90.filter((p) => elegivel(p, alcanceMin) && p.impulsionado !== true);
  const nBase = base.length;
  if (nBase < 5) {
    return {
      posts: [],
      corteIntencaoPorMil: null,
      nBase,
      janela,
      motivoVazio: `São necessários pelo menos 5 posts elegíveis nos últimos 90 dias (há ${nBase}).`,
    };
  }
  const corte = quantile(base.map((p) => p.intencaoPorMil!), 0.75)!;
  const acima = base.filter((p) => p.intencaoPorMil! > corte).sort(porIntencaoDesc).slice(0, 6);
  return {
    posts: acima.map((p, i) => toItem(p, i, medianas)),
    corteIntencaoPorMil: r1(corte),
    nBase,
    janela,
    motivoVazio: acima.length ? null : "Nenhum post ficou acima do corte de 75% dos seus posts.",
  };
}

export function montarRanking(
  postsPeriodo: PostDTO[],
  posts90: PostDTO[],
  prefs: OrganicPreferences,
  janela: { de: string; ate: string },
): Omit<RankingResponse, "periodo"> {
  const alcanceMin = prefs.alcanceMinimoRanking;
  const contagem = { total: postsPeriodo.length, elegiveis: 0, maturando: 0, abaixoAlcanceMinimo: 0, semMetricas: 0 };
  const eleg: PostDTO[] = [];
  for (const p of postsPeriodo) {
    if (p.maturando) contagem.maturando++;
    else if (p.reach == null || !(p.reach > 0) || p.intencaoPorMil == null) contagem.semMetricas++;
    else if (p.reach < alcanceMin) contagem.abaixoAlcanceMinimo++;
    else {
      contagem.elegiveis++;
      eleg.push(p);
    }
  }
  const eleg90 = posts90.filter((p) => elegivel(p, alcanceMin));
  const medianas = medianasAlcancePorFormato(eleg90);
  const ranking = [...eleg].sort(porIntencaoDesc).map((p, i) => toItem(p, i, medianas));
  return {
    regras: { alcanceMinimo: alcanceMin, idadeMinimaHoras: IDADE_MINIMA_H, idadeMinimaHorasReels: IDADE_MINIMA_REELS_H, metrica: "intencaoPorMil" },
    contagem,
    referencia: {
      medianaIntencaoPorMil: r1(median(eleg.map((p) => p.intencaoPorMil!))),
      medianaTaxaEngajamento: r2(median(eleg.map((p) => p.taxaEngajamento).filter((v): v is number => v != null))),
    },
    ranking,
    candidatosAnuncio: candidatosAnuncio(posts90, alcanceMin, janela, medianas),
  };
}

// ==== Totais por formato (Visão Geral) ====

function somaOuNull(vals: Array<number | null | undefined>): number | null {
  let s = 0;
  let algum = false;
  for (const v of vals) {
    if (typeof v === "number" && Number.isFinite(v)) {
      s += v;
      algum = true;
    }
  }
  return algum ? s : null;
}

export function formatosTotais(posts: PostDTO[], stories: StoryRow[]): FormatoTotais[] {
  const tipos: FormatoKey[] = ["REELS", "CAROUSEL", "IMAGE", "FEED_VIDEO"];
  const grupos = new Map<FormatoKey, PostDTO[]>(tipos.map((t) => [t, []]));
  for (const p of posts) grupos.get(p.formato)?.push(p);
  const out: FormatoTotais[] = tipos.map((tipo) => {
    const g = grupos.get(tipo)!;
    return {
      tipo,
      rotulo: ROTULO_FORMATO[tipo],
      n: g.length,
      alcanceSomado: somaOuNull(g.map((p) => p.reach)),
      viewsSomadas: somaOuNull(g.map((p) => p.views)),
      interacoesSomadas: somaOuNull(g.map((p) => p.totalInteractions)),
      salvosSomados: somaOuNull(g.map((p) => p.saved)),
      compartilhamentosSomados: somaOuNull(g.map((p) => p.shares)),
      medianaAlcance: median(g.map((p) => p.reach).filter((v): v is number => v != null)),
      medianaIntencaoPorMil: r1(median(g.map((p) => p.intencaoPorMil).filter((v): v is number => v != null))),
    };
  });
  out.push({
    tipo: "STORY",
    rotulo: ROTULO_FORMATO.STORY,
    n: stories.length,
    alcanceSomado: somaOuNull(stories.map((s) => s.reach)),
    viewsSomadas: somaOuNull(stories.map((s) => s.views)),
    interacoesSomadas: somaOuNull(stories.map((s) => s.totalInteractions)),
    salvosSomados: null,
    compartilhamentosSomados: somaOuNull(stories.map((s) => s.shares)),
    medianaAlcance: median(stories.map((s) => s.reach).filter((v): v is number => v != null)),
    medianaIntencaoPorMil: null,
  });
  return out;
}

// ==== Melhor horário ====

export const DIAS_SEMANA = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"];
export const FAIXAS = Array.from({ length: 8 }, (_, i) => ({ id: i, rotulo: `${i * 3}–${i * 3 + 3}h`, inicio: i * 3, fim: i * 3 + 3 }));
export type FormatoHorario = MelhorHorarioResponse["formato"];

export function melhorHorario(posts90: PostDTO[], formato: FormatoHorario, janela: { de: string; ate: string }): MelhorHorarioResponse {
  const base = posts90.filter((p) => !p.maturando && p.reach != null && p.reach > 0);
  const medianas = new Map<FormatoKey, number>();
  for (const f of new Set(base.map((p) => p.formato))) {
    const m = median(base.filter((p) => p.formato === f).map((p) => p.reach!));
    if (m != null && m > 0) medianas.set(f, m);
  }
  const usados = base.filter((p) => (formato === "TODOS" || p.formato === formato) && medianas.has(p.formato));
  const cel = new Map<string, { idx: number[]; reach: number[] }>();
  for (const p of usados) {
    const { weekday, hour } = brtParts(p.timestamp);
    const k = `${weekday}:${Math.floor(hour / 3)}`;
    const c = cel.get(k) ?? { idx: [], reach: [] };
    c.idx.push(p.reach! / medianas.get(p.formato)!);
    c.reach.push(p.reach!);
    cel.set(k, c);
  }
  const celulas: MelhorHorarioCelula[] = [];
  let melhor: MelhorHorarioResponse["melhor"] = null;
  for (let dia = 0; dia < 7; dia++) {
    for (let faixa = 0; faixa < 8; faixa++) {
      const c = cel.get(`${dia}:${faixa}`);
      const n = c?.idx.length ?? 0;
      const mi = c ? r2(median(c.idx)) : null;
      const suficiente = n >= 3;
      celulas.push({ dia, faixa, n, suficiente, medianaIndice: mi, medianaAlcance: c ? median(c.reach) : null });
      if (suficiente && mi != null && (!melhor || mi > melhor.medianaIndice || (mi === melhor.medianaIndice && n > melhor.n))) {
        melhor = { dia, faixa, medianaIndice: mi, n };
      }
    }
  }
  const nPosts = usados.length;
  return {
    formato,
    janela,
    nPosts,
    dias: DIAS_SEMANA,
    faixas: FAIXAS,
    celulas,
    melhor,
    aviso:
      nPosts === 0
        ? "Sem publicações com alcance nos últimos 90 dias."
        : nPosts < 30
          ? `Amostra pequena (${nPosts} ${nPosts === 1 ? "post" : "posts"}): trate como indício.`
          : null,
  };
}

export function descreverMelhor(m: NonNullable<MelhorHorarioResponse["melhor"]>): string {
  return `${DIAS_SEMANA[m.dia]} ${FAIXAS[m.faixa].rotulo} (n=${m.n})`;
}

// ==== Comparação por formato ====

export function estatistica(vals: Array<number | null | undefined>): Estatistica {
  const v = vals.filter((x): x is number => typeof x === "number" && Number.isFinite(x));
  return { n: v.length, mediana: r1(median(v)), q1: r1(quantile(v, 1 / 4)), q3: r1(quantile(v, 3 / 4)) };
}

export function compararFormatos(posts: PostDTO[]): FormatoComparado[] {
  const tipos: FormatoComparado["tipo"][] = ["REELS", "CAROUSEL", "IMAGE", "FEED_VIDEO"];
  const base = posts.filter((p) => !p.maturando && p.reach != null);
  return tipos.map((tipo) => {
    const g = base.filter((p) => p.formato === tipo);
    return {
      tipo,
      rotulo: ROTULO_FORMATO[tipo],
      n: g.length,
      amostraPequena: g.length < 5,
      alcance: estatistica(g.map((p) => p.reach)),
      intencaoPorMil: estatistica(g.map((p) => p.intencaoPorMil)),
      visitasPerfilPorMil: estatistica(g.map((p) => p.visitasPerfilPorMil)),
      seguidoresPorMil: estatistica(g.map((p) => p.seguidoresPorMil)),
      pontos: g.map((p) => ({ postId: p.id, reach: p.reach!, intencaoPorMil: p.intencaoPorMil, permalink: p.permalink })),
    };
  });
}

// ==== Curva de seguidores ====

export interface CurvaResultado {
  pontos: CurvaSeguidoresPonto[];
  variacao: { abs: number | null; pct: number | null };
  aviso: string | null;
  divergencia: string | null;
}

/**
 * rows: linhas diárias de `from` até hoje (as posteriores ao período servem de âncora).
 * Âncoras = snapshots diários + (hoje, followersCount). Para trás a partir da âncora seguinte:
 * total_d = total_{d+1} − saldo_{d+1}; saldo nulo → lacuna até a próxima âncora.
 */
export function curvaSeguidores(
  rows: DailyMetricRow[],
  from: string,
  ate: string,
  today: string,
  followersCountAtual: number | null,
): CurvaResultado {
  const porData = new Map(rows.map((r) => [r.date, r]));
  const saldoDe = (d: string): number | null => {
    const r = porData.get(d);
    return r && r.newFollowers != null && r.lostFollowers != null ? r.newFollowers - r.lostFollowers : null;
  };
  const snapshot = (d: string): number | null => {
    if (d === today && followersCountAtual != null) return followersCountAtual;
    return porData.get(d)?.followersCount ?? null;
  };
  const fim = today > ate ? today : ate;
  const totais = new Map<string, { total: number | null; fonte: CurvaSeguidoresPonto["fonte"] }>();
  let seguinte: number | null = null;
  for (let d = fim, guard = 0; d >= from && guard < 4000; d = addDays(d, -1), guard++) {
    const snap = snapshot(d);
    if (snap != null) {
      totais.set(d, { total: snap, fonte: "snapshot" });
      seguinte = snap;
      continue;
    }
    const proxDia = addDays(d, 1);
    const saldoProx = saldoDe(proxDia);
    // Dia seguinte ainda sem saldo porque a Meta entrega seguidores/deixaram de seguir com até 48 h de atraso
    // (hoje, ontem, anteontem): o total vale como o do dia seguinte (estimado), sem quebrar a curva para trás.
    if (seguinte != null && saldoProx == null && diffDays(proxDia, today) <= 2 && d < fim) {
      totais.set(d, { total: seguinte, fonte: "reconstruido" });
      continue;
    }
    if (seguinte != null && saldoProx != null && d < fim) {
      const t: number = seguinte - saldoProx;
      totais.set(d, { total: t, fonte: "reconstruido" });
      seguinte = t;
    } else {
      totais.set(d, { total: null, fonte: null });
      seguinte = null;
    }
  }

  const pontos: CurvaSeguidoresPonto[] = [];
  for (let d = from, guard = 0; d <= ate && guard < 4000; d = addDays(d, 1), guard++) {
    const r = porData.get(d);
    const t = totais.get(d) ?? { total: null, fonte: null };
    const novos = r?.newFollowers ?? null;
    const perdidos = r?.lostFollowers ?? null;
    pontos.push({
      data: d,
      total: t.total,
      fonte: t.fonte,
      novos,
      perdidos,
      saldo: novos != null && perdidos != null ? novos - perdidos : null,
      // Seguidores: provisório só enquanto o dia não tem os números da Meta (até 48 h) ou é hoje.
      // Dia que já tem novos/deixaram de seguir é tratado como fechado, mesmo dentro das 48 h.
      provisorio: d === today || ((novos == null || perdidos == null) && diffDays(d, today) <= 2),
    });
  }

  const comTotal = pontos.filter((p) => p.total != null);
  const primeiro = comTotal[0]?.total ?? null;
  const ultimo = comTotal[comTotal.length - 1]?.total ?? null;
  const abs = comTotal.length >= 2 && primeiro != null && ultimo != null ? ultimo - primeiro : null;

  // Divergência entre snapshots consecutivos e o saldo do dia
  const divergentes: string[] = [];
  for (let d = from; d <= fim; d = addDays(d, 1)) {
    const ant = addDays(d, -1);
    const sHoje = d === today ? null : porData.get(d)?.followersCount ?? null; // hoje usa o perfil atual, não o snapshot do dia
    const sAnt = porData.get(ant)?.followersCount ?? null;
    const saldo = saldoDe(d);
    if (sHoje != null && sAnt != null && saldo != null && Math.abs(sHoje - sAnt - saldo) > 2) {
      const dt = sHoje - sAnt;
      divergentes.push(`${fmtDate(d).slice(0, 5)}: total ${dt >= 0 ? "+" : ""}${dt}, saldo ${saldo >= 0 ? "+" : ""}${saldo}`);
    }
  }

  let aviso: string | null = null;
  if (!comTotal.length) aviso = "Ainda não há registros do total de seguidores neste período; a curva se forma com as próximas sincronizações.";
  else if (comTotal.length < pontos.length) aviso = "Há dias sem dados de saldo; a curva tem lacunas nesses dias.";

  return {
    pontos,
    variacao: { abs, pct: abs != null && primeiro != null && primeiro > 0 ? round((abs / primeiro) * 100, 1) : null },
    aviso,
    divergencia: divergentes.length
      ? `Em ${divergentes.length} ${divergentes.length === 1 ? "dia" : "dias"} o total registrado e o saldo diário divergem em mais de 2 seguidores (${divergentes.slice(0, 3).join("; ")}).`
      : null,
  };
}

// ==== Semanas de constância ====

export interface MetasDTO { feed: number; reels: number; carrossel: number; storiesPorDia: number }

export function metasDTO(prefs: OrganicPreferences): MetasDTO {
  const m = prefs.metasSemanais;
  return { feed: m.feed, reels: m.reels, carrossel: m.carousel, storiesPorDia: m.storiesPorDia };
}

/** Segunda-feira (BRT) da semana de `d`. */
export function inicioSemana(d: string): string {
  const wd = brtParts(`${d}T12:00:00-03:00`).weekday;
  return addDays(d, -wd);
}

export function avaliarSemana(
  inicio: string,
  today: string,
  posts: PostDTO[],
  stories: StoryRow[],
  historicoStoriesDesde: string | null,
  metas: MetasDTO,
  rotulo: string,
): SemanaDTO {
  const fim = addDays(inicio, 6);
  const emAndamento = today <= fim;
  const diasDecorridos = emAndamento ? Math.min(7, Math.max(1, diffDays(inicio, today) + 1)) : 7;
  const dentro = posts.filter((p) => postNaJanela(p, inicio, fim));
  const feed = dentro.filter((p) => p.formato === "IMAGE" || p.formato === "FEED_VIDEO").length;
  const reels = dentro.filter((p) => p.formato === "REELS").length;
  const carrossel = dentro.filter((p) => p.formato === "CAROUSEL").length;
  const temHistorico = historicoStoriesDesde != null && historicoStoriesDesde <= inicio;
  const nStories = temHistorico ? stories.filter((s) => postNaJanela({ timestamp: s.postedAt }, inicio, fim)).length : null;
  const f = diasDecorridos / 7;
  const prorata = (v: number) => (emAndamento ? round(v * f, 1)! : v);
  const metasSemana = {
    feed: prorata(metas.feed),
    reels: prorata(metas.reels),
    carrossel: prorata(metas.carrossel),
    stories: metas.storiesPorDia * diasDecorridos,
  };
  const cumpriu =
    emAndamento || nStories == null
      ? null
      : feed >= metasSemana.feed && reels >= metasSemana.reels && carrossel >= metasSemana.carrossel && nStories >= metasSemana.stories;
  return {
    inicio,
    fim,
    rotulo,
    emAndamento,
    diasDecorridos,
    feitos: { feed, reels, carrossel, stories: nStories },
    metas: metasSemana,
    cumpriu,
  };
}

export function ultimasSemanas(
  today: string,
  posts: PostDTO[],
  stories: StoryRow[],
  historicoStoriesDesde: string | null,
  metas: MetasDTO,
): SemanaDTO[] {
  const atual = inicioSemana(today);
  const out: SemanaDTO[] = [];
  for (let w = 0; w < 4; w++) {
    const ini = addDays(atual, -7 * w);
    const ddmm = fmtDate(ini).slice(0, 5);
    out.push(avaliarSemana(ini, today, posts, stories, historicoStoriesDesde, metas, w === 0 ? `Semana atual (${ddmm})` : `Semana de ${ddmm}`));
  }
  return out;
}

export function resumoSemanas(semanas: SemanaDTO[]): { cumpridas: number; completas: number } {
  return { cumpridas: semanas.filter((s) => s.cumpriu === true).length, completas: semanas.filter((s) => s.cumpriu !== null).length };
}

// ==== Tema campeão ====

export function temaCampeao(posts: PostDTO[]): { tema: string; medianaAlcance: number; n: number } | null {
  const grupos = new Map<string, number[]>();
  for (const p of posts) {
    if (!p.tema || p.reach == null) continue;
    const arr = grupos.get(p.tema) ?? [];
    arr.push(p.reach);
    grupos.set(p.tema, arr);
  }
  let melhor: { tema: string; medianaAlcance: number; n: number } | null = null;
  for (const [tema, v] of grupos) {
    if (v.length < 3) continue;
    const m = median(v)!;
    if (!melhor || m > melhor.medianaAlcance) melhor = { tema, medianaAlcance: m, n: v.length };
  }
  return melhor;
}
