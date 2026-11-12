/**
 * Funções puras de período, datas BRT e estatística do módulo orgânico.
 * Sem prisma e sem repo: só `import type` de outros arquivos.
 */

import type {
  DailyMetricRow,
  PeriodUniqueTotals,
  OrganicKpisDTO,
  Variacao,
  KpiNum,
  KpiUnico,
  MetodoAlcance,
  ConcentracaoDTO,
  PeriodoInfo,
} from "./organic.types.js";

const TZ_OFFSET_MS = -3 * 3600_000; // America/Sao_Paulo (sem horário de verão desde 2019)

// ==== Períodos (exports congelados, §2.6) ====

export type PeriodKey = "hoje" | "ontem" | "7d" | "30d" | "este_mes" | "mes_passado" | "todo";
export const PERIOD_KEYS: readonly PeriodKey[] = ["hoje", "ontem", "7d", "30d", "este_mes", "mes_passado", "todo"] as const;

export function isPeriodKey(x: unknown): x is PeriodKey {
  return typeof x === "string" && (PERIOD_KEYS as readonly string[]).includes(x);
}

export interface PeriodRange {
  key: PeriodKey;
  from: string;
  to: string;
  days: number;
  prev: { from: string; to: string } | null;
  label: string;
  prevLabel: string | null;
}

export function todayBRT(): string {
  return new Date(Date.now() + TZ_OFFSET_MS).toISOString().slice(0, 10);
}

export function addDays(d: string, n: number): string {
  const x = new Date(`${d}T12:00:00.000Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}

/** Número de dias entre a e b (b − a). */
export function diffDays(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400_000);
}

export function brtDate(iso: string): string {
  return new Date(Date.parse(iso) + TZ_OFFSET_MS).toISOString().slice(0, 10);
}

/** weekday 0 = segunda … 6 = domingo. */
export function brtParts(iso: string): { date: string; weekday: number; hour: number; minute: number } {
  const d = new Date(Date.parse(iso) + TZ_OFFSET_MS);
  return {
    date: d.toISOString().slice(0, 10),
    weekday: (d.getUTCDay() + 6) % 7,
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
  };
}

/** "dd/mm/aaaa". */
export function fmtDate(d: string): string {
  return `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
}

export function rangeLabel(from: string, to: string): string {
  return from === to ? fmtDate(from) : `${fmtDate(from)} a ${fmtDate(to)}`;
}

/** Último dia (YYYY-MM-DD) do mês "YYYY-MM". */
export function lastDayOfMonth(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, m, 0, 12));
  return d.toISOString().slice(0, 10);
}

/** Mês anterior de "YYYY-MM". */
export function prevMonth(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

function mkRange(key: PeriodKey, from: string, to: string, prev: { from: string; to: string } | null): PeriodRange {
  return {
    key,
    from,
    to,
    days: diffDays(from, to) + 1,
    prev,
    label: rangeLabel(from, to),
    prevLabel: prev ? rangeLabel(prev.from, prev.to) : null,
  };
}

export function resolvePeriod(periodo: PeriodKey, earliest?: string | null, today: string = todayBRT()): PeriodRange {
  const t = today;
  switch (periodo) {
    case "hoje":
      return mkRange("hoje", t, t, null);
    case "ontem": {
      const y = addDays(t, -1);
      const p = addDays(t, -2);
      return mkRange("ontem", y, y, { from: p, to: p });
    }
    case "7d":
    case "30d": {
      const len = periodo === "7d" ? 7 : 30;
      const from = addDays(t, -(len - 1));
      const prevTo = addDays(from, -1);
      return mkRange(periodo, from, t, { from: addDays(prevTo, -(len - 1)), to: prevTo });
    }
    case "este_mes": {
      const ym = t.slice(0, 7);
      const from = `${ym}-01`;
      const n = Number(t.slice(8, 10));
      const pm = prevMonth(ym);
      const pmLast = lastDayOfMonth(pm);
      const pmLen = Number(pmLast.slice(8, 10));
      const prevTo = `${pm}-${String(Math.min(n, pmLen)).padStart(2, "0")}`;
      return mkRange("este_mes", from, t, { from: `${pm}-01`, to: prevTo });
    }
    case "mes_passado": {
      const pm = prevMonth(t.slice(0, 7));
      const ppm = prevMonth(pm);
      return mkRange("mes_passado", `${pm}-01`, lastDayOfMonth(pm), { from: `${ppm}-01`, to: lastDayOfMonth(ppm) });
    }
    case "todo": {
      const from = earliest && earliest < t ? earliest : addDays(t, -29);
      return mkRange("todo", from, t, null);
    }
  }
}

// ==== Estatística ====

/** Mediana sem arredondamento. null com lista vazia. */
export function median(vals: number[]): number | null {
  return quantile(vals, 0.5);
}

/** Quantil linear (PERCENTIL.INC). */
export function quantile(vals: number[], q: number): number | null {
  const s = vals.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!s.length) return null;
  if (s.length === 1) return s[0];
  const idx = Math.min(Math.max(q, 0), 1) * (s.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return lo === hi ? s[lo] : s[lo] + (s[hi] - s[lo]) * (idx - lo);
}

export function round(v: number | null | undefined, casas: number): number | null {
  if (v == null || !Number.isFinite(v)) return null;
  const f = 10 ** casas;
  return Math.round(v * f) / f;
}

// ==== Variações e KPIs da conta (§4) ====


/** Dia com métricas da conta (mesmo critério de HAS_ACCOUNT_METRICS no repo); linha só com snapshot de seguidores não conta. */
export function temMetricasConta(r: DailyMetricRow): boolean {
  return r.reach != null || r.views != null || r.interactions != null;
}

/** Janela com pelo menos 80 % dos dias com métricas da conta. */
export function coberturaOk(rows: DailyMetricRow[], from: string, to: string): boolean {
  const dias = diffDays(from, to) + 1;
  const n = rows.filter((r) => r.date >= from && r.date <= to && temMetricasConta(r)).length;
  return dias > 0 && n >= Math.ceil(dias * 0.8);
}

export function varPct(atual: number | null, ant: number | null): Variacao | null {
  if (atual == null || ant == null || !(ant > 0)) return null;
  return { tipo: "pct", valor: round(((atual - ant) / ant) * 100, 1)! };
}
export function varPp(atual: number | null, ant: number | null, casas: number): Variacao | null {
  if (atual == null || ant == null) return null;
  return { tipo: "pp", valor: round(atual - ant, casas)! };
}
export function varAbs(atual: number | null, ant: number | null): Variacao | null {
  if (atual == null || ant == null) return null;
  return { tipo: "abs", valor: Math.round(atual - ant) };
}

/** Σ de um campo; null quando todos os dias são null (ou não há dias). */
export function somaCampo(rows: DailyMetricRow[], k: keyof DailyMetricRow): number | null {
  let s = 0;
  let algum = false;
  for (const r of rows) {
    const v = r[k];
    if (typeof v === "number" && Number.isFinite(v)) {
      s += v;
      algum = true;
    }
  }
  return algum ? s : null;
}

interface JanelaAgregada {
  alcance: number | null; alcanceMetodo: MetodoAlcance;
  engajadas: number | null; engajadasMetodo: MetodoAlcance;
  views: number | null; interacoes: number | null; toques: number | null;
  ganhos: number | null; perdidos: number | null; saldo: number | null;
  taxa: number | null; foraPct: number | null; foraMetodo: MetodoAlcance;
}

export function agregarJanela(rows: DailyMetricRow[], totals: PeriodUniqueTotals | null): JanelaAgregada {
  const alcUnico = totals?.reach ?? null;
  const alcance = alcUnico != null ? alcUnico : somaCampo(rows, "reach");
  const alcanceMetodo: MetodoAlcance = alcUnico != null ? "unico" : "soma_diaria";
  const engUnico = totals?.accountsEngaged ?? null;
  const engajadas = engUnico != null ? engUnico : somaCampo(rows, "engagedAccounts");
  const engajadasMetodo: MetodoAlcance = engUnico != null ? "unico" : "soma_diaria";
  const views = somaCampo(rows, "views");
  const interacoes = somaCampo(rows, "interactions");
  const toques = somaCampo(rows, "profileLinksTaps");
  const ganhos = somaCampo(rows, "newFollowers");
  const perdidos = somaCampo(rows, "lostFollowers");
  const saldo = ganhos != null && perdidos != null ? ganhos - perdidos : null;
  const taxa = interacoes != null && alcance != null && alcance > 0 ? round((interacoes / alcance) * 100, 2) : null;

  let foraPct: number | null = null;
  let foraMetodo: MetodoAlcance = "soma_diaria";
  if (alcUnico != null && totals?.reachNonFollower != null) {
    foraMetodo = "unico";
    foraPct = alcUnico > 0 ? round((totals.reachNonFollower / alcUnico) * 100, 1) : null;
  } else {
    let num = 0;
    let den = 0;
    for (const r of rows) {
      if (r.reach != null && r.reachNonFollower != null) {
        num += r.reachNonFollower;
        den += r.reach;
      }
    }
    foraPct = den > 0 ? round((num / den) * 100, 1) : null;
  }
  return { alcance, alcanceMetodo, engajadas, engajadasMetodo, views, interacoes, toques, ganhos, perdidos, saldo, taxa, foraPct, foraMetodo };
}

export interface KpiPostInput { id: string; permalink: string | null; reach: number | null | undefined }

export interface ComputeKpisInput {
  range: PeriodRange;
  rows: DailyMetricRow[];          // pode conter dias fora de [from,to]; é filtrado aqui
  prevRows: DailyMetricRow[];
  totals: PeriodUniqueTotals | null;
  prevTotals: PeriodUniqueTotals | null;
  posts: KpiPostInput[];           // publicações do período (sem stories)
  followersCount: number | null;   // perfil atual
  followersCountAt: string | null;
  today?: string;
}

export function concentracao(posts: KpiPostInput[]): ConcentracaoDTO | null {
  const com = posts.filter((p) => p.reach != null && p.reach > 0) as Array<KpiPostInput & { reach: number }>;
  const n = com.length;
  if (n < 5) return null;
  const soma = com.reduce((a, p) => a + p.reach, 0);
  const maior = com.reduce((a, p) => (p.reach > a.reach ? p : a));
  const share = maior.reach / soma;
  if (share < Math.max(0.4, 2 / n)) return null;
  return { pct: round(share * 100, 1)!, postId: maior.id, permalink: maior.permalink, nPosts: n };
}

export function computeKpis(inp: ComputeKpisInput): OrganicKpisDTO {
  const { range } = inp;
  const today = inp.today ?? todayBRT();
  const rows = inp.rows.filter((r) => r.date >= range.from && r.date <= range.to);
  const a = agregarJanela(rows, inp.totals);

  const prev = range.prev;
  const prevRows = prev ? inp.prevRows.filter((r) => r.date >= prev.from && r.date <= prev.to) : [];
  const comparavel =
    range.key !== "hoje" && prev != null && coberturaOk(rows, range.from, range.to) && coberturaOk(prevRows, prev.from, prev.to);
  const p = comparavel ? agregarJanela(prevRows, inp.prevTotals) : null;

  const vPct = (x: number | null, y: number | null | undefined) => (p ? varPct(x, y ?? null) : null);

  // Seguidores no fim do período
  let total: number | null = null;
  let totalEm: string | null = null;
  if (range.to >= today) {
    total = inp.followersCount;
    totalEm = inp.followersCountAt;
  } else {
    const snaps = rows.filter((r) => r.followersCount != null).sort((x, y) => (x.date < y.date ? 1 : -1));
    if (snaps.length) {
      total = snaps[0].followersCount;
      totalEm = snaps[0].followersCountAt;
    }
  }

  const reaches = inp.posts.map((x) => x.reach).filter((v): v is number => v != null);

  const unico = (valor: number | null, metodo: MetodoAlcance, ant: number | null | undefined, metodoAnt: MetodoAlcance | undefined): KpiUnico => ({
    valor,
    metodo,
    variacao: p && metodoAnt === metodo ? varPct(valor, ant ?? null) : null,
  });
  const num = (valor: number | null, ant: number | null | undefined): KpiNum => ({ valor, variacao: vPct(valor, ant) });

  const alc = unico(a.alcance, a.alcanceMetodo, p?.alcance, p?.alcanceMetodo);
  return {
    seguidores: {
      total,
      totalEm,
      ganhos: a.ganhos,
      perdidos: a.perdidos,
      saldo: a.saldo,
      variacao: p ? varAbs(a.saldo, p.saldo) : null,
    },
    alcance: { ...alc, medianaPorPost: median(reaches), nPosts: reaches.length, concentracao: concentracao(inp.posts) },
    contasEngajadas: unico(a.engajadas, a.engajadasMetodo, p?.engajadas, p?.engajadasMetodo),
    views: num(a.views, p?.views),
    interacoes: num(a.interacoes, p?.interacoes),
    taxaEngajamento: {
      valor: a.taxa,
      metodo: a.alcanceMetodo,
      variacao: p && p.alcanceMetodo === a.alcanceMetodo ? varPp(a.taxa, p.taxa, 2) : null,
    },
    foraDaBolhaPct: {
      valor: a.foraPct,
      metodo: a.foraMetodo,
      variacao: p && p.foraMetodo === a.foraMetodo ? varPp(a.foraPct, p.foraPct, 1) : null,
    },
    toquesPerfil: num(a.toques, p?.toques),
  };
}

export function buildPeriodoInfo(range: PeriodRange, rows: DailyMetricRow[]): PeriodoInfo {
  const dentro = rows.filter((r) => r.date >= range.from && r.date <= range.to && temMetricasConta(r)).sort((x, y) => (x.date < y.date ? -1 : 1));
  return {
    key: range.key,
    de: range.from,
    ate: range.to,
    label: range.label,
    comparacao: range.prev ? { de: range.prev.from, ate: range.prev.to, label: range.prevLabel ?? rangeLabel(range.prev.from, range.prev.to) } : null,
    cobertura: { diasComDados: dentro.length, diasNoPeriodo: range.days, primeiroDiaComDados: dentro[0]?.date ?? null },
    incluiProvisorios: dentro.some((r) => r.isProvisional),
  };
}
