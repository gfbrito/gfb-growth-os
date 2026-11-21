/**
 * Funções puras de formatação e variação do relatório (sem React, sem estado).
 *
 * Convenções do contrato (report.types.ts):
 * - `null` = sem dado. Nunca vira 0 aqui: aparece como "—" ou "sem histórico".
 * - Formato "pct": o valor JÁ está em pontos percentuais (12.3 = 12,3%), como no resto da API de tráfego.
 *   Por isso a variação de uma métrica em % é mostrada em p.p. (diferença), não em % relativo.
 * - Formato "moeda": sempre BRL.
 */
import type { Formato, Metric, Origem, Polaridade } from '../report.types';

export const DASH = '—';
const MINUS = '−';

export const isNum = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n);

const nfCache = new Map<string, Intl.NumberFormat>();
function nf(key: string, opts: Intl.NumberFormatOptions): Intl.NumberFormat {
  let f = nfCache.get(key);
  if (!f) {
    f = new Intl.NumberFormat('pt-BR', opts);
    nfCache.set(key, f);
  }
  return f;
}
const minus = (s: string) => s.replace('-', MINUS);

/** Valor formatado segundo o formato do contrato: "R$ 1.234,56", "12,3%", "1.234", "2,35". */
export function fmtValor(v: number | null | undefined, formato: Formato): string {
  if (!isNum(v)) return DASH;
  switch (formato) {
    case 'moeda':
      return minus(nf('moeda', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v));
    case 'pct':
      return `${minus(nf('pct', { minimumFractionDigits: 0, maximumFractionDigits: Math.abs(v) >= 10 ? 1 : 2 }).format(v))}%`;
    case 'decimal':
      return minus(nf('dec', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v));
    case 'numero':
    default:
      return minus(nf('int', { maximumFractionDigits: 0 }).format(Math.round(v)));
  }
}

/** Versão curta para eixos de gráfico: "R$ 1,2 mil", "3,4 mil". */
export function fmtCompacto(v: number | null | undefined, formato: Formato): string {
  if (!isNum(v)) return DASH;
  const abs = Math.abs(v);
  if (abs < 1000) return formato === 'moeda' ? `R$ ${minus(nf('int', { maximumFractionDigits: 0 }).format(Math.round(v)))}` : fmtValor(v, formato === 'pct' ? 'pct' : 'numero');
  const [div, suf] = abs >= 1_000_000 ? [1_000_000, 'mi'] : [1000, 'mil'];
  const n = minus(nf('c1', { maximumFractionDigits: 1 }).format(v / div));
  return formato === 'moeda' ? `R$ ${n} ${suf}` : `${n} ${suf}`;
}

export type Direcao = 'up' | 'down' | 'flat';
export type Tom = 'good' | 'bad' | 'neutral';

/**
 * Variação do valor atual contra uma base (mês anterior ou ano anterior).
 * - `sem_dado`: o valor atual é null.
 * - `sem_historico`: a base é null ou 0 (não dá para calcular % sobre zero; nunca inventamos +100%).
 * - `ok`: `delta` em % relativo, ou em p.p. quando o formato é "pct" (`unidade`).
 * Diferenças menores que 0,05 (% ou p.p.) contam como estável.
 */
export type Variacao =
  | { estado: 'sem_dado' }
  | { estado: 'sem_historico' }
  | { estado: 'ok'; delta: number; unidade: '%' | 'p.p.'; direcao: Direcao };

export function variacao(atual: number | null, base: number | null, formato: Formato): Variacao {
  if (!isNum(atual)) return { estado: 'sem_dado' };
  if (!isNum(base) || base === 0) return { estado: 'sem_historico' };
  const pp = formato === 'pct';
  const delta = pp ? atual - base : ((atual - base) / Math.abs(base)) * 100;
  const direcao: Direcao = Math.abs(delta) < 0.05 ? 'flat' : delta > 0 ? 'up' : 'down';
  return { estado: 'ok', delta, unidade: pp ? 'p.p.' : '%', direcao };
}

/** Cor da variação: maior_melhor → subir é bom; menor_melhor (custos) → cair é bom; neutro → sem juízo. */
export function tomDaVariacao(direcao: Direcao, polaridade: Polaridade): Tom {
  if (direcao === 'flat' || polaridade === 'neutro') return 'neutral';
  const subiu = direcao === 'up';
  return (polaridade === 'maior_melhor') === subiu ? 'good' : 'bad';
}

/** "+12,3%", "−4,0 p.p." (1 casa; acima de 100% sem casa). */
export function fmtDelta(v: Extract<Variacao, { estado: 'ok' }>): string {
  const abs = Math.abs(v.delta);
  const casas = abs >= 100 ? 0 : 1;
  const s = nf(`d${casas}`, { minimumFractionDigits: casas, maximumFractionDigits: casas }).format(abs);
  const sinal = v.direcao === 'flat' ? '' : v.delta > 0 ? '+' : MINUS;
  return v.unidade === '%' ? `${sinal}${s}%` : `${sinal}${s} p.p.`;
}

const MESES_CURTOS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const MESES_LONGOS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

function parseMes(mes: string): { ano: number; m: number } | null {
  const r = /^(\d{4})-(\d{2})$/.exec(mes);
  if (!r) return null;
  return { ano: Number(r[1]), m: Number(r[2]) };
}

/** Rótulos curtos das bases de comparação para "AAAA-MM": { anterior: "out/26", anoAnterior: "nov/25" }. */
export function rotulosComparacao(mes: string): { anterior: string; anoAnterior: string; anteriorLongo: string; anoAnteriorLongo: string } {
  const p = parseMes(mes);
  if (!p) return { anterior: 'mês anterior', anoAnterior: 'ano anterior', anteriorLongo: 'o mês anterior', anoAnteriorLongo: 'o mesmo mês do ano anterior' };
  const pm = p.m === 1 ? 12 : p.m - 1;
  const pa = p.m === 1 ? p.ano - 1 : p.ano;
  const yy = (a: number) => String(a % 100).padStart(2, '0');
  return {
    anterior: `${MESES_CURTOS[pm - 1]}/${yy(pa)}`,
    anoAnterior: `${MESES_CURTOS[p.m - 1]}/${yy(p.ano - 1)}`,
    anteriorLongo: `${MESES_LONGOS[pm - 1]} de ${pa}`,
    anoAnteriorLongo: `${MESES_LONGOS[p.m - 1]} de ${p.ano - 1}`,
  };
}

/** "AAAA-MM-DD" → "05/11/2026" (sem fuso: a data já vem em BRT). */
export function fmtData(d: string | null | undefined): string {
  if (!d) return DASH;
  const r = /^(\d{4})-(\d{2})-(\d{2})/.exec(d);
  return r ? `${r[3]}/${r[2]}/${r[1]}` : d;
}

/** "AAAA-MM-DD" → "05/11" para eixos. */
export function fmtDiaMes(d: string): string {
  const r = /^(\d{4})-(\d{2})-(\d{2})/.exec(d);
  return r ? `${r[3]}/${r[2]}` : d;
}

/** ISO → "21/11/2026 às 09:52" em horário de Brasília. */
export function fmtDataHora(iso: string | null | undefined): string {
  if (!iso) return DASH;
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return DASH;
  const dia = t.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  const hora = t.toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' });
  return `${dia} às ${hora}`;
}

/** Data de entrega/linha do tempo: aceita "AAAA-MM-DD" ou ISO completo. */
export function fmtDataFlex(d: string | null | undefined): string {
  if (!d) return DASH;
  if (/^\d{4}-\d{2}-\d{2}$/.test(d)) return fmtData(d);
  const t = new Date(d);
  if (Number.isNaN(t.getTime())) return d;
  return t.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
}

export function capitalizar(t: string): string {
  return t ? t.charAt(0).toLocaleUpperCase('pt-BR') + t.slice(1) : t;
}

const ORIGEM_ROTULO: Record<Origem, string> = {
  pago: 'anúncios (Meta Ads)',
  organico: 'Instagram orgânico',
  vendas: 'vendas registradas',
  crm: 'CRM de leads',
  misto: 'combinação de fontes',
};

/** Texto do "?" de uma métrica: ajuda + de onde vem + se é do mês ou posição no fim do mês. */
export function textoAjuda(m: Pick<Metric, 'ajuda' | 'origem' | 'escopo'>): string {
  const escopo = m.escopo === 'total' ? 'posição no último dia do mês' : 'referente ao mês inteiro';
  const base = m.ajuda.trim();
  return `${base}${base && !/[.!?]$/.test(base) ? '.' : ''} Fonte: ${ORIGEM_ROTULO[m.origem] ?? m.origem}. Valor ${escopo}.`.trim();
}

/** Progresso de 0 a 1 (cortado em 1 para a barra; o texto mostra o % real). */
export function progresso(atual: number | null, alvo: number): number | null {
  if (!isNum(atual) || !isNum(alvo) || alvo <= 0) return null;
  return Math.max(0, atual / alvo);
}

export function plural(n: number, um: string, varios: string): string {
  return n === 1 ? um : varios;
}
