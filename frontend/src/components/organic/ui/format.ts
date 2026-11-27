import type { CategoriaComentario, FormatoKey, PeriodKeyDTO, PeriodPresetDTO, Variacao } from '../organic.types';

export const TZ = 'America/Sao_Paulo';
export const DASH = '—';
const MINUS = '−';

const isNum = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n);

const nfInt = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });
const nfCache = new Map<string, Intl.NumberFormat>();
function nfDec(digits: number): Intl.NumberFormat {
  const k = `d${digits}`;
  let f = nfCache.get(k);
  if (!f) {
    f = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: digits, maximumFractionDigits: digits });
    nfCache.set(k, f);
  }
  return f;
}

/** "30.081" */
export function fmtInt(n: number | null | undefined): string {
  if (!isNum(n)) return DASH;
  return nfInt.format(Math.round(n)).replace('-', MINUS);
}

/** "30,1 mil", "1,2 mi", "850" */
export function fmtCompact(n: number | null | undefined): string {
  if (!isNum(n)) return DASH;
  const abs = Math.abs(n);
  const sign = n < 0 ? MINUS : '';
  if (abs < 1000) return sign + nfInt.format(Math.round(abs));
  if (abs < 1_000_000) {
    const v = abs / 1000;
    return `${sign}${(v >= 100 ? nfDec(0) : nfDec(1)).format(v).replace(/,0$/, '')} mil`;
  }
  if (abs < 1_000_000_000) {
    const v = abs / 1_000_000;
    return `${sign}${(v >= 100 ? nfDec(0) : nfDec(1)).format(v).replace(/,0$/, '')} mi`;
  }
  const v = abs / 1_000_000_000;
  return `${sign}${nfDec(1).format(v).replace(/,0$/, '')} bi`;
}

/** default 1 decimal, pt-BR comma */
export function fmtDec(n: number | null | undefined, digits = 1): string {
  if (!isNum(n)) return DASH;
  return nfDec(digits).format(n).replace('-', MINUS);
}

/** "12,5%" */
export function fmtPct(n: number | null | undefined, digits = 1): string {
  if (!isNum(n)) return DASH;
  return `${fmtDec(n, digits)}%`;
}

/** "+15", "−3" (U+2212), "0" */
export function fmtSigned(n: number | null | undefined, digits = 0): string {
  if (!isNum(n)) return DASH;
  const rounded = Number(n.toFixed(digits));
  const body = nfDec(digits).format(Math.abs(rounded));
  if (rounded > 0) return `+${body}`;
  if (rounded < 0) return `${MINUS}${body}`;
  return body;
}

export function fmtVariacao(v: Variacao | null | undefined): { texto: string; direcao: 'up' | 'down' | 'flat' | 'none' } {
  if (!v || !isNum(v.valor)) return { texto: 'sem comparação', direcao: 'none' };
  const digits = v.tipo === 'abs' ? 0 : v.tipo === 'pp' ? 2 : 1;
  const rounded = Number(v.valor.toFixed(digits));
  const direcao = rounded > 0 ? 'up' : rounded < 0 ? 'down' : 'flat';
  let s = fmtSigned(v.valor, digits);
  if (v.tipo === 'pp') s = s.replace(/(,\d)0$/, '$1'); // "+0,40" → "+0,4"; keeps "+0,45"
  const texto = v.tipo === 'pct' ? `${s}%` : v.tipo === 'pp' ? `${s} p.p.` : s;
  return { texto, direcao };
}

function parseDay(isoDay: string | null | undefined): [string, string, string] | null {
  if (!isoDay) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDay);
  return m ? [m[1], m[2], m[3]] : null;
}

/** "11/11/2026" from YYYY-MM-DD (no TZ shift) */
export function fmtDateBR(isoDay: string | null | undefined): string {
  const p = parseDay(isoDay);
  return p ? `${p[2]}/${p[1]}/${p[0]}` : DASH;
}

/** "11/11" */
export function fmtDayMonth(isoDay: string | null | undefined): string {
  const p = parseDay(isoDay);
  return p ? `${p[2]}/${p[1]}` : DASH;
}

const dtfDateTime = new Intl.DateTimeFormat('pt-BR', {
  timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
});
const dtfTime = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });

function toDate(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "11/11/2026 17:05" (BRT) */
export function fmtDateTimeBRT(iso: string | null | undefined): string {
  const d = toDate(iso);
  if (!d) return DASH;
  const parts = Object.fromEntries(dtfDateTime.formatToParts(d).map((p) => [p.type, p.value]));
  return `${parts.day}/${parts.month}/${parts.year} ${parts.hour === '24' ? '00' : parts.hour}:${parts.minute}`;
}

/** "17:05" (BRT) */
export function fmtTimeBRT(iso: string | null | undefined): string {
  const d = toDate(iso);
  if (!d) return DASH;
  const parts = Object.fromEntries(dtfTime.formatToParts(d).map((p) => [p.type, p.value]));
  return `${parts.hour === '24' ? '00' : parts.hour}:${parts.minute}`;
}

/** "há 5 min", "há 2 h", "há 3 dias"; negatives → "agora" */
export function fmtRelative(iso: string | null | undefined, nowMs: number = Date.now()): string {
  const d = toDate(iso);
  if (!d) return DASH;
  const diffMin = Math.floor((nowMs - d.getTime()) / 60000);
  if (diffMin < 1) return 'agora';
  if (diffMin < 60) return `há ${diffMin} min`;
  const h = Math.floor(diffMin / 60);
  if (h < 24) return `há ${h} h`;
  const days = Math.floor(h / 24);
  if (days < 60) return `há ${days} ${days === 1 ? 'dia' : 'dias'}`;
  const months = Math.floor(days / 30);
  return `há ${months} ${months === 1 ? 'mês' : 'meses'}`;
}

/** "45 min", "2 h 15 min", "3 d 4 h" */
export function fmtDuracaoMin(min: number | null | undefined): string {
  if (!isNum(min)) return DASH;
  const m = Math.max(0, Math.round(min));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rm = m % 60;
  if (h < 24) return rm ? `${h} h ${rm} min` : `${h} h`;
  const d = Math.floor(h / 24);
  const rh = h % 24;
  return rh ? `${d} d ${rh} h` : `${d} d`;
}

/** "26 h", "3 d" */
export function fmtHoras(h: number | null | undefined): string {
  if (!isNum(h)) return DASH;
  const v = Math.max(0, h);
  if (v < 1) return `${Math.round(v * 60)} min`;
  if (v < 48) return `${Math.round(v)} h`;
  return `${Math.floor(v / 24)} d`;
}

/** https: only */
export function safeUrl(u: string | null | undefined): string | null {
  if (!u || typeof u !== 'string') return null;
  try {
    const url = new URL(u);
    return url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

export const FORMAT_LABELS: Record<FormatoKey, string> = {
  REELS: 'Reels', CAROUSEL: 'Carrossel', IMAGE: 'Foto', FEED_VIDEO: 'Vídeo no feed', STORY: 'Stories',
};

export const CATEGORY_LABELS: Record<CategoriaComentario, string> = {
  possivel_lead: 'Possível lead', pergunta: 'Pergunta', critica: 'Crítica', elogio: 'Elogio', marcou_alguem: 'Marcou alguém', outros: 'Outros',
};

export const PERIOD_LABELS: Record<PeriodPresetDTO, string> = {
  hoje: 'Hoje', ontem: 'Ontem', '7d': '7 dias', '30d': '30 dias', este_mes: 'Este mês', mes_passado: 'Mês passado', todo: 'Todo o histórico',
};
