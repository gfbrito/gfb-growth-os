import type { ResultadoInfo, ResultType, TrafficPeriodKey, TrafficPresetKey } from '../traffic.types';

export const TRAFFIC_PERIOD_LABELS: Record<TrafficPresetKey, string> = {
  hoje: 'Hoje', ontem: 'Ontem', '7d': '7 dias', '14d': '14 dias', '30d': '30 dias',
  este_mes: 'Este mês', mes_passado: 'Mês passado', '90d': '90 dias',
};

export const TRAFFIC_PERIOD_KEYS: TrafficPresetKey[] = ['hoje', 'ontem', '7d', '14d', '30d', 'este_mes', 'mes_passado', '90d'];

/** Where each result type comes from in Meta (plain Portuguese). */
const ORIGEM_RESULTADO: Record<ResultType, string> = {
  leads: 'leads de formulário instantâneo mais leads do site (pixel), como a Meta atribui',
  mensagens: 'conversas por mensagem iniciadas (WhatsApp, Messenger e Direct), contadas pela Meta em até 7 dias',
  compras: 'compras registradas pelo pixel ou pela API de conversões',
  cadastros: 'cadastros concluídos registrados pelo pixel',
  cliques: 'cliques no link do anúncio',
  alcance: 'pessoas alcançadas (contas únicas da Central de Contas), como a Meta mostra em campanhas de reconhecimento e alcance; o custo é por mil pessoas alcançadas',
};

export type TrafficKpiId =
  | 'investimento' | 'resultados' | 'custo_por_resultado' | 'ctr' | 'impressoes' | 'alcance' | 'frequencia'
  | 'cliques_link' | 'cpc' | 'cpm' | 'resultados_site' | 'custo_site' | 'receita' | 'roas';

export interface GlossEntry { label: string; tooltip: string }

const lower = (s: string) => s.toLocaleLowerCase('pt-BR');

/** Label + formula for each KPI, adapted to the account's result type. */
export function kpiInfo(id: TrafficKpiId, r: ResultadoInfo): GlossEntry {
  const res = lower(r.label);
  const escopo = `Considera só as campanhas cujo resultado é ${res}.`;
  switch (id) {
    case 'investimento':
      return { label: 'Investimento', tooltip: 'Soma do valor gasto em anúncios no período, em todas as campanhas da conta.' };
    case 'resultados':
      return { label: r.label, tooltip: `Total de ${res} no período: ${ORIGEM_RESULTADO[r.tipo]}. ${escopo}` };
    case 'custo_por_resultado':
      return { label: r.custo_label, tooltip: r.tipo === 'alcance'
        ? `${r.custo_label} = investimento ÷ pessoas alcançadas × 1.000, somando o período inteiro (não é a média dos dias). ${escopo}`
        : `${r.custo_label} = investimento ÷ ${res}, somando o período inteiro (não é a média dos dias). ${escopo}` };
    case 'ctr':
      return { label: 'CTR', tooltip: `CTR = cliques no link ÷ impressões. Mostra quantas pessoas que viram o anúncio clicaram para o destino. ${escopo}` };
    case 'impressoes':
      return { label: 'Impressões', tooltip: 'Quantas vezes os anúncios apareceram na tela, contando repetições, em toda a conta.' };
    case 'alcance':
      return { label: 'Alcance', tooltip: 'Pessoas únicas que viram pelo menos um anúncio no período, segundo a Meta. Não é a soma dos dias: cada pessoa conta uma vez.' };
    case 'frequencia':
      return { label: 'Frequência', tooltip: 'Frequência = impressões ÷ alcance: quantas vezes, em média, cada pessoa viu os anúncios no período.' };
    case 'cliques_link':
      return { label: 'Cliques no link', tooltip: 'Cliques que levam ao destino do anúncio (site, formulário, WhatsApp), em toda a conta. Curtidas e cliques no perfil não entram.' };
    case 'cpc':
      return { label: 'CPC', tooltip: 'CPC = investimento ÷ cliques no link, em toda a conta.' };
    case 'cpm':
      return { label: 'CPM', tooltip: `CPM = investimento ÷ impressões × 1.000: quanto custa aparecer mil vezes. ${escopo}` };
    case 'resultados_site':
      return { label: 'Leads do site', tooltip: 'Leads registrados pelo pixel no site (evento Lead), mostrados à parte dos formulários instantâneos.' };
    case 'custo_site':
      return { label: 'CPL do site', tooltip: 'CPL do site = investimento ÷ leads do site (pixel), somando o período inteiro.' };
    case 'receita':
      return { label: 'Receita', tooltip: 'Valor das compras atribuídas aos anúncios, informado pelo pixel ou pela API de conversões.' };
    case 'roas':
      return { label: 'ROAS', tooltip: 'ROAS = receita ÷ investimento das campanhas de compras. 3,0 quer dizer que cada R$ 1 investido voltou R$ 3 em vendas.' };
  }
}

/** Card-level explanations used by the overview. */
export function cardInfo(r: ResultadoInfo) {
  const res = lower(r.label);
  return {
    atencao: 'O que pede ação agora, do mais grave para o mais leve. As regras olham os últimos 7 dias, o ritmo de hoje e as metas do mês.',
    diario: `Barras: investimento de cada dia. Linha: ${r.custo_label} do dia (investimento ÷ ${res}). Faixa sombreada: onde o ${r.custo_label} de 7 dias costuma variar só por acaso (intervalo de Poisson de 80% sobre os ${res} dos últimos 7 dias). Um ponto fora da faixa sugere mudança real, não sorte.`,
    ritmo: 'Gasto de hoje (ao vivo) ÷ soma dos orçamentos diários das campanhas e conjuntos ativos que estão veiculando. A marca mostra quanto do dia já passou; estar dentro de ±15 pontos dela é estar no ritmo.',
    decomposicao: `${r.custo_label} = CPM ÷ (1.000 × CTR × conversão), em que conversão = ${res} ÷ cliques no link. A contribuição de cada fator é a parte da variação do ${r.custo_label} (em escala logarítmica) explicada por ele, comparando com o período anterior.`,
    mapaCalor: r.tipo === 'leads'
      ? 'Leads de formulário pelo horário em que foram criados, por dia da semana e faixa de 3 horas (horário de Brasília). Leads do site não entram.'
      : `${r.label} por dia da semana e faixa de 3 horas (horário de Brasília), segundo o recorte por hora da Meta.`,
    mensal: `Investimento de cada mês (barras, conta inteira) e ${r.custo_label} do mês (linha), até 24 meses. O mês atual ainda está em andamento. Nos meses com dados por campanha, o custo considera só as campanhas de ${r.label.toLowerCase()}, como os indicadores; nos meses mais antigos só existe o total da conta (investimento da conta toda ÷ ${r.label.toLowerCase()}), por isso pode ficar acima. A tabela abaixo separa o custo por tipo de resultado.`,
    mesAtual: `Projeção = valor até agora ÷ dias passados × dias do mês. Compara o investimento com a verba do mês e os ${res} com a meta do mês, definidas em Configurações ou no cadastro do cliente.`,
    lacunas: 'Dias sem dado baixado da Meta. Os totais desses dias ficam de fora até a próxima sincronização completar.',
  };
}

export const DIAS_CURTOS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
export const DIAS_LONGOS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
export const FAIXAS_3H = ['00–03h', '03–06h', '06–09h', '09–12h', '12–15h', '15–18h', '18–21h', '21–24h'];
