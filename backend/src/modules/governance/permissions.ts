/**
 * GT.1 (GOV-08, ADR-09): matriz papel × ação, fonte única e declarativa.
 *
 * Esta versão só DESCREVE o comportamento de hoje; não muda nenhuma permissão e nenhum código de produção a
 * importa. A checagem de verdade continua nas camadas atuais: requireGrowthRoles / requireRole / requireUnrestricted
 * (papel), enforceAccess (cliente e módulo no pedido), clientResourceGuard (cliente dono do recurso pelo id da URL),
 * orgScope (organização) e as checagens dentro dos handlers. A futura `exigir(acao, ctx)` (GT.14+) lê daqui.
 *
 * LISTA DE PERMISSÕES para TODOS os papéis (SUPER_ADMIN, OWNER, ADMIN, GESTOR, COLLABORATOR, CLIENT): a regra-base
 * de toda célula é "nenhum"; só vale o que está em CONCESSOES. Cada concessão lista as rotas ("MÉTODO padrão
 * express"), o escopo e a fonte. Pedido que não casa com nenhuma concessão = "não" (falha fechada).
 * `escopoDoPedido(acao, papel, pedido)` é a resolução que um consumidor deve usar: identifica a rota pelo INVENTARIO
 * como o router real (a mais específica que casa; caixa conforme o router, CAIXA_EXATA; id concreto e consulta não
 * mudam a rota) e só então aplica a concessão e as condições dela. `acaoDaRota` dá a ação de cada rota.
 *
 * Como a matriz foi medida (permissions.test.ts executa tudo de novo a cada rodada): pilha real (buildApp), todas as
 * chaves *_ENABLED ligadas, banco falso; usuário de cada papel (restrito: vínculo no cliente A e todos os módulos).
 * Para cada rota do INVENTARIO (igual à pilha real), pedidos sintéticos em duas formas: cliente A no lugar de
 * :clientId e no corpo/consulta, e nos outros parâmetros um recurso de A (forma "recurso") ou o próprio cliente A
 * (forma "cliente", para /api/clients/:id). SÓ 2xx é passagem (concessão na ação da rota); 401/403/404 é recusa;
 * o resto (400/415/422 de formato, 409/410 de estado, 429, 5xx) é inconclusivo, nunca passagem (ver INCONCLUSIVOS).
 * O banco falso acha toda linha conhecida que o where aceita (avalia o where; campo de dono = usuário da sessão,
 * visibilidade CLIENT, status vivo), então o pedido chega à resposta do handler. Escopos:
 *   - carteira (restritos): passa no cliente A e é recusada no B;
 *   - organizacao (OWNER, ADMIN, SUPER_ADMIN; e o que é da organização para restritos): passa também no cliente B /
 *     para quem só tem vínculo com outro cliente;
 *   - global (só SUPER_ADMIN): passa (2xx) com o cliente/recurso de OUTRA organização (X, no banco falso) e é
 *     recusada com um cliente que não existe (Z), ou seja, o handler usou o id e achou o de fora. Sem essa prova, o
 *     SUPER_ADMIN fica com "organizacao" (muitos handlers prendem a organização da sessão mesmo para ele);
 *   - proprio: vem da ROTA, igual para todo papel (perfil, senha, aparelhos/preferências de push, termos, uso; e as
 *     mensagens push do GESTOR). Prova com o dado de OUTRO usuário (o banco falso avalia o filtro de dono), ou rota só
 *     do token, sem id de entrada;
 *   - condicional: a rota passa com o recurso-base, mas o handler RECUSA uma variante do recurso do mesmo cliente e
 *     organização (tarefa INTERNAL, recurso de outro dono, status terminal): a concessão declara a condição
 *     (`condicao`) sobre `base`, e o seletor exige o atributo do recurso no pedido.
 * O que a medição cobre: toda rota que um papel alcança (nas duas formas, e nas variantes de caixa e de consulta
 * repetida) tem concessão; toda concessão com recurso no caminho foi medida nas variantes do recurso e declara
 * exatamente as condições que o handler confere; e o seletor dá "nenhum" a toda rota sem concessão. O que ela NÃO
 * prova: papel/rota sem 2xx nem recusa (formato, estado, banco não modelado, limitador de taxa) fica em
 * INCONCLUSIVOS, sem concessão (subconcessão, nunca concessão a mais); e condição sobre outro atributo do recurso que
 * não é visibilidade, dono ou status não é exercitada (ver permissions.harness.ts).
 *
 * Divergências entre o código e o esperado (comentários, R15 §8) ficam em DIVERGENCIAS: registradas, não corrigidas.
 * SUBSTITUTO e APOIO (05 §7) não existem no código de hoje; entram com gov_assignments (GT.7/GT.8).
 */
import type { UserRole } from "@prisma/client";
import type { GrowthOsRole } from "../../middlewares/auth.js";

export const VERSAO_MATRIZ = 6;

/** Papéis do banco (enum UserRole). O teste exige que a lista seja igual ao enum: papel novo pede decisão aqui. */
export const PAPEIS = ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR", "CLIENT"] as const satisfies readonly UserRole[];
export type Papel = (typeof PAPEIS)[number];
export const RESTRITOS = ["GESTOR", "COLLABORATOR", "CLIENT"] as const;
export type Restrito = (typeof RESTRITOS)[number];

export const ACOES = ["ler", "criar", "editar", "excluir", "aprovar", "exportar", "alterarCampanha", "atribuir", "auditar"] as const;
export type Acao = (typeof ACOES)[number];

export const ACAO_ROTULO: Record<Acao, string> = {
  ler: "Ler",
  criar: "Criar (POST que não é aprovação nem status de campanha)",
  editar: "Editar (PUT/PATCH; trocar a própria senha)",
  excluir: "Excluir (DELETE; cancelar campanha push; encerrar cliente)",
  aprovar: "Aprovar (tarefa, sugestão de IA, fila de revisão de vendas)",
  exportar: "Exportar (GET de export/CSV)",
  alterarCampanha: "Alterar campanha (ligar/desligar anúncio no tráfego)",
  atribuir: "Atribuir (usuário, papel e vínculo usuário × cliente × módulos)",
  auditar: "Auditar (ler trilha: conversões, histórico de tarefa, entregas de webhook de lançamento, pedidos LGPD)",
};

/**
 * - global: todas as organizações (SUPER_ADMIN; orgScope não filtra organização);
 * - organizacao: o recurso é da organização inteira (todos os clientes dela, ou um objeto da organização);
 * - carteira: só os clientes do vínculo em client_members e, em cada um, os módulos/abas liberados;
 * - proprio: só registros do próprio usuário (nem o OWNER vê os de outro);
 * - condicional: o alcance de `base` (um dos anteriores) E uma condição sobre o PRÓPRIO recurso que o handler confere
 *   (visibilidade, dono, status). O seletor só dá "condicional" se o pedido trouxer o atributo do recurso
 *   (`pedido.recurso`, lido do banco pelo consumidor) e ele satisfizer a condição; sem o dado, "nenhum";
 * - nenhum: 403 (papel) ou 404 (escopo).
 */
export const ESCOPOS = ["global", "organizacao", "carteira", "proprio", "condicional", "nenhum"] as const;
export type Escopo = (typeof ESCOPOS)[number];

/** Pedido de prova. `{c}` = cliente; `{r}` = id de um recurso desse cliente (no caminho, na consulta ou no corpo). */
export type Pedido = {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  body?: Record<string, unknown>;
  /** Usuário-alvo da operação (rotas de usuário): o papel ATUAL dele e se é o próprio solicitante. */
  alvo?: { papel: Papel; proprio?: boolean };
  /**
   * Atributos do recurso do :id (lidos do banco pelo consumidor), exigidos pelas concessões "condicional":
   * visibilidade (tarefa: "CLIENT" | "INTERNAL"), dono ("sessao" = criado/enviado pelo próprio solicitante) e status.
   */
  recurso?: AtributosDoRecurso;
};
export type AtributosDoRecurso = { visibilidade?: string; dono?: "sessao" | "outro"; status?: string };
/**
 * Condição sobre o recurso do :id (escopo "condicional"), medida com variantes do MESMO cliente e organização que o
 * handler recusa (404/403) enquanto o recurso-base passa: tarefa INTERNAL (visibilidade), recurso de outro dono (dono),
 * recurso em status terminal (status). Cada chave presente é exigida; falta de atributo no pedido = "não".
 */
export type CondicaoDoRecurso = { visibilidade?: "CLIENT"; dono?: "sessao"; status?: readonly string[] };
/**
 * Concessão a um papel (todos os papéis usam lista de permissões). `rotas` = "MÉTODO padrão" exatamente como
 * registrado no express. Condições (todas "falha fechada"):
 *   - `consulta`: a concessão só vale com estes valores na query, cada chave com UM valor só (como o portão, que exige
 *     string: chave repetida ou estruturada, ex. `a[]=x`, = "não");
 *   - `camposNegados`: corpo com algum destes campos = "não";
 *   - `valoresNegados`: corpo com um destes valores no campo = "não" (ex.: papel do usuário criado).
 *   - `condicao` (escopo "condicional"): condição sobre o recurso do :id, avaliada em `pedido.recurso` (sem ele = "não");
 *   - `alvo`: condição sobre o usuário-alvo (papel ATUAL dele, lido do banco pelo consumidor e passado em
 *     `pedido.alvo`). Sem `pedido.alvo` = "não". Alvo que é o próprio solicitante: só se `alvo.proprio` permitir
 *     (com os campos/valores negados dele); senão o papel do alvo tem de estar em `alvo.papeis`.
 * `prova`/`forma`: pedido que o teste usa no lugar do sintético padrão.
 */
export type CondicaoDoAlvo = {
  papeis: readonly Papel[];
  proprio: "nunca" | { camposNegados?: string[]; valoresNegados?: Record<string, readonly unknown[]> };
};
export type EscopoBase = "global" | "carteira" | "organizacao" | "proprio";
export type Concessao = {
  familia: string;
  escopo: EscopoBase | "condicional";
  /** Só em "condicional": o alcance (cliente/organização/dono) que vale quando a condição do recurso é satisfeita. */
  base?: EscopoBase;
  condicao?: CondicaoDoRecurso;
  fonte: string;
  rotas: string[];
  consulta?: Record<string, string>;
  camposNegados?: string[];
  valoresNegados?: Record<string, readonly unknown[]>;
  alvo?: CondicaoDoAlvo;
  prova?: Pedido;
  forma?: "cliente";
};
export type Regra = { escopo: "nenhum"; nota?: string; concessoes: Concessao[]; fontes: string[] };

/** Perfil RBAC de cada papel (toGrowthRole). ADMIN e GESTOR caem no mesmo perfil: o corte do GESTOR é o vínculo. */
export const PERFIL: Record<Papel, GrowthOsRole> = {
  SUPER_ADMIN: "MASTER_AGENCY",
  OWNER: "MASTER_AGENCY",
  ADMIN: "AGENCY_OPERATOR",
  GESTOR: "AGENCY_OPERATOR",
  COLLABORATOR: "CLIENT_ATTENDANT",
  CLIENT: "CLIENT_OWNER",
};

/** Áreas da agência sem cliente: nenhum restrito tem concessão nelas (exemplos de "não" que o teste executa). */
export const AREAS_DA_AGENCIA: Array<{ onde: string; prova: Pedido }> = [
  { onde: "carteira consolidada", prova: { method: "GET", path: "/api/agency/portfolio" } },
  { onde: "rotinas de tarefa", prova: { method: "GET", path: "/api/task-routines" } },
  { onde: "gestão de usuários", prova: { method: "GET", path: "/api/admin/users" } },
  { onde: "cadastro de cliente novo", prova: { method: "POST", path: "/api/clients", body: { name: "Cliente Teste" } } },
  { onde: "gateway do WhatsApp", prova: { method: "GET", path: "/api/admin/whatsapp/gateway" } },
  { onde: "avisos de novo lead", prova: { method: "GET", path: "/api/admin/lead-notify/settings" } },
];

/**
 * Rotas que não são ação de usuário sobre recurso (sem dado, ou entrada externa autenticada por chave/assinatura): ficam
 * fora das concessões. Para restritos o seletor dá "nenhum" (falha fechada).
 */
export const SEM_RECURSO: Record<string, string> = {
  "POST /api/launches/participant-webhook": "webhook externo autenticado pela chave do lançamento, não é ação de usuário",
  "GET /api/whatsapp/inbox-recursos": "catálogo fixo das funções da caixa de entrada (recursosDaCaixa), sem dado",
  "POST /api/whatsapp/sendgate/preview": "pré-visualização do texto com spintax; não lê nem envia nada",
  "GET /api/push/public-key": "chave pública VAPID do servidor, igual para todos",
  "GET /health/ready": "prontidão do servidor (sondagem da infraestrutura), sem dado de usuário",
  "GET /s/:pixel_key.js": "script do pixel servido ao site do cliente pela chave do pixel, não é ação de usuário",
  "GET /api/webhooks/meta/leadgen": "webhook externo (verificação ou assinatura do provedor), não é ação de usuário",
  "POST /api/webhooks/meta/leadgen": "webhook externo (verificação ou assinatura do provedor), não é ação de usuário",
  "GET /api/webhooks/meta/instagram": "webhook externo (verificação ou assinatura do provedor), não é ação de usuário",
  "POST /api/webhooks/meta/instagram": "webhook externo (verificação ou assinatura do provedor), não é ação de usuário",
  "GET /api/webhooks/meta/whatsapp": "webhook externo (verificação ou assinatura do provedor), não é ação de usuário",
  "POST /api/webhooks/meta/whatsapp": "webhook externo (verificação ou assinatura do provedor), não é ação de usuário",
  "POST /api/webhooks/whatsapp/evogo/:numberId/:sig": "webhook externo (verificação ou assinatura do provedor), não é ação de usuário",
  "POST /api/webhooks/whatsapp/evolution/:numberId/:sig": "webhook externo (verificação ou assinatura do provedor), não é ação de usuário",
  "POST /api/webhooks/kiwify": "webhook externo (verificação ou assinatura do provedor), não é ação de usuário",
  "POST /api/webhooks/hotmart": "webhook externo (verificação ou assinatura do provedor), não é ação de usuário",
  "POST /api/webhooks/eduzz": "webhook externo (verificação ou assinatura do provedor), não é ação de usuário",
  "ALL /api/webhooks/whatsapp/meta/:orgId": "webhook externo (verificação ou assinatura do provedor), não é ação de usuário",
};

// ---------------------------------------------------------------------------
// Fontes (símbolos) e provas reutilizadas
// ---------------------------------------------------------------------------

const F = {
  irrestrito: "middlewares/access.ts#UNRESTRICTED_ROLES",
  orgScope: "middlewares/orgScope.ts#orgScope",
  vinculo: "middlewares/auth.ts#loadAuthenticatedUser",
  portao: "middlewares/access.ts#enforceAccess",
  guarda: "middlewares/clientResourceGuard.ts#createClientResourceGuard",
  atendente: "middlewares/access.ts#denyAttendant",
  saPassa: "middlewares/scope.ts#requireRole",
  modelos: "middlewares/access.ts#isOrgTemplatePathFor",
  soAgenciaTarefas: "routes/api.routes.ts#requireUnrestricted",
  clienteSoLeitura: "modules/clients/clients.routes.ts#forbidClientUser",
  gerirUsuarios: "modules/users/users.routes.ts#requireUserManager",
  papeisDoAdmin: "modules/users/users.routes.ts#rolesAllowedFor",
  editorTrafego: "modules/traffic/traffic.routes.ts#podeEditar",
  statusAnuncio: "modules/traffic/traffic.write.routes.ts#somenteEditor",
  tarefaVer: "modules/tasks/task.controller.ts#getTaskById",
  tarefaCria: "modules/tasks/task.controller.ts#createTask",
  tarefaEdita: "modules/tasks/task.controller.ts#updateTask",
  tarefaExclui: "modules/tasks/task.controller.ts#deleteTask",
  tarefaOculta: "modules/tasks/task.controller.ts#isHiddenFromClient",
  tarefaAprova: "modules/tasks/task.controller.ts#loadForApproval",
  tarefaConfig: "modules/tasks/task.controller.ts#getTaskConfig",
  tarefaHistorico: "modules/tasks/task.controller.ts#listTaskHistory",
  iaSugestoes: "routes/aiSuggestions.routes.ts#papeis",
  iaQualificacao: "routes/aiQualification.routes.ts#papeis",
  iaConhecimento: "routes/aiKnowledge.routes.ts#papeis",
  fluxoCria: "routes/automationsUi.routes.ts#createFlowHandler",
  fluxoEdita: "routes/automationsUi.routes.ts#updateFlowHandler",
  fluxoDesliga: "routes/automationsUi.routes.ts#deactivateFlowHandler",
  contatosAutomacao: "routes/automationsUi.routes.ts#contactsExportHandler",
  revisaoConversao: "modules/conversions/conversion.controller.ts#approveReviewQueueItem",
  regraConversao: "modules/conversions/conversion.controller.ts#createConversionRule",
  ajustesConversao: "modules/conversions/conversion.controller.ts#updateConversionSettings",
  trilhaConversoes: "modules/conversions/conversion.controller.ts#listAuditLogs",
  lgpdExporta: "modules/crm/crm.controller.ts#exportLeadData",
  lgpdOffboard: "modules/crm/crm.controller.ts#offboardClientData",
  lgpdPedidos: "modules/crm/crm.controller.ts#listPrivacyRequests",
  leadExclui: "modules/crm/crm.controller.ts#deleteLead",
  leadImporta: "modules/crm/crm.controller.ts#importCsv",
  crmAjustes: "modules/crm/crm.controller.ts#updateCrmSettings",
  disparo: "modules/crm/crm.broadcasts.ts#denySender",
  lancCria: "modules/launches/launch.controller.ts#createLaunch",
  lancEdita: "modules/launches/launch.controller.ts#updateLaunch",
  lancExclui: "modules/launches/launch.controller.ts#deleteLaunch",
  lancExporta: "modules/launches/launch.controller.ts#exportLeadsCsv",
  lancCancela: "modules/launches/launch.controller.ts#cancelLaunchMessage",
  lancWebhook: "modules/launches/launch.controller.ts#createWebhook",
  lancEntregas: "modules/launches/launch.controller.ts#listWebhookDeliveries",
  lancGrupo: "modules/launches/launch.controller.ts#updateGroup",
  chipCria: "modules/whatsapp/whatsapp.controller.ts#createInstance",
  chipEdita: "modules/whatsapp/whatsapp.controller.ts#toggleInstanceStatus",
  freio: "modules/whatsapp/whatsapp.admin.controller.ts#setClientSendsPaused",
  gatewayLe: "modules/whatsapp/whatsapp.admin.controller.ts#getGatewaySettings",
  gatewayEdita: "modules/whatsapp/whatsapp.admin.controller.ts#putGatewaySettings",
  avisosLead: "modules/notifications/leadNotify.admin.routes.ts#BASE",
  mestre: "modules/channels/masterQuality.ts#validateMasterSendSwitchChange",
  soOwner: "modules/clients/clients.routes.ts#requireRole",
  pushGerir: "modules/push/push.audience.ts#canManagePush",
  pushProprio: "modules/push/push.routes.ts#requireManager",
  relatorioNota: "modules/dashboard/reports.notes.ts#putReportNote",
  relatorioEscritor: "modules/reports/report.routes.ts#requireWriter",
  relatorioExporta: "modules/dashboard/dashboard.controller.ts#exportExecutiveReport",
  leadsCsv: "modules/traffic/traffic.routes.ts#withConta",
  carteiraOwner: "modules/dashboard/portfolio.routes.ts#getPortfolio",
  responsaveis: "middlewares/access.ts#isSharedPath",
  igConexao: "modules/instagram/igConnection.ts#igConnectionStatus",
  simulacoes: "modules/automations/fluxoSimulacao.ts#listarSimulacoesOk",
  eu: "modules/auth/auth.controller.ts#me",
  senha: "modules/users/users.routes.ts#router",
  pushAparelho: "modules/push/push.routes.ts#userKey",
  pushCampanhaPropria: "modules/push/push.routes.ts#requireManager",
  envioDoDono: "modules/media/media.routes.ts#loadUpload",
  clienteDetalhe: "modules/clients/clients.routes.ts#findScopedClient",
  termos: "modules/terms/terms.routes.ts#termsHandlers",
  uso: "modules/usage/usage.routes.ts#tabOpenHandler",
  indiceHub: "routes/hubRegistry.routes.ts#escopoDe",
  hubSemana: "routes/hubEpisodes.routes.ts#donoDaSemana",
};

/** Provas com corpo válido (a negação de valor só é provada se o mesmo pedido, sem o valor negado, passa). */
const P = {
  usuarioNovo: { method: "POST", path: "/api/admin/users", body: { name: "Fulano Teste", email: "fulano@teste.co", password: "senha-forte-123", role: "GESTOR" } },
  usuarioEdita: { method: "PATCH", path: "/api/admin/users/u-GESTOR", body: { name: "Outro Nome" }, alvo: { papel: "GESTOR" } },
  linhaDeAcesso: { method: "POST", path: "/api/admin/users/u-CLIENT/access-link", body: { kind: "reset" }, alvo: { papel: "CLIENT" } },
} satisfies Record<string, Pedido>;

/**
 * Quem cada papel edita (users.routes.ts#rolesAllowedFor, sobre o papel ATUAL do alvo): OWNER e SUPER_ADMIN, todos
 * menos SUPER_ADMIN; ADMIN, só GESTOR/CLIENT/COLLABORATOR. Os próprios dados: sem trocar papel, senha (essa vai por
 * /api/auth/change-password) nem se desativar.
 */
const PROPRIOS_DADOS = { camposNegados: ["role", "password"], valoresNegados: { isActive: [false] } };
const ALVO_DO_OWNER: CondicaoDoAlvo = { papeis: ["OWNER", "ADMIN", "GESTOR", "CLIENT", "COLLABORATOR"], proprio: PROPRIOS_DADOS };
const ALVO_DO_ADMIN: CondicaoDoAlvo = { papeis: ["GESTOR", "CLIENT", "COLLABORATOR"], proprio: PROPRIOS_DADOS };
/** Link de acesso: só para usuário de cliente (CLIENT_ROLES), nunca para si mesmo. */
const ALVO_DO_LINK: CondicaoDoAlvo = { papeis: ["CLIENT", "COLLABORATOR"], proprio: "nunca" };

// ---------------------------------------------------------------------------
// Lista de permissões de TODOS os papéis (medida na pilha real; ver o cabeçalho)
// ---------------------------------------------------------------------------

const C = (familia: string, escopo: Concessao["escopo"], fonte: string, rotas: string[], extra: Partial<Concessao> = {}): Concessao =>
  ({ familia, escopo, fonte, rotas, ...extra });
const EU = "dados do próprio usuário (perfil, senha, aparelhos e preferências de push, termos, uso)";

export const CONCESSOES: Record<Papel, Record<Acao, Concessao[]>> = {
  SUPER_ADMIN: {
    ler: [
      C("confirmação semanal do hub (a resposta é do usuário)", "proprio", F.hubSemana, ["GET /api/hub/episodes/weekly"]),
      C("/api/ai (alcança outra organização)", "global", F.orgScope, [
        "GET /api/ai/suggestions", "GET /api/ai/suggestions/unconfirmed", "GET /api/ai/knowledge",
      ]),
      C("/api/automations (alcança outra organização)", "global", F.orgScope, [
        "GET /api/automations/flows", "GET /api/automations/summary", "GET /api/automations/contacts", "GET /api/automations/instagram/midias",
        "GET /api/automations/sends", "GET /api/automations/direct/status", "GET /api/automations/direct/conversations",
      ]),
      C("/api/clients (alcança outra organização)", "global", F.orgScope, [
        "GET /api/clients/:id/pixels", "GET /api/clients/:id", "GET /api/clients/:id/instagram-diagnostic",
        "GET /api/clients/:clientId/task-routines",
      ]),
      C("/api/crm (alcança outra organização)", "global", F.orgScope, [
        "GET /api/crm/leads", "GET /api/crm/:clientId/broadcasts", "GET /api/crm/:clientId/broadcasts/:id",
        "GET /api/crm/leads/:id/timeline", "GET /api/crm/sales", "GET /api/crm/products", "GET /api/crm/recovery",
        "GET /api/crm/automations", "GET /api/crm/automations/birthday-check", "GET /api/crm/subscriptions",
        "GET /api/crm/notifications", "GET /api/crm/settings", "GET /api/crm/webhooks",
        "GET /api/crm/conversions/rules", "GET /api/crm/conversions/review-queue",
      ]),
      C("/api/dashboard (alcança outra organização)", "global", F.orgScope, ["GET /api/dashboard/client/:clientId?"]),
      C("/api/launches (alcança outra organização)", "global", F.orgScope, [
        "GET /api/launches", "GET /api/launches/groups", "GET /api/launches/:id", "GET /api/launches/:id/dashboard",
        "GET /api/launches/:id/groups", "GET /api/launches/:id/groups/linkable",
        "GET /api/launches/:id/groups/:groupId/participants", "GET /api/launches/:id/groups-queue",
        "GET /api/launches/:id/leads", "GET /api/launches/:id/messages", "GET /api/launches/:id/private-messages",
        "GET /api/launches/:id/actions", "GET /api/launches/:id/analytics", "GET /api/launches/:id/inbox",
        "GET /api/launches/:id/webhooks",
      ]),
      C("/api/media (alcança outra organização)", "global", F.orgScope, ["GET /api/media/files"]),
      C("/api/organic (alcança outra organização)", "global", F.orgScope, [
        "GET /api/organic/:clientId/conexao-automacoes", "GET /api/organic/:clientId/visao-geral",
        "GET /api/organic/:clientId/conteudos", "GET /api/organic/:clientId/ranking",
        "GET /api/organic/:clientId/reels", "GET /api/organic/:clientId/stories", "GET /api/organic/:clientId/publico",
        "GET /api/organic/:clientId/comentarios", "GET /api/organic/:clientId/fila",
        "GET /api/organic/:clientId/desempenho", "GET /api/organic/:clientId/boletim/:mes",
        "GET /api/organic/:clientId/diagnostico", "GET /api/organic/:clientId/token-status",
        "GET /api/organic/:clientId/sync-status", "GET /api/organic/:clientId/melhor-horario",
        "GET /api/organic/:clientId/formatos", "GET /api/organic/:clientId/seguidores-curva",
        "GET /api/organic/:clientId/preferencias/temas",
      ]),
      C("/api/reports (alcança outra organização)", "global", F.orgScope, [
        "GET /api/reports/:clientId/notes/:mes", "GET /api/reports/:clientId/config",
        "GET /api/reports/:clientId/links", "GET /api/reports/:clientId/:mes/completo",
      ]),
      C("/api/tasks (alcança outra organização)", "global", F.orgScope, [
        "GET /api/tasks/:id", "GET /api/tasks/:id/comments",
      ]),
      C("/api/traffic (alcança outra organização)", "global", F.orgScope, [
        "GET /api/traffic/:clientId/contas", "GET /api/traffic/:clientId/visao-geral",
        "GET /api/traffic/:clientId/alertas", "GET /api/traffic/:clientId/campanhas",
        "GET /api/traffic/:clientId/criativos", "GET /api/traffic/:clientId/leads",
        "GET /api/traffic/:clientId/leads/funil", "GET /api/traffic/:clientId/leads/campanhas",
        "GET /api/traffic/:clientId/leads/avisos", "GET /api/traffic/:clientId/leads-dataset",
        "GET /api/traffic/:clientId/leads-meta-status", "GET /api/traffic/:clientId/status",
        "GET /api/traffic/:clientId/config", "GET /api/traffic/:clientId/marcos",
      ]),
      C("/api/whatsapp (alcança outra organização)", "global", F.orgScope, [
        "GET /api/whatsapp/status", "GET /api/whatsapp/chats/:id/notes", "GET /api/whatsapp/chats/:id/janela",
      ]),
      C("/api/admin", "organizacao", F.irrestrito, [
        "GET /api/admin/lead-notify/settings", "GET /api/admin/lead-notify/clients", "GET /api/admin/whatsapp/gateway",
        "GET /api/admin/whatsapp/gateway/chips", "GET /api/admin/whatsapp/entrada",
      ]),
      C("/api/admin", "organizacao", F.irrestrito, [
        "GET /api/admin/lead-notify/clients/:id/forms/:formId/questions",
      ], { forma: "cliente" }),
      C("/api/agency", "organizacao", F.irrestrito, ["GET /api/agency/portfolio", "GET /api/agency/task-routines"]),
      C("/api/automations", "organizacao", F.irrestrito, ["GET /api/automations/link-domains"]),
      C("/api/clients", "organizacao", F.irrestrito, ["GET /api/clients", "GET /api/clients/routines"]),
      C("/api/dashboard", "organizacao", F.irrestrito, ["GET /api/dashboard/agency"]),
      C("/api/hub", "organizacao", F.indiceHub, ["GET /api/hub/registry/conflitos", "POST /api/hub/registry/numero"]),
      C("/api/inbox", "organizacao", F.irrestrito, ["GET /api/inbox/events"]),
      C("/api/push", "organizacao", F.irrestrito, ["GET /api/push/campaigns", "GET /api/push/rules"]),
      C("/api/reports", "organizacao", F.irrestrito, ["GET /api/reports/templates"]),
      C("/api/task-routines", "organizacao", F.irrestrito, ["GET /api/task-routines"]),
      C("/api/tasks", "organizacao", F.irrestrito, ["GET /api/tasks", "GET /api/tasks/config"]),
      C("/api/users", "organizacao", F.irrestrito, ["GET /api/users"]),
      C("/api/whatsapp", "organizacao", F.irrestrito, [
        "GET /api/whatsapp/instances", "GET /api/whatsapp/chats", "GET /api/whatsapp/chats/:id/messages",
      ]),
      C("usuários e papéis (exige organização no vínculo, até para SUPER_ADMIN)", "organizacao", F.gerirUsuarios, [
        "GET /api/admin/users",
      ]),
      C(EU, "proprio", F.eu, ["GET /api/auth/me"]),
      C(EU, "proprio", F.pushAparelho, ["GET /api/push/subscriptions", "GET /api/push/preferences"]),
      C(EU, "proprio", F.termos, ["GET /api/terms/status"]),
      C("/api/media (alcança outra organização)", "condicional", F.envioDoDono, [
        "GET /api/media/uploads/:id",
      ], { base: "global", condicao: { dono: "sessao" } }),
    ],
    criar: [
      C("/api/hub (alcança outra organização)", "global", F.orgScope, ["POST /api/hub/episodes"]),
      C("confirmação semanal do hub (a resposta é do usuário)", "proprio", F.hubSemana, ["POST /api/hub/episodes/weekly"]),
      C("/api/crm (alcança outra organização)", "global", F.orgScope, [
        "POST /api/crm/:clientId/broadcasts/preview", "POST /api/crm/webhooks/regenerate",
      ]),
      C("/api/launches (alcança outra organização)", "global", F.orgScope, [
        "POST /api/launches/:id/groups", "POST /api/launches/:id/groups/sync", "POST /api/launches/:id/leads/enrich",
        "POST /api/launches/:id/inbox/:inboxId/reject", "POST /api/launches/:id/inbox/:inboxId/ignore",
        "POST /api/launches/:id/webhooks/:webhookId/test",
      ]),
      C("/api/reports (alcança outra organização)", "global", F.orgScope, ["POST /api/reports/:clientId/links"]),
      C("/api/tasks (alcança outra organização)", "global", F.orgScope, ["POST /api/tasks/:id/comments"]),
      C("/api/admin", "organizacao", F.irrestrito, [
        "POST /api/admin/lead-notify/clients/:id/forms/:formId/preview",
      ], { forma: "cliente" }),
      C("/api/reports", "organizacao", F.irrestrito, ["POST /api/reports/templates"]),
      C("/api/whatsapp", "organizacao", F.irrestrito, [
        "POST /api/whatsapp/instances", "POST /api/whatsapp/instances/refresh-status",
      ]),
      C("usuários e papéis (exige organização no vínculo, até para SUPER_ADMIN)", "organizacao", F.gerirUsuarios, [
        "POST /api/admin/users/:id/access-link",
      ], { alvo: ALVO_DO_LINK, prova: P.linhaDeAcesso }),
      C(EU, "proprio", F.pushAparelho, ["POST /api/push/subscriptions"]),
      C(EU, "proprio", F.uso, ["POST /api/usage/tab-open"]),
    ],
    editar: [
      C("/api/agency (alcança outra organização)", "global", F.orgScope, ["PUT /api/agency/task-routines/:routineId"]),
      C("/api/clients (alcança outra organização)", "global", F.orgScope, [
        "PUT /api/clients/:id", "PUT /api/clients/:clientId/task-routines/:routineId",
      ]),
      C("/api/clients (alcança outra organização)", "global", F.orgScope, [
        "PATCH /api/clients/:id/pixels/:pixelRowId",
      ], { forma: "cliente" }),
      C("/api/crm (alcança outra organização)", "global", F.orgScope, [
        "PATCH /api/crm/leads/:id", "PATCH /api/crm/recovery/:id", "PATCH /api/crm/automations/:id",
        "PATCH /api/crm/notifications/:id/read", "PATCH /api/crm/settings", "PATCH /api/crm/webhooks",
        "PATCH /api/crm/conversions/rules/:id", "PATCH /api/crm/conversions/settings",
      ]),
      C("/api/launches (alcança outra organização)", "global", F.orgScope, [
        "PATCH /api/launches/groups/:id", "PATCH /api/launches/:id", "PATCH /api/launches/:id/groups/:groupId",
      ]),
      C("/api/reports (alcança outra organização)", "global", F.orgScope, ["PUT /api/reports/:clientId/config"]),
      C("/api/tasks (alcança outra organização)", "global", F.orgScope, [
        "PATCH /api/tasks/:id", "PATCH /api/tasks/:id/status",
      ]),
      C("/api/whatsapp (alcança outra organização)", "global", F.orgScope, [
        "PUT /api/whatsapp/clients/:clientId/pause",
      ]),
      C("/api/admin", "organizacao", F.irrestrito, [
        "PUT /api/admin/lead-notify/settings/whatsapp", "PUT /api/admin/lead-notify/settings/smtp",
        "PUT /api/admin/lead-notify/clients/:id", "PUT /api/admin/whatsapp/gateway",
      ]),
      C("/api/admin", "organizacao", F.irrestrito, [
        "PUT /api/admin/lead-notify/clients/:id/forms/:formId",
      ], { forma: "cliente" }),
      C("/api/reports", "organizacao", F.irrestrito, ["PUT /api/reports/templates/:id"]),
      C(EU, "proprio", F.senha, ["POST /api/auth/change-password"]),
      C(EU, "proprio", F.pushAparelho, ["PUT /api/push/preferences"]),
      C("/api/media (alcança outra organização)", "condicional", F.envioDoDono, [
        "PUT /api/media/uploads/:id/chunks/:index",
      ], { base: "global", condicao: { dono: "sessao" } }),
    ],
    excluir: [
      C("/api/crm (alcança outra organização)", "global", F.orgScope, [
        "DELETE /api/crm/leads/:id", "DELETE /api/crm/conversions/rules/:id",
      ]),
      C("/api/launches (alcança outra organização)", "global", F.orgScope, [
        "DELETE /api/launches/:id/groups/:groupId",
      ]),
      C("/api/reports (alcança outra organização)", "global", F.orgScope, ["DELETE /api/reports/:clientId/links/:id"]),
      C("/api/tasks (alcança outra organização)", "global", F.orgScope, ["DELETE /api/tasks/:id"]),
      C("/api/push", "organizacao", F.irrestrito, [
        "POST /api/push/campaigns/:id/cancel", "DELETE /api/push/rules/:id",
      ]),
      C("/api/reports", "organizacao", F.irrestrito, ["DELETE /api/reports/templates/:id"]),
      C(EU, "proprio", F.pushAparelho, ["DELETE /api/push/subscriptions", "DELETE /api/push/subscriptions/:id"]),
      C("/api/media (alcança outra organização)", "condicional", F.envioDoDono, [
        "DELETE /api/media/uploads/:id",
      ], { base: "global", condicao: { dono: "sessao" } }),
    ],
    aprovar: [
      C("/api/tasks (alcança outra organização)", "global", F.orgScope, [
        "POST /api/tasks/:id/approve", "POST /api/tasks/:id/request-changes",
      ]),
    ],
    exportar: [
      C("/api/automations (alcança outra organização)", "global", F.orgScope, ["GET /api/automations/contacts/export"]),
      C("/api/clients (alcança outra organização)", "global", F.orgScope, [
        "GET /api/clients/:id/export/contatos.csv", "GET /api/clients/:id/export/fluxos.csv",
      ]),
      C("/api/crm (alcança outra organização)", "global", F.orgScope, ["GET /api/crm/leads/:id/export"]),
      C("/api/traffic (alcança outra organização)", "global", F.orgScope, ["GET /api/traffic/:clientId/leads.csv"]),
    ],
    alterarCampanha: [],
    atribuir: [
      C("usuários e papéis (exige organização no vínculo, até para SUPER_ADMIN)", "organizacao", F.gerirUsuarios, [
        "PATCH /api/admin/users/:id",
      ], { valoresNegados: { role: ["SUPER_ADMIN"] }, alvo: ALVO_DO_OWNER, prova: P.usuarioEdita }),
      C("usuários e papéis (exige organização no vínculo, até para SUPER_ADMIN)", "organizacao", F.gerirUsuarios, [
        "POST /api/admin/users",
      ], { valoresNegados: { role: ["SUPER_ADMIN"] }, prova: P.usuarioNovo }),
    ],
    auditar: [
      C("/api/crm (alcança outra organização)", "global", F.orgScope, [
        "GET /api/crm/conversions/audit-logs", "GET /api/crm/privacy-requests",
      ]),
      C("/api/launches (alcança outra organização)", "global", F.orgScope, [
        "GET /api/launches/:id/webhooks/:webhookId/deliveries",
      ]),
      C("/api/tasks (alcança outra organização)", "global", F.orgScope, ["GET /api/tasks/:id/history"]),
    ],
  },
  OWNER: {
    ler: [
      C("confirmação semanal do hub (a resposta é do usuário)", "proprio", F.hubSemana, ["GET /api/hub/episodes/weekly"]),
      C("/api/admin", "organizacao", F.irrestrito, [
        "GET /api/admin/lead-notify/settings", "GET /api/admin/lead-notify/clients", "GET /api/admin/whatsapp/gateway",
        "GET /api/admin/whatsapp/gateway/chips", "GET /api/admin/whatsapp/entrada",
      ]),
      C("/api/admin", "organizacao", F.irrestrito, [
        "GET /api/admin/lead-notify/clients/:id/forms/:formId/questions",
      ], { forma: "cliente" }),
      C("/api/agency", "organizacao", F.irrestrito, ["GET /api/agency/portfolio", "GET /api/agency/task-routines"]),
      C("/api/ai", "organizacao", F.irrestrito, ["GET /api/ai/suggestions", "GET /api/ai/suggestions/unconfirmed", "GET /api/ai/knowledge"]),
      C("/api/automations", "organizacao", F.irrestrito, [
        "GET /api/automations/flows", "GET /api/automations/summary", "GET /api/automations/contacts", "GET /api/automations/instagram/midias",
        "GET /api/automations/sends", "GET /api/automations/link-domains", "GET /api/automations/direct/status", "GET /api/automations/direct/conversations",
      ]),
      C("/api/clients", "organizacao", F.irrestrito, [
        "GET /api/clients/:id/pixels", "GET /api/clients", "GET /api/clients/:id",
        "GET /api/clients/:id/instagram-diagnostic", "GET /api/clients/routines",
        "GET /api/clients/:clientId/task-routines",
      ]),
      C("/api/crm", "organizacao", F.irrestrito, [
        "GET /api/crm/leads", "GET /api/crm/:clientId/broadcasts", "GET /api/crm/:clientId/broadcasts/:id",
        "GET /api/crm/leads/:id/timeline", "GET /api/crm/sales", "GET /api/crm/products", "GET /api/crm/recovery",
        "GET /api/crm/automations", "GET /api/crm/automations/birthday-check", "GET /api/crm/subscriptions",
        "GET /api/crm/notifications", "GET /api/crm/settings", "GET /api/crm/webhooks",
        "GET /api/crm/conversions/rules", "GET /api/crm/conversions/review-queue",
      ]),
      C("/api/dashboard", "organizacao", F.irrestrito, [
        "GET /api/dashboard/agency", "GET /api/dashboard/client/:clientId?",
      ]),
      C("/api/hub", "organizacao", F.indiceHub, ["GET /api/hub/registry/conflitos", "POST /api/hub/registry/numero"]),
      C("/api/inbox", "organizacao", F.irrestrito, ["GET /api/inbox/events"]),
      C("/api/launches", "organizacao", F.irrestrito, [
        "GET /api/launches", "GET /api/launches/groups", "GET /api/launches/:id", "GET /api/launches/:id/dashboard",
        "GET /api/launches/:id/groups", "GET /api/launches/:id/groups/linkable",
        "GET /api/launches/:id/groups/:groupId/participants", "GET /api/launches/:id/groups-queue",
        "GET /api/launches/:id/leads", "GET /api/launches/:id/messages", "GET /api/launches/:id/private-messages",
        "GET /api/launches/:id/actions", "GET /api/launches/:id/analytics", "GET /api/launches/:id/inbox",
        "GET /api/launches/:id/webhooks",
      ]),
      C("/api/media", "organizacao", F.irrestrito, ["GET /api/media/files"]),
      C("/api/organic", "organizacao", F.irrestrito, [
        "GET /api/organic/:clientId/conexao-automacoes", "GET /api/organic/:clientId/visao-geral",
        "GET /api/organic/:clientId/conteudos", "GET /api/organic/:clientId/ranking",
        "GET /api/organic/:clientId/reels", "GET /api/organic/:clientId/stories", "GET /api/organic/:clientId/publico",
        "GET /api/organic/:clientId/comentarios", "GET /api/organic/:clientId/fila",
        "GET /api/organic/:clientId/desempenho", "GET /api/organic/:clientId/boletim/:mes",
        "GET /api/organic/:clientId/diagnostico", "GET /api/organic/:clientId/token-status",
        "GET /api/organic/:clientId/sync-status", "GET /api/organic/:clientId/melhor-horario",
        "GET /api/organic/:clientId/formatos", "GET /api/organic/:clientId/seguidores-curva",
        "GET /api/organic/:clientId/preferencias/temas",
      ]),
      C("/api/push", "organizacao", F.irrestrito, ["GET /api/push/campaigns", "GET /api/push/rules"]),
      C("/api/reports", "organizacao", F.irrestrito, [
        "GET /api/reports/:clientId/notes/:mes", "GET /api/reports/templates", "GET /api/reports/:clientId/config",
        "GET /api/reports/:clientId/links", "GET /api/reports/:clientId/:mes/completo",
      ]),
      C("/api/task-routines", "organizacao", F.irrestrito, ["GET /api/task-routines"]),
      C("/api/tasks", "organizacao", F.irrestrito, [
        "GET /api/tasks", "GET /api/tasks/config", "GET /api/tasks/:id", "GET /api/tasks/:id/comments",
      ]),
      C("/api/traffic", "organizacao", F.irrestrito, [
        "GET /api/traffic/:clientId/contas", "GET /api/traffic/:clientId/visao-geral",
        "GET /api/traffic/:clientId/alertas", "GET /api/traffic/:clientId/campanhas",
        "GET /api/traffic/:clientId/criativos", "GET /api/traffic/:clientId/leads",
        "GET /api/traffic/:clientId/leads/funil", "GET /api/traffic/:clientId/leads/campanhas",
        "GET /api/traffic/:clientId/leads/avisos", "GET /api/traffic/:clientId/leads-dataset",
        "GET /api/traffic/:clientId/leads-meta-status", "GET /api/traffic/:clientId/status",
        "GET /api/traffic/:clientId/config", "GET /api/traffic/:clientId/marcos",
      ]),
      C("/api/users", "organizacao", F.irrestrito, ["GET /api/users"]),
      C("/api/whatsapp", "organizacao", F.irrestrito, [
        "GET /api/whatsapp/instances", "GET /api/whatsapp/chats", "GET /api/whatsapp/chats/:id/messages",
        "GET /api/whatsapp/status", "GET /api/whatsapp/chats/:id/notes", "GET /api/whatsapp/chats/:id/janela",
      ]),
      C("usuários e papéis (exige organização no vínculo, até para SUPER_ADMIN)", "organizacao", F.gerirUsuarios, [
        "GET /api/admin/users",
      ]),
      C(EU, "proprio", F.eu, ["GET /api/auth/me"]),
      C(EU, "proprio", F.pushAparelho, ["GET /api/push/subscriptions", "GET /api/push/preferences"]),
      C(EU, "proprio", F.termos, ["GET /api/terms/status"]),
      C("/api/media", "condicional", F.envioDoDono, [
        "GET /api/media/uploads/:id",
      ], { base: "organizacao", condicao: { dono: "sessao" } }),
    ],
    criar: [
      C("/api/hub", "organizacao", F.irrestrito, ["POST /api/hub/episodes"]),
      C("confirmação semanal do hub (a resposta é do usuário)", "proprio", F.hubSemana, ["POST /api/hub/episodes/weekly"]),
      C("/api/admin", "organizacao", F.irrestrito, [
        "POST /api/admin/lead-notify/clients/:id/forms/:formId/preview",
      ], { forma: "cliente" }),
      C("/api/crm", "organizacao", F.irrestrito, [
        "POST /api/crm/:clientId/broadcasts/preview", "POST /api/crm/webhooks/regenerate",
      ]),
      C("/api/launches", "organizacao", F.irrestrito, [
        "POST /api/launches/:id/groups", "POST /api/launches/:id/groups/sync", "POST /api/launches/:id/leads/enrich",
        "POST /api/launches/:id/inbox/:inboxId/reject", "POST /api/launches/:id/inbox/:inboxId/ignore",
        "POST /api/launches/:id/webhooks/:webhookId/test",
      ]),
      C("/api/reports", "organizacao", F.irrestrito, [
        "POST /api/reports/templates", "POST /api/reports/:clientId/links",
      ]),
      C("/api/tasks", "organizacao", F.irrestrito, ["POST /api/tasks/:id/comments"]),
      C("/api/whatsapp", "organizacao", F.irrestrito, [
        "POST /api/whatsapp/instances", "POST /api/whatsapp/instances/refresh-status",
      ]),
      C("usuários e papéis (exige organização no vínculo, até para SUPER_ADMIN)", "organizacao", F.gerirUsuarios, [
        "POST /api/admin/users/:id/access-link",
      ], { alvo: ALVO_DO_LINK, prova: P.linhaDeAcesso }),
      C(EU, "proprio", F.pushAparelho, ["POST /api/push/subscriptions"]),
      C(EU, "proprio", F.uso, ["POST /api/usage/tab-open"]),
    ],
    editar: [
      C("/api/admin", "organizacao", F.irrestrito, [
        "PUT /api/admin/lead-notify/settings/whatsapp", "PUT /api/admin/lead-notify/settings/smtp",
        "PUT /api/admin/lead-notify/clients/:id", "PUT /api/admin/whatsapp/gateway",
      ]),
      C("/api/admin", "organizacao", F.irrestrito, [
        "PUT /api/admin/lead-notify/clients/:id/forms/:formId",
      ], { forma: "cliente" }),
      C("/api/agency", "organizacao", F.irrestrito, ["PUT /api/agency/task-routines/:routineId"]),
      C("/api/clients", "organizacao", F.irrestrito, [
        "PUT /api/clients/:id", "PUT /api/clients/:clientId/task-routines/:routineId",
      ]),
      C("/api/clients", "organizacao", F.irrestrito, [
        "PATCH /api/clients/:id/pixels/:pixelRowId",
      ], { forma: "cliente" }),
      C("/api/crm", "organizacao", F.irrestrito, [
        "PATCH /api/crm/leads/:id", "PATCH /api/crm/recovery/:id", "PATCH /api/crm/automations/:id",
        "PATCH /api/crm/notifications/:id/read", "PATCH /api/crm/settings", "PATCH /api/crm/webhooks",
        "PATCH /api/crm/conversions/rules/:id", "PATCH /api/crm/conversions/settings",
      ]),
      C("/api/launches", "organizacao", F.irrestrito, [
        "PATCH /api/launches/groups/:id", "PATCH /api/launches/:id", "PATCH /api/launches/:id/groups/:groupId",
      ]),
      C("/api/reports", "organizacao", F.irrestrito, [
        "PUT /api/reports/templates/:id", "PUT /api/reports/:clientId/config",
      ]),
      C("/api/tasks", "organizacao", F.irrestrito, ["PATCH /api/tasks/:id", "PATCH /api/tasks/:id/status"]),
      C("/api/whatsapp", "organizacao", F.irrestrito, ["PUT /api/whatsapp/clients/:clientId/pause"]),
      C(EU, "proprio", F.senha, ["POST /api/auth/change-password"]),
      C(EU, "proprio", F.pushAparelho, ["PUT /api/push/preferences"]),
      C("/api/media", "condicional", F.envioDoDono, [
        "PUT /api/media/uploads/:id/chunks/:index",
      ], { base: "organizacao", condicao: { dono: "sessao" } }),
    ],
    excluir: [
      C("/api/crm", "organizacao", F.irrestrito, [
        "DELETE /api/crm/leads/:id", "DELETE /api/crm/conversions/rules/:id",
      ]),
      C("/api/launches", "organizacao", F.irrestrito, ["DELETE /api/launches/:id/groups/:groupId"]),
      C("/api/push", "organizacao", F.irrestrito, [
        "POST /api/push/campaigns/:id/cancel", "DELETE /api/push/rules/:id",
      ]),
      C("/api/reports", "organizacao", F.irrestrito, [
        "DELETE /api/reports/templates/:id", "DELETE /api/reports/:clientId/links/:id",
      ]),
      C("/api/tasks", "organizacao", F.irrestrito, ["DELETE /api/tasks/:id"]),
      C(EU, "proprio", F.pushAparelho, ["DELETE /api/push/subscriptions", "DELETE /api/push/subscriptions/:id"]),
      C("/api/media", "condicional", F.envioDoDono, [
        "DELETE /api/media/uploads/:id",
      ], { base: "organizacao", condicao: { dono: "sessao" } }),
    ],
    aprovar: [
      C("/api/tasks", "organizacao", F.irrestrito, [
        "POST /api/tasks/:id/approve", "POST /api/tasks/:id/request-changes",
      ]),
    ],
    exportar: [
      C("/api/automations", "organizacao", F.irrestrito, ["GET /api/automations/contacts/export"]),
      C("/api/clients", "organizacao", F.irrestrito, [
        "GET /api/clients/:id/export/contatos.csv", "GET /api/clients/:id/export/fluxos.csv",
      ]),
      C("/api/crm", "organizacao", F.irrestrito, ["GET /api/crm/leads/:id/export"]),
      C("/api/traffic", "organizacao", F.irrestrito, ["GET /api/traffic/:clientId/leads.csv"]),
    ],
    alterarCampanha: [],
    atribuir: [
      C("usuários e papéis (exige organização no vínculo, até para SUPER_ADMIN)", "organizacao", F.gerirUsuarios, [
        "PATCH /api/admin/users/:id",
      ], { valoresNegados: { role: ["SUPER_ADMIN"] }, alvo: ALVO_DO_OWNER, prova: P.usuarioEdita }),
      C("usuários e papéis (exige organização no vínculo, até para SUPER_ADMIN)", "organizacao", F.gerirUsuarios, [
        "POST /api/admin/users",
      ], { valoresNegados: { role: ["SUPER_ADMIN"] }, prova: P.usuarioNovo }),
    ],
    auditar: [
      C("/api/crm", "organizacao", F.irrestrito, [
        "GET /api/crm/conversions/audit-logs", "GET /api/crm/privacy-requests",
      ]),
      C("/api/launches", "organizacao", F.irrestrito, ["GET /api/launches/:id/webhooks/:webhookId/deliveries"]),
      C("/api/tasks", "organizacao", F.irrestrito, ["GET /api/tasks/:id/history"]),
    ],
  },
  ADMIN: {
    ler: [
      C("confirmação semanal do hub (a resposta é do usuário)", "proprio", F.hubSemana, ["GET /api/hub/episodes/weekly"]),
      C("/api/agency", "organizacao", F.irrestrito, ["GET /api/agency/portfolio", "GET /api/agency/task-routines"]),
      C("/api/ai", "organizacao", F.irrestrito, ["GET /api/ai/suggestions", "GET /api/ai/suggestions/unconfirmed", "GET /api/ai/knowledge"]),
      C("/api/automations", "organizacao", F.irrestrito, [
        "GET /api/automations/flows", "GET /api/automations/summary", "GET /api/automations/contacts", "GET /api/automations/instagram/midias",
        "GET /api/automations/sends", "GET /api/automations/link-domains", "GET /api/automations/direct/status", "GET /api/automations/direct/conversations",
      ]),
      C("/api/clients", "organizacao", F.irrestrito, [
        "GET /api/clients/:id/pixels", "GET /api/clients", "GET /api/clients/:id",
        "GET /api/clients/:id/instagram-diagnostic", "GET /api/clients/routines",
        "GET /api/clients/:clientId/task-routines",
      ]),
      C("/api/crm", "organizacao", F.irrestrito, [
        "GET /api/crm/leads", "GET /api/crm/:clientId/broadcasts", "GET /api/crm/:clientId/broadcasts/:id",
        "GET /api/crm/leads/:id/timeline", "GET /api/crm/sales", "GET /api/crm/products", "GET /api/crm/recovery",
        "GET /api/crm/automations", "GET /api/crm/automations/birthday-check", "GET /api/crm/subscriptions",
        "GET /api/crm/notifications", "GET /api/crm/settings", "GET /api/crm/webhooks",
        "GET /api/crm/conversions/rules", "GET /api/crm/conversions/review-queue",
      ]),
      C("/api/dashboard", "organizacao", F.irrestrito, [
        "GET /api/dashboard/agency", "GET /api/dashboard/client/:clientId?",
      ]),
      C("/api/hub", "organizacao", F.indiceHub, ["GET /api/hub/registry/conflitos", "POST /api/hub/registry/numero"]),
      C("/api/inbox", "organizacao", F.irrestrito, ["GET /api/inbox/events"]),
      C("/api/launches", "organizacao", F.irrestrito, [
        "GET /api/launches", "GET /api/launches/groups", "GET /api/launches/:id", "GET /api/launches/:id/dashboard",
        "GET /api/launches/:id/groups", "GET /api/launches/:id/groups/linkable",
        "GET /api/launches/:id/groups/:groupId/participants", "GET /api/launches/:id/groups-queue",
        "GET /api/launches/:id/leads", "GET /api/launches/:id/messages", "GET /api/launches/:id/private-messages",
        "GET /api/launches/:id/actions", "GET /api/launches/:id/analytics", "GET /api/launches/:id/inbox",
        "GET /api/launches/:id/webhooks",
      ]),
      C("/api/media", "organizacao", F.irrestrito, ["GET /api/media/files"]),
      C("/api/organic", "organizacao", F.irrestrito, [
        "GET /api/organic/:clientId/conexao-automacoes", "GET /api/organic/:clientId/visao-geral",
        "GET /api/organic/:clientId/conteudos", "GET /api/organic/:clientId/ranking",
        "GET /api/organic/:clientId/reels", "GET /api/organic/:clientId/stories", "GET /api/organic/:clientId/publico",
        "GET /api/organic/:clientId/comentarios", "GET /api/organic/:clientId/fila",
        "GET /api/organic/:clientId/desempenho", "GET /api/organic/:clientId/boletim/:mes",
        "GET /api/organic/:clientId/diagnostico", "GET /api/organic/:clientId/token-status",
        "GET /api/organic/:clientId/sync-status", "GET /api/organic/:clientId/melhor-horario",
        "GET /api/organic/:clientId/formatos", "GET /api/organic/:clientId/seguidores-curva",
        "GET /api/organic/:clientId/preferencias/temas",
      ]),
      C("/api/push", "organizacao", F.irrestrito, ["GET /api/push/campaigns", "GET /api/push/rules"]),
      C("/api/reports", "organizacao", F.irrestrito, [
        "GET /api/reports/:clientId/notes/:mes", "GET /api/reports/templates", "GET /api/reports/:clientId/config",
        "GET /api/reports/:clientId/links", "GET /api/reports/:clientId/:mes/completo",
      ]),
      C("/api/task-routines", "organizacao", F.irrestrito, ["GET /api/task-routines"]),
      C("/api/tasks", "organizacao", F.irrestrito, [
        "GET /api/tasks", "GET /api/tasks/config", "GET /api/tasks/:id", "GET /api/tasks/:id/comments",
      ]),
      C("/api/traffic", "organizacao", F.irrestrito, [
        "GET /api/traffic/:clientId/contas", "GET /api/traffic/:clientId/visao-geral",
        "GET /api/traffic/:clientId/alertas", "GET /api/traffic/:clientId/campanhas",
        "GET /api/traffic/:clientId/criativos", "GET /api/traffic/:clientId/leads",
        "GET /api/traffic/:clientId/leads/funil", "GET /api/traffic/:clientId/leads/campanhas",
        "GET /api/traffic/:clientId/leads/avisos", "GET /api/traffic/:clientId/leads-dataset",
        "GET /api/traffic/:clientId/leads-meta-status", "GET /api/traffic/:clientId/status",
        "GET /api/traffic/:clientId/config", "GET /api/traffic/:clientId/marcos",
      ]),
      C("/api/users", "organizacao", F.irrestrito, ["GET /api/users"]),
      C("/api/whatsapp", "organizacao", F.irrestrito, [
        "GET /api/whatsapp/instances", "GET /api/whatsapp/chats", "GET /api/whatsapp/chats/:id/messages",
        "GET /api/whatsapp/status", "GET /api/whatsapp/chats/:id/notes", "GET /api/whatsapp/chats/:id/janela",
      ]),
      C("usuários e papéis (exige organização no vínculo, até para SUPER_ADMIN)", "organizacao", F.gerirUsuarios, [
        "GET /api/admin/users",
      ]),
      C(EU, "proprio", F.eu, ["GET /api/auth/me"]),
      C(EU, "proprio", F.pushAparelho, ["GET /api/push/subscriptions", "GET /api/push/preferences"]),
      C(EU, "proprio", F.termos, ["GET /api/terms/status"]),
      C("/api/media", "condicional", F.envioDoDono, [
        "GET /api/media/uploads/:id",
      ], { base: "organizacao", condicao: { dono: "sessao" } }),
    ],
    criar: [
      C("/api/hub", "organizacao", F.irrestrito, ["POST /api/hub/episodes"]),
      C("confirmação semanal do hub (a resposta é do usuário)", "proprio", F.hubSemana, ["POST /api/hub/episodes/weekly"]),
      C("/api/crm", "organizacao", F.irrestrito, [
        "POST /api/crm/:clientId/broadcasts/preview", "POST /api/crm/webhooks/regenerate",
      ]),
      C("/api/launches", "organizacao", F.irrestrito, [
        "POST /api/launches/:id/groups", "POST /api/launches/:id/groups/sync", "POST /api/launches/:id/leads/enrich",
        "POST /api/launches/:id/inbox/:inboxId/reject", "POST /api/launches/:id/inbox/:inboxId/ignore",
        "POST /api/launches/:id/webhooks/:webhookId/test",
      ]),
      C("/api/reports", "organizacao", F.irrestrito, [
        "POST /api/reports/templates", "POST /api/reports/:clientId/links",
      ]),
      C("/api/tasks", "organizacao", F.irrestrito, ["POST /api/tasks/:id/comments"]),
      C("/api/whatsapp", "organizacao", F.irrestrito, [
        "POST /api/whatsapp/instances", "POST /api/whatsapp/instances/refresh-status",
      ]),
      C("usuários e papéis (exige organização no vínculo, até para SUPER_ADMIN)", "organizacao", F.gerirUsuarios, [
        "POST /api/admin/users/:id/access-link",
      ], { alvo: ALVO_DO_LINK, prova: P.linhaDeAcesso }),
      C(EU, "proprio", F.pushAparelho, ["POST /api/push/subscriptions"]),
      C(EU, "proprio", F.uso, ["POST /api/usage/tab-open"]),
    ],
    editar: [
      C("/api/agency", "organizacao", F.irrestrito, ["PUT /api/agency/task-routines/:routineId"]),
      C("/api/clients", "organizacao", F.irrestrito, [
        "PUT /api/clients/:id", "PUT /api/clients/:clientId/task-routines/:routineId",
      ]),
      C("/api/clients", "organizacao", F.irrestrito, [
        "PATCH /api/clients/:id/pixels/:pixelRowId",
      ], { forma: "cliente" }),
      C("/api/crm", "organizacao", F.irrestrito, [
        "PATCH /api/crm/leads/:id", "PATCH /api/crm/recovery/:id", "PATCH /api/crm/automations/:id",
        "PATCH /api/crm/notifications/:id/read", "PATCH /api/crm/settings", "PATCH /api/crm/webhooks",
        "PATCH /api/crm/conversions/rules/:id",
      ]),
      C("/api/launches", "organizacao", F.irrestrito, [
        "PATCH /api/launches/groups/:id", "PATCH /api/launches/:id", "PATCH /api/launches/:id/groups/:groupId",
      ]),
      C("/api/reports", "organizacao", F.irrestrito, [
        "PUT /api/reports/templates/:id", "PUT /api/reports/:clientId/config",
      ]),
      C("/api/tasks", "organizacao", F.irrestrito, ["PATCH /api/tasks/:id", "PATCH /api/tasks/:id/status"]),
      C("/api/whatsapp", "organizacao", F.irrestrito, ["PUT /api/whatsapp/clients/:clientId/pause"]),
      C("ajustes de conversão (sem tipo de negócio e simulação: só MASTER_AGENCY)", "organizacao", F.ajustesConversao, [
        "PATCH /api/crm/conversions/settings",
      ], { camposNegados: ["businessType", "simulationMode"] }),
      C(EU, "proprio", F.senha, ["POST /api/auth/change-password"]),
      C(EU, "proprio", F.pushAparelho, ["PUT /api/push/preferences"]),
      C("/api/media", "condicional", F.envioDoDono, [
        "PUT /api/media/uploads/:id/chunks/:index",
      ], { base: "organizacao", condicao: { dono: "sessao" } }),
    ],
    excluir: [
      C("/api/crm", "organizacao", F.irrestrito, [
        "DELETE /api/crm/leads/:id", "DELETE /api/crm/conversions/rules/:id",
      ]),
      C("/api/launches", "organizacao", F.irrestrito, ["DELETE /api/launches/:id/groups/:groupId"]),
      C("/api/push", "organizacao", F.irrestrito, [
        "POST /api/push/campaigns/:id/cancel", "DELETE /api/push/rules/:id",
      ]),
      C("/api/reports", "organizacao", F.irrestrito, [
        "DELETE /api/reports/templates/:id", "DELETE /api/reports/:clientId/links/:id",
      ]),
      C("/api/tasks", "organizacao", F.irrestrito, ["DELETE /api/tasks/:id"]),
      C(EU, "proprio", F.pushAparelho, ["DELETE /api/push/subscriptions", "DELETE /api/push/subscriptions/:id"]),
      C("/api/media", "condicional", F.envioDoDono, [
        "DELETE /api/media/uploads/:id",
      ], { base: "organizacao", condicao: { dono: "sessao" } }),
    ],
    aprovar: [
      C("/api/tasks", "organizacao", F.irrestrito, [
        "POST /api/tasks/:id/approve", "POST /api/tasks/:id/request-changes",
      ]),
    ],
    exportar: [
      C("/api/automations", "organizacao", F.irrestrito, ["GET /api/automations/contacts/export"]),
      C("/api/crm", "organizacao", F.irrestrito, ["GET /api/crm/leads/:id/export"]),
      C("/api/traffic", "organizacao", F.irrestrito, ["GET /api/traffic/:clientId/leads.csv"]),
    ],
    alterarCampanha: [],
    atribuir: [
      C("usuários e papéis (exige organização no vínculo, até para SUPER_ADMIN)", "organizacao", F.gerirUsuarios, [
        "PATCH /api/admin/users/:id",
      ], { valoresNegados: { role: ["SUPER_ADMIN", "OWNER", "ADMIN"] }, alvo: ALVO_DO_ADMIN, prova: P.usuarioEdita }),
      C("usuários e papéis (exige organização no vínculo, até para SUPER_ADMIN)", "organizacao", F.gerirUsuarios, [
        "POST /api/admin/users",
      ], { valoresNegados: { role: ["SUPER_ADMIN", "OWNER", "ADMIN"] }, prova: P.usuarioNovo }),
    ],
    auditar: [
      C("/api/crm", "organizacao", F.irrestrito, [
        "GET /api/crm/conversions/audit-logs", "GET /api/crm/privacy-requests",
      ]),
      C("/api/launches", "organizacao", F.irrestrito, ["GET /api/launches/:id/webhooks/:webhookId/deliveries"]),
      C("/api/tasks", "organizacao", F.irrestrito, ["GET /api/tasks/:id/history"]),
    ],
  },
  GESTOR: {
    ler: [
      C("confirmação semanal do hub (a resposta é do usuário)", "proprio", F.hubSemana, ["GET /api/hub/episodes/weekly"]),
      C("/api/ai", "carteira", F.portao, ["GET /api/ai/suggestions", "GET /api/ai/suggestions/unconfirmed", "GET /api/ai/knowledge"]),
      C("/api/automations", "carteira", F.portao, [
        "GET /api/automations/flows", "GET /api/automations/summary", "GET /api/automations/contacts", "GET /api/automations/instagram/midias",
        "GET /api/automations/sends", "GET /api/automations/direct/status", "GET /api/automations/direct/conversations",
      ]),
      C("/api/clients", "carteira", F.portao, ["GET /api/clients"]),
      C("/api/crm", "carteira", F.portao, [
        "GET /api/crm/leads", "GET /api/crm/:clientId/broadcasts", "GET /api/crm/:clientId/broadcasts/:id",
        "GET /api/crm/leads/:id/timeline", "GET /api/crm/sales", "GET /api/crm/products", "GET /api/crm/recovery",
        "GET /api/crm/automations", "GET /api/crm/automations/birthday-check", "GET /api/crm/subscriptions",
        "GET /api/crm/notifications", "GET /api/crm/settings", "GET /api/crm/conversions/rules",
        "GET /api/crm/conversions/review-queue",
      ]),
      C("/api/dashboard", "carteira", F.portao, ["GET /api/dashboard/client/:clientId?"]),
      C("/api/hub", "carteira", F.indiceHub, ["GET /api/hub/registry/conflitos", "POST /api/hub/registry/numero"]),
      C("/api/inbox", "carteira", F.portao, ["GET /api/inbox/events"]),
      C("/api/launches", "carteira", F.portao, [
        "GET /api/launches", "GET /api/launches/groups", "GET /api/launches/:id", "GET /api/launches/:id/dashboard",
        "GET /api/launches/:id/groups", "GET /api/launches/:id/groups/linkable",
        "GET /api/launches/:id/groups/:groupId/participants", "GET /api/launches/:id/groups-queue",
        "GET /api/launches/:id/leads", "GET /api/launches/:id/messages", "GET /api/launches/:id/private-messages",
        "GET /api/launches/:id/actions", "GET /api/launches/:id/analytics", "GET /api/launches/:id/inbox",
        "GET /api/launches/:id/webhooks",
      ]),
      C("/api/media", "carteira", F.portao, ["GET /api/media/files"]),
      C("/api/organic", "carteira", F.portao, [
        "GET /api/organic/:clientId/conexao-automacoes", "GET /api/organic/:clientId/visao-geral",
        "GET /api/organic/:clientId/conteudos", "GET /api/organic/:clientId/ranking",
        "GET /api/organic/:clientId/reels", "GET /api/organic/:clientId/stories", "GET /api/organic/:clientId/publico",
        "GET /api/organic/:clientId/comentarios", "GET /api/organic/:clientId/fila",
        "GET /api/organic/:clientId/desempenho", "GET /api/organic/:clientId/boletim/:mes",
        "GET /api/organic/:clientId/diagnostico", "GET /api/organic/:clientId/token-status",
        "GET /api/organic/:clientId/sync-status", "GET /api/organic/:clientId/melhor-horario",
        "GET /api/organic/:clientId/formatos", "GET /api/organic/:clientId/seguidores-curva",
        "GET /api/organic/:clientId/preferencias/temas",
      ]),
      C("/api/push", "carteira", F.portao, ["GET /api/push/rules"]),
      C("/api/reports", "carteira", F.portao, [
        "GET /api/reports/:clientId/notes/:mes", "GET /api/reports/:clientId/config",
        "GET /api/reports/:clientId/links", "GET /api/reports/:clientId/:mes/completo",
      ]),
      C("/api/tasks", "carteira", F.portao, ["GET /api/tasks", "GET /api/tasks/:id", "GET /api/tasks/:id/comments"]),
      C("/api/traffic", "carteira", F.portao, [
        "GET /api/traffic/:clientId/contas", "GET /api/traffic/:clientId/visao-geral",
        "GET /api/traffic/:clientId/alertas", "GET /api/traffic/:clientId/campanhas",
        "GET /api/traffic/:clientId/criativos", "GET /api/traffic/:clientId/leads",
        "GET /api/traffic/:clientId/leads/funil", "GET /api/traffic/:clientId/leads/campanhas",
        "GET /api/traffic/:clientId/leads/avisos", "GET /api/traffic/:clientId/leads-dataset",
        "GET /api/traffic/:clientId/leads-meta-status", "GET /api/traffic/:clientId/status",
        "GET /api/traffic/:clientId/config", "GET /api/traffic/:clientId/marcos",
      ]),
      C("/api/whatsapp", "carteira", F.portao, [
        "GET /api/whatsapp/instances", "GET /api/whatsapp/chats", "GET /api/whatsapp/chats/:id/messages",
        "GET /api/whatsapp/status", "GET /api/whatsapp/chats/:id/notes", "GET /api/whatsapp/chats/:id/janela",
      ]),
      C("detalhes do cliente do vínculo (lista branca de campos)", "carteira", F.clienteDetalhe, [
        "GET /api/clients/:id",
      ], { forma: "cliente" }),
      C("configuração de tarefas da organização", "organizacao", F.tarefaConfig, ["GET /api/tasks/config"]),
      C("modelos de relatório", "organizacao", F.modelos, ["GET /api/reports/templates"]),
      C("responsáveis disponíveis (membros de agência da organização)", "organizacao", F.responsaveis, [
        "GET /api/users",
      ], { prova: { method: "GET", path: "/api/users?assignable=true" }, consulta: { assignable: "true" } }),
      C("campanhas push criadas pelo próprio gestor", "proprio", F.pushCampanhaPropria, ["GET /api/push/campaigns"]),
      C(EU, "proprio", F.eu, ["GET /api/auth/me"]),
      C(EU, "proprio", F.pushAparelho, ["GET /api/push/subscriptions", "GET /api/push/preferences"]),
      C(EU, "proprio", F.termos, ["GET /api/terms/status"]),
      C("/api/media", "condicional", F.envioDoDono, [
        "GET /api/media/uploads/:id",
      ], { base: "carteira", condicao: { dono: "sessao" } }),
    ],
    criar: [
      C("/api/hub", "carteira", F.portao, ["POST /api/hub/episodes"]),
      C("confirmação semanal do hub (a resposta é do usuário)", "proprio", F.hubSemana, ["POST /api/hub/episodes/weekly"]),
      C("/api/crm", "carteira", F.portao, ["POST /api/crm/:clientId/broadcasts/preview"]),
      C("/api/launches", "carteira", F.portao, [
        "POST /api/launches/:id/groups", "POST /api/launches/:id/groups/sync", "POST /api/launches/:id/leads/enrich",
        "POST /api/launches/:id/inbox/:inboxId/reject", "POST /api/launches/:id/inbox/:inboxId/ignore",
        "POST /api/launches/:id/webhooks/:webhookId/test",
      ]),
      C("/api/reports", "carteira", F.portao, ["POST /api/reports/:clientId/links"]),
      C("/api/tasks", "carteira", F.portao, ["POST /api/tasks/:id/comments"]),
      C("/api/whatsapp", "carteira", F.portao, [
        "POST /api/whatsapp/instances", "POST /api/whatsapp/instances/refresh-status",
      ]),
      C("modelos de relatório", "organizacao", F.modelos, ["POST /api/reports/templates"]),
      C(EU, "proprio", F.pushAparelho, ["POST /api/push/subscriptions"]),
      C(EU, "proprio", F.uso, ["POST /api/usage/tab-open"]),
    ],
    editar: [
      C("/api/crm", "carteira", F.portao, [
        "PATCH /api/crm/leads/:id", "PATCH /api/crm/recovery/:id", "PATCH /api/crm/automations/:id",
        "PATCH /api/crm/notifications/:id/read", "PATCH /api/crm/settings", "PATCH /api/crm/conversions/rules/:id",
      ]),
      C("/api/launches", "carteira", F.portao, [
        "PATCH /api/launches/groups/:id", "PATCH /api/launches/:id", "PATCH /api/launches/:id/groups/:groupId",
      ]),
      C("/api/reports", "carteira", F.portao, ["PUT /api/reports/:clientId/config"]),
      C("/api/tasks", "carteira", F.portao, ["PATCH /api/tasks/:id", "PATCH /api/tasks/:id/status"]),
      C("ajustes de conversão (sem tipo de negócio e simulação; ver D8)", "carteira", F.ajustesConversao, [
        "PATCH /api/crm/conversions/settings",
      ], { camposNegados: ["businessType", "simulationMode"] }),
      C("modelos de relatório", "organizacao", F.modelos, ["PUT /api/reports/templates/:id"]),
      C(EU, "proprio", F.senha, ["POST /api/auth/change-password"]),
      C(EU, "proprio", F.pushAparelho, ["PUT /api/push/preferences"]),
      C("/api/media", "condicional", F.envioDoDono, [
        "PUT /api/media/uploads/:id/chunks/:index",
      ], { base: "carteira", condicao: { dono: "sessao" } }),
    ],
    excluir: [
      C("/api/crm", "carteira", F.portao, ["DELETE /api/crm/leads/:id", "DELETE /api/crm/conversions/rules/:id"]),
      C("/api/launches", "carteira", F.portao, ["DELETE /api/launches/:id/groups/:groupId"]),
      C("/api/push", "carteira", F.portao, ["DELETE /api/push/rules/:id"]),
      C("/api/reports", "carteira", F.portao, ["DELETE /api/reports/:clientId/links/:id"]),
      C("/api/tasks", "carteira", F.portao, ["DELETE /api/tasks/:id"]),
      C("modelos de relatório", "organizacao", F.modelos, ["DELETE /api/reports/templates/:id"]),
      C(EU, "proprio", F.pushAparelho, ["DELETE /api/push/subscriptions", "DELETE /api/push/subscriptions/:id"]),
      C("/api/media", "condicional", F.envioDoDono, [
        "DELETE /api/media/uploads/:id",
      ], { base: "carteira", condicao: { dono: "sessao" } }),
      C("campanhas push criadas pelo próprio gestor", "condicional", F.pushCampanhaPropria, [
        "POST /api/push/campaigns/:id/cancel",
      ], { base: "proprio", condicao: { dono: "sessao" } }),
    ],
    aprovar: [
      C("/api/tasks", "carteira", F.portao, ["POST /api/tasks/:id/approve", "POST /api/tasks/:id/request-changes"]),
    ],
    exportar: [
      C("/api/automations", "carteira", F.portao, ["GET /api/automations/contacts/export"]),
      C("/api/traffic", "carteira", F.portao, ["GET /api/traffic/:clientId/leads.csv"]),
    ],
    alterarCampanha: [],
    atribuir: [],
    auditar: [
      C("/api/crm", "carteira", F.portao, ["GET /api/crm/conversions/audit-logs"]),
      C("/api/launches", "carteira", F.portao, ["GET /api/launches/:id/webhooks/:webhookId/deliveries"]),
      C("/api/tasks", "carteira", F.portao, ["GET /api/tasks/:id/history"]),
    ],
  },
  COLLABORATOR: {
    ler: [
      C("/api/automations", "carteira", F.portao, [
        "GET /api/automations/flows", "GET /api/automations/summary", "GET /api/automations/sends",
        "GET /api/automations/direct/status", "GET /api/automations/direct/conversations",
      ]),
      C("/api/clients", "carteira", F.portao, ["GET /api/clients"]),
      C("/api/crm", "carteira", F.portao, [
        "GET /api/crm/leads", "GET /api/crm/:clientId/broadcasts", "GET /api/crm/:clientId/broadcasts/:id",
        "GET /api/crm/leads/:id/timeline", "GET /api/crm/sales", "GET /api/crm/products", "GET /api/crm/recovery",
        "GET /api/crm/automations", "GET /api/crm/automations/birthday-check", "GET /api/crm/subscriptions",
        "GET /api/crm/notifications", "GET /api/crm/settings", "GET /api/crm/conversions/rules",
        "GET /api/crm/conversions/review-queue",
      ]),
      C("/api/dashboard", "carteira", F.portao, ["GET /api/dashboard/client/:clientId?"]),
      C("/api/inbox", "carteira", F.portao, ["GET /api/inbox/events"]),
      C("/api/launches", "carteira", F.portao, [
        "GET /api/launches", "GET /api/launches/groups", "GET /api/launches/:id", "GET /api/launches/:id/dashboard",
        "GET /api/launches/:id/groups", "GET /api/launches/:id/groups/linkable",
        "GET /api/launches/:id/groups/:groupId/participants", "GET /api/launches/:id/groups-queue",
        "GET /api/launches/:id/leads", "GET /api/launches/:id/messages", "GET /api/launches/:id/private-messages",
        "GET /api/launches/:id/actions", "GET /api/launches/:id/analytics", "GET /api/launches/:id/inbox",
        "GET /api/launches/:id/webhooks",
      ]),
      C("/api/media", "carteira", F.portao, ["GET /api/media/files"]),
      C("/api/organic", "carteira", F.portao, [
        "GET /api/organic/:clientId/conexao-automacoes", "GET /api/organic/:clientId/visao-geral",
        "GET /api/organic/:clientId/conteudos", "GET /api/organic/:clientId/ranking",
        "GET /api/organic/:clientId/reels", "GET /api/organic/:clientId/stories", "GET /api/organic/:clientId/publico",
        "GET /api/organic/:clientId/comentarios", "GET /api/organic/:clientId/fila",
        "GET /api/organic/:clientId/desempenho", "GET /api/organic/:clientId/boletim/:mes",
        "GET /api/organic/:clientId/diagnostico", "GET /api/organic/:clientId/token-status",
        "GET /api/organic/:clientId/sync-status", "GET /api/organic/:clientId/melhor-horario",
        "GET /api/organic/:clientId/formatos", "GET /api/organic/:clientId/seguidores-curva",
        "GET /api/organic/:clientId/preferencias/temas",
      ]),
      C("/api/reports", "carteira", F.portao, [
        "GET /api/reports/:clientId/notes/:mes", "GET /api/reports/:clientId/config",
        "GET /api/reports/:clientId/:mes/completo",
      ]),
      C("/api/tasks", "carteira", F.portao, ["GET /api/tasks"]),
      C("/api/traffic", "carteira", F.portao, [
        "GET /api/traffic/:clientId/contas", "GET /api/traffic/:clientId/visao-geral",
        "GET /api/traffic/:clientId/alertas", "GET /api/traffic/:clientId/campanhas",
        "GET /api/traffic/:clientId/criativos", "GET /api/traffic/:clientId/leads",
        "GET /api/traffic/:clientId/leads/funil", "GET /api/traffic/:clientId/leads/campanhas",
        "GET /api/traffic/:clientId/leads/avisos", "GET /api/traffic/:clientId/leads-dataset",
        "GET /api/traffic/:clientId/leads-meta-status", "GET /api/traffic/:clientId/status",
        "GET /api/traffic/:clientId/config", "GET /api/traffic/:clientId/marcos",
      ]),
      C("/api/whatsapp", "carteira", F.portao, [
        "GET /api/whatsapp/instances", "GET /api/whatsapp/chats", "GET /api/whatsapp/chats/:id/messages",
        "GET /api/whatsapp/status", "GET /api/whatsapp/chats/:id/notes", "GET /api/whatsapp/chats/:id/janela",
      ]),
      C("detalhes do cliente do vínculo (lista branca de campos)", "carteira", F.clienteDetalhe, [
        "GET /api/clients/:id",
      ], { forma: "cliente" }),
      C("configuração de tarefas da organização", "organizacao", F.tarefaConfig, ["GET /api/tasks/config"]),
      C("modelos de relatório", "organizacao", F.modelos, ["GET /api/reports/templates"]),
      C(EU, "proprio", F.eu, ["GET /api/auth/me"]),
      C(EU, "proprio", F.pushAparelho, ["GET /api/push/subscriptions", "GET /api/push/preferences"]),
      C(EU, "proprio", F.termos, ["GET /api/terms/status"]),
      C("/api/media", "condicional", F.envioDoDono, [
        "GET /api/media/uploads/:id",
      ], { base: "carteira", condicao: { dono: "sessao" } }),
    ],
    criar: [
      C("/api/crm", "carteira", F.portao, ["POST /api/crm/:clientId/broadcasts/preview"]),
      C("/api/launches", "carteira", F.portao, [
        "POST /api/launches/:id/groups", "POST /api/launches/:id/groups/sync", "POST /api/launches/:id/leads/enrich",
        "POST /api/launches/:id/inbox/:inboxId/reject", "POST /api/launches/:id/inbox/:inboxId/ignore",
      ]),
      C(EU, "proprio", F.pushAparelho, ["POST /api/push/subscriptions"]),
      C(EU, "proprio", F.uso, ["POST /api/usage/tab-open"]),
    ],
    editar: [
      C("/api/crm", "carteira", F.portao, [
        "PATCH /api/crm/leads/:id", "PATCH /api/crm/recovery/:id", "PATCH /api/crm/notifications/:id/read",
      ]),
      C("/api/launches", "carteira", F.portao, [
        "PATCH /api/launches/groups/:id", "PATCH /api/launches/:id/groups/:groupId",
      ]),
      C("ajustes de conversão (sem tipo de negócio e simulação; ver D8)", "carteira", F.ajustesConversao, [
        "PATCH /api/crm/conversions/settings",
      ], { camposNegados: ["businessType", "simulationMode"] }),
      C(EU, "proprio", F.senha, ["POST /api/auth/change-password"]),
      C(EU, "proprio", F.pushAparelho, ["PUT /api/push/preferences"]),
      C("/api/media", "condicional", F.envioDoDono, [
        "PUT /api/media/uploads/:id/chunks/:index",
      ], { base: "carteira", condicao: { dono: "sessao" } }),
    ],
    excluir: [
      C(EU, "proprio", F.pushAparelho, ["DELETE /api/push/subscriptions", "DELETE /api/push/subscriptions/:id"]),
      C("/api/media", "condicional", F.envioDoDono, [
        "DELETE /api/media/uploads/:id",
      ], { base: "carteira", condicao: { dono: "sessao" } }),
    ],
    aprovar: [],
    exportar: [
      C("/api/traffic", "carteira", F.portao, ["GET /api/traffic/:clientId/leads.csv"]),
    ],
    alterarCampanha: [],
    atribuir: [],
    auditar: [
      C("/api/crm", "carteira", F.portao, ["GET /api/crm/conversions/audit-logs"]),
      C("/api/launches", "carteira", F.portao, ["GET /api/launches/:id/webhooks/:webhookId/deliveries"]),
    ],
  },
  CLIENT: {
    ler: [
      C("/api/automations", "carteira", F.portao, [
        "GET /api/automations/flows", "GET /api/automations/summary", "GET /api/automations/sends",
      ]),
      C("/api/clients", "carteira", F.portao, ["GET /api/clients"]),
      C("/api/crm", "carteira", F.portao, [
        "GET /api/crm/leads", "GET /api/crm/:clientId/broadcasts", "GET /api/crm/:clientId/broadcasts/:id",
        "GET /api/crm/leads/:id/timeline", "GET /api/crm/sales", "GET /api/crm/products", "GET /api/crm/recovery",
        "GET /api/crm/automations", "GET /api/crm/automations/birthday-check", "GET /api/crm/subscriptions",
        "GET /api/crm/notifications", "GET /api/crm/settings", "GET /api/crm/conversions/rules",
        "GET /api/crm/conversions/review-queue",
      ]),
      C("/api/dashboard", "carteira", F.portao, ["GET /api/dashboard/client/:clientId?"]),
      C("/api/inbox", "carteira", F.portao, ["GET /api/inbox/events"]),
      C("/api/launches", "carteira", F.portao, [
        "GET /api/launches", "GET /api/launches/groups", "GET /api/launches/:id", "GET /api/launches/:id/dashboard",
        "GET /api/launches/:id/groups", "GET /api/launches/:id/groups/linkable",
        "GET /api/launches/:id/groups/:groupId/participants", "GET /api/launches/:id/groups-queue",
        "GET /api/launches/:id/leads", "GET /api/launches/:id/messages", "GET /api/launches/:id/private-messages",
        "GET /api/launches/:id/actions", "GET /api/launches/:id/analytics", "GET /api/launches/:id/inbox",
        "GET /api/launches/:id/webhooks",
      ]),
      C("/api/media", "carteira", F.portao, ["GET /api/media/files"]),
      C("/api/organic", "carteira", F.portao, [
        "GET /api/organic/:clientId/conexao-automacoes", "GET /api/organic/:clientId/visao-geral",
        "GET /api/organic/:clientId/conteudos", "GET /api/organic/:clientId/ranking",
        "GET /api/organic/:clientId/reels", "GET /api/organic/:clientId/stories", "GET /api/organic/:clientId/publico",
        "GET /api/organic/:clientId/comentarios", "GET /api/organic/:clientId/fila",
        "GET /api/organic/:clientId/desempenho", "GET /api/organic/:clientId/boletim/:mes",
        "GET /api/organic/:clientId/diagnostico", "GET /api/organic/:clientId/token-status",
        "GET /api/organic/:clientId/sync-status", "GET /api/organic/:clientId/melhor-horario",
        "GET /api/organic/:clientId/formatos", "GET /api/organic/:clientId/seguidores-curva",
        "GET /api/organic/:clientId/preferencias/temas",
      ]),
      C("/api/reports", "carteira", F.portao, [
        "GET /api/reports/:clientId/notes/:mes", "GET /api/reports/:clientId/config",
        "GET /api/reports/:clientId/:mes/completo",
      ]),
      C("/api/tasks", "carteira", F.portao, ["GET /api/tasks"]),
      C("/api/traffic", "carteira", F.portao, [
        "GET /api/traffic/:clientId/contas", "GET /api/traffic/:clientId/visao-geral",
        "GET /api/traffic/:clientId/alertas", "GET /api/traffic/:clientId/campanhas",
        "GET /api/traffic/:clientId/criativos", "GET /api/traffic/:clientId/leads",
        "GET /api/traffic/:clientId/leads/funil", "GET /api/traffic/:clientId/leads/campanhas",
        "GET /api/traffic/:clientId/leads/avisos", "GET /api/traffic/:clientId/leads-dataset",
        "GET /api/traffic/:clientId/leads-meta-status", "GET /api/traffic/:clientId/status",
        "GET /api/traffic/:clientId/config", "GET /api/traffic/:clientId/marcos",
      ]),
      C("/api/whatsapp", "carteira", F.portao, [
        "GET /api/whatsapp/instances", "GET /api/whatsapp/chats", "GET /api/whatsapp/chats/:id/messages",
        "GET /api/whatsapp/status", "GET /api/whatsapp/chats/:id/notes", "GET /api/whatsapp/chats/:id/janela",
      ]),
      C("detalhes do cliente do vínculo (lista branca de campos)", "carteira", F.clienteDetalhe, [
        "GET /api/clients/:id",
      ], { forma: "cliente" }),
      C("configuração de tarefas da organização", "organizacao", F.tarefaConfig, ["GET /api/tasks/config"]),
      C("modelos de relatório", "organizacao", F.modelos, ["GET /api/reports/templates"]),
      C(EU, "proprio", F.eu, ["GET /api/auth/me"]),
      C(EU, "proprio", F.pushAparelho, ["GET /api/push/subscriptions", "GET /api/push/preferences"]),
      C(EU, "proprio", F.termos, ["GET /api/terms/status"]),
      C("/api/media", "condicional", F.envioDoDono, [
        "GET /api/media/uploads/:id",
      ], { base: "carteira", condicao: { dono: "sessao" } }),
      C("/api/tasks", "condicional", F.tarefaOculta, [
        "GET /api/tasks/:id", "GET /api/tasks/:id/comments",
      ], { base: "carteira", condicao: { visibilidade: "CLIENT" } }),
    ],
    criar: [
      C("/api/crm", "carteira", F.portao, ["POST /api/crm/:clientId/broadcasts/preview"]),
      C("/api/launches", "carteira", F.portao, [
        "POST /api/launches/:id/groups", "POST /api/launches/:id/groups/sync", "POST /api/launches/:id/leads/enrich",
        "POST /api/launches/:id/inbox/:inboxId/reject", "POST /api/launches/:id/inbox/:inboxId/ignore",
        "POST /api/launches/:id/webhooks/:webhookId/test",
      ]),
      C("/api/whatsapp", "carteira", F.portao, [
        "POST /api/whatsapp/instances", "POST /api/whatsapp/instances/refresh-status",
      ]),
      C(EU, "proprio", F.pushAparelho, ["POST /api/push/subscriptions"]),
      C(EU, "proprio", F.termos, ["POST /api/terms/accept"]),
      C(EU, "proprio", F.uso, ["POST /api/usage/tab-open"]),
      C("/api/tasks", "condicional", F.tarefaOculta, [
        "POST /api/tasks/:id/comments",
      ], { base: "carteira", condicao: { visibilidade: "CLIENT" } }),
    ],
    editar: [
      C("/api/crm", "carteira", F.portao, [
        "PATCH /api/crm/leads/:id", "PATCH /api/crm/recovery/:id", "PATCH /api/crm/automations/:id",
        "PATCH /api/crm/notifications/:id/read", "PATCH /api/crm/settings", "PATCH /api/crm/conversions/rules/:id",
      ]),
      C("/api/launches", "carteira", F.portao, [
        "PATCH /api/launches/groups/:id", "PATCH /api/launches/:id", "PATCH /api/launches/:id/groups/:groupId",
      ]),
      C("ajustes de conversão (sem tipo de negócio e simulação; ver D8)", "carteira", F.ajustesConversao, [
        "PATCH /api/crm/conversions/settings",
      ], { camposNegados: ["businessType", "simulationMode"] }),
      C(EU, "proprio", F.senha, ["POST /api/auth/change-password"]),
      C(EU, "proprio", F.pushAparelho, ["PUT /api/push/preferences"]),
      C("/api/media", "condicional", F.envioDoDono, [
        "PUT /api/media/uploads/:id/chunks/:index",
      ], { base: "carteira", condicao: { dono: "sessao" } }),
    ],
    excluir: [
      C("/api/crm", "carteira", F.portao, ["DELETE /api/crm/leads/:id", "DELETE /api/crm/conversions/rules/:id"]),
      C("/api/launches", "carteira", F.portao, ["DELETE /api/launches/:id/groups/:groupId"]),
      C(EU, "proprio", F.pushAparelho, ["DELETE /api/push/subscriptions", "DELETE /api/push/subscriptions/:id"]),
      C("/api/media", "condicional", F.envioDoDono, [
        "DELETE /api/media/uploads/:id",
      ], { base: "carteira", condicao: { dono: "sessao" } }),
    ],
    aprovar: [
      C("/api/tasks", "condicional", F.tarefaOculta, [
        "POST /api/tasks/:id/approve", "POST /api/tasks/:id/request-changes",
      ], { base: "carteira", condicao: { visibilidade: "CLIENT" } }),
    ],
    exportar: [
      C("/api/traffic", "carteira", F.portao, ["GET /api/traffic/:clientId/leads.csv"]),
    ],
    alterarCampanha: [],
    atribuir: [],
    auditar: [
      C("/api/crm", "carteira", F.portao, ["GET /api/crm/conversions/audit-logs"]),
      C("/api/launches", "carteira", F.portao, ["GET /api/launches/:id/webhooks/:webhookId/deliveries"]),
      C("/api/tasks", "condicional", F.tarefaOculta, [
        "GET /api/tasks/:id/history",
      ], { base: "carteira", condicao: { visibilidade: "CLIENT" } }),
    ],
  },
};

const NOTA: Record<Papel, string> = {
  SUPER_ADMIN: "a organização da sessão; global só nas rotas com prova de que alcançam outra organização",
  OWNER: "a organização inteira; único que encerra cliente, exporta contatos/fluxos e mexe em gateway e avisos de lead",
  ADMIN: "a organização, menos o que é só do OWNER (ver D10); não cria, promove nem edita usuário OWNER/ADMIN",
  GESTOR: "carteira: clientes do vínculo, com os módulos liberados; modelos de relatório e configuração de tarefas são da organização",
  COLLABORATOR: "atendente: opera lead, conversa e mensagem nos módulos liberados; não configura (ver D3, D4, D8, D9)",
  CLIENT: "cliente: o próprio cliente; tarefas só com visibilidade CLIENT; aprova tarefa e venda na fila de revisão",
};
const FONTES_DO_PAPEL = (papel: Papel): string[] =>
  (RESTRITOS as readonly string[]).includes(papel) ? [F.vinculo, F.portao, F.guarda] : [F.irrestrito, F.orgScope, ...(papel === "SUPER_ADMIN" ? [F.saPassa] : [])];

/** Toda célula: regra-base "nenhum"; vale só o que está em `concessoes`. */
export const MATRIZ: Record<Acao, Record<Papel, Regra>> = Object.fromEntries(
  ACOES.map((acao) => [
    acao,
    Object.fromEntries(PAPEIS.map((papel) => [papel, { escopo: "nenhum", nota: NOTA[papel], concessoes: CONCESSOES[papel][acao], fontes: FONTES_DO_PAPEL(papel) }])),
  ]),
) as Record<Acao, Record<Papel, Regra>>;

/** Divergências achadas ao escrever a matriz. Registradas, não corrigidas (cada uma vira FIX ou decisão do dono). */
export const DIVERGENCIAS: Array<{ id: string; descricao: string; fonte: string }> = [
  {
    id: "D1",
    descricao: "requireClientScope (scope.ts) não é usado por nenhuma rota e deixa SUPER_ADMIN passar antes da checagem de organização: parece guarda e não guarda nada (R15 P4).",
    fonte: "middlewares/scope.ts#requireClientScope",
  },
  {
    id: "D2",
    descricao: "toGrowthRole cai no default CLIENT_OWNER: papel novo no enum vira cliente sem decisão (R15 §8 item 8). O teste da matriz exige PAPEIS = UserRole, o que cobre a matriz, mas não o switch.",
    fonte: "middlewares/auth.ts#toGrowthRole",
  },
  {
    id: "D3",
    descricao: "COLLABORATOR exporta o relatório executivo (/api/reports/export) e os leads do tráfego em CSV sem denyAttendant, contra a regra IAM-2 escrita em denyAttendant (\"o atendente não exporta\").",
    fonte: F.relatorioExporta,
  },
  {
    id: "D4",
    descricao: "COLLABORATOR cancela aviso e ação agendada de lançamento (sem denyAttendant), mas não exclui lançamento, grupo nem mídia.",
    fonte: F.lancCancela,
  },
  {
    id: "D5",
    descricao: "GESTOR e CLIENT excluem lead (eraseSubject, apagamento do titular) e CLIENT exclui lançamento do próprio cliente; a R15 §8 (auditorias/governanca-gestores/rodadas/R15-seguranca-lgpd.md) propõe só OWNER/ADMIN apagando lead.",
    fonte: F.leadExclui,
  },
  {
    id: "D6",
    descricao: "CLIENT e COLLABORATOR com o módulo crm leem a trilha de auditoria de conversões (listAuditLogs); a R15 §8 propõe \"auditar\" = N para esses papéis.",
    fonte: F.trilhaConversoes,
  },
  {
    id: "D7",
    descricao: "/api/agency/portfolio tem três camadas redundantes para o GESTOR: o enforceAccess global já nega antes de tudo (ACESSO_NEGADO: a rota não é módulo nem compartilhada); o requireGrowthRoles da rota aceitaria o perfil AGENCY_OPERATOR; e o handler recusa de novo. Inconsistência de desenho (R15 P2), não brecha.",
    fonte: F.carteiraOwner,
  },
  {
    id: "D8",
    descricao: "COLLABORATOR grava parte dos ajustes de conversão (PATCH /api/crm/conversions/settings: conversionTrackingEnabled, wabaAccountId, wabaDatasetId) sem denyAttendant, contra a regra IAM-2 (\"não configura\"); só tipo de negócio e modo simulação exigem MASTER_AGENCY.",
    fonte: F.ajustesConversao,
  },
  {
    id: "D9",
    descricao: "COLLABORATOR altera nome, status e posição de grupo de lançamento (updateGroup, sem denyAttendant), enquanto a configuração do lançamento lhe é negada.",
    fonte: F.lancGrupo,
  },
  {
    id: "D10",
    descricao: "ADMIN não equivale ao OWNER: avisos de novo lead e gateway do WhatsApp são só OWNER; tipo de negócio e modo simulação das conversões exigem MASTER_AGENCY (perfil que ADMIN não tem). E o OWNER não altera master.send (só SUPER_ADMIN).",
    fonte: F.mestre,
  },
  {
    id: "D11",
    descricao: "COLLABORATOR rejeita item da fila de revisão de vendas (rejectReviewQueueItem não barra atendente), mas leva 403 ao aprovar o mesmo item (approveReviewQueueItem barra). Achado pela medição da lista de permissões da GT.1.",
    fonte: "modules/conversions/conversion.controller.ts#rejectReviewQueueItem",
  },
];

/**
 * Inventário completo das rotas registradas no express ("MÉTODO padrão"; ALL = app.all), concedidas ou não. O teste
 * exige que seja igual à pilha real: rota nova ou removida pede atualização aqui. O seletor identifica o pedido
 * por este inventário, para que uma rota fixa sem concessão ("PATCH /api/tasks/config") nunca herde a concessão da
 * rota com parâmetro ("PATCH /api/tasks/:id").
 */
export const INVENTARIO: readonly string[] = [
  "GET /api/hub/episodes/weekly", "POST /api/hub/episodes", "POST /api/hub/episodes/weekly",
  "GET /api/admin/lead-notify/clients", "PUT /api/admin/lead-notify/clients/:id",
  "PUT /api/admin/lead-notify/clients/:id/forms/:formId",
  "POST /api/admin/lead-notify/clients/:id/forms/:formId/preview",
  "GET /api/admin/lead-notify/clients/:id/forms/:formId/questions",
  "POST /api/admin/lead-notify/clients/:id/forms/:formId/test", "GET /api/admin/lead-notify/settings",
  "PUT /api/admin/lead-notify/settings/smtp", "POST /api/admin/lead-notify/settings/smtp/test",
  "PUT /api/admin/lead-notify/settings/whatsapp", "POST /api/admin/lead-notify/settings/whatsapp/test",
  "GET /api/admin/users", "POST /api/admin/users", "PATCH /api/admin/users/:id",
  "POST /api/admin/users/:id/access-link", "GET /api/admin/whatsapp/entrada", "GET /api/admin/whatsapp/gateway",
  "PUT /api/admin/whatsapp/gateway", "GET /api/admin/whatsapp/gateway/chips",
  "PUT /api/admin/whatsapp/gateway/chips/:instanceKey/token", "GET /api/admin/whatsapp/master/:id/cap",
  "PUT /api/admin/whatsapp/master/:id/cap", "GET /api/admin/whatsapp/master/:id/quality",
  "PUT /api/admin/whatsapp/master/:id/send", "GET /api/admin/whatsapp/message-costs", "GET /api/agency/portfolio",
  "GET /api/agency/task-routines", "PUT /api/agency/task-routines/:routineId", "GET /api/ai/comment-replies",
  "POST /api/ai/comment-replies", "GET /api/ai/knowledge", "POST /api/ai/knowledge", "DELETE /api/ai/knowledge/:id",
  "PATCH /api/ai/knowledge/:id", "POST /api/ai/qualification/batches", "GET /api/ai/qualification/batches/:loteId",
  "GET /api/ai/suggestions", "PATCH /api/ai/suggestions/:id", "POST /api/ai/suggestions/:id/approve",
  "POST /api/ai/suggestions/:id/reject", "GET /api/ai/suggestions/unconfirmed", "POST /api/ai/suggestions/:id/retry-send",
  "POST /api/ai/suggestions/:id/checked", "GET /api/ai/whatsapp-replies", "POST /api/ai/whatsapp-replies",
  "POST /api/auth/access-link/check", "POST /api/auth/access-link/use", "POST /api/auth/change-password",
  "POST /api/auth/login", "POST /api/auth/logout", "GET /api/auth/me", "POST /api/auth/refresh",
  "GET /api/automations/contact-runs", "GET /api/automations/contacts", "GET /api/automations/contacts/export",
  "GET /api/automations/direct/status", "GET /api/automations/direct/conversations",
  "GET /api/automations/direct/conversations/:id", "GET /api/automations/direct/conversations/:id/messages",
  "POST /api/automations/direct/conversations/:id/messages", "POST /api/automations/direct/conversations/:id/read",
  "POST /api/automations/direct/conversations/:id/automations/pause",
  "POST /api/automations/direct/conversations/:id/optout/revoke", "POST /api/automations/direct/sync",
  "GET /api/automations/flows", "POST /api/automations/flows", "PUT /api/automations/flows/:id",
  "POST /api/automations/flows/:id/activate", "POST /api/automations/flows/:id/deactivate",
  "POST /api/automations/flows/:id/publish", "POST /api/automations/flows/:id/simulate",
  "GET /api/automations/flows/:id/whatsapp-templates", "GET /api/automations/instagram/midias", "GET /api/automations/link-domains",
  "POST /api/automations/link-domains", "DELETE /api/automations/link-domains/:id", "GET /api/automations/sends",
  "PUT /api/automations/sends/pause", "GET /api/automations/summary", "POST /api/checkout-intent", "GET /api/clients",
  "POST /api/clients", "GET /api/clients/:clientId/task-routines",
  "PUT /api/clients/:clientId/task-routines/:routineId", "GET /api/clients/:id", "PUT /api/clients/:id",
  "POST /api/clients/:id/encerrar", "GET /api/clients/:id/export/contatos.csv",
  "GET /api/clients/:id/export/fluxos.csv", "GET /api/clients/:id/instagram-diagnostic",
  "GET /api/clients/:id/pixels", "POST /api/clients/:id/pixels", "PATCH /api/clients/:id/pixels/:pixelRowId",
  "POST /api/clients/:id/validate-meta-token", "GET /api/clients/routines", "POST /api/clients/validate-meta-token",
  "GET /api/crm/:clientId/broadcasts", "POST /api/crm/:clientId/broadcasts", "GET /api/crm/:clientId/broadcasts/:id",
  "POST /api/crm/:clientId/broadcasts/preview", "GET /api/crm/automations", "PATCH /api/crm/automations/:id",
  "GET /api/crm/automations/birthday-check", "GET /api/crm/conversions/audit-logs",
  "POST /api/crm/conversions/mark-sale", "GET /api/crm/conversions/review-queue",
  "POST /api/crm/conversions/review-queue/:id/approve", "POST /api/crm/conversions/review-queue/:id/reject",
  "GET /api/crm/conversions/rules", "POST /api/crm/conversions/rules", "DELETE /api/crm/conversions/rules/:id",
  "PATCH /api/crm/conversions/rules/:id", "PATCH /api/crm/conversions/settings", "POST /api/crm/import-csv",
  "GET /api/crm/leads", "POST /api/crm/leads", "DELETE /api/crm/leads/:id", "PATCH /api/crm/leads/:id",
  "GET /api/crm/leads/:id/export", "GET /api/crm/leads/:id/timeline", "POST /api/crm/leads/import-csv",
  "GET /api/crm/notifications", "PATCH /api/crm/notifications/:id/read", "POST /api/crm/offboard",
  "GET /api/crm/privacy-requests", "GET /api/crm/products", "GET /api/crm/recovery", "PATCH /api/crm/recovery/:id",
  "GET /api/crm/sales", "POST /api/crm/sales", "GET /api/crm/settings", "PATCH /api/crm/settings",
  "GET /api/crm/subscriptions", "GET /api/crm/webhooks", "PATCH /api/crm/webhooks",
  "POST /api/crm/webhooks/regenerate", "GET /api/dashboard/agency", "GET /api/dashboard/client/:clientId?",
  "POST /api/events", "GET /api/hub/registry/conflitos", "POST /api/hub/registry/numero", "GET /api/inbox/events",
  "PUT /api/instagram/clients/:clientId/accounts/:accountId/ice-breakers", "GET /api/launches", "POST /api/launches",
  "DELETE /api/launches/:id", "GET /api/launches/:id", "PATCH /api/launches/:id", "GET /api/launches/:id/actions",
  "POST /api/launches/:id/actions", "DELETE /api/launches/:id/actions/:actionId", "GET /api/launches/:id/analytics",
  "GET /api/launches/:id/dashboard", "GET /api/launches/:id/groups", "POST /api/launches/:id/groups",
  "GET /api/launches/:id/groups-queue", "DELETE /api/launches/:id/groups/:groupId",
  "PATCH /api/launches/:id/groups/:groupId", "GET /api/launches/:id/groups/:groupId/participants",
  "POST /api/launches/:id/groups/link", "GET /api/launches/:id/groups/linkable", "POST /api/launches/:id/groups/sync",
  "GET /api/launches/:id/inbox", "POST /api/launches/:id/inbox/:inboxId/ignore",
  "POST /api/launches/:id/inbox/:inboxId/reject", "POST /api/launches/:id/inbox/:inboxId/send",
  "GET /api/launches/:id/leads", "POST /api/launches/:id/leads/enrich", "GET /api/launches/:id/leads/export.csv",
  "GET /api/launches/:id/messages", "POST /api/launches/:id/messages", "DELETE /api/launches/:id/messages/:messageId",
  "GET /api/launches/:id/private-messages", "POST /api/launches/:id/private-messages",
  "GET /api/launches/:id/webhooks", "POST /api/launches/:id/webhooks",
  "GET /api/launches/:id/webhooks/:webhookId/deliveries", "POST /api/launches/:id/webhooks/:webhookId/test",
  "GET /api/launches/groups", "PATCH /api/launches/groups/:id", "POST /api/launches/participant-webhook",
  "GET /api/media/files", "DELETE /api/media/files/:id", "GET /api/media/files/:id", "GET /api/media/files/:id/raw",
  "POST /api/media/files/:id/transcribe", "POST /api/media/uploads", "DELETE /api/media/uploads/:id",
  "GET /api/media/uploads/:id", "PUT /api/media/uploads/:id/chunks/:index", "POST /api/media/uploads/:id/complete",
  "GET /api/organic/:clientId/boletim/:mes", "GET /api/organic/:clientId/comentarios",
  "POST /api/organic/:clientId/comentarios/:id/responder", "POST /api/organic/:clientId/comentarios/:id/status",
  "GET /api/organic/:clientId/conexao-automacoes", "GET /api/organic/:clientId/conteudos",
  "GET /api/organic/:clientId/conteudos/:id", "GET /api/organic/:clientId/desempenho",
  "GET /api/organic/:clientId/diagnostico", "GET /api/organic/:clientId/fila", "GET /api/organic/:clientId/formatos",
  "GET /api/organic/:clientId/melhor-horario", "GET /api/organic/:clientId/preferencias/temas",
  "PUT /api/organic/:clientId/preferencias/temas", "GET /api/organic/:clientId/publico",
  "GET /api/organic/:clientId/ranking", "GET /api/organic/:clientId/reels",
  "GET /api/organic/:clientId/seguidores-curva", "GET /api/organic/:clientId/stories",
  "POST /api/organic/:clientId/sync", "GET /api/organic/:clientId/sync-status",
  "GET /api/organic/:clientId/token-status", "GET /api/organic/:clientId/visao-geral",
  "GET /api/public/reports/:token", "GET /api/public/reports/:token/thumb/:key", "GET /api/push/campaigns",
  "POST /api/push/campaigns", "POST /api/push/campaigns/:id/cancel", "POST /api/push/campaigns/preview-audience",
  "GET /api/push/preferences", "PUT /api/push/preferences", "GET /api/push/public-key", "GET /api/push/rules",
  "POST /api/push/rules", "DELETE /api/push/rules/:id", "PUT /api/push/rules/:id", "POST /api/push/rules/:id/test",
  "DELETE /api/push/subscriptions", "GET /api/push/subscriptions", "POST /api/push/subscriptions",
  "DELETE /api/push/subscriptions/:id", "POST /api/push/test", "GET /api/reports/:clientId/:mes/completo",
  "POST /api/reports/:clientId/aplicar-modelo", "GET /api/reports/:clientId/config",
  "PUT /api/reports/:clientId/config", "POST /api/reports/:clientId/enviar", "GET /api/reports/:clientId/links",
  "POST /api/reports/:clientId/links", "DELETE /api/reports/:clientId/links/:id",
  "GET /api/reports/:clientId/notes/:mes", "PUT /api/reports/:clientId/notes/:mes",
  "GET /api/reports/:clientId/thumb/:key", "GET /api/reports/export/:format?", "GET /api/reports/templates",
  "POST /api/reports/templates", "DELETE /api/reports/templates/:id", "PUT /api/reports/templates/:id",
  "GET /api/task-routines", "POST /api/task-routines", "DELETE /api/task-routines/:id",
  "PATCH /api/task-routines/:id", "GET /api/tasks", "POST /api/tasks", "DELETE /api/tasks/:id", "GET /api/tasks/:id",
  "PATCH /api/tasks/:id", "POST /api/tasks/:id/approve", "PATCH /api/tasks/:id/checklist/:checklistId",
  "GET /api/tasks/:id/comments", "POST /api/tasks/:id/comments", "POST /api/tasks/:id/end-series",
  "GET /api/tasks/:id/history", "POST /api/tasks/:id/request-changes", "PATCH /api/tasks/:id/status",
  "GET /api/tasks/config", "PATCH /api/tasks/config", "POST /api/terms/accept", "GET /api/terms/status",
  "GET /api/traffic/:clientId/alertas", "GET /api/traffic/:clientId/campanhas",
  "POST /api/traffic/:clientId/campanhas/status", "GET /api/traffic/:clientId/config",
  "PUT /api/traffic/:clientId/config", "GET /api/traffic/:clientId/contas", "GET /api/traffic/:clientId/criativos",
  "GET /api/traffic/:clientId/criativos/:key", "GET /api/traffic/:clientId/leads",
  "GET /api/traffic/:clientId/leads-dataset", "PUT /api/traffic/:clientId/leads-dataset",
  "POST /api/traffic/:clientId/leads-dataset/teste", "GET /api/traffic/:clientId/leads-meta-status",
  "GET /api/traffic/:clientId/leads.csv", "GET /api/traffic/:clientId/leads/:id",
  "PATCH /api/traffic/:clientId/leads/:id/etapa", "GET /api/traffic/:clientId/leads/avisos",
  "POST /api/traffic/:clientId/leads/avisos/reenviar", "GET /api/traffic/:clientId/leads/campanhas",
  "POST /api/traffic/:clientId/leads/etapas", "GET /api/traffic/:clientId/leads/funil",
  "GET /api/traffic/:clientId/marcos", "POST /api/traffic/:clientId/marcos",
  "DELETE /api/traffic/:clientId/marcos/:id", "GET /api/traffic/:clientId/midia/:key/thumb",
  "GET /api/traffic/:clientId/midia/:key/video", "GET /api/traffic/:clientId/publicos",
  "GET /api/traffic/:clientId/status", "POST /api/traffic/:clientId/sync", "GET /api/traffic/:clientId/visao-geral",
  "POST /api/usage/tab-open", "GET /api/users", "POST /api/webhook/kiwify/:pixel_key", "POST /api/webhooks/eduzz",
  "POST /api/webhooks/hotmart", "POST /api/webhooks/kiwify", "POST /api/webhooks/meta/deauthorize",
  "GET /api/webhooks/meta/instagram", "POST /api/webhooks/meta/instagram", "GET /api/webhooks/meta/leadgen",
  "POST /api/webhooks/meta/leadgen", "GET /api/webhooks/meta/whatsapp", "POST /api/webhooks/meta/whatsapp",
  "POST /api/webhooks/simulate", "POST /api/webhooks/whatsapp/evogo/:numberId/:sig",
  "POST /api/webhooks/whatsapp/evolution/:numberId/:sig", "ALL /api/webhooks/whatsapp/meta/:orgId",
  "GET /api/whatsapp/changes", "GET /api/whatsapp/chats", "PATCH /api/whatsapp/chats/:id",
  "POST /api/whatsapp/chats/:id/assign", "GET /api/whatsapp/chats/:id/janela", "GET /api/whatsapp/chats/:id/messages",
  "POST /api/whatsapp/chats/:id/modelo", "GET /api/whatsapp/chats/:id/notes", "POST /api/whatsapp/chats/:id/notes",
  "POST /api/whatsapp/chats/:id/release", "POST /api/whatsapp/chats/:id/situation",
  "POST /api/whatsapp/chats/:id/transfer", "POST /api/whatsapp/chats/open", "POST /api/whatsapp/chats/send",
  "POST /api/whatsapp/click-redirect", "PUT /api/whatsapp/clients/:clientId/pause",
  "GET /api/whatsapp/connect/:instanceKey?", "POST /api/whatsapp/connection/complete",
  "POST /api/whatsapp/connection/start", "POST /api/whatsapp/inbound-webhook", "GET /api/whatsapp/inbox-recursos",
  "GET /api/whatsapp/instances", "POST /api/whatsapp/instances", "PATCH /api/whatsapp/instances/:instanceKey",
  "PATCH /api/whatsapp/instances/:instanceKey/cap", "GET /api/whatsapp/instances/:instanceKey/qr-risk",
  "POST /api/whatsapp/instances/:instanceKey/qr-risk", "POST /api/whatsapp/instances/refresh-status",
  "POST /api/whatsapp/presence", "POST /api/whatsapp/sendgate/preview", "GET /api/whatsapp/status",
  "POST /api/whatsapp/suppressions/revoke", "GET /api/whatsapp/tempo-resposta", "GET /health", "GET /health/ready",
  "GET /l/:slug", "GET /r/:token/:ref", "GET /s/:pixel_key.js",
];

/**
 * Rotas cujo router diferencia maiúsculas (Router({ caseSensitive: true }) ou o app, que liga "case sensitive
 * routing"). As DEMAIS vêm de Router() sem a opção e casam sem diferenciar caixa ("/api/auth/ME" = "/api/auth/me"),
 * como no express; o prefixo "/api" em si tem de vir em minúsculas (app.ts recusa "/API/..." antes dos routers).
 * O teste exige que a lista seja igual à caixa de cada rota na pilha real.
 */
export const CAIXA_EXATA: readonly string[] = [
  "DELETE /api/push/rules/:id", "DELETE /api/push/subscriptions", "DELETE /api/push/subscriptions/:id",
  "GET /api/admin/lead-notify/clients", "GET /api/admin/lead-notify/clients/:id/forms/:formId/questions",
  "GET /api/admin/lead-notify/settings", "GET /api/clients", "GET /api/clients/:id",
  "GET /api/clients/:id/export/contatos.csv", "GET /api/clients/:id/export/fluxos.csv",
  "GET /api/clients/:id/instagram-diagnostic", "GET /api/clients/:id/pixels", "GET /api/push/campaigns",
  "GET /api/push/preferences", "GET /api/push/public-key", "GET /api/push/rules", "GET /api/push/subscriptions",
  "GET /api/terms/status", "PATCH /api/clients/:id/pixels/:pixelRowId",
  "POST /api/admin/lead-notify/clients/:id/forms/:formId/preview",
  "POST /api/admin/lead-notify/clients/:id/forms/:formId/test", "POST /api/admin/lead-notify/settings/smtp/test",
  "POST /api/admin/lead-notify/settings/whatsapp/test", "POST /api/clients", "POST /api/clients/:id/encerrar",
  "POST /api/clients/:id/pixels", "POST /api/clients/:id/validate-meta-token",
  "POST /api/clients/validate-meta-token", "POST /api/push/campaigns", "POST /api/push/campaigns/:id/cancel",
  "POST /api/push/campaigns/preview-audience", "POST /api/push/rules", "POST /api/push/rules/:id/test",
  "POST /api/push/subscriptions", "POST /api/push/test", "POST /api/terms/accept", "POST /api/usage/tab-open",
  "POST /api/whatsapp/connection/complete", "POST /api/whatsapp/connection/start",
  "PUT /api/admin/lead-notify/clients/:id", "PUT /api/admin/lead-notify/clients/:id/forms/:formId",
  "PUT /api/admin/lead-notify/settings/smtp", "PUT /api/admin/lead-notify/settings/whatsapp", "PUT /api/clients/:id",
  "PUT /api/push/preferences", "PUT /api/push/rules/:id",
];
const CAIXA_EXATA_SET = new Set(CAIXA_EXATA);

/**
 * Rotas que a medição não decide, com os papéis e o motivo (gerado da medição): papel sem 2xx e sem recusa em
 * nenhuma forma (400/415/422 de formato, 409/410 de estado do dado falso, 5xx de operação não modelada, rede);
 * papel que passa no cliente A sem decisão no B (escopo indeterminado); rota em que NENHUM papel passa (a recusa de
 * todos não prova nada); e rota com limitador de taxa (o resultado depende da ordem dos pedidos). Ficam sem concessão
 * para esses papéis (o seletor dá "nenhum": subconcessão, nunca concessão a mais). O teste exige que a lista seja
 * exatamente o que a medição acha (as de limitador ficam fora da medição).
 */
export const INCONCLUSIVOS: Record<string, { papeis: readonly Papel[]; motivo: string }> = {
  "GET /api/automations/direct/conversations/:id": { papeis: PAPEIS, motivo: "nenhum papel passa (OWNER: 404 NOT_FOUND): IG.dm, sem conta em IG_DM_ACCOUNTS no teste a conversa não existe (SQL cru)" },
  "GET /api/automations/direct/conversations/:id/messages": { papeis: PAPEIS, motivo: "nenhum papel passa (OWNER: 404 NOT_FOUND): IG.dm, sem conta em IG_DM_ACCOUNTS no teste a conversa não existe (SQL cru)" },
  "POST /api/automations/direct/conversations/:id/messages": { papeis: PAPEIS, motivo: "nenhum papel passa (OWNER: 404 NOT_FOUND): IG.dm, sem conta em IG_DM_ACCOUNTS no teste a conversa não existe (SQL cru)" },
  "POST /api/automations/direct/conversations/:id/read": { papeis: PAPEIS, motivo: "nenhum papel passa (OWNER: 404 NOT_FOUND): IG.dm, sem conta em IG_DM_ACCOUNTS no teste a conversa não existe (SQL cru)" },
  "POST /api/automations/direct/conversations/:id/automations/pause": { papeis: PAPEIS, motivo: "nenhum papel passa (OWNER: 404 NOT_FOUND): IG.dm, sem conta em IG_DM_ACCOUNTS no teste a conversa não existe (SQL cru)" },
  "POST /api/automations/direct/conversations/:id/optout/revoke": { papeis: PAPEIS, motivo: "nenhum papel passa (OWNER: 404 NOT_FOUND): IG.dm, sem conta em IG_DM_ACCOUNTS no teste a conversa não existe (SQL cru)" },
  "POST /api/automations/direct/sync": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR"], motivo: "nenhum papel da equipe passa (OWNER: 409 NAO_LIBERADA; CLIENT: 403): IG.dm, sem conta em IG_DM_ACCOUNTS no teste (estado do dado)" },
  "DELETE /api/ai/knowledge/:id": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR: 400 MISSING_VERSION (formato: o corpo/consulta sintéticos não passam na validação)" },
  "DELETE /api/automations/link-domains/:id": { papeis: PAPEIS, motivo: "nenhum papel passa (OWNER: 404 NOT_FOUND): o recurso/sessão não é achado pelo banco falso (SQL cru ou campo não modelado)" },
  "DELETE /api/launches/:id": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/CLIENT: 400 (formato: o corpo/consulta sintéticos não passam na validação)" },
  "DELETE /api/launches/:id/actions/:actionId": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/COLLABORATOR/CLIENT: 409 NOT_CANCELABLE (estado do dado falso (conflito/encerrado))" },
  "DELETE /api/launches/:id/messages/:messageId": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/COLLABORATOR/CLIENT: 409 NOT_CANCELABLE (estado do dado falso (conflito/encerrado))" },
  "DELETE /api/media/files/:id": { papeis: PAPEIS, motivo: "nenhum papel passa (OWNER: 404 NOT_FOUND): o recurso/sessão não é achado pelo banco falso (SQL cru ou campo não modelado)" },
  "DELETE /api/task-routines/:id": { papeis: PAPEIS, motivo: "nenhum papel passa (OWNER: 404): o recurso/sessão não é achado pelo banco falso (SQL cru ou campo não modelado)" },
  "DELETE /api/traffic/:clientId/marcos/:id": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR: 400 PARAMETRO_INVALIDO (formato: o corpo/consulta sintéticos não passam na validação)" },
  "GET /api/admin/whatsapp/master/:id/cap": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN"], motivo: "SUPER_ADMIN/OWNER/ADMIN: 500 INTERNAL_SERVER_ERROR (o banco falso não modela a operação/forma do dado)" },
  "GET /api/admin/whatsapp/master/:id/quality": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN"], motivo: "SUPER_ADMIN/OWNER/ADMIN: 500 INTERNAL_SERVER_ERROR (o banco falso não modela a operação/forma do dado)" },
  "GET /api/admin/whatsapp/message-costs": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN"], motivo: "SUPER_ADMIN/OWNER/ADMIN: 400 INVALID_MONTH (formato: o corpo/consulta sintéticos não passam na validação)" },
  "GET /api/ai/comment-replies": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR: 400 INVALID_BODY (formato: o corpo/consulta sintéticos não passam na validação)" },
  "GET /api/ai/qualification/batches/:loteId": { papeis: PAPEIS, motivo: "nenhum papel passa (OWNER: 404 NOT_FOUND): o recurso/sessão não é achado pelo banco falso (SQL cru ou campo não modelado)" },
  "GET /api/ai/whatsapp-replies": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR: 400 INVALID_BODY (formato: o corpo/consulta sintéticos não passam na validação)" },
  "GET /api/automations/contact-runs": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR: 400 MISSING_CONTACT (formato: o corpo/consulta sintéticos não passam na validação)" },
  "GET /api/automations/flows/:id/whatsapp-templates": { papeis: PAPEIS, motivo: "nenhum papel passa (OWNER: 404 NOT_FOUND): o recurso/sessão não é achado pelo banco falso (SQL cru ou campo não modelado)" },
  "GET /api/launches/:id/leads/export.csv": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/CLIENT: 500 INTERNAL_SERVER_ERROR (o banco falso não modela a operação/forma do dado)" },
  "GET /api/media/files/:id": { papeis: PAPEIS, motivo: "nenhum papel passa (OWNER: 404 NOT_FOUND): o recurso/sessão não é achado pelo banco falso (SQL cru ou campo não modelado)" },
  "GET /api/media/files/:id/raw": { papeis: PAPEIS, motivo: "nenhum papel passa (OWNER: 404 NOT_FOUND): o recurso/sessão não é achado pelo banco falso (SQL cru ou campo não modelado)" },
  "GET /api/organic/:clientId/conteudos/:id": { papeis: PAPEIS, motivo: "nenhum papel passa (OWNER: 404 NAO_ENCONTRADO): o recurso/sessão não é achado pelo banco falso (SQL cru ou campo não modelado)" },
  "GET /api/reports/:clientId/thumb/:key": { papeis: PAPEIS, motivo: "nenhum papel passa (OWNER: 404 MIDIA_NAO_ENCONTRADA): o recurso/sessão não é achado pelo banco falso (SQL cru ou campo não modelado)" },
  "GET /api/reports/export/:format?": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/COLLABORATOR/CLIENT: 409 (estado do dado falso (conflito/encerrado))" },
  "GET /api/traffic/:clientId/criativos/:key": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/COLLABORATOR/CLIENT: 400 PARAMETRO_INVALIDO (formato: o corpo/consulta sintéticos não passam na validação)" },
  "GET /api/traffic/:clientId/leads/:id": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/COLLABORATOR/CLIENT: 400 PARAMETRO_INVALIDO (formato: o corpo/consulta sintéticos não passam na validação)" },
  "GET /api/traffic/:clientId/midia/:key/thumb": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/COLLABORATOR/CLIENT: 400 PARAMETRO_INVALIDO (formato: o corpo/consulta sintéticos não passam na validação)" },
  "GET /api/traffic/:clientId/midia/:key/video": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/COLLABORATOR/CLIENT: 400 PARAMETRO_INVALIDO (formato: o corpo/consulta sintéticos não passam na validação)" },
  "GET /api/traffic/:clientId/publicos": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/COLLABORATOR/CLIENT: 502 META_INDISPONIVEL (serviço externo indisponível no teste (rede bloqueada))" },
  "GET /api/whatsapp/changes": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/COLLABORATOR/CLIENT: 500 INTERNAL_SERVER_ERROR (o banco falso não modela a operação/forma do dado)" },
  "GET /api/whatsapp/connect/:instanceKey?": { papeis: PAPEIS, motivo: "nenhum papel passa (OWNER: 404): o recurso/sessão não é achado pelo banco falso (SQL cru ou campo não modelado)" },
  "GET /api/whatsapp/instances/:instanceKey/qr-risk": { papeis: PAPEIS, motivo: "nenhum papel passa (OWNER: 404): o recurso/sessão não é achado pelo banco falso (SQL cru ou campo não modelado)" },
  "GET /api/whatsapp/tempo-resposta": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/COLLABORATOR/CLIENT: 500 INTERNAL_SERVER_ERROR (o banco falso não modela a operação/forma do dado)" },
  "PATCH /api/ai/knowledge/:id": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR: 400 MISSING_VERSION (formato: o corpo/consulta sintéticos não passam na validação)" },
  "PATCH /api/ai/suggestions/:id": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR: 400 INVALID_TEXT (formato: o corpo/consulta sintéticos não passam na validação)" },
  "PATCH /api/task-routines/:id": { papeis: PAPEIS, motivo: "nenhum papel passa (OWNER: 404): o recurso/sessão não é achado pelo banco falso (SQL cru ou campo não modelado)" },
  "PATCH /api/tasks/:id/checklist/:checklistId": { papeis: PAPEIS, motivo: "nenhum papel passa (OWNER: 404): o recurso/sessão não é achado pelo banco falso (SQL cru ou campo não modelado)" },
  "PATCH /api/tasks/config": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN"], motivo: "SUPER_ADMIN/OWNER/ADMIN: 500 P2025 (o banco falso não modela a operação/forma do dado)" },
  "PATCH /api/traffic/:clientId/leads/:id/etapa": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/COLLABORATOR/CLIENT: 400 PARAMETRO_INVALIDO (formato: o corpo/consulta sintéticos não passam na validação)" },
  "PATCH /api/whatsapp/chats/:id": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/COLLABORATOR/CLIENT: 400 (formato: o corpo/consulta sintéticos não passam na validação)" },
  "PATCH /api/whatsapp/instances/:instanceKey": { papeis: PAPEIS, motivo: "nenhum papel passa (OWNER: 404): o recurso/sessão não é achado pelo banco falso (SQL cru ou campo não modelado)" },
  "PATCH /api/whatsapp/instances/:instanceKey/cap": { papeis: PAPEIS, motivo: "nenhum papel passa (OWNER: 404): o recurso/sessão não é achado pelo banco falso (SQL cru ou campo não modelado)" },
  "POST /api/admin/lead-notify/clients/:id/forms/:formId/test": { papeis: PAPEIS, motivo: "limitador de taxa (429 em algum pedido da medição: o resultado depende da ordem dos pedidos)" },
  "POST /api/admin/lead-notify/settings/smtp/test": { papeis: PAPEIS, motivo: "limitador de taxa (429 em algum pedido da medição: o resultado depende da ordem dos pedidos)" },
  "POST /api/admin/lead-notify/settings/whatsapp/test": { papeis: ["SUPER_ADMIN", "OWNER"], motivo: "SUPER_ADMIN/OWNER: 400 (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/ai/comment-replies": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR: 400 INVALID_BODY (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/ai/knowledge": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR: 400 INVALID_TITLE (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/ai/qualification/batches": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR: 400 INVALID_BODY (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/ai/suggestions/:id/approve": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR: 400 MISSING_VERSION (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/ai/suggestions/:id/reject": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR: 409 NOT_PENDING (estado do dado falso (conflito/encerrado))" },
  "POST /api/ai/suggestions/:id/checked": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR: 400 INVALID_BODY (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/ai/suggestions/:id/retry-send": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR: 409 SEM_REENVIO (estado do dado falso (conflito/encerrado))" },
  "POST /api/ai/whatsapp-replies": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR: 400 INVALID_BODY (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/automations/flows": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR: 400 INVALID_FORM (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/automations/flows/:id/activate": { papeis: PAPEIS, motivo: "nenhum papel passa (OWNER: 404 FLOW_NOT_FOUND): o recurso/sessão não é achado pelo banco falso (SQL cru ou campo não modelado)" },
  "POST /api/automations/flows/:id/deactivate": { papeis: PAPEIS, motivo: "nenhum papel passa (OWNER: 404 FLOW_NOT_FOUND): o recurso/sessão não é achado pelo banco falso (SQL cru ou campo não modelado)" },
  "POST /api/automations/flows/:id/publish": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR: 400 MISSING_GRAPH (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/automations/flows/:id/simulate": { papeis: PAPEIS, motivo: "nenhum papel passa (OWNER: 404 FLOW_NOT_FOUND): o recurso/sessão não é achado pelo banco falso (SQL cru ou campo não modelado)" },
  "POST /api/automations/link-domains": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN"], motivo: "SUPER_ADMIN/OWNER/ADMIN: 400 INVALID_DOMAIN (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/checkout-intent": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN"], motivo: "SUPER_ADMIN/OWNER/ADMIN: 400 INVALID_INTENT (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/clients": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN"], motivo: "SUPER_ADMIN/OWNER/ADMIN: 400 (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/clients/:id/encerrar": { papeis: ["SUPER_ADMIN", "OWNER"], motivo: "SUPER_ADMIN/OWNER: 400 NOME (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/clients/:id/pixels": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN"], motivo: "SUPER_ADMIN/OWNER/ADMIN: 400 INVALID_PIXEL (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/clients/:id/validate-meta-token": { papeis: PAPEIS, motivo: "limitador de taxa (429 em algum pedido da medição: o resultado depende da ordem dos pedidos)" },
  "POST /api/clients/validate-meta-token": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN"], motivo: "SUPER_ADMIN/OWNER/ADMIN: 400 (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/crm/:clientId/broadcasts": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR: 400 (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/crm/conversions/mark-sale": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/COLLABORATOR/CLIENT: 400 (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/crm/conversions/review-queue/:id/approve": { papeis: PAPEIS, motivo: "nenhum papel passa (OWNER: 404): o recurso/sessão não é achado pelo banco falso (SQL cru ou campo não modelado)" },
  "POST /api/crm/conversions/review-queue/:id/reject": { papeis: PAPEIS, motivo: "nenhum papel passa (OWNER: 404): o recurso/sessão não é achado pelo banco falso (SQL cru ou campo não modelado)" },
  "POST /api/crm/conversions/rules": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/CLIENT: 400 (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/crm/import-csv": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/CLIENT: 400 (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/crm/leads": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/COLLABORATOR/CLIENT: 400 (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/crm/leads/import-csv": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/CLIENT: 400 (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/crm/offboard": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN"], motivo: "SUPER_ADMIN/OWNER/ADMIN: 409 (estado do dado falso (conflito/encerrado))" },
  "POST /api/crm/sales": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/COLLABORATOR/CLIENT: 400 (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/events": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN"], motivo: "SUPER_ADMIN/OWNER/ADMIN: 400 INVALID_EVENT (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/launches": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/CLIENT: 400 (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/launches/:id/actions": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/COLLABORATOR/CLIENT: 400 INVALID_ACTION_TYPE (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/launches/:id/groups/link": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/COLLABORATOR/CLIENT: 400 INVALID_GROUP_JID (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/launches/:id/inbox/:inboxId/send": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/COLLABORATOR/CLIENT: 409 ALREADY_HANDLED (estado do dado falso (conflito/encerrado))" },
  "POST /api/launches/:id/messages": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/COLLABORATOR/CLIENT: 400 INVALID_CONTENT (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/launches/:id/private-messages": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/COLLABORATOR/CLIENT: 400 INVALID_CONTENT (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/launches/:id/webhooks": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/CLIENT: 400 INVALID_WEBHOOK_URL (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/media/files/:id/transcribe": { papeis: PAPEIS, motivo: "nenhum papel passa (OWNER: 404 NOT_FOUND): o recurso/sessão não é achado pelo banco falso (SQL cru ou campo não modelado)" },
  "POST /api/media/uploads": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/COLLABORATOR/CLIENT: 400 INVALID_SIZE (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/media/uploads/:id/complete": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/COLLABORATOR/CLIENT: 409 UPLOAD_INCOMPLETE (estado do dado falso (conflito/encerrado))" },
  "POST /api/organic/:clientId/comentarios/:id/responder": { papeis: PAPEIS, motivo: "nenhum papel passa (OWNER: 404 NAO_ENCONTRADO): o recurso/sessão não é achado pelo banco falso (SQL cru ou campo não modelado)" },
  "POST /api/organic/:clientId/comentarios/:id/status": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/COLLABORATOR/CLIENT: 400 PARAMETRO_INVALIDO (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/organic/:clientId/sync": { papeis: PAPEIS, motivo: "limitador de taxa (429 em algum pedido da medição: o resultado depende da ordem dos pedidos)" },
  "POST /api/push/campaigns": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR: 400 VALIDATION (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/push/campaigns/preview-audience": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR: 400 VALIDATION (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/push/rules": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR: 400 VALIDATION (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/push/rules/:id/test": { papeis: PAPEIS, motivo: "limitador de taxa (429 em algum pedido da medição: o resultado depende da ordem dos pedidos)" },
  "POST /api/push/test": { papeis: PAPEIS, motivo: "limitador de taxa (429 em algum pedido da medição: o resultado depende da ordem dos pedidos)" },
  "POST /api/reports/:clientId/aplicar-modelo": { papeis: PAPEIS, motivo: "nenhum papel passa (OWNER: 404 NOT_FOUND): o recurso/sessão não é achado pelo banco falso (SQL cru ou campo não modelado)" },
  "POST /api/reports/:clientId/enviar": { papeis: PAPEIS, motivo: "limitador de taxa (429 em algum pedido da medição: o resultado depende da ordem dos pedidos)" },
  "POST /api/task-routines": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN"], motivo: "SUPER_ADMIN/OWNER/ADMIN: 400 (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/tasks": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/CLIENT: 400 VALIDATION_ERROR (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/tasks/:id/end-series": { papeis: PAPEIS, motivo: "nenhum papel passa (OWNER: 404): o recurso/sessão não é achado pelo banco falso (SQL cru ou campo não modelado)" },
  "POST /api/traffic/:clientId/campanhas/status": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR: 409 TOKEN_INVALIDO (estado do dado falso (conflito/encerrado))" },
  "POST /api/traffic/:clientId/leads-dataset/teste": { papeis: PAPEIS, motivo: "limitador de taxa (429 em algum pedido da medição: o resultado depende da ordem dos pedidos)" },
  "POST /api/traffic/:clientId/leads/avisos/reenviar": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/COLLABORATOR/CLIENT: 400 PARAMETRO_INVALIDO (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/traffic/:clientId/leads/etapas": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/COLLABORATOR/CLIENT: 400 PARAMETRO_INVALIDO (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/traffic/:clientId/marcos": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR: 400 PARAMETRO_INVALIDO (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/traffic/:clientId/sync": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR: 409 TOKEN_INVALIDO (estado do dado falso (conflito/encerrado))" },
  "POST /api/webhook/kiwify/:pixel_key": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN"], motivo: "SUPER_ADMIN/OWNER/ADMIN: 410 WEBHOOK_URL_GONE (estado do dado falso (conflito/encerrado))" },
  "POST /api/webhooks/meta/deauthorize": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN"], motivo: "SUPER_ADMIN/OWNER/ADMIN: 415 UNSUPPORTED_MEDIA_TYPE (tipo de conteúdo do corpo sintético)" },
  "POST /api/webhooks/simulate": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN"], motivo: "SUPER_ADMIN/OWNER/ADMIN: 422 (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/whatsapp/chats/:id/assign": { papeis: PAPEIS, motivo: "nenhum papel passa (OWNER: 404 NOT_FOUND): o recurso/sessão não é achado pelo banco falso (SQL cru ou campo não modelado)" },
  "POST /api/whatsapp/chats/:id/modelo": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/COLLABORATOR/CLIENT: 409 NAO_OFICIAL (estado do dado falso (conflito/encerrado))" },
  "POST /api/whatsapp/chats/:id/notes": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/COLLABORATOR/CLIENT: 400 PEDIDO_INVALIDO (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/whatsapp/chats/:id/release": { papeis: PAPEIS, motivo: "nenhum papel passa (OWNER: 404 NOT_FOUND): o recurso/sessão não é achado pelo banco falso (SQL cru ou campo não modelado)" },
  "POST /api/whatsapp/chats/:id/situation": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/COLLABORATOR/CLIENT: 400 PEDIDO_INVALIDO (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/whatsapp/chats/:id/transfer": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/COLLABORATOR/CLIENT: 400 PEDIDO_INVALIDO (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/whatsapp/chats/open": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/COLLABORATOR/CLIENT: 400 (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/whatsapp/chats/send": { papeis: PAPEIS, motivo: "nenhum papel passa (OWNER: 404): o recurso/sessão não é achado pelo banco falso (SQL cru ou campo não modelado)" },
  "POST /api/whatsapp/click-redirect": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/COLLABORATOR/CLIENT: 400 (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/whatsapp/connection/complete": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN"], motivo: "SUPER_ADMIN/OWNER/ADMIN: 400 CODIGO_INVALIDO (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/whatsapp/connection/start": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN"], motivo: "SUPER_ADMIN/OWNER/ADMIN: 500 INTERNAL_SERVER_ERROR (o banco falso não modela a operação/forma do dado)" },
  "POST /api/whatsapp/inbound-webhook": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/COLLABORATOR/CLIENT: 400 (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/whatsapp/instances/:instanceKey/qr-risk": { papeis: ["SUPER_ADMIN", "OWNER"], motivo: "SUPER_ADMIN/OWNER: 409 QR_RISCO_VERSAO_ANTIGA (estado do dado falso (conflito/encerrado))" },
  "POST /api/whatsapp/presence": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/COLLABORATOR/CLIENT: 400 PRESENCA_INVALIDA (formato: o corpo/consulta sintéticos não passam na validação)" },
  "POST /api/whatsapp/suppressions/revoke": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN"], motivo: "SUPER_ADMIN/OWNER/ADMIN: 400 INVALID_REASON (formato: o corpo/consulta sintéticos não passam na validação)" },
  "PUT /api/admin/whatsapp/gateway/chips/:instanceKey/token": { papeis: PAPEIS, motivo: "nenhum papel passa (OWNER: 404): o recurso/sessão não é achado pelo banco falso (SQL cru ou campo não modelado)" },
  "PUT /api/admin/whatsapp/master/:id/cap": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN"], motivo: "SUPER_ADMIN/OWNER/ADMIN: 500 INTERNAL_SERVER_ERROR (o banco falso não modela a operação/forma do dado)" },
  "PUT /api/admin/whatsapp/master/:id/send": { papeis: ["SUPER_ADMIN"], motivo: "SUPER_ADMIN: 400 INVALID_SWITCH_VALUE (formato: o corpo/consulta sintéticos não passam na validação)" },
  "PUT /api/automations/flows/:id": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR: 400 INVALID_FORM (formato: o corpo/consulta sintéticos não passam na validação)" },
  "PUT /api/automations/sends/pause": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN"], motivo: "SUPER_ADMIN/OWNER/ADMIN: 400 INVALID_BODY (formato: o corpo/consulta sintéticos não passam na validação)" },
  "PUT /api/instagram/clients/:clientId/accounts/:accountId/ice-breakers": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN"], motivo: "SUPER_ADMIN/OWNER/ADMIN: 400 INVALID_ICE_BREAKERS (formato: o corpo/consulta sintéticos não passam na validação)" },
  "PUT /api/organic/:clientId/preferencias/temas": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "CLIENT"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR/CLIENT: 400 PARAMETRO_INVALIDO (formato: o corpo/consulta sintéticos não passam na validação)" },
  "PUT /api/push/rules/:id": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR: 500 INTERNAL_SERVER_ERROR (o banco falso não modela a operação/forma do dado)" },
  "PUT /api/reports/:clientId/notes/:mes": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR: 400 (formato: o corpo/consulta sintéticos não passam na validação)" },
  "PUT /api/traffic/:clientId/config": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR: 409 CONTA_NAO_SINCRONIZADA (estado do dado falso (conflito/encerrado))" },
  "PUT /api/traffic/:clientId/leads-dataset": { papeis: ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR"], motivo: "SUPER_ADMIN/OWNER/ADMIN/GESTOR: 400 CORPO_INVALIDO (formato: o corpo/consulta sintéticos não passam na validação)" },
};

/** Regra de uma célula (para o teste e para a futura exigir()). */
export function regra(acao: Acao, papel: Papel): Regra {
  return MATRIZ[acao][papel];
}

/**
 * Ação de uma rota ("MÉTODO padrão"). GET: ler, exportar (export/CSV) ou auditar (trilhas); POST: criar, aprovar
 * (tarefa, fila de revisão, sugestão de IA) ou alterarCampanha (status de anúncio); PUT/PATCH: editar; DELETE:
 * excluir. Casos à parte: trocar a própria senha = editar; consultar o dono de um número (POST) = ler; cancelar mensagem push e encerrar cliente = excluir; criar/editar usuário =
 * atribuir. O teste exige que toda concessão esteja na ação da sua rota.
 */
export function acaoDaRota(chave: string): Acao {
  const ACAO_FIXA: Record<string, Acao> = {
    "POST /api/auth/change-password": "editar",
    // HUB.14: é leitura; POST só para o telefone não ir na URL
    "POST /api/hub/registry/numero": "ler",
    "POST /api/push/campaigns/:id/cancel": "excluir",
    "POST /api/clients/:id/encerrar": "excluir",
    "POST /api/admin/users": "atribuir",
    "PATCH /api/admin/users/:id": "atribuir",
  };
  if (ACAO_FIXA[chave]) return ACAO_FIXA[chave]!;
  const [m, p = ""] = chave.split(" ");
  if (m === "GET") {
    if (/audit-logs|\/history$|\/deliveries$|privacy-requests/.test(p)) return "auditar";
    if (/export|\.csv|\/csv/.test(p)) return "exportar";
    return "ler";
  }
  if (m === "POST" || m === "ALL") {
    if (/\/campanhas\/status$/.test(p)) return "alterarCampanha";
    if (/^\/api\/tasks\/:id\/(approve|request-changes)$|^\/api\/crm\/conversions\/review-queue\/:id\/(approve|reject)$|^\/api\/ai\/suggestions\/:id\/(approve|reject)$/.test(p)) return "aprovar";
    return "criar";
  }
  if (m === "PUT" || m === "PATCH") return "editar";
  return "excluir";
}

/** O caminho concreto (sem query) casa com o padrão express ("/a/:p", "/a/:p?", "/a/:p.js"), com a caixa da rota; método ALL casa com qualquer um. */
export function casaRota(chave: string, method: string, path: string): boolean {
  const [m, padrao] = chave.split(" ");
  if (m !== method && m !== "ALL") return false;
  return regexDaRota(padrao ?? "", !CAIXA_EXATA_SET.has(chave)).test(path.split("?")[0] ?? "");
}
const REGEX_DE_ROTA = new Map<string, RegExp>();
function regexDaRota(padrao: string, livre: boolean): RegExp {
  const chave = `${livre ? "i" : ""} ${padrao}`;
  let re = REGEX_DE_ROTA.get(chave);
  if (re) return re;
  const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const src = padrao
    .split("/")
    .slice(1)
    .map((seg) => {
      const p = /^:(\w+)(\?)?(.*)$/.exec(seg);
      if (p) return p[2] ? "(?:/[^/]+)?" : `/[^/]+?${esc(p[3] ?? "")}`; // ":pixel_key.js" = parâmetro + ".js"
      return "/" + esc(seg);
    })
    .join("");
  re = new RegExp(`^${src}/?$`, livre ? "i" : "");
  REGEX_DE_ROTA.set(chave, re);
  return re;
}

/** a é mais específica que b: no primeiro segmento em que diferem, segmento fixo vence parâmetro; método exato vence ALL. */
function maisEspecifica(a: string, b: string): boolean {
  const [ma, pa] = a.split(" ") as [string, string];
  const [mb, pb] = b.split(" ") as [string, string];
  const sa = pa.split("/");
  const sb = pb.split("/");
  for (let i = 0; i < Math.min(sa.length, sb.length); i++) {
    const fa = !sa[i]!.startsWith(":");
    const fb = !sb[i]!.startsWith(":");
    if (fa !== fb) return fa;
  }
  if (sa.length !== sb.length) return sa.length > sb.length;
  return mb === "ALL" && ma !== "ALL";
}

/**
 * Identidade do pedido: a rota do INVENTARIO que o atende (a mais específica entre as que casam, com a caixa de cada
 * router), ou undefined se nenhuma casa. "/API/..." não chega aos routers (app.ts): undefined.
 */
export function rotaDoPedido(pedido: Pedido): string | undefined {
  const caminho = pedido.path.split("?")[0] ?? "";
  if (/^\/api(\/|$)/i.test(caminho) && !caminho.startsWith("/api")) return undefined;
  let melhor: string | undefined;
  for (const r of INVENTARIO) {
    if (casaRota(r, pedido.method, caminho) && (!melhor || maisEspecifica(r, melhor))) melhor = r;
  }
  return melhor;
}

/** Valor único e simples da chave na query, como o express entrega em req.query (repetida ou `k[...]` = não é string). */
function valorUnico(query: string, chave: string): string | undefined {
  const q = new URLSearchParams(query);
  const vals = q.getAll(chave);
  const estruturada = [...q.keys()].some((k) => k.startsWith(`${chave}[`));
  return vals.length === 1 && !estruturada ? vals[0] : undefined;
}

/**
 * Concessão que cobre o pedido, ou undefined. Vale a concessão que lista a rota do pedido (rotaDoPedido), com a
 * consulta exigida (valor único), sem campo negado e sem valor negado no corpo.
 */
export function concessaoDoPedido(acao: Acao, papel: Papel, pedido: Pedido): Concessao | undefined {
  const rota = rotaDoPedido(pedido);
  if (!rota) return undefined;
  const query = pedido.path.split("?").slice(1).join("?");
  const corpo = pedido.body ?? {};
  return MATRIZ[acao][papel].concessoes.find(
    (c) =>
      c.rotas.includes(rota) &&
      Object.entries(c.consulta ?? {}).every(([k, v]) => valorUnico(query, k) === v) &&
      !(c.camposNegados ?? []).some((k) => Object.hasOwn(corpo, k)) &&
      !Object.entries(c.valoresNegados ?? {}).some(([k, vs]) => Object.hasOwn(corpo, k) && vs.includes(corpo[k])) &&
      alvoPermitido(c.alvo, pedido) &&
      recursoPermitido(c.condicao, pedido),
  );
}

/** Condição sobre o recurso (falha fechada: concessão condicional sem `pedido.recurso`, ou sem o atributo, = "não"). */
function recursoPermitido(cond: CondicaoDoRecurso | undefined, pedido: Pedido): boolean {
  if (!cond) return true;
  const r = pedido.recurso;
  if (!r) return false;
  if (cond.visibilidade !== undefined && r.visibilidade !== cond.visibilidade) return false;
  if (cond.dono !== undefined && r.dono !== cond.dono) return false;
  if (cond.status !== undefined && (r.status === undefined || !cond.status.includes(r.status))) return false;
  return true;
}

/** Condição sobre o usuário-alvo (falha fechada: sem o alvo informado, "não"). */
function alvoPermitido(cond: CondicaoDoAlvo | undefined, pedido: Pedido): boolean {
  if (!cond) return true;
  const alvo = pedido.alvo;
  if (!alvo) return false;
  const corpo = pedido.body ?? {};
  if (alvo.proprio) {
    if (cond.proprio === "nunca") return false;
    if ((cond.proprio.camposNegados ?? []).some((k) => Object.hasOwn(corpo, k))) return false;
    return !Object.entries(cond.proprio.valoresNegados ?? {}).some(([k, vs]) => Object.hasOwn(corpo, k) && vs.includes(corpo[k]));
  }
  return cond.papeis.includes(alvo.papel);
}

/** Escopo que a matriz dá a um pedido: o da concessão que o cobre, senão "nenhum" (falha fechada, todo papel). */
export function escopoDoPedido(acao: Acao, papel: Papel, pedido: Pedido): Escopo {
  return concessaoDoPedido(acao, papel, pedido)?.escopo ?? "nenhum";
}
