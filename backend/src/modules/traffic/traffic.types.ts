/** DTOs da API de tráfego pago (contrato §4). Mantenha idêntico ao frontend. */
// ===== traffic.types.ts (shared; keep identical in backend and frontend) =====
export type TrafficPresetKey = 'hoje' | 'ontem' | '7d' | '14d' | '30d' | 'este_mes' | 'mes_passado' | '90d';
/** Período personalizado: "AAAA-MM-DD~AAAA-MM-DD" (início~fim, BRT, inclusivo). */
export type CustomPeriodKey = `${string}~${string}`;
export type TrafficPeriodKey = TrafficPresetKey | CustomPeriodKey | `mes:${string}`;
export type ResultType = 'leads' | 'mensagens' | 'compras' | 'cadastros' | 'cliques' | 'alcance'; // alcance: campanhas de reconhecimento/alcance, custo por mil pessoas alcançadas
export type Nivel = 'conta' | 'campanha' | 'conjunto' | 'anuncio' | 'criativo';
export type EntityStatus = 'ativo' | 'pausado' | 'arquivado' | 'reprovado' | 'em_revisao' | 'com_problema' | 'concluido' | 'outro';
export type Aprendizado = 'aprendendo' | 'limitado' | 'concluido' | null;
export type Gravidade = 'critico' | 'alto' | 'medio' | 'baixo';
export type FadigaStatus = 'sem_sinal' | 'atencao' | 'fadiga' | 'pouco_volume';

export interface PeriodoDTO {
  key: TrafficPeriodKey; inicio: string; fim: string; label: string; // YYYY-MM-DD, BRT
  comparacao: { inicio: string; fim: string; label: string } | null;
  inclui_hoje: boolean; // rolling windows end YESTERDAY; 'hoje', 'este_mes' and a custom range ending today include today (live data)
  hora_corte: number | null; // for 'hoje': BRT hour used to compare with the same hour yesterday
}
export interface Metric { valor: number | null; anterior: number | null; variacao_pct: number | null; melhor: 'maior' | 'menor' | 'neutro'; }
export interface ResultadoInfo { tipo: ResultType; label: string; label_singular: string; custo_label: string; auto: boolean; motivo: string; } // e.g. {tipo:'leads', label:'Leads', label_singular:'lead', custo_label:'CPL'}; motivo explains the auto choice
export interface MetasDTO { tipo_resultado: ResultType | 'auto'; custo_meta: number | null; verba_mes: number | null; meta_resultados_mes: number | null; origem: 'painel' | 'cadastro_cliente' | 'nenhuma'; }

export interface ContaDTO { id: string; nome: string; moeda: string | null; status: number | null; status_label: string; sincronizada: boolean; ultima_sync: string | null; sincronizando: boolean; }
export interface ContasResponse { contas: ContaDTO[]; token_ok: boolean; pode_editar: boolean; }

export interface KpisDTO {
  investimento: Metric; resultados: Metric; custo_por_resultado: Metric;
  ctr: Metric; impressoes: Metric; alcance: Metric; frequencia: Metric; cliques_link: Metric; cpc: Metric; cpm: Metric;
  resultados_site: Metric | null; custo_site: Metric | null; // only for tipo 'leads' when pixel leads exist
  receita: Metric | null; roas: Metric | null;               // only for tipo 'compras'
  qualificados?: Metric | null; custo_qualificado?: Metric | null; taxa_qualificacao?: Metric | null; // funil: só para tipo 'leads' quando há leads qualificados no período (taxa em %)
  vendas_crm?: Metric | null; receita_crm?: Metric | null; custo_venda_crm?: Metric | null; roas_crm?: Metric | null; aviso_moeda_crm?: string | null; // ADS-7: pedidos CONFIRMED do CRM ligados a leads de anúncio da conta, no período (só quando há venda), só na moeda da conta; aviso_moeda_crm = "N pedidos em outra moeda fora do cálculo"
  escopo_resultado: string; // e.g. "CPL, CTR e CPM consideram só as 12 campanhas de leads (R$ 4.210 de R$ 5.540 investidos)."
}
export interface DiaDTO { data: string; investimento: number; resultados: number; custo: number | null; faixa: { min: number; max: number } | null; parcial: boolean; }
export interface RitmoDTO { gasto_hoje: number; orcamento_diario_ativo: number | null; pct_gasto: number | null; pct_dia_decorrido: number; hora: number; status: 'adiantado' | 'no_ritmo' | 'atrasado' | 'sem_orcamento'; texto: string; }
export interface DecomposicaoDTO {
  atual: { custo: number | null; cpm: number | null; ctr: number | null; conversao: number | null };
  anterior: { custo: number | null; cpm: number | null; ctr: number | null; conversao: number | null };
  contribuicao: { cpm: number; ctr: number; conversao: number } | null; // % of the log-change of cost explained by each factor (sum = 100 in absolute terms), null if not computable
  principal: 'cpm' | 'ctr' | 'conversao' | null; texto: string;
}
export interface MapaCalorDTO { fonte: 'formularios' | 'insights_hora'; celulas: Array<{ dow: number; faixa: number; valor: number }>; total: number; } // dow 0=domingo..6, faixa 0..7 = 00-03h..21-24h
export interface MesTipoDTO { tipo: ResultType; label: string; custo_label: string; campanhas: number; investimento: number; resultados: number; custo: number | null; }
/** fonte 'campanhas': mês coberto pelos insights diários por campanha (custo do gráfico = só campanhas do tipo principal, como nos KPIs); 'conta': histórico mensal da conta inteira (custo = conta toda ÷ resultados) */
export interface MesDTO { mes: string; investimento: number; resultados: number | null; custo: number | null; fonte?: 'campanhas' | 'conta'; por_tipo?: MesTipoDTO[]; }
export interface LacunaDTO { inicio: string; fim: string; dias: number; }
export interface MesAtualDTO { investido: number; verba_mes: number | null; projecao_gasto: number | null; resultados: number; meta_resultados: number | null; projecao_resultados: number | null; dias_passados: number; dias_no_mes: number; }
export interface VisaoGeralResponse {
  periodo: PeriodoDTO; resultado: ResultadoInfo; kpis: KpisDTO;
  diario: DiaDTO[]; marcos: Array<{ id: string; data: string; texto: string }>;
  ritmo: RitmoDTO | null; decomposicao: DecomposicaoDTO | null; mapa_calor: MapaCalorDTO | null;
  mensal: MesDTO[]; mensal_campanhas_desde?: string | null; restate_dias?: number; lacunas: LacunaDTO[]; mes_atual: MesAtualDTO; metas: MetasDTO;
  atualizado_em: string | null; ao_vivo_em: string | null;
}

export interface AlertaDTO { id: string; tipo: string; gravidade: Gravidade; titulo: string; descricao: string; acao: string; entidade: { nivel: Nivel; id: string; nome: string } | null; valor: string | null; }
export interface AlertasResponse { alertas: AlertaDTO[]; avaliado_em: string; regras_puladas: Array<{ tipo: string; motivo: string }>; }

export interface MetricasLinha { investimento: number; resultados: number; custo: number | null; impressoes: number; alcance: number | null; frequencia: number | null; cliques_link: number; ctr: number | null; cpc: number | null; cpm: number | null; receita: number | null; roas: number | null; /** funil: leads do período (pela data do lead) que chegaram a Qualificado ou Venda; ausente quando não se aplica */ qualificados?: number; custo_qualificado?: number | null; taxa_qualificacao?: number | null; }
export interface EntidadeLinha {
  id: string; nivel: 'campanha' | 'conjunto' | 'anuncio'; nome: string;
  status: EntityStatus; status_meta: string | null; entregando: boolean;
  /** status configurado na Meta (ACTIVE | PAUSED | ARCHIVED | DELETED): o que o botão liga/desliga mostra */
  status_config: string | null;
  orcamento: { tipo: 'diario' | 'total' | 'no_conjunto' | 'na_campanha'; valor: number | null } | null;
  aprendizado: Aprendizado; objetivo: string | null; objetivo_label: string | null; resultado: ResultadoInfo;
  filhos: number; metricas: MetricasLinha; problemas: string[];
  thumb: string | null; criativo_key: string | null; // ad level only (thumb = API path, see midia)
}
export interface CampanhasResponse { periodo: PeriodoDTO; linhas: EntidadeLinha[]; totais: MetricasLinha; } // GET campanhas?nivel=campanha | ?nivel=conjunto&pai=<campaignId> | ?nivel=anuncio&pai=<adsetId>; &status=ativos|todos (default ativos = ativo or spent in period)

export interface CriativoCard {
  key: string; tipo: 'video' | 'imagem' | 'carrossel' | 'outro'; thumb: string | null; titulo: string | null;
  anuncios: number; campanhas: number; ativo: boolean; dinamico: boolean; ativos_no_criativo: number;
  metricas: MetricasLinha & { gancho: number | null; thruplays: number | null; retencao_100: number | null };
  fadiga: FadigaStatus;
}
export interface CriativosResponse { periodo: PeriodoDTO; resultado: ResultadoInfo; criativos: CriativoCard[]; pouco_volume: CriativoCard[]; criterio_volume: string; }
export interface CriativoDetalheResponse {
  periodo: PeriodoDTO; resultado: ResultadoInfo; criativo: CriativoCard & { duracao_s: number | null; video: string | null; textos: Array<{ titulo: string | null; corpo: string | null; cta: string | null }>; primeira_vez: string | null; ultima_vez: string | null };
  retencao: { p25: number | null; p50: number | null; p75: number | null; p100: number | null; base: 'reproducoes' } | null; // % of video plays
  diario: DiaDTO[];
  vida: { dias: Array<{ data: string; ctr: number | null; custo: number | null; frequencia: number | null; investimento: number }>; fadiga: { status: FadigaStatus; motivo: string; ctr_inicio: number | null; ctr_recente: number | null } };
  anuncios: Array<{ id: string; nome: string; campanha: string; conjunto: string; status: EntityStatus; status_meta: string | null; status_config: string | null; metricas: MetricasLinha }>;
}
/** POST /api/traffic/:clientId/campanhas/status?conta= — liga/desliga campanha, conjunto ou anúncio na Meta (só quem edita). */
export interface AlterarStatusBody { nivel: 'campanha' | 'conjunto' | 'anuncio'; id: string; status: 'ACTIVE' | 'PAUSED'; }
export interface AlterarStatusResponse { ok: true; nivel: 'campanha' | 'conjunto' | 'anuncio'; id: string; status_config: 'ACTIVE' | 'PAUSED'; status_meta: string | null; status: EntityStatus; mudou: boolean; }
// midia: GET /api/traffic/:clientId/midia/:key/thumb  → image bytes (Cache-Control private, max-age=86400) | 404
//        GET /api/traffic/:clientId/midia/:key/video  → 302 to a fresh Meta source URL | 404
// `thumb` and `video` fields in DTOs are these relative API paths (URL-encode the key), or null.

export type LeadDTO = { id: string; criado_em: string; nome: string | null; email: string | null; telefone: string | null; formulario: string | null; campanha: string | null; conjunto: string | null; anuncio: string | null; organico: boolean; plataforma: string | null; } & LeadEtapaCampos
export interface LeadsResponse { leads: LeadDTO[]; proximo: string | null; total: number; formularios: Array<{ id: string; nome: string }>; contagem_etapas: Record<LeadStage, number>; } // GET leads?periodo=&cursor=&q=&formulario=&campanha=&etapa=  (limit 50; contagem_etapas ignora o filtro etapa)
export interface LeadDetalheResponse { lead: LeadDTO & { campos: Array<{ nome: string; valor: string }> }; linha_tempo: Array<{ em: string; texto: string }>; historico: LeadEtapaEventoDTO[]; pode_mover: boolean; }
// GET leads.csv?periodo=&q=&formulario= → text/csv; charset=utf-8, BOM, `;` separator, formula-injection neutralized (prefix ' when a cell starts with = + - @ tab CR)

export type Recorte = 'estado' | 'posicionamento' | 'idade_genero';
export interface PublicoLinha { chave: string; label: string; investimento: number; resultados: number; custo: number | null; impressoes: number; ctr: number | null; pct_investimento: number; pct_resultados: number | null; }
export interface PublicosResponse { periodo: PeriodoDTO; resultado: ResultadoInfo; recorte: Recorte; linhas: PublicoLinha[]; nota: string; atualizado_em: string | null; } // nota explains reach is not summed

export interface StatusResponse {
  conta: { id: string; nome: string | null; status: number | null; status_label: string; motivo_bloqueio: string | null; limite_gasto: number | null; gasto_total: number | null; restante_pct: number | null; moeda: string | null };
  token: { valido: boolean; mensagem: string | null };
  sync: { rodando: boolean; ultima_ok: string | null; ultimo_erro: { em: string; job: string; mensagem: string } | null; rotinas: Array<{ job: string; label: string; ultima_execucao: string | null; status: 'ok' | 'erro' | 'rodando' | 'parcial' | null; duracao_ms: number | null; linhas: number | null; mensagem: string | null; proxima: string | null }> };
  cobertura: { primeiro_dia: string | null; ultimo_dia: string | null; dias: number; lacunas: LacunaDTO[] };
  paginas: Array<{ id: string; nome: string | null; formularios: number; leads_meta: number | null; leads_baixados: number }>;
  uso_api: { conta_pct: number | null; app_pct: number | null; em: string | null } | null;
}
export interface SyncResponse { iniciado: boolean; motivo: string | null; } // POST sync (409 when running)
export interface ConfigResponse { metas: MetasDTO; } // GET config, PUT config body: { tipo_resultado, custo_meta, verba_mes, meta_resultados_mes }
// marcos: GET marcos → { marcos: Array<{id,data,texto}> }; POST marcos {data,texto} → {marco}; DELETE marcos/:id → {ok:true}

// ---- Funil de leads (docs/PLANO_FUNIL_LEADS_META.md) ----
export type LeadStage = 'NOVO' | 'CONTATO' | 'QUALIFICADO' | 'VENDA' | 'DESQUALIFICADO';
export type DisqualifyReason = 'NAO_ATENDE' | 'SEM_PERFIL' | 'SEM_ORCAMENTO' | 'DUPLICADO' | 'DADOS_FALSOS' | 'OUTRO';
export type MetaEventName = 'Contact' | 'QualifiedLead' | 'Purchase' | 'DisqualifiedLead';
export type MetaEnvioStatus = 'NAO_ENVIA' | 'PENDENTE' | 'ENVIADO' | 'ERRO' | 'IGNORADO' | 'AGUARDANDO_VALOR'; // AGUARDANDO_VALOR: Purchase só vai quando a venda tiver valor
/** Campos de etapa presentes em todo LeadDTO */
export interface LeadEtapaCampos { etapa: LeadStage; etapa_em: string | null; motivo: DisqualifyReason | null; motivo_nota: string | null; valor_venda: number | null; moeda_venda: string | null; aviso?: LeadAvisoDTO | null; }
/** Aviso de novo lead (WhatsApp/e-mail). Só vem quando há algo a mostrar: falha, nova tentativa, envio parcial ou descarte. */
export interface LeadAvisoDTO { status: 'SENDING' | 'RETRY' | 'FAILED' | 'PARTIAL' | 'SENT' | 'SKIPPED'; erro: string | null; tentativas: number; proxima_em: string | null; }
export interface LeadEtapaEventoDTO { id: string; de: LeadStage; para: LeadStage; por: string | null; em: string; meta_evento: MetaEventName | null; meta_status: MetaEnvioStatus; meta_erro: string | null; meta_enviado_em: string | null; motivo: DisqualifyReason | null; nota: string | null; valor: number | null; moeda: string | null; }
// PATCH leads/:id/etapa?conta=  body LeadEtapaInput → { lead: LeadDTO }  (400 PARAMETRO_INVALIDO | 403 | 404 LEAD_NAO_ENCONTRADO)
export interface LeadEtapaInput { etapa: LeadStage; motivo?: DisqualifyReason; nota?: string; valor?: number | null; }
// POST leads/etapas?conta=  body { ids: string[] (1..100), etapa, motivo?, nota? } → LeadsEtapaLoteResponse  (VENDA em lote sem valor)
export interface LeadsEtapaLoteResponse { atualizados: number; ignorados: number; }
// GET leads/funil?conta=&periodo=&q=&formulario=&campanha=[&etapa=&cursor=]  → todas as colunas (25 cartões cada); com etapa= devolve só essa coluna (paginação por cursor)
export interface LeadsFunilResponse { colunas: Array<{ etapa: LeadStage; total: number; valor_total: number | null; leads: LeadDTO[]; proximo: string | null }>; moeda: string | null; }
export interface LeadsCampanhasResponse { linhas: Array<{ id: string; nome: string }>; } // GET leads/campanhas?conta=&periodo= → filtro de campanhas da aba Leads (sem métricas)
// GET leads-dataset?conta= → LeadsDatasetResponse ; PUT leads-dataset?conta= body { dataset_id: string | null } → LeadsDatasetResponse (só OWNER/ADMIN/GESTOR) ; POST leads-dataset/teste?conta= → LeadsDatasetTesteResponse
export interface LeadsDatasetResponse { dataset_id: string | null; dataset_nome: string | null; disponiveis: Array<{ id: string; nome: string }> | null; erro_lista: string | null; pode_editar: boolean; }
export interface LeadsDatasetTesteResponse { ok: boolean; eventos_recebidos: number | null; trace_id: string | null; erro: string | null; /** código para procurar na aba "Testar eventos" do Gerenciador de Eventos */ codigo_teste?: string; }
// GET leads-meta-status?conta= → LeadsMetaStatusResponse (cartão "Retorno para a Meta" na tela Status)
export interface LeadsMetaStatusResponse { dataset_id: string | null; enviados_7d: Record<MetaEventName, number>; pendentes: number; /** vendas sem valor: a compra só vai para a Meta quando o valor for informado */ aguardando_valor: number; erros: number; ultimos_erros: Array<{ lead_id: string; lead_nome: string | null; evento: MetaEventName; erro: string; em: string }>; ultimo_envio: string | null; }
