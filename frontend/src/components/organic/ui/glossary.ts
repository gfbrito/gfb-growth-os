import type { MetodoAlcance } from '../organic.types';

export type KpiId = 'seguidores' | 'alcance' | 'medianaPorPost' | 'contasEngajadas' | 'views' | 'interacoes' | 'taxaEngajamento' | 'foraDaBolhaPct' | 'toquesPerfil'
  | 'taxaEngajamentoPost' | 'intencaoPorMil' | 'visitasPerfilPorMil' | 'seguidoresPorMil' | 'indiceAlcance' | 'maturando'
  | 'seguidoresPorMilConta' | 'toquesPerfilPorMilConta' | 'postsAcimaDoNormal' | 'pctRespondidos' | 'medianaPrimeiraResposta'
  | 'pctRespondidosEm2h' | 'retencaoStory' | 'taxaSaidaStory' | 'avgWatch' | 'melhorHorario' | 'comparacaoFormato' | 'curvaSeguidores' | 'candidatosAnuncio';

type Entry = { label: string; tooltip: string; labelSomaDiaria?: string; tooltipSomaDiaria?: string };

/** Texts exactly from contract §4. */
export const GLOSSARY: Record<KpiId, Entry> = {
  seguidores: {
    label: 'Seguidores',
    tooltip: 'Total de seguidores no fim do período. Abaixo: novos, quem deixou de seguir e o saldo.',
  },
  alcance: {
    label: 'Contas alcançadas',
    tooltip: 'Contas únicas que viram qualquer conteúdo seu no período (posts, reels, stories e anúncios). Cada conta conta uma vez.',
    labelSomaDiaria: 'Alcance diário somado',
    tooltipSomaDiaria: 'Soma do alcance de cada dia. A mesma conta alcançada em dias diferentes é contada de novo.',
  },
  medianaPorPost: {
    label: 'Mediana por post',
    tooltip: 'Alcance típico de uma publicação do período (metade teve mais, metade menos). O alcance de cada post é de vida inteira.',
  },
  contasEngajadas: {
    label: 'Contas engajadas',
    tooltip: 'Contas únicas que interagiram com seu conteúdo no período.',
    labelSomaDiaria: 'Contas engajadas (soma diária)',
    tooltipSomaDiaria: 'Soma diária; a mesma conta pode ser contada em mais de um dia.',
  },
  views: {
    label: 'Visualizações',
    tooltip: 'Exibições do conteúdo, com repetições, incluindo anúncios.',
  },
  interacoes: {
    label: 'Interações',
    tooltip: 'Curtidas, comentários, salvamentos, compartilhamentos e respostas no período, em todo o conteúdo da conta, inclusive posts antigos.',
  },
  taxaEngajamento: {
    label: 'Taxa de engajamento',
    tooltip: 'Interações ÷ contas alcançadas no período. Não é a mediana dos posts.',
    labelSomaDiaria: 'Taxa de engajamento',
    tooltipSomaDiaria: 'Interações ÷ alcance diário somado no período. Não é a mediana dos posts.',
  },
  foraDaBolhaPct: {
    label: 'Alcance fora dos seguidores',
    tooltip: 'Parte das contas alcançadas que ainda não seguem você. Inclui alcance de anúncios.',
  },
  toquesPerfil: {
    label: 'Toques em links e botões do perfil',
    tooltip: 'Toques nos botões de contato do perfil (ligar, e-mail, endereço) e links, segundo a Meta. Cliques no link do site da bio podem não ser contados.',
  },
  taxaEngajamentoPost: {
    label: 'Taxa de engajamento do post',
    tooltip: 'Interações do post ÷ contas alcançadas por ele.',
  },
  intencaoPorMil: {
    label: 'Salvos + compartilhamentos por mil',
    tooltip: 'Quantas contas a cada mil alcançadas salvaram ou enviaram o post. É o principal sinal de intenção de compra.',
  },
  visitasPerfilPorMil: {
    label: 'Visitas ao perfil por mil',
    tooltip: 'Visitas ao perfil geradas pelo post a cada mil contas alcançadas (Meta não fornece para Reels).',
  },
  seguidoresPorMil: {
    label: 'Seguidores por mil',
    tooltip: 'Novos seguidores gerados pelo post a cada mil contas alcançadas.',
  },
  indiceAlcance: {
    label: 'Índice de alcance',
    tooltip: '1,0 = alcance normal para o formato; 1,5 = 50% acima.',
  },
  maturando: {
    label: 'Em maturação',
    tooltip: 'Posts novos ainda acumulam alcance; ficam fora do ranking até completar 72 h (Reels: 7 dias).',
  },
  seguidoresPorMilConta: {
    label: 'Novos seguidores por mil contas alcançadas',
    tooltip: 'Seguidores ganhos a cada mil contas alcançadas no período.',
  },
  toquesPerfilPorMilConta: {
    label: 'Toques no perfil por mil contas alcançadas',
    tooltip: 'Toques em links e botões do perfil a cada mil contas alcançadas no período.',
  },
  postsAcimaDoNormal: {
    label: 'Posts acima do seu normal',
    tooltip: 'Percentual das publicações do período com salvos + compartilhamentos por mil acima da mediana dos seus posts nos 90 dias anteriores.',
  },
  pctRespondidos: {
    label: 'Comentários respondidos',
    tooltip: 'Comentários de outras pessoas que já têm resposta (do perfil no Instagram ou marcados no painel).',
  },
  medianaPrimeiraResposta: {
    label: 'Tempo mediano até a 1ª resposta',
    tooltip: 'Mediana do tempo entre o comentário e a primeira resposta do perfil, só em comentários respondidos. Marcações manuais não entram.',
  },
  pctRespondidosEm2h: {
    label: 'Respondidos em até 2 h',
    tooltip: 'Comentários de terceiros respondidos em até 2 horas.',
  },
  retencaoStory: {
    label: 'Retenção da sequência',
    tooltip: 'Das contas que viram o story anterior, quantas chegaram a este.',
  },
  taxaSaidaStory: {
    label: 'Saídas',
    tooltip: 'Contas que fecharam os stories neste ponto ÷ contas alcançadas.',
  },
  avgWatch: {
    label: 'Tempo médio assistido',
    tooltip: 'Tempo médio que cada reprodução durou. A Meta não informa a duração do vídeo pela API.',
  },
  melhorHorario: {
    label: 'Melhor horário (a partir dos seus posts)',
    tooltip: 'Mediana do alcance relativo ao normal do formato, por dia e faixa de 3 h (horário de Brasília). Correlação, não causa. Células com menos de 3 posts ficam hachuradas.',
  },
  comparacaoFormato: {
    label: 'Comparação por formato',
    tooltip: 'Valores típicos por post (mediana e faixa entre 25% e 75%), não totais.',
  },
  curvaSeguidores: {
    label: 'Seguidores por dia',
    tooltip: 'Total diário: fotos reais do total quando existem e, entre elas, reconstrução pelo saldo diário (novos − deixaram de seguir).',
  },
  candidatosAnuncio: {
    label: 'Candidatos a anúncio',
    tooltip: 'Posts dos últimos 90 dias com intenção acima de 75% dos seus posts.',
  },
};

export function kpiLabel(id: KpiId, metodo?: MetodoAlcance): { label: string; tooltip: string } {
  const e = GLOSSARY[id];
  if (metodo === 'soma_diaria') {
    return { label: e.labelSomaDiaria ?? e.label, tooltip: e.tooltipSomaDiaria ?? e.tooltip };
  }
  return { label: e.label, tooltip: e.tooltip };
}
