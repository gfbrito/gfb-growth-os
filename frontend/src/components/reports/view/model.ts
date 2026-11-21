/**
 * Regras puras do relatório (sem JSX): quando uma seção/bloco tem dados, títulos e busca de métricas.
 * Importável pelo construtor (reports/builder/**) sem puxar componentes.
 */
import type { Metric, ReportBlock, ReportPayload, SecaoKey } from '../report.types';
import { SECOES } from '../report.types';

export type NotaFn = (secao: SecaoKey | 'geral') => React.ReactNode;

export const TITULO_SECAO: Record<SecaoKey, string> = {
  resumo: 'Resumo do mês',
  metas: 'Metas',
  vendas: 'Vendas',
  trafego: 'Tráfego pago',
  funil: 'Funil',
  instagram: 'Instagram',
  linha_do_tempo: 'Linha do tempo',
  entregas: 'Entregas do mês',
};

/** Seções grandes começam em página nova na impressão; as curtas só evitam ser cortadas ao meio. */
export const QUEBRA_PAGINA: Record<SecaoKey, boolean> = {
  resumo: true, metas: false, vendas: true, trafego: true, funil: false, instagram: true, linha_do_tempo: false, entregas: false,
};

export const isSecao = (r: string | undefined): r is SecaoKey => !!r && (SECOES as string[]).includes(r);

/** null = a fonte não existe neste mês (seção inteira some); false = existe mas está vazia; true = tem dados. */
export function estadoSecao(payload: ReportPayload, s: SecaoKey): boolean | null {
  switch (s) {
    case 'resumo': return payload.resumo.metricas.length > 0 || payload.resumo.destaques.length > 0;
    case 'metas': return payload.metas.itens.length > 0;
    case 'vendas': return payload.vendas === null ? null : true;
    case 'trafego': return payload.trafego === null ? null : true;
    case 'funil': return payload.funil === null ? null : payload.funil.etapas.length > 0;
    case 'instagram': return payload.instagram === null ? null : payload.instagram.contas.length > 0;
    case 'linha_do_tempo': return payload.linha_do_tempo.length > 0;
    case 'entregas': return payload.entregas.length > 0;
  }
}

export function temNota(payload: ReportPayload, secao: SecaoKey | 'geral'): boolean {
  return !!payload.notas[secao]?.texto.trim();
}

/** Procura a métrica de um bloco "metrica" pela ref "grupo.chave" (ex.: "trafego.ctr"). */
export function acharMetrica(payload: ReportPayload, ref: string | undefined): Metric | null {
  if (!ref) return null;
  const i = ref.indexOf('.');
  if (i < 0) return null;
  const grupo = ref.slice(0, i);
  const chave = ref.slice(i + 1);
  const lista = grupo === 'resumo' ? payload.resumo.metricas
    : grupo === 'vendas' ? payload.vendas?.metricas
      : grupo === 'trafego' ? payload.trafego?.metricas
        : undefined;
  return lista?.find((m) => m.chave === chave) ?? null;
}

/** Contas do Instagram de um bloco (ref = id ou username; sem ref = todas). */
export function contasIG(payload: ReportPayload, ref: string | undefined) {
  const contas = payload.instagram?.contas ?? [];
  return ref ? contas.filter((c) => c.id === ref || c.username === ref) : contas;
}

export function secaoDaNota(ref: string | undefined): SecaoKey | 'geral' {
  return isSecao(ref) ? ref : 'geral';
}

/**
 * O bloco tem o que mostrar? false = fonte ausente/vazia (no link público e para o cliente o bloco
 * some; na aba interna aparece "Sem dados neste mês").
 */
export function blocoTemDados(block: ReportBlock, payload: ReportPayload, renderNote?: NotaFn): boolean {
  const r = block.ref;
  switch (block.tipo) {
    case 'secao': return isSecao(r) && estadoSecao(payload, r) === true;
    case 'metrica': return acharMetrica(payload, r) !== null;
    case 'grafico':
      if (r === 'trafego.diario') return !!payload.trafego && payload.trafego.diario.length > 0;
      if (r === 'vendas.diario') return !!payload.vendas && payload.vendas.diario.length > 0;
      if (r === 'instagram.seguidores') return contasIG(payload, undefined).some((c) => c.seguidores_diario.length > 0);
      return false;
    case 'tabela':
      if (r === 'trafego.campanhas') return !!payload.trafego && payload.trafego.campanhas.length > 0;
      if (r === 'trafego.criativos') return !!payload.trafego && payload.trafego.criativos.length > 0;
      if (r === 'vendas.top_produtos') return !!payload.vendas && payload.vendas.top_produtos.length > 0;
      return false;
    case 'funil': return !!payload.funil && payload.funil.etapas.length > 0;
    case 'metas': return payload.metas.itens.length > 0;
    case 'destaques': return payload.resumo.destaques.length > 0;
    case 'linha_do_tempo': return payload.linha_do_tempo.length > 0;
    case 'entregas': return payload.entregas.length > 0;
    case 'instagram': return contasIG(payload, r).length > 0;
    case 'nota': return !!renderNote || temNota(payload, secaoDaNota(r));
    case 'titulo':
    case 'texto': return !!block.texto?.trim();
    default: return false;
  }
}

/** Título padrão do bloco quando `block.titulo` não foi preenchido (null = sem título). */
export function tituloPadrao(block: ReportBlock, payload: ReportPayload): string | null {
  const r = block.ref;
  switch (block.tipo) {
    case 'secao': return isSecao(r) ? TITULO_SECAO[r] : null;
    case 'grafico':
      return r === 'trafego.diario' ? 'Investimento e resultados por dia' : r === 'vendas.diario' ? 'Faturamento por dia' : r === 'instagram.seguidores' ? 'Curva de seguidores' : null;
    case 'tabela':
      return r === 'trafego.campanhas' ? 'Campanhas' : r === 'trafego.criativos' ? 'Criativos em destaque' : r === 'vendas.top_produtos' ? 'Produtos mais vendidos' : null;
    case 'funil': return TITULO_SECAO.funil;
    case 'metas': return TITULO_SECAO.metas;
    case 'destaques': return 'Destaques';
    case 'linha_do_tempo': return TITULO_SECAO.linha_do_tempo;
    case 'entregas': return TITULO_SECAO.entregas;
    case 'instagram': {
      const c = contasIG(payload, r);
      return c.length === 1 ? `Instagram @${c[0].username}` : TITULO_SECAO.instagram;
    }
    default: return null;
  }
}
