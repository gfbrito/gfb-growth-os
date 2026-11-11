/**
 * KPIs do orgânico calculados para o período escolhido na tela, a partir do
 * histórico diário e das publicações gravados pela sincronização.
 */
import type { OrganicKpis, IgMidia } from "./organic.types.js";
import type { OrganicStoreData } from "./organic.store.js";

const TZ_OFFSET_H = -3; // America/Sao_Paulo

export interface PeriodRange {
  from: string; // YYYY-MM-DD (inclusivo)
  to: string; // YYYY-MM-DD (inclusivo)
  prevFrom: string;
  prevTo: string;
  label: string;
  prevLabel: string;
}

function today(): string {
  return new Date(Date.now() + TZ_OFFSET_H * 3600_000).toISOString().slice(0, 10);
}
function addDays(d: string, n: number): string {
  const x = new Date(`${d}T12:00:00.000Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}
function diffDays(a: string, b: string): number {
  return Math.round((new Date(`${b}T12:00:00Z`).getTime() - new Date(`${a}T12:00:00Z`).getTime()) / 86400_000);
}
const fmt = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;

export function resolvePeriod(periodo: string | undefined, earliest?: string): PeriodRange {
  const t = today();
  let from: string;
  let to: string = t;
  switch (periodo) {
    case "hoje":
      from = t;
      break;
    case "ontem":
      from = to = addDays(t, -1);
      break;
    case "7d":
      from = addDays(t, -6);
      break;
    case "este_mes":
      from = `${t.slice(0, 8)}01`;
      break;
    case "mes_passado": {
      const primeiroDesteMes = `${t.slice(0, 8)}01`;
      to = addDays(primeiroDesteMes, -1);
      from = `${to.slice(0, 8)}01`;
      break;
    }
    case "todo":
      from = earliest && earliest < t ? earliest : addDays(t, -29);
      break;
    case "30d":
    default:
      from = addDays(t, -29);
  }
  const len = diffDays(from, to) + 1;
  const prevTo = addDays(from, -1);
  const prevFrom = addDays(prevTo, -(len - 1));
  return {
    from,
    to,
    prevFrom,
    prevTo,
    label: from === to ? fmt(from) : `${fmt(from)} a ${fmt(to)}`,
    prevLabel: prevFrom === prevTo ? fmt(prevFrom) : `${fmt(prevFrom)} a ${fmt(prevTo)}`,
  };
}

/** Data (YYYY-MM-DD, Brasília) de um timestamp ISO da Meta. */
export function brtDate(iso: string): string {
  return new Date(new Date(iso).getTime() + TZ_OFFSET_H * 3600_000).toISOString().slice(0, 10);
}

export function midiasNoPeriodo(midias: IgMidia[], r: Pick<PeriodRange, "from" | "to">): IgMidia[] {
  return midias.filter((m) => {
    const d = brtDate(m.timestamp);
    return d >= r.from && d <= r.to;
  });
}

function mediana(vals: number[]): number {
  if (!vals.length) return 0;
  const s = [...vals].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

function variacaoBruta(atual: number, anterior: number): number | undefined {
  if (!anterior) return undefined;
  return Number((((atual - anterior) / anterior) * 100).toFixed(1));
}

function somar(data: OrganicStoreData, from: string, to: string) {
  const dias = (data.historicoDiario as any[]).filter((d) => d.data >= from && d.data <= to);
  const s = (k: string) => dias.reduce((acc, d) => acc + (Number(d[k]) || 0), 0);
  const alcance = s("alcance");
  // % fora da bolha ponderado pelo alcance de cada dia
  const naoSeg = dias.reduce((acc, d) => acc + ((Number(d.alcance) || 0) * (Number(d.foraDaBolhaPct) || 0)) / 100, 0);
  return {
    dias: dias.length,
    alcance,
    views: s("views"),
    interacoes: s("interacoes"),
    contasEngajadas: s("contasEngajadas"),
    cliquesBio: s("cliquesBio"),
    ganhos: s("novosSeguidores"),
    perdidos: s("perdidos"),
    foraDaBolhaPct: alcance > 0 ? Number(((naoSeg / alcance) * 100).toFixed(1)) : 0,
  };
}

export function computeKpis(data: OrganicStoreData, r: PeriodRange): OrganicKpis {
  const a = somar(data, r.from, r.to);
  const p = somar(data, r.prevFrom, r.prevTo);
  // Só compara se o período anterior tiver histórico suficiente (≥ 80% dos dias);
  // senão a variação fica distorcida (ex: +6000% contra 1 dia de dados).
  const diasPeriodo = diffDays(r.prevFrom, r.prevTo) + 1;
  const comparavel = p.dias >= Math.ceil(diasPeriodo * 0.8);
  const variacao = (atual: number, anterior: number) => (comparavel ? variacaoBruta(atual, anterior) : undefined);
  const posts = midiasNoPeriodo(data.midias, r);
  const alcancePosts = posts.map((m) => m.reach || 0);
  const totalAlcancePosts = alcancePosts.reduce((x, y) => x + y, 0);
  const maior = Math.max(0, ...alcancePosts);
  const concentracao =
    posts.length >= 3 && totalAlcancePosts > 0 && maior / totalAlcancePosts >= 0.4
      ? `${Math.round((maior / totalAlcancePosts) * 100)}% do alcance dos posts veio de 1 publicação`
      : undefined;
  const taxa = a.alcance > 0 ? Number(((a.interacoes / a.alcance) * 100).toFixed(2)) : 0;
  const taxaAnt = p.alcance > 0 ? (p.interacoes / p.alcance) * 100 : 0;

  return {
    seguidores: {
      total: data.followersCount,
      ganhos: a.ganhos,
      perdidos: a.perdidos,
      saldo: a.ganhos - a.perdidos,
      variacaoPct: variacao(a.ganhos - a.perdidos, p.ganhos - p.perdidos),
    },
    alcance: {
      valor: a.alcance,
      medianaPorPost: mediana(alcancePosts),
      concentracaoAlerta: concentracao,
      variacaoPct: variacao(a.alcance, p.alcance),
    },
    views: { valor: a.views, variacaoPct: variacao(a.views, p.views) },
    contasEngajadas: { valor: a.contasEngajadas, variacaoPct: variacao(a.contasEngajadas, p.contasEngajadas) },
    interacoes: { valor: a.interacoes, variacaoPct: variacao(a.interacoes, p.interacoes) },
    taxaEngajamento: { valor: taxa, variacaoPct: variacao(taxa, taxaAnt) },
    foraDaBolhaPct: { valor: a.foraDaBolhaPct, variacaoPct: variacao(a.foraDaBolhaPct, p.foraDaBolhaPct) },
    cliquesBio: { valor: a.cliquesBio, variacaoPct: variacao(a.cliquesBio, p.cliquesBio) },
  };
}

export function historicoNoPeriodo(data: OrganicStoreData, r: PeriodRange) {
  return data.historicoDiario.filter((d) => d.data >= r.from && d.data <= r.to);
}
