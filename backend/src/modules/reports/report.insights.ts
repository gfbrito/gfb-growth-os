/**
 * Destaques automáticos do relatório (regras determinísticas, sem IA): 3 a 6 frases em pt-BR,
 * da mais relevante para a menos relevante. Puro: recebe as métricas e metas já calculadas.
 */
import type { Formato, Insight, Metric, SecaoKey } from "./report.types.js";
import { nomeMesRelativo, prevMonthOf, sameMonthLastYear, sentido, variacaoPct } from "./report.metrics.js";
import type { MetaAvaliada } from "./report.metrics.js";

/** Variação mínima (em %) para virar destaque. */
export const LIMIAR_VARIACAO = 10;
/** Variação mínima (em %) contra o mesmo mês do ano anterior (só quando não há destaque do mês anterior). */
export const LIMIAR_ANO = 20;
/** Contagens pequenas (ex.: 2 → 3 vendas) não viram destaque de variação. */
export const MIN_CONTAGEM = 10;
export const MAX_DESTAQUES = 6;
export const MIN_DESTAQUES = 3;

/** Como a métrica entra na frase: "o custo por lead", "os leads", "as vendas". */
export interface Sujeito { texto: string; plural: boolean }

const SUJEITOS: Record<string, Sujeito> = {
  investimento: { texto: "o investimento em anúncios", plural: false },
  leads: { texto: "os leads", plural: true },
  qualificados: { texto: "os leads qualificados", plural: true },
  custo_qualificado: { texto: "o custo por lead qualificado", plural: false },
  faturamento: { texto: "o faturamento", plural: false },
  vendas: { texto: "as vendas", plural: true },
  pedidos: { texto: "os pedidos", plural: true },
  ticket_medio: { texto: "o ticket médio", plural: false },
  roas: { texto: "o retorno sobre o investimento (ROAS)", plural: false },
  custo_por_venda: { texto: "o custo por venda", plural: false },
  seguidores: { texto: "o número de seguidores", plural: false },
  novos_seguidores: { texto: "os novos seguidores", plural: true },
  alcance_organico: { texto: "o alcance no Instagram", plural: false },
};

/** Peso de cada métrica na ordem dos destaques (as de dinheiro e resultado primeiro). */
const PESO: Record<string, number> = {
  faturamento: 1.5,
  custo_por_resultado: 1.4,
  resultados: 1.3,
  roas: 1.3,
  custo_por_venda: 1.2,
  vendas: 1.2,
  leads: 1.2,
  qualificados: 1.1,
  custo_qualificado: 1.1,
  investimento: 0.9,
  novos_seguidores: 0.9,
  alcance_organico: 0.8,
  seguidores: 0.7,
};

const SECAO_DA_ORIGEM: Record<Metric["origem"], SecaoKey> = {
  pago: "trafego",
  organico: "instagram",
  vendas: "vendas",
  crm: "funil",
  misto: "resumo",
};

export function fmtValor(v: number, formato: Formato): string {
  switch (formato) {
    case "moeda":
      // espaço comum no lugar do não separável do Intl (texto vai para WhatsApp/e-mail)
      return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v).replace(/\u00a0/g, " ");
    case "numero":
      return new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 0 }).format(v);
    case "pct":
      return `${new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 }).format(v)}%`;
    case "decimal":
      return new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v);
  }
}

const cap = (s: string) => (s ? s.charAt(0).toLocaleUpperCase("pt-BR") + s.slice(1) : s);
const pctTxt = (v: number) => `${Math.round(Math.abs(v))}%`;

function sujeitoDe(m: Metric, extra?: Record<string, Sujeito>): Sujeito {
  return extra?.[m.chave] ?? SUJEITOS[m.chave] ?? { texto: `o indicador "${m.rotulo}"`, plural: false };
}

function verbo(s: Sujeito, subiu: boolean): string {
  if (subiu) return s.plural ? "subiram" : "subiu";
  return s.plural ? "caíram" : "caiu";
}

export interface CriativoDestaque {
  titulo: string;
  resultados: number;
  custo_por_resultado: number | null;
  /** "leads", "conversas"... */
  label_plural: string;
  /** "lead", "conversa"... */
  label_singular: string;
}

export interface PostDestaque {
  alcance: number;
  /** "Reels", "Carrossel", "Imagem"... */
  formato: string | null;
}

export interface DestaquesInput {
  mes: string;
  parcial: boolean;
  metricas: Metric[];
  metas: MetaAvaliada[];
  /** Sujeitos das métricas de nome variável (resultados, custo_por_resultado). */
  sujeitos?: Record<string, Sujeito>;
  melhorCriativo?: CriativoDestaque | null;
  melhorPost?: PostDestaque | null;
}

interface Candidato { score: number; ordem: number; insight: Insight }

function contagemPequena(m: Metric, a: number, b: number): boolean {
  // contagem pequena: 2 → 3 vendas é "+50%" mas não é notícia
  return m.formato === "numero" && Math.max(Math.abs(a), Math.abs(b)) < MIN_CONTAGEM;
}

/** Destaques do mês, ordenados por relevância (MIN_DESTAQUES..MAX_DESTAQUES quando há dado para isso). */
export function buildDestaques(i: DestaquesInput): Insight[] {
  const out: Candidato[] = [];
  let ordem = 0;
  const push = (score: number, insight: Insight) => out.push({ score, ordem: ordem++, insight });
  const nomeAnterior = nomeMesRelativo(prevMonthOf(i.mes), i.mes);
  const nomeAno = nomeMesRelativo(sameMonthLastYear(i.mes), i.mes);
  const refAnterior = i.parcial ? `aos mesmos dias de ${nomeAnterior}` : `a ${nomeAnterior}`;
  const refAno = i.parcial ? `os mesmos dias de ${nomeAno}` : nomeAno;

  // 1) Variações relevantes contra o mês anterior (ou, sem ela, contra o mesmo mês do ano anterior)
  for (const m of i.metricas) {
    if (m.valor == null || m.polaridade === "neutro") continue;
    const peso = PESO[m.chave] ?? 1;
    const s = sujeitoDe(m, i.sujeitos);
    const vM = variacaoPct(m.valor, m.anterior);
    if (vM != null && Math.abs(vM) >= LIMIAR_VARIACAO && !contagemPequena(m, m.valor, m.anterior!)) {
      const dir = sentido(m.polaridade, vM);
      push(Math.min(Math.abs(vM), 200) * peso, {
        tipo: dir === "melhor" ? "positivo" : dir === "pior" ? "negativo" : "neutro",
        secao: SECAO_DA_ORIGEM[m.origem],
        texto: `${cap(s.texto)} ${verbo(s, vM > 0)} ${pctTxt(vM)} em relação ${refAnterior}.`,
      });
      continue;
    }
    const vA = variacaoPct(m.valor, m.ano_anterior);
    if (vA != null && Math.abs(vA) >= LIMIAR_ANO && !contagemPequena(m, m.valor, m.ano_anterior!)) {
      const dir = sentido(m.polaridade, vA);
      push(Math.min(Math.abs(vA), 200) * peso * 0.6, {
        tipo: dir === "melhor" ? "positivo" : dir === "pior" ? "negativo" : "neutro",
        secao: SECAO_DA_ORIGEM[m.origem],
        texto: `Na comparação com ${refAno}, ${s.texto} ${verbo(s, vA > 0)} ${pctTxt(vA)}.`,
      });
    }
  }

  // 2) Metas batidas / perdidas / fora do ritmo
  for (const mt of i.metas) {
    const peso = /faturamento/i.test(mt.rotulo) ? 1.5 : 1.2;
    const alvo = fmtValor(mt.alvo, mt.formato);
    const rot = mt.rotulo.toLocaleLowerCase("pt-BR");
    if (mt.atual == null) continue;
    const atual = fmtValor(mt.atual, mt.formato);
    if (mt.tipo === "teto") {
      if (mt.status === "verde") push(100 * peso, { tipo: "positivo", secao: "metas", texto: `${cap(rot)} ficou dentro da meta: ${atual} (meta de até ${alvo}).` });
      else if (mt.status === "vermelho") push(110 * peso, { tipo: "negativo", secao: "metas", texto: `${cap(rot)} passou da meta: ${atual}, acima do limite de ${alvo}.` });
      else push(50 * peso, { tipo: "neutro", secao: "metas", texto: `${cap(rot)} ficou um pouco acima da meta: ${atual} (meta de até ${alvo}).` });
      continue;
    }
    const pct = mt.alvo > 0 ? Math.round((mt.atual / mt.alvo) * 100) : null;
    if (pct == null) continue;
    if (mt.tipo === "orcamento") {
      if (mt.status === "vermelho") {
        const ref = mt.esperado_ate_hoje ?? mt.alvo;
        const acima = mt.atual > ref;
        push(70, {
          tipo: "negativo",
          secao: "metas",
          texto: i.parcial
            ? `O investimento está ${acima ? "acima" : "abaixo"} do ritmo da verba do mês: ${atual} até agora (${pct}% de ${alvo}).`
            : `O investimento ficou ${acima ? "acima" : "abaixo"} da verba do mês: ${atual} de ${alvo} (${pct}%).`,
        });
      }
      continue;
    }
    if (!i.parcial) {
      if (mt.atual >= mt.alvo) push(120 * peso, { tipo: "positivo", secao: "metas", texto: `Meta de ${rot} batida: ${atual} de ${alvo} (${pct}%).` });
      else push((mt.status === "vermelho" ? 110 : 60) * peso, {
        tipo: mt.status === "vermelho" ? "negativo" : "neutro",
        secao: "metas",
        texto: `${cap(rot)} ficou em ${pct}% da meta: ${atual} de ${alvo}.`,
      });
    } else if (mt.atual >= mt.alvo) {
      push(120 * peso, { tipo: "positivo", secao: "metas", texto: `Meta de ${rot} já batida no mês: ${atual} de ${alvo} (${pct}%).` });
    } else if (mt.esperado_ate_hoje != null && mt.esperado_ate_hoje > 0) {
      const esp = Math.round((mt.esperado_ate_hoje / mt.alvo) * 100);
      if (mt.status === "verde") push(70 * peso, { tipo: "positivo", secao: "metas", texto: `${cap(rot)} está no ritmo da meta: ${pct}% do alvo até agora (o esperado para hoje era ${esp}%).` });
      else push((mt.status === "vermelho" ? 100 : 55) * peso, {
        tipo: mt.status === "vermelho" ? "negativo" : "neutro",
        secao: "metas",
        texto: `${cap(rot)} está abaixo do ritmo da meta: ${pct}% do alvo até agora, quando o esperado para hoje era ${esp}%.`,
      });
    }
  }

  // 3) Melhor criativo e melhor post
  const c = i.melhorCriativo;
  if (c && c.resultados > 0 && c.titulo.trim()) {
    const custo = c.custo_por_resultado != null ? ` a ${fmtValor(c.custo_por_resultado, "moeda")} cada` : "";
    const n = fmtValor(c.resultados, "numero");
    push(80, {
      tipo: "positivo",
      secao: "trafego",
      texto: `O criativo que mais trouxe ${c.label_plural} foi “${c.titulo.trim().slice(0, 80)}”: ${n} ${c.resultados === 1 ? c.label_singular : c.label_plural}${custo}.`,
    });
  }
  const p = i.melhorPost;
  if (p && p.alcance > 0) {
    const fmt = p.formato ? ` (${p.formato.toLocaleLowerCase("pt-BR")})` : "";
    push(50, { tipo: "positivo", secao: "instagram", texto: `A publicação de maior alcance do mês${fmt} chegou a ${fmtValor(p.alcance, "numero")} contas.` });
  }

  // 4) Completa com fatos neutros do mês quando houver poucos destaques (só até chegar a MIN_DESTAQUES)
  if (out.length < MIN_DESTAQUES) {
    const by = new Map(i.metricas.map((m) => [m.chave, m]));
    const fat = by.get("faturamento");
    const vendas = by.get("vendas");
    const inv = by.get("investimento");
    const res = by.get("resultados");
    const seg = by.get("seguidores");
    const fatos: Insight[] = [];
    if (fat?.valor != null) {
      const v = vendas?.valor != null ? ` em ${fmtValor(vendas.valor, "numero")} ${vendas.valor === 1 ? "venda" : "vendas"}` : "";
      fatos.push({ tipo: "neutro", secao: "vendas", texto: `O faturamento do mês${i.parcial ? " até agora" : ""} foi de ${fmtValor(fat.valor, "moeda")}${v}.` });
    }
    if (inv?.valor != null && inv.valor > 0) {
      const r = res?.valor != null ? `, com ${fmtValor(res.valor, "numero")} ${res.rotulo.toLocaleLowerCase("pt-BR")}` : "";
      fatos.push({ tipo: "neutro", secao: "trafego", texto: `Foram investidos ${fmtValor(inv.valor, "moeda")} em anúncios${r}.` });
    }
    if (seg?.valor != null) fatos.push({ tipo: "neutro", secao: "instagram", texto: `O Instagram terminou o período com ${fmtValor(seg.valor, "numero")} seguidores.` });
    for (const [k, f] of fatos.entries()) if (out.length < MIN_DESTAQUES) push(5 - k, f);
  }

  return out
    .sort((a, b) => b.score - a.score || a.ordem - b.ordem)
    .slice(0, MAX_DESTAQUES)
    .map((c2) => c2.insight);
}
