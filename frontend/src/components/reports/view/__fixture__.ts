/**
 * Payload de exemplo para desenvolver o ReportView isolado (ver preview.html).
 * Tem casos de borda de propósito: métrica sem dado, base 0 ("sem histórico"), sem ano anterior,
 * custo que cai (verde), etapa do funil sem dado, criativo sem miniatura, aviso de reprocessamento,
 * mês parcial, nota em uma seção e não em outras.
 * NÃO é usado em produção.
 */
import type { BoletimResponse, PostDTO } from '../../organic/organic.types';
import type { Metric, ReportLayout, ReportPayload } from '../report.types';

const m = (o: Partial<Metric> & Pick<Metric, 'chave' | 'rotulo' | 'valor'>): Metric => ({
  formato: 'numero', polaridade: 'maior_melhor', anterior: null, ano_anterior: null,
  ajuda: '', origem: 'pago', escopo: 'periodo', ...o,
});

function dias(n: number, f: (i: number) => number): { data: string; v: number }[] {
  return Array.from({ length: n }, (_, i) => ({ data: `2026-11-${String(i + 1).padStart(2, '0')}`, v: f(i) }));
}

const post: PostDTO = {
  id: 'p1', formato: 'REELS', mediaType: 'VIDEO', legenda: 'Bastidores da produção do novo sabor de pistache 🍨',
  permalink: null, timestamp: '2026-11-06T18:30:00Z', thumbnailUrl: null,
  reach: 18450, views: 32110, likes: 1210, comments: 84, saved: 311, shares: 156, totalInteractions: 1761,
  profileVisits: 402, follows: 97, avgWatchTimeS: 9.4, taxaEngajamento: 9.54, intencaoPorMil: 25.3,
  visitasPerfilPorMil: 21.8, seguidoresPorMil: 5.3, tema: 'Bastidores', temaManual: false, maturando: false,
  idadeHoras: 360, impulsionado: false, avisosPtPt: [],
};

export const boletimFixture: BoletimResponse = {
  mes: '2026-11', rotuloMes: 'novembro de 2026', perfil: 'friodoce.sorvetes',
  periodo: {
    key: 'este_mes', de: '2026-11-01', ate: '2026-11-20', label: '01/11/2026 a 20/11/2026',
    comparacao: { de: '2026-10-01', ate: '2026-10-20', label: '01/10/2026 a 20/10/2026' },
    cobertura: { diasComDados: 18, diasNoPeriodo: 20, primeiroDiaComDados: '2026-11-01' },
    incluiProvisorios: true,
  },
  kpis: {
    seguidores: { total: 12840, totalEm: '2026-11-20T23:45:00Z', ganhos: 512, perdidos: 141, saldo: 371, variacao: { tipo: 'pct', valor: 3 } },
    alcance: { valor: 84210, variacao: { tipo: 'pct', valor: 18.2 }, metodo: 'unico', medianaPorPost: 4120, nPosts: 14, concentracao: null },
    contasEngajadas: { valor: 6120, variacao: { tipo: 'pct', valor: -4.1 }, metodo: 'unico' },
    views: { valor: 151300, variacao: { tipo: 'pct', valor: 22.4 } },
    interacoes: { valor: 7340, variacao: { tipo: 'pct', valor: 9.8 } },
    taxaEngajamento: { valor: 8.72, variacao: { tipo: 'pp', valor: -0.4 }, metodo: 'unico' },
    foraDaBolhaPct: { valor: 61.5, variacao: { tipo: 'pp', valor: 3.1 }, metodo: 'unico' },
    toquesPerfil: { valor: 1980, variacao: null },
    taxaPorSeguidores: { valor: 2.31, variacao: { tipo: 'pp', valor: 0.2 }, baseSeguidores: 12650 },
    pago: null,
    motivoSemComparacao: null,
  },
  top3: [post],
  temaCampeao: { tema: 'Bastidores', medianaAlcance: 9120, n: 4 },
  motivoSemTema: null,
  semanas: { cumpridas: 1, completas: 2 },
  extras: {
    topAlcance: [],
    reels: { n: 6, viewsTotal: 98200, tempoMedioAssistidoS: 8.1, maisViews: post },
    stories: null,
    melhorHorario: { descricao: 'Quinta, das 18h às 21h', n: 22 },
    avisos: [],
  },
  emitidoEm: '2026-11-21T12:00:00Z',
};

const trafDiario = dias(20, (i) => 180 + ((i * 37) % 90));
const vendDiario = dias(20, (i) => (i % 6 === 5 ? 0 : 900 + ((i * 431) % 1600)));
const seg = dias(20, (i) => 12470 + Math.round(i * 18.5 + ((i * 7) % 11)));

export const reportFixture: ReportPayload = {
  versao: 1,
  cliente: { id: 'cli_1', nome: 'Frio Doce Sorvetes', logo_url: null },
  mes: '2026-11',
  rotulo_mes: 'novembro de 2026',
  periodo: { inicio: '2026-11-01', fim: '2026-11-20' },
  parcial: true,
  emitido_em: '2026-11-21T12:52:00Z',
  resumo: {
    metricas: [
      m({ chave: 'faturamento', rotulo: 'Faturamento', valor: 24890.4, formato: 'moeda', anterior: 21030, ano_anterior: 18950.5, origem: 'vendas', ajuda: 'Soma das vendas confirmadas no mês, já sem reembolsos e cancelamentos' }),
      m({ chave: 'investimento', rotulo: 'Investimento em anúncios', valor: 4630.12, formato: 'moeda', polaridade: 'neutro', anterior: 4410, ano_anterior: null, ajuda: 'Quanto foi gasto nos anúncios da Meta no mês' }),
      m({ chave: 'leads', rotulo: 'Leads', valor: 312, anterior: 287, ano_anterior: 0, ajuda: 'Pessoas que deixaram contato pelos anúncios' }),
      m({ chave: 'cpl', rotulo: 'Custo por lead', valor: 14.84, formato: 'moeda', polaridade: 'menor_melhor', anterior: 16.9, ano_anterior: 22.1, ajuda: 'Investimento dividido pelo número de leads. Quanto menor, melhor' }),
      m({ chave: 'roas', rotulo: 'ROAS real', valor: 5.38, formato: 'decimal', anterior: 4.77, ano_anterior: null, origem: 'misto', ajuda: 'Faturamento dividido pelo investimento em anúncios' }),
      m({ chave: 'seguidores', rotulo: 'Seguidores', valor: 12840, anterior: 12469, ano_anterior: 9100, origem: 'organico', escopo: 'total', ajuda: 'Total de seguidores do Instagram' }),
      m({ chave: 'custo_venda', rotulo: 'Custo por venda', valor: null, formato: 'moeda', polaridade: 'menor_melhor', anterior: 31.2, ano_anterior: null, origem: 'misto', ajuda: 'Investimento dividido pelas vendas atribuídas' }),
    ],
    destaques: [
      { tipo: 'positivo', secao: 'trafego', texto: 'O custo por lead caiu 12,2% em relação a outubro.' },
      { tipo: 'positivo', secao: 'vendas', texto: 'O faturamento subiu 18,4% em relação a outubro e 31,3% em relação a novembro de 2025.' },
      { tipo: 'negativo', secao: 'instagram', texto: 'As contas engajadas no Instagram caíram 4,1%.' },
      { tipo: 'neutro', secao: 'resumo', texto: 'O mês ainda está em andamento: os números até 20/11 podem mudar.' },
    ],
  },
  metas: {
    itens: [
      { rotulo: 'Faturamento do mês', formato: 'moeda', alvo: 40000, atual: 24890.4, esperado_ate_hoje: 26666, status: 'amarelo' },
      { rotulo: 'Leads no mês', formato: 'numero', alvo: 400, atual: 312, esperado_ate_hoje: 266, status: 'verde' },
      { rotulo: 'Verba de anúncios', formato: 'moeda', alvo: 6000, atual: 4630.12, esperado_ate_hoje: 4000, status: 'vermelho' },
      { rotulo: 'Custo por lead máximo', formato: 'moeda', alvo: 15, atual: null, esperado_ate_hoje: null, status: 'verde' },
    ],
  },
  vendas: {
    metricas: [
      m({ chave: 'faturamento', rotulo: 'Faturamento', valor: 24890.4, formato: 'moeda', anterior: 21030, ano_anterior: 18950.5, origem: 'vendas', ajuda: 'Vendas confirmadas no mês' }),
      m({ chave: 'pedidos', rotulo: 'Pedidos', valor: 214, anterior: 190, ano_anterior: 175, origem: 'vendas', ajuda: 'Número de vendas confirmadas' }),
      m({ chave: 'ticket', rotulo: 'Ticket médio', valor: 116.31, formato: 'moeda', anterior: 110.68, ano_anterior: 108.29, origem: 'vendas', ajuda: 'Faturamento dividido pelo número de pedidos' }),
      m({ chave: 'reembolsos', rotulo: 'Reembolsos', valor: 3, polaridade: 'menor_melhor', anterior: 5, ano_anterior: 0, origem: 'vendas', ajuda: 'Pedidos reembolsados, contestados ou cancelados' }),
    ],
    diario: vendDiario.map((d, i) => ({ data: d.data, valor: d.v, pedidos: d.v === 0 ? 0 : 6 + (i % 7) })),
    top_produtos: [
      { nome: 'Pote 2L Pistache', valor: 6120, pedidos: 51 },
      { nome: 'Kit Festa 10 sabores (entrega agendada com caixa térmica e colheres)', valor: 4980, pedidos: 12 },
      { nome: 'Picolé gourmet (caixa 12)', valor: 3215.5, pedidos: 43 },
    ],
    pendentes: 4,
  },
  trafego: {
    contas: [{ id: 'act_1', nome: 'Frio Doce - Principal' }],
    tipo_resultado: 'Leads',
    metricas: [
      m({ chave: 'investimento', rotulo: 'Investimento', valor: 4630.12, formato: 'moeda', polaridade: 'neutro', anterior: 4410, ajuda: 'Valor gasto nos anúncios' }),
      m({ chave: 'resultados', rotulo: 'Leads', valor: 312, anterior: 287, ajuda: 'Leads gerados pelos anúncios' }),
      m({ chave: 'cpr', rotulo: 'Custo por lead', valor: 14.84, formato: 'moeda', polaridade: 'menor_melhor', anterior: 16.9, ajuda: 'Investimento ÷ leads' }),
      m({ chave: 'alcance', rotulo: 'Alcance', valor: 98200, anterior: 91000, ajuda: 'Pessoas diferentes que viram os anúncios' }),
      m({ chave: 'impressoes', rotulo: 'Impressões', valor: 251300, anterior: 240100, ajuda: 'Vezes que os anúncios apareceram' }),
      m({ chave: 'frequencia', rotulo: 'Frequência', valor: 2.56, formato: 'decimal', polaridade: 'neutro', anterior: 2.64, ajuda: 'Impressões ÷ alcance' }),
      m({ chave: 'ctr', rotulo: 'CTR', valor: 1.84, formato: 'pct', anterior: 1.61, ano_anterior: 1.2, ajuda: 'Cliques no link ÷ impressões' }),
      m({ chave: 'cpc', rotulo: 'CPC', valor: 1.0, formato: 'moeda', polaridade: 'menor_melhor', anterior: 1.14, ajuda: 'Investimento ÷ cliques no link' }),
      m({ chave: 'cpm', rotulo: 'CPM', valor: 18.42, formato: 'moeda', polaridade: 'menor_melhor', anterior: 18.37, ajuda: 'Custo por mil impressões' }),
      m({ chave: 'cliques_link', rotulo: 'Cliques no link', valor: 4624, anterior: 3866, ajuda: 'Cliques que levaram ao site ou WhatsApp' }),
    ],
    diario: trafDiario.map((d, i) => ({ data: d.data, investimento: d.v, resultados: i === 3 ? 0 : 10 + ((i * 5) % 13) })),
    campanhas: [
      { id: 'c1', nome: '[LEADS] Encomendas de festa - Público quente', investimento: 2410.5, resultados: 188, custo_por_resultado: 12.82, ctr: 2.11 },
      { id: 'c2', nome: '[LEADS] Lookalike compradores 1%', investimento: 1650.2, resultados: 109, custo_por_resultado: 15.14, ctr: 1.52 },
      { id: 'c3', nome: '[ALCANCE] Lançamento pistache', investimento: 569.42, resultados: 15, custo_por_resultado: 37.96, ctr: null },
    ],
    criativos: [
      { key: 'k1', titulo: 'Vídeo bastidores pistache', tipo: 'Vídeo', thumb_key: 'th1', investimento: 1320, resultados: 104, custo_por_resultado: 12.69, ctr: 2.4 },
      { key: 'k2', titulo: 'Carrossel kit festa', tipo: 'Carrossel', thumb_key: null, investimento: 980.3, resultados: 71, custo_por_resultado: 13.81, ctr: 1.9 },
      { key: 'k3', titulo: 'Imagem promoção fim de semana com um título bem comprido para testar o corte', tipo: 'Imagem', thumb_key: 'quebrada', investimento: 610, resultados: 0, custo_por_resultado: null, ctr: 0.8 },
    ],
    aviso_reprocessamento: 'Os últimos 7 dias ainda podem mudar: a Meta reprocessa conversões atrasadas.',
  },
  funil: {
    etapas: [
      { chave: 'impressoes', rotulo: 'Impressões', valor: 251300, taxa_da_anterior: null, ajuda: 'Vezes que os anúncios apareceram' },
      { chave: 'cliques', rotulo: 'Cliques no link', valor: 4624, taxa_da_anterior: 1.84, ajuda: 'Cliques que saíram do anúncio' },
      { chave: 'leads', rotulo: 'Leads', valor: 312, taxa_da_anterior: 6.75, ajuda: 'Contatos recebidos' },
      { chave: 'qualificados', rotulo: 'Qualificados', valor: null, taxa_da_anterior: null, ajuda: 'Leads marcados como qualificados no CRM' },
      { chave: 'vendas', rotulo: 'Vendas', valor: 41, taxa_da_anterior: null, ajuda: 'Vendas atribuídas aos leads' },
    ],
  },
  instagram: {
    contas: [{ id: 'ig_1', username: 'friodoce.sorvetes', boletim: boletimFixture, seguidores_diario: seg.map((d) => ({ data: d.data, seguidores: d.v })) }],
  },
  linha_do_tempo: [
    { data: '2026-11-04', texto: 'Nova campanha de encomendas de festa no ar', origem: 'marco' },
    { data: '2026-11-12', texto: 'Orçamento diário aumentado de R$ 180 para R$ 250', origem: 'marco' },
    { data: '2026-11-08T14:20:00Z', texto: 'Landing page de kits revisada', origem: 'tarefa' },
  ],
  entregas: [
    { titulo: 'Calendário de posts de dezembro', concluida_em: '2026-11-18T19:00:00Z' },
    { titulo: '6 Reels editados', concluida_em: '2026-11-10T12:00:00Z' },
    { titulo: 'Landing page de kits revisada', concluida_em: '2026-11-08T14:20:00Z' },
  ],
  secoes_visiveis: ['resumo', 'metas', 'vendas', 'trafego', 'funil', 'instagram', 'linha_do_tempo', 'entregas'],
  notas: {
    geral: { texto: 'Mês forte em vendas puxado pelos kits de festa.\nEm dezembro vamos dobrar a verba da campanha de encomendas.', autor: 'Ana (GFB)', atualizado_em: '2026-11-21T11:30:00Z' },
    trafego: { texto: 'O dia 04 teve custo alto porque a campanha nova ainda estava em aprendizado.', autor: 'Ana (GFB)', atualizado_em: '2026-11-21T11:35:00Z' },
  },
  pode_editar: false,
  layout: null,
};

/** Mesmo payload sem tráfego, sem vendas e sem Instagram (cliente só com entregas). */
export const reportFixtureMinimo: ReportPayload = {
  ...reportFixture,
  parcial: false,
  vendas: null,
  trafego: null,
  funil: null,
  instagram: null,
  metas: { itens: [] },
  resumo: { metricas: [], destaques: [] },
  linha_do_tempo: [],
  notas: {},
};

/** Layout de exemplo para a grade do construtor (inclui refs inexistentes de propósito). */
export const layoutFixture: ReportLayout = {
  versao: 1,
  blocos: [
    { id: 'b1', tipo: 'titulo', texto: 'Visão geral', largura: 4 },
    { id: 'b2', tipo: 'metrica', ref: 'resumo.faturamento', largura: 1 },
    { id: 'b3', tipo: 'metrica', ref: 'trafego.ctr', largura: 1 },
    { id: 'b4', tipo: 'metrica', ref: 'resumo.cpl', largura: 1 },
    { id: 'b5', tipo: 'metrica', ref: 'trafego.nao_existe', largura: 1 },
    { id: 'b6', tipo: 'destaques', largura: 2 },
    { id: 'b7', tipo: 'metas', largura: 2 },
    { id: 'b8', tipo: 'grafico', ref: 'trafego.diario', largura: 4 },
    { id: 'b9', tipo: 'funil', largura: 2 },
    { id: 'b10', tipo: 'tabela', ref: 'vendas.top_produtos', largura: 2 },
    { id: 'b11', tipo: 'nota', ref: 'trafego', largura: 2 },
    { id: 'b12', tipo: 'texto', texto: 'Próximos passos:\n1. Dobrar a verba de encomendas\n2. Testar criativos de Natal', largura: 2 },
    { id: 'b13', tipo: 'tabela', ref: 'trafego.criativos', largura: 4, titulo: 'Os anúncios que mais trouxeram leads' },
    { id: 'b14', tipo: 'grafico', ref: 'instagram.seguidores', largura: 2 },
    { id: 'b15', tipo: 'entregas', largura: 2 },
  ],
};
