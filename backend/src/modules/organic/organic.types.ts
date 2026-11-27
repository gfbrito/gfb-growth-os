export * from "./organic.domain.js";

// ==== BEGIN CANONICAL ORGANIC API TYPES (keep identical in backend and frontend) ====
export type PeriodPresetDTO = 'hoje' | 'ontem' | '7d' | '30d' | 'este_mes' | 'mes_passado' | 'todo';
/** Período personalizado: "AAAA-MM-DD~AAAA-MM-DD" (início~fim, BRT, inclusivo). */
export type PeriodCustomDTO = `${string}~${string}`;
export type PeriodKeyDTO = PeriodPresetDTO | PeriodCustomDTO;
export type OrganicTabKey = 'visao_geral' | 'conteudos' | 'ranking' | 'reels' | 'stories' | 'publico' | 'comentarios' | 'desempenho';
export type FormatoKey = 'REELS' | 'CAROUSEL' | 'IMAGE' | 'FEED_VIDEO' | 'STORY';
export type MediaTypeDTO = 'IMAGE' | 'VIDEO' | 'CAROUSEL_ALBUM';
export type CategoriaComentario = 'possivel_lead' | 'pergunta' | 'critica' | 'elogio' | 'marcou_alguem' | 'outros';
export type MetodoAlcance = 'unico' | 'soma_diaria';

export type ApiErrorCode =
  | 'IG_OBRIGATORIA' | 'IG_INVALIDA' | 'IG_NAO_VINCULADA' | 'CLIENTE_NAO_ENCONTRADO' | 'ACESSO_NEGADO'
  | 'PERIODO_INVALIDO' | 'MES_INVALIDO' | 'PARAMETRO_INVALIDO' | 'NAO_ENCONTRADO'
  | 'SYNC_COOLDOWN' | 'SYNC_EM_ANDAMENTO' | 'RATE_LIMIT' | 'SEM_PERMISSAO_RESPOSTA' | 'STATUS_BLOQUEADO'
  | 'TOKEN_INVALIDO' | 'META_ERRO' | 'INTERNAL_SERVER_ERROR';
export interface ApiErrorBody { error: string; code: ApiErrorCode; aceitos?: string[]; retryAfterS?: number; }

/** pct = relative % (1 decimal); pp = percentage points (2 decimals for taxa, 1 otherwise); abs = absolute difference (integer). */
export interface Variacao { tipo: 'pct' | 'pp' | 'abs'; valor: number; }

export interface PeriodoInfo {
  key: PeriodKeyDTO;
  de: string; ate: string;                 // YYYY-MM-DD BRT
  label: string;                           // "01/11/2026 a 11/11/2026"
  comparacao: { de: string; ate: string; label: string } | null;  // null for hoje/todo
  cobertura: { diasComDados: number; diasNoPeriodo: number; primeiroDiaComDados: string | null };
  incluiProvisorios: boolean;              // period contains a day with isProvisional
}

export interface KpiNum { valor: number | null; variacao: Variacao | null; }
export interface KpiUnico extends KpiNum { metodo: MetodoAlcance; }
export interface ConcentracaoDTO { pct: number; postId: string; permalink: string | null; nPosts: number; }
export type MotivoSemComparacaoCodigo = 'periodo_sem_comparacao' | 'cobertura_baixa' | 'metodo_diferente';
export interface MotivoSemComparacao { codigo: MotivoSemComparacaoCodigo; texto: string; }

/** Parcela paga (anúncios) separada da orgânica; só existe com ORGANIC_SPLIT_PAID=1 e dados suficientes. */
export interface KpiPagoDTO {
  metodo: MetodoAlcance;                   // base do alcance (único ou soma diária)
  alcancePago: number | null; alcanceOrganico: number | null; variacaoAlcanceOrganico: Variacao | null;
  viewsPago: number | null; viewsOrganico: number | null; variacaoViewsOrganico: Variacao | null;
}

export interface OrganicKpisDTO {
  seguidores: { total: number | null; totalEm: string | null; ganhos: number | null; perdidos: number | null; saldo: number | null; variacao: Variacao | null };
  alcance: KpiUnico & { medianaPorPost: number | null; nPosts: number; concentracao: ConcentracaoDTO | null };
  contasEngajadas: KpiUnico;
  views: KpiNum;
  interacoes: KpiNum;
  taxaEngajamento: KpiUnico;               // %, 2 decimals
  foraDaBolhaPct: KpiUnico;                // %, 1 decimal
  toquesPerfil: KpiNum;
  taxaPorSeguidores: KpiNum & { baseSeguidores: number | null };   // interações ÷ média de seguidores do período, %, 2 decimals
  pago: KpiPagoDTO | null;
  /** Por que as variações vieram vazias; null quando há comparação. */
  motivoSemComparacao: MotivoSemComparacao | null;
}

export interface PerfilDTO { username: string; followersCount: number | null; mediaCount: number | null; }

export interface AcaoDTO {
  id: string;
  prioridade: number;                      // 1 = highest
  tipo: 'comentarios' | 'candidato_ad' | 'cadencia' | 'token' | 'sync';
  titulo: string;
  descricao: string;
  badge: string | null;
  rota: OrganicTabKey | 'diagnostico';
}

export interface SerieDiariaItem {
  data: string;
  alcance: number | null; views: number | null; interacoes: number | null; contasEngajadas: number | null;
  toquesPerfil: number | null; foraDaBolhaPct: number | null;
  alcancePago: number | null; viewsPago: number | null; seguidoresTotal: number | null;
  novosSeguidores: number | null; perdidos: number | null; saldo: number | null;
  provisorio: boolean;
}

export interface FormatoTotais {
  tipo: FormatoKey; rotulo: string; n: number;
  alcanceSomado: number | null; viewsSomadas: number | null; interacoesSomadas: number | null;
  salvosSomados: number | null; compartilhamentosSomados: number | null;
  medianaAlcance: number | null; medianaIntencaoPorMil: number | null;
}

export interface PostDTO {
  id: string;
  formato: FormatoKey;
  mediaType: MediaTypeDTO;
  legenda: string;
  permalink: string | null;
  timestamp: string;                       // ISO
  thumbnailUrl: string | null;             // never a video URL
  reach: number | null; views: number | null;
  likes: number | null; comments: number | null;
  saved: number | null; shares: number | null;
  totalInteractions: number | null;
  profileVisits: number | null; follows: number | null;
  avgWatchTimeS: number | null;            // Reels only
  taxaEngajamento: number | null;          // totalInteractions/reach*100, 2 decimals
  intencaoPorMil: number | null;           // (saved+shares)/reach*1000, 1 decimal
  visitasPerfilPorMil: number | null;
  seguidoresPorMil: number | null;
  tema: string | null; temaManual: boolean;
  maturando: boolean;                      // age < 72h (Reels < 168h)
  idadeHoras: number;
  impulsionado: boolean | null;            // null = unknown
  avisosPtPt: string[];
}

export interface VisaoGeralResponse {
  sincronizado: boolean;
  perfil: PerfilDTO;
  periodo: PeriodoInfo;
  kpis: OrganicKpisDTO;
  acoes: AcaoDTO[];
  serieDiaria: SerieDiariaItem[];
  formatos: FormatoTotais[];               // REELS, CAROUSEL, IMAGE, FEED_VIDEO, STORY (always 5 entries, n may be 0)
  top3: PostDTO[];                         // top 3 eligible posts of the period by intencaoPorMil
}

export interface ConteudosResponse {
  periodo: PeriodoInfo;
  posts: PostDTO[];                        // all posts of the period (todo = all stored), newest first
  total: number;
  temasDisponiveis: string[];              // names from preferences; [] when none configured
  referencia: { medianaTaxaEngajamento: number | null; medianaIntencaoPorMil: number | null; medianaAlcance: number | null; n: number };
}
export interface ConteudoDetalheResponse { post: PostDTO; comentarios: ComentarioDTO[]; }

export interface RankingItem extends PostDTO { posicao: number; indiceAlcance: number | null; }
export interface RankingResponse {
  periodo: PeriodoInfo;
  regras: { alcanceMinimo: number; idadeMinimaHoras: number; idadeMinimaHorasReels: number; metrica: 'intencaoPorMil' };
  contagem: { total: number; elegiveis: number; maturando: number; abaixoAlcanceMinimo: number; semMetricas: number };
  referencia: { medianaIntencaoPorMil: number | null; medianaTaxaEngajamento: number | null };
  ranking: RankingItem[];                  // all eligible posts of the period, desc by intencaoPorMil
  candidatosAnuncio: {
    posts: RankingItem[];                  // max 6
    corteIntencaoPorMil: number | null;    // P75 over eligible posts of the last 90 days
    nBase: number;
    janela: { de: string; ate: string };
    motivoVazio: string | null;
  };
}

export interface ReelDTO extends PostDTO { totalWatchTimeS: number | null; }
export interface ReelsResponse {
  periodo: PeriodoInfo;
  reels: ReelDTO[];
  resumo: { n: number; nComTempo: number; medianaAvgWatchS: number | null; medianaAlcance: number | null; medianaIntencaoPorMil: number | null; medianaTaxaEngajamento: number | null };
}

export interface StoryNavegacao { tapForward: number | null; tapBack: number | null; swipeForward: number | null; tapExit: number | null; total: number | null; }
export interface StoryDTO {
  id: string; ordem: number; timestamp: string; horaBRT: string;   // "HH:mm"
  mediaType: MediaTypeDTO; thumbnailUrl: string | null; permalink: string | null;
  views: number | null; reach: number | null; replies: number | null; shares: number | null;
  follows: number | null; profileVisits: number | null;
  navegacao: StoryNavegacao;
  retencaoVsAnteriorPct: number | null; retencaoVsPrimeiroPct: number | null; taxaSaidaPct: number | null;
  menosDe5: boolean; metricasFinais: boolean; coletadoEm: string | null;
}
export interface StorySequencia {
  data: string;                            // BRT date
  stories: StoryDTO[];                     // ordered by timestamp
  reachPrimeiro: number | null; reachUltimo: number | null;
  retencaoFinalPct: number | null;
  maiorQueda: { ordem: number; pct: number } | null;   // ordem of the story that lost most vs previous; pct = loss %
}
export interface StoriesResponse {
  periodo: PeriodoInfo;
  sequencias: StorySequencia[];            // newest day first
  total: number; comMetricas: number;
  retencaoMediaPct: number | null; sequenciasRetencao: number;   // média das sequências do período (último ÷ primeiro)
  historicoDesde: string | null;           // first BRT date with stored stories
  ultimaColeta: string | null;             // lastStoriesSyncAt ISO
}

export interface DemografiaFatia { chave: string; rotulo: string; valor: number; pct: number; }
export interface PublicoResponse {
  demografia: {
    genero: DemografiaFatia[];             // F, M, U (U = "Não informado")
    faixasEtarias: DemografiaFatia[];      // sorted by age band
    cidades: DemografiaFatia[];            // top 10 by valor
    paises: DemografiaFatia[];             // top 10 by valor
    coletadoEm: string | null;
  } | null;                                // null = no data
  online: { horas: Array<{ hora: number; valor: number }>; diaReferencia: string | null; horaPico: number | null; coletadoEm: string | null } | null;
}

export type ComentarioStatus = 'PENDENTE' | 'RESPONDIDO' | 'IGNORADO';
export type FonteResposta = 'meta' | 'manual' | 'painel' | 'legado';
export interface ComentarioSinais { lead: boolean; termosLead: string[]; critica: boolean; marcouAlguem: boolean; }
export interface ComentarioDTO {
  id: string; midiaId: string;
  midiaPermalink: string | null; midiaThumbnail: string | null; midiaLegenda: string;   // legenda ≤ 80 chars
  parentId: string | null;
  texto: string; usuario: string; timestamp: string; likeCount: number;
  doPerfil: boolean;
  categoria: CategoriaComentario;
  sinais: ComentarioSinais;
  status: ComentarioStatus;
  respondidoEm: string | null;
  fonteResposta: FonteResposta | null;
  idadeHoras: number;
  sla: 'ok' | 'atencao' | 'atrasado' | null;   // only for PENDENTE: <2h ok, 2–24h atencao, >24h atrasado
}
export interface ComentariosResumo {
  base: number; respondidos: number; pctRespondidos: number | null;
  pendentes: number; pendentesLeads: number; pendentesCriticas: number;
  medianaPrimeiraRespostaMin: number | null; nAmostraTempo: number; pctRespondidosEm2h: number | null;
}
export interface ComentariosResponse { comentarios: ComentarioDTO[]; total: number; offset: number; limit: number; resumo: ComentariosResumo; podeResponderPeloPainel: boolean; }
export interface FilaResponse { itens: ComentarioDTO[]; total: number; totalLeads: number; totalCriticas: number; totalPerguntas: number; maisAntigoHoras: number | null; podeResponderPeloPainel: boolean; janelaDias: number; }
export interface ResponderRequest { texto?: string; }
export interface ResponderResponse { ok: true; comentario: ComentarioDTO; publicadoNoInstagram: boolean; respostaId: string | null; }
export interface StatusComentarioRequest { status: ComentarioStatus; }
export interface StatusComentarioResponse { ok: true; comentario: ComentarioDTO; }

export interface SemanaDTO {
  inicio: string; fim: string; rotulo: string;     // "Semana de 03/11" / "Semana atual (10/11)"
  emAndamento: boolean; diasDecorridos: number;    // 1..7
  feitos: { feed: number; reels: number; carrossel: number; stories: number | null };   // stories null = no story history for that week
  metas: { feed: number; reels: number; carrossel: number; stories: number };          // prorated by diasDecorridos when emAndamento
  cumpriu: boolean | null;                         // null when emAndamento or stories null
}
export interface DesempenhoResponse {
  periodo: PeriodoInfo;
  postsAcimaDoNormal: { pct: number | null; acima: number; n: number; medianaReferencia: number | null; nReferencia: number; janelaReferencia: { de: string; ate: string } };
  conversaoPerfil: { seguidoresPorMil: number | null; toquesPerfilPorMil: number | null; metodoAlcance: MetodoAlcance };
  metasSemanais: { feed: number; reels: number; carrossel: number; storiesPorDia: number };
  semanas: SemanaDTO[];                            // last 4 weeks Mon–Sun BRT, current first
  resumoSemanas: { cumpridas: number; completas: number };
}

export interface BoletimReelsResumo { n: number; viewsTotal: number | null; tempoMedioAssistidoS: number | null; maisViews: PostDTO | null; }
export interface BoletimStoriesResumo { n: number; alcanceMedio: number | null; saidaPct: number | null; retencaoPct: number | null; sequenciasRetencao: number; } // retencaoPct: média por dia de (alcance do último story ÷ do primeiro); sequenciasRetencao = dias com 2+ stories e dados
export interface BoletimExtras {
  topAlcance: PostDTO[];                           // top 3 published in the month by reach
  reels: BoletimReelsResumo | null;                // null when no Reels in the month
  stories: BoletimStoriesResumo | null;
  melhorHorario: { descricao: string; n: number } | null;
  avisos: string[];                                // e.g. 31-day month without unique reach
}

export interface BoletimResponse {
  mes: string;                                     // "2026-10"
  rotuloMes: string;                               // "outubro de 2026"
  perfil: string;
  periodo: PeriodoInfo;
  kpis: OrganicKpisDTO;
  top3: PostDTO[];                                 // eligible posts published in the month, by intencaoPorMil
  temaCampeao: { tema: string; medianaAlcance: number; n: number } | null;
  motivoSemTema: string | null;
  semanas: { cumpridas: number; completas: number };   // ISO weeks fully inside the month
  extras: BoletimExtras;
  emitidoEm: string;                               // ISO
}

export type TokenNivel = 'ok' | 'aviso' | 'alerta' | 'critico' | 'desconhecido';
export interface TokenStatusDTO {
  nivel: TokenNivel;
  valido: boolean | null; tipo: string | null; permanente: boolean;
  expiraEm: string | null; acessoDadosExpiraEm: string | null;
  diasRestantes: number | null;                    // min over expiraEm / acessoDadosExpiraEm; null if permanent/unknown
  escoposFaltando: string[];
  podeResponderComentarios: boolean;
  verificadoEm: string | null;
  mensagem: string | null;                         // pt-BR, ready to show
}
export interface EtapaSync { nome: string; status: 'OK' | 'PARCIAL' | 'ERRO'; detalhes: string; }
export interface DiagnosticoResponse {
  status: 'NUNCA_SINCRONIZADO' | 'OK' | 'PARCIAL' | 'COM_ERROS';
  versaoApi: string;
  ultimaSincronizacao: string | null;
  ultimaSincronizacaoStories: string | null;
  etapas: EtapaSync[];
  token: TokenStatusDTO;
}
export type SyncEstado = 'IDLE' | 'RUNNING' | 'DONE' | 'ERROR';
export interface SyncStatusResponse {
  status: SyncEstado; stage: string | null; progress: number; total: number;
  startedAt: string | null; lastSyncedAt: string | null; lastStoriesSyncAt: string | null;
  lastError: string | null; checks: EtapaSync[];
  proximaSyncPermitidaEm: string | null;           // ISO when manual sync becomes allowed again (cooldown), else null
}
export interface SyncStartResponse { started: true; }

export interface MelhorHorarioCelula { dia: number; faixa: number; n: number; suficiente: boolean; medianaIndice: number | null; medianaAlcance: number | null; }
export interface MelhorHorarioResponse {
  formato: 'TODOS' | 'REELS' | 'CAROUSEL' | 'IMAGE';
  janela: { de: string; ate: string };             // last 90 days (BRT)
  nPosts: number;
  dias: string[];                                  // ['Seg','Ter','Qua','Qui','Sex','Sáb','Dom']
  faixas: Array<{ id: number; rotulo: string; inicio: number; fim: number }>;   // 8 bands of 3h: 0–3 … 21–24
  celulas: MelhorHorarioCelula[];                  // 56 cells (7×8), n may be 0
  melhor: { dia: number; faixa: number; medianaIndice: number; n: number } | null;   // only among suficiente cells
  aviso: string | null;                            // e.g. "Amostra pequena (14 posts): trate como indício."
}
export interface Estatistica { n: number; mediana: number | null; q1: number | null; q3: number | null; }
export interface FormatoComparado {
  tipo: 'REELS' | 'CAROUSEL' | 'IMAGE' | 'FEED_VIDEO';
  rotulo: string; n: number; amostraPequena: boolean;   // n < 5
  alcance: Estatistica; intencaoPorMil: Estatistica; visitasPerfilPorMil: Estatistica; seguidoresPorMil: Estatistica;
  pontos: Array<{ postId: string; reach: number; intencaoPorMil: number | null; permalink: string | null }>;
}
export interface FormatosResponse { janela: { de: string; ate: string }; origem: 'periodo' | '90d'; formatos: FormatoComparado[]; }
export interface CurvaSeguidoresPonto { data: string; total: number | null; fonte: 'snapshot' | 'reconstruido' | null; novos: number | null; perdidos: number | null; saldo: number | null; provisorio: boolean; }
export interface CurvaSeguidoresResponse {
  periodo: PeriodoInfo;
  pontos: CurvaSeguidoresPonto[];
  atual: { total: number | null; em: string | null };
  variacao: { abs: number | null; pct: number | null };   // last non-null total minus first non-null total of the period
  aviso: string | null;
  divergencia: string | null;                      // text when snapshots and saldo disagree by more than 2 followers
}
export interface TemaConfigDTO { nome: string; palavras: string[]; }
export interface PreferenciasTemasResponse { temas: TemaConfigDTO[]; }
export interface PreferenciasTemasRequest { temas: TemaConfigDTO[]; }
// ==== END CANONICAL ORGANIC API TYPES ====
