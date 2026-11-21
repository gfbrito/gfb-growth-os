/**
 * Catálogo de blocos do construtor de relatórios.
 *
 * - Com payload (prévia de um cliente/mês): oferece só o que existe nesse payload — métricas reais
 *   (chaves vindas de resumo/vendas/trafego.metricas), contas de Instagram reais, gráficos/tabelas cujas
 *   fontes não são null.
 * - Sem payload (modo modelo, antes de escolher um cliente) ou com `incluirSemDados`: lista estática
 *   completa, para montar modelos que servem a vários clientes.
 * Funções puras e determinísticas (a ordem segue a ordem do payload / da lista estática).
 */
import type { Metric, ReportBlock, ReportPayload, SecaoKey } from '../report.types';

export type GrupoCatalogo = 'Resumo' | 'Metas' | 'Vendas' | 'Tráfego' | 'Funil' | 'Instagram' | 'Linha do tempo e entregas' | 'Textos';
export const GRUPOS: GrupoCatalogo[] = ['Resumo', 'Metas', 'Vendas', 'Tráfego', 'Funil', 'Instagram', 'Linha do tempo e entregas', 'Textos'];

export interface ItemCatalogo {
  /** Chave estável do item (tipo + ref) — usada como key do React e no arrastar. */
  chave: string;
  grupo: GrupoCatalogo;
  rotulo: string;
  descricao: string;
  bloco: Omit<ReportBlock, 'id'>;
  /** Fonte do bloco sem dado no mês da prévia (só aparece com incluirSemDados). */
  semDados?: boolean;
}

export const ROTULO_SECAO: Record<SecaoKey, string> = {
  resumo: 'Resumo executivo',
  metas: 'Metas',
  vendas: 'Vendas',
  trafego: 'Tráfego pago',
  funil: 'Funil',
  instagram: 'Instagram',
  linha_do_tempo: 'Linha do tempo',
  entregas: 'Entregas do mês',
};

const GRUPO_SECAO: Record<SecaoKey, GrupoCatalogo> = {
  resumo: 'Resumo',
  metas: 'Metas',
  vendas: 'Vendas',
  trafego: 'Tráfego',
  funil: 'Funil',
  instagram: 'Instagram',
  linha_do_tempo: 'Linha do tempo e entregas',
  entregas: 'Linha do tempo e entregas',
};

type FonteMetrica = 'resumo' | 'vendas' | 'trafego';

/**
 * Métricas conhecidas para montar modelos sem payload. Chaves estáveis combinadas com o report-data (backend);
 * quando há payload, valem as chaves reais dele.
 */
export const METRICAS_ESTATICAS: Record<FonteMetrica, { chave: string; rotulo: string }[]> = {
  resumo: [
    { chave: 'investimento', rotulo: 'Investimento em anúncios' },
    { chave: 'resultados', rotulo: 'Resultados dos anúncios' },
    { chave: 'custo_por_resultado', rotulo: 'Custo por resultado' },
    { chave: 'leads', rotulo: 'Leads' },
    { chave: 'qualificados', rotulo: 'Leads qualificados' },
    { chave: 'custo_qualificado', rotulo: 'Custo por qualificado' },
    { chave: 'faturamento', rotulo: 'Faturamento' },
    { chave: 'vendas', rotulo: 'Vendas' },
    { chave: 'roas', rotulo: 'ROAS (receita ÷ investimento)' },
    { chave: 'custo_por_venda', rotulo: 'Custo por venda' },
    { chave: 'seguidores', rotulo: 'Seguidores no Instagram' },
    { chave: 'novos_seguidores', rotulo: 'Novos seguidores' },
    { chave: 'alcance_organico', rotulo: 'Alcance orgânico' },
  ],
  vendas: [
    { chave: 'faturamento', rotulo: 'Faturamento' },
    { chave: 'pedidos', rotulo: 'Pedidos' },
    { chave: 'ticket_medio', rotulo: 'Ticket médio' },
    { chave: 'reembolsos', rotulo: 'Reembolsos' },
  ],
  trafego: [
    { chave: 'investimento', rotulo: 'Investimento' },
    { chave: 'resultados', rotulo: 'Resultados' },
    { chave: 'custo_por_resultado', rotulo: 'Custo por resultado' },
    { chave: 'alcance', rotulo: 'Alcance' },
    { chave: 'impressoes', rotulo: 'Impressões' },
    { chave: 'frequencia', rotulo: 'Frequência' },
    { chave: 'cliques_link', rotulo: 'Cliques no link' },
    { chave: 'ctr', rotulo: 'CTR' },
    { chave: 'cpc', rotulo: 'CPC' },
    { chave: 'cpm', rotulo: 'CPM' },
    { chave: 'leads', rotulo: 'Leads (Meta)' },
    { chave: 'receita_meta', rotulo: 'Receita atribuída pela Meta' },
    { chave: 'roas_meta', rotulo: 'ROAS da Meta' },
    { chave: 'qualificados', rotulo: 'Leads qualificados' },
    { chave: 'custo_qualificado', rotulo: 'Custo por qualificado' },
  ],
};

const ROTULO_FONTE: Record<FonteMetrica, string> = { resumo: 'resumo', vendas: 'vendas', trafego: 'tráfego' };
const GRUPO_FONTE: Record<FonteMetrica, GrupoCatalogo> = { resumo: 'Resumo', vendas: 'Vendas', trafego: 'Tráfego' };

function item(grupo: GrupoCatalogo, rotulo: string, descricao: string, bloco: Omit<ReportBlock, 'id'>, semDados = false): ItemCatalogo {
  const it: ItemCatalogo = { chave: `${bloco.tipo}:${bloco.ref ?? ''}`, grupo, rotulo, descricao, bloco };
  if (semDados) it.semDados = true;
  return it;
}

function metricaItem(fonte: FonteMetrica, chave: string, rotulo: string, semDados = false): ItemCatalogo {
  return item(GRUPO_FONTE[fonte], rotulo, `Card com o número do mês e a variação (${ROTULO_FONTE[fonte]}).`, { tipo: 'metrica', ref: `${fonte}.${chave}`, largura: 1 }, semDados);
}

/** Lista estática completa (sem depender de dados). */
export function catalogoEstatico(): ItemCatalogo[] {
  return montar(null);
}

/**
 * Catálogo para o payload da prévia. `incluirSemDados`: acrescenta (marcados com semDados) os blocos
 * da lista estática cuja fonte não existe no mês — útil para deixar o layout pronto para meses futuros.
 */
export function construirCatalogo(payload: ReportPayload | null, opts: { incluirSemDados?: boolean } = {}): ItemCatalogo[] {
  if (!payload) return catalogoEstatico();
  const reais = montar(payload);
  if (!opts.incluirSemDados) return reais;
  const ja = new Set(reais.map((i) => i.chave));
  const extras = catalogoEstatico().filter((i) => !ja.has(i.chave)).map((i) => ({ ...i, semDados: true }));
  return ordenarPorGrupo([...reais, ...extras]);
}

function ordenarPorGrupo(lista: ItemCatalogo[]): ItemCatalogo[] {
  // sort estável: mantém a ordem interna de cada grupo
  return lista.map((it, i) => ({ it, i })).sort((a, b) => GRUPOS.indexOf(a.it.grupo) - GRUPOS.indexOf(b.it.grupo) || a.i - b.i).map((x) => x.it);
}

/** Agrupa para exibição (só grupos com itens, na ordem de GRUPOS). */
export function agruparCatalogo(lista: ItemCatalogo[]): { grupo: GrupoCatalogo; itens: ItemCatalogo[] }[] {
  return GRUPOS.map((grupo) => ({ grupo, itens: lista.filter((i) => i.grupo === grupo) })).filter((g) => g.itens.length > 0);
}

/** Filtro de busca sem acento/maiúsculas. */
export function filtrarCatalogo(lista: ItemCatalogo[], busca: string): ItemCatalogo[] {
  const q = semAcento(busca.trim());
  if (!q) return lista;
  return lista.filter((i) => semAcento(`${i.rotulo} ${i.descricao} ${i.grupo}`).includes(q));
}

function semAcento(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/** Rótulo legível de um bloco já no layout (para a lista, o painel e os anúncios de leitor de tela). */
export function rotuloDoBloco(b: Pick<ReportBlock, 'tipo' | 'ref' | 'titulo' | 'texto'>, payload: ReportPayload | null = null): string {
  if (b.titulo) return b.titulo;
  switch (b.tipo) {
    case 'secao':
      return `Seção: ${ROTULO_SECAO[b.ref as SecaoKey] ?? b.ref ?? '?'}`;
    case 'metrica': {
      const [fonte, chave] = (b.ref ?? '.').split('.') as [FonteMetrica, string];
      const real = payload ? metricasDe(payload, fonte).find((m) => m.chave === chave) : undefined;
      const est = METRICAS_ESTATICAS[fonte]?.find((m) => m.chave === chave);
      return real?.rotulo ?? est?.rotulo ?? chave ?? 'Métrica';
    }
    case 'grafico':
      return b.ref === 'trafego.diario' ? 'Gráfico diário de tráfego' : b.ref === 'vendas.diario' ? 'Gráfico diário de vendas' : 'Curva de seguidores';
    case 'tabela':
      return b.ref === 'trafego.campanhas' ? 'Top campanhas' : b.ref === 'trafego.criativos' ? 'Top criativos' : 'Top produtos';
    case 'funil':
      return 'Funil de conversão';
    case 'metas':
      return 'Metas do mês';
    case 'destaques':
      return 'Destaques automáticos';
    case 'linha_do_tempo':
      return 'Linha do tempo';
    case 'entregas':
      return 'Entregas do mês';
    case 'instagram': {
      if (!b.ref) return 'Instagram (todas as contas)';
      const conta = payload?.instagram?.contas.find((c) => c.id === b.ref);
      return conta ? `Instagram @${conta.username}` : 'Instagram (conta)';
    }
    case 'nota':
      return b.ref === 'geral' || !b.ref ? 'Comentário geral do analista' : `Comentário: ${ROTULO_SECAO[b.ref as SecaoKey] ?? b.ref}`;
    case 'titulo':
      return b.texto?.trim() ? `Título: ${b.texto.trim().slice(0, 40)}` : 'Título';
    case 'texto':
      return b.texto?.trim() ? `Texto: ${b.texto.trim().slice(0, 40)}` : 'Texto livre';
    default:
      return 'Bloco';
  }
}

function metricasDe(payload: ReportPayload, fonte: FonteMetrica): Metric[] {
  if (fonte === 'resumo') return payload.resumo?.metricas ?? [];
  if (fonte === 'vendas') return payload.vendas?.metricas ?? [];
  return payload.trafego?.metricas ?? [];
}

/** Monta a lista: payload null = estático completo; senão só o que o payload tem. */
function montar(p: ReportPayload | null): ItemCatalogo[] {
  const out: ItemCatalogo[] = [];
  const tem = {
    vendas: p ? p.vendas !== null : true,
    trafego: p ? p.trafego !== null : true,
    funil: p ? p.funil !== null : true,
    instagram: p ? p.instagram !== null && p.instagram.contas.length > 0 : true,
    metas: p ? p.metas.itens.length > 0 : true,
    destaques: p ? p.resumo.destaques.length > 0 : true,
    linha: p ? p.linha_do_tempo.length > 0 : true,
    entregas: p ? p.entregas.length > 0 : true,
  };
  const secao = (s: SecaoKey, ok: boolean) => {
    if (ok) out.push(item(GRUPO_SECAO[s], `Seção completa: ${ROTULO_SECAO[s]}`, 'A seção pronta inteira, como no relatório padrão.', { tipo: 'secao', ref: s, largura: 4 }));
  };
  const metricas = (fonte: FonteMetrica, ok: boolean) => {
    if (!ok) return;
    if (p) for (const m of metricasDe(p, fonte)) out.push(metricaItem(fonte, m.chave, m.rotulo));
    else for (const m of METRICAS_ESTATICAS[fonte]) out.push(metricaItem(fonte, m.chave, m.rotulo));
  };

  // Resumo
  secao('resumo', true);
  if (tem.destaques) out.push(item('Resumo', 'Destaques automáticos', 'Frases com o que mais mudou no mês.', { tipo: 'destaques', largura: 4 }));
  metricas('resumo', true);
  // Metas
  secao('metas', tem.metas);
  if (tem.metas) out.push(item('Metas', 'Metas com barra de progresso', 'Faturamento e metas de tráfego, com status.', { tipo: 'metas', largura: 2 }));
  // Vendas
  secao('vendas', tem.vendas);
  metricas('vendas', tem.vendas);
  if (tem.vendas) {
    out.push(item('Vendas', 'Gráfico diário de vendas', 'Faturamento e pedidos dia a dia.', { tipo: 'grafico', ref: 'vendas.diario', largura: 4 }));
    out.push(item('Vendas', 'Top produtos', 'Produtos que mais venderam no mês.', { tipo: 'tabela', ref: 'vendas.top_produtos', largura: 2 }));
  }
  // Tráfego
  secao('trafego', tem.trafego);
  metricas('trafego', tem.trafego);
  if (tem.trafego) {
    out.push(item('Tráfego', 'Gráfico diário de tráfego', 'Investimento e resultados dia a dia.', { tipo: 'grafico', ref: 'trafego.diario', largura: 4 }));
    out.push(item('Tráfego', 'Top campanhas', 'Campanhas com investimento e custo por resultado.', { tipo: 'tabela', ref: 'trafego.campanhas', largura: 2 }));
    out.push(item('Tráfego', 'Top criativos', 'Anúncios com miniatura e desempenho.', { tipo: 'tabela', ref: 'trafego.criativos', largura: 2 }));
  }
  // Funil
  secao('funil', tem.funil);
  if (tem.funil) out.push(item('Funil', 'Funil de conversão', 'Impressões → cliques → leads → vendas, com taxas.', { tipo: 'funil', largura: 4 }));
  // Instagram
  secao('instagram', tem.instagram);
  if (tem.instagram) {
    out.push(item('Instagram', 'Boletim do Instagram (todas as contas)', 'Números do perfil e das publicações.', { tipo: 'instagram', largura: 4 }));
    for (const c of p?.instagram?.contas ?? []) {
      out.push(item('Instagram', `Boletim de @${c.username}`, 'Só esta conta.', { tipo: 'instagram', ref: c.id, largura: 4 }));
    }
    out.push(item('Instagram', 'Curva de seguidores', 'Seguidores dia a dia.', { tipo: 'grafico', ref: 'instagram.seguidores', largura: 2 }));
  }
  // Linha do tempo e entregas
  secao('linha_do_tempo', tem.linha);
  if (tem.linha) out.push(item('Linha do tempo e entregas', 'Linha do tempo', 'Marcos e tarefas que explicam as variações.', { tipo: 'linha_do_tempo', largura: 2 }));
  secao('entregas', tem.entregas);
  if (tem.entregas) out.push(item('Linha do tempo e entregas', 'Entregas do mês', 'Tarefas concluídas pela equipe.', { tipo: 'entregas', largura: 2 }));
  // Textos (sempre)
  out.push(item('Textos', 'Título', 'Um título para separar partes do relatório.', { tipo: 'titulo', texto: 'Novo título', largura: 4 }));
  out.push(item('Textos', 'Texto livre', 'Parágrafo fixo (ex.: explicação para o cliente).', { tipo: 'texto', texto: 'Escreva aqui.', largura: 4 }));
  out.push(item('Textos', 'Comentário geral do analista', 'O comentário do mês escrito pela equipe.', { tipo: 'nota', ref: 'geral', largura: 4 }));
  const secaoComDados: Partial<Record<SecaoKey, boolean>> = { resumo: true, vendas: tem.vendas, trafego: tem.trafego, funil: tem.funil, instagram: tem.instagram };
  for (const s of ['resumo', 'vendas', 'trafego', 'funil', 'instagram'] as SecaoKey[]) {
    if (!secaoComDados[s]) continue;
    out.push(item('Textos', `Comentário sobre ${ROTULO_SECAO[s].toLowerCase()}`, 'Comentário do analista desta seção.', { tipo: 'nota', ref: s, largura: 2 }));
  }
  return out;
}
