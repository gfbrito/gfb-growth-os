import { requireOrganization } from "../middlewares/orgScope.js";
import { Router, Request, Response, NextFunction } from "express";
import { isScopedUser } from "../middlewares/access.js";
import { prisma } from "../services/prisma.js";
import { wrapAsyncRouter } from "../utils/asyncHandler.js";
import { getAgencyDashboard, getClientDashboard, exportExecutiveReport } from "../modules/dashboard/dashboard.controller.js";
import { getReportNote, putReportNote } from "../modules/dashboard/reports.notes.js";
import { reportRoutes } from "../modules/reports/report.routes.js";
import { getPortfolio } from "../modules/dashboard/portfolio.routes.js";
import {
  listTasks,
  getTaskById,
  createTask,
  updateTask,
  updateTaskStatus,
  toggleChecklistItem,
  deleteTask,
  listTaskComments,
  createTaskComment,
  listTaskHistory,
  getTaskConfig,
  updateTaskConfig,
  approveTask,
  requestTaskChanges,
} from "../modules/tasks/task.controller.js";
import {
  listTaskRoutines,
  createTaskRoutine,
  updateTaskRoutine,
  deleteTaskRoutine,
  listClientRoutines,
  listRoutinesOfClient,
  listAgencyRoutines,
  setClientRoutine,
  setAgencyRoutine,
  endSeriesController,
} from "../modules/tasks/routine.controller.js";
import {
  requireScopedLaunch, handleLaunchRedirect,
  listLaunches,
  createLaunch,
  getLaunchById,
  updateLaunch,
  deleteLaunch,
  getLaunchDashboard,
  listGroups,
  enqueueGroups,
  linkExistingGroup,
  getLinkableGroups,
  syncGroups,
  updateGroup,
  removeGroup,
  getGroupParticipants,
  listLaunchLeads,
  enrichLeads,
  exportLeadsCsv,
  listLaunchMessages,
  createLaunchMessage,
  cancelLaunchMessage,
  listPrivateMessages,
  createPrivateMessage,
  listLaunchActions,
  createLaunchAction,
  cancelLaunchAction,
  getLaunchAnalytics,
  listLaunchInbox,
  sendInboxReply,
  rejectInboxReply,
  ignoreInboxReply,
  listWebhooks,
  createWebhook,
  testWebhook,
  listWebhookDeliveries,
  listLaunchGroups,
  toggleGroupStatus,
  handleGroupParticipantWebhook,
  listGroupQueue,
} from "../modules/launches/launch.controller.js";
import {
  listInstances,
  createInstance,
  toggleInstanceStatus, setInstanceCap,
  refreshInstancesStatus,
  connectInstance,
  listChats,
  openChat,
  sendChatMessage,
  previewSendGate,
  listChatMessages,
  linkChatLead,
} from "../modules/whatsapp/whatsapp.controller.js";
import { requireQrRiskAccepted, getQrRisk, postQrRisk } from "../modules/whatsapp/qrRiskAcceptance.js";
import { getWhatsAppStatus, getGatewaySettings, putGatewaySettings, getGatewayChipTokens, putGatewayChipToken, setClientSendsPaused } from "../modules/whatsapp/whatsapp.admin.controller.js";
import { getEntradaContador } from "../modules/whatsapp/entradaRetencao.js";
import { requireRole } from "../middlewares/scope.js";
import { UserRole } from "@prisma/client";
import {
  listLeads,
  createLead,
  updateLead,
  deleteLead,
  listSales,
  createSale,
  listProducts,
  listRecovery,
  updateRecoveryStatus,
  importCsv,
  listAutomations,
  updateAutomation,
  checkBirthdayLeads,
  listSubscriptions,
  listNotifications,
  markNotificationRead,
  getCrmSettings,
  updateCrmSettings,
  getSalesWebhooks,
  regenerateSalesWebhookSecret,
  updateSalesWebhookTokens,
  exportLeadData,
  offboardClientData, listPrivacyRequests,
} from "../modules/crm/crm.controller.js";
import { previewBroadcast, createBroadcast, listBroadcasts, getBroadcast } from "../modules/crm/crm.broadcasts.js";
import { mediaRoutes } from "../modules/media/media.routes.js";
import {
  handleKiwifyWebhook,
  handleHotmartWebhook,
  handleEduzzWebhook,
  simulateWebhook,
  getLeadTimeline,
} from "../modules/webhooks/webhook.controller.js";
import {
  listConversionRules,
  createConversionRule,
  updateConversionRule,
  deleteConversionRule,
  listReviewQueue,
  approveReviewQueueItem,
  rejectReviewQueueItem,
  listAuditLogs,
  updateConversionSettings,
  createWebsiteTrackingClick,
  handleInboundWhatsAppMessage,
  markManualSale,
} from "../modules/conversions/conversion.controller.js";
import { requireGrowthRoles } from "../middlewares/rbacMiddleware.js";

// Todas as rotas aceitam handlers async: erros rejeitados vão para o error handler global
/**
 * Só agência irrestrita (OWNER/ADMIN). GESTOR mapeia para AGENCY_OPERATOR mas é restrito
 * a clientes: rotinas, configuração e encerramento de série são da organização inteira.
 */
function requireUnrestricted(req: Request, res: Response, next: NextFunction): void {
  if (isScopedUser(req.user as any)) {
    res.status(403).json({ error: "Apenas a agência (sem restrição de cliente) pode fazer isso", code: "SCOPED_USER_DENIED" });
    return;
  }
  next();
}

const router = wrapAsyncRouter(Router());

// Public Launch Redirection (SendFlow style: /l/:slug)
router.get("/l/:slug", handleLaunchRedirect);

// Dashboard & Reports Routes (Agency dashboard is restricted to Agency roles)
router.get("/api/agency/portfolio", requireGrowthRoles("MASTER_AGENCY", "AGENCY_OPERATOR"), getPortfolio);
router.get("/api/dashboard/agency", requireGrowthRoles("MASTER_AGENCY", "AGENCY_OPERATOR"), getAgencyDashboard);
router.get("/api/dashboard/client/:clientId?", getClientDashboard);
router.get("/api/reports/export/:format?", exportExecutiveReport);
router.get("/api/reports/:clientId/notes/:mes", getReportNote);
router.put("/api/reports/:clientId/notes/:mes", putReportNote);
// Relatório v2: completo, config, modelos, links públicos e envio (modules/reports/report.routes.ts)
router.use(reportRoutes);

// Tasks Routes (ClickUp style)
router.get("/api/tasks", listTasks);
router.get("/api/tasks/config", getTaskConfig);
router.patch("/api/tasks/config", requireGrowthRoles("MASTER_AGENCY", "AGENCY_OPERATOR"), requireUnrestricted, updateTaskConfig);
router.get("/api/tasks/:id", getTaskById);
router.post("/api/tasks", createTask);
router.patch("/api/tasks/:id", updateTask);
router.patch("/api/tasks/:id/status", updateTaskStatus);
router.patch("/api/tasks/:id/checklist/:checklistId", toggleChecklistItem);
router.delete("/api/tasks/:id", deleteTask);
router.get("/api/tasks/:id/comments", listTaskComments);
router.post("/api/tasks/:id/comments", createTaskComment);
router.get("/api/tasks/:id/history", listTaskHistory);
router.post("/api/tasks/:id/approve", approveTask);
router.post("/api/tasks/:id/request-changes", requestTaskChanges);
router.post("/api/tasks/:id/end-series", requireGrowthRoles("MASTER_AGENCY", "AGENCY_OPERATOR"), requireUnrestricted, endSeriesController);

// Task Routines Routes (spec 9.2)
router.get("/api/task-routines", requireGrowthRoles("MASTER_AGENCY", "AGENCY_OPERATOR"), requireUnrestricted, listTaskRoutines);
router.post("/api/task-routines", requireGrowthRoles("MASTER_AGENCY", "AGENCY_OPERATOR"), requireUnrestricted, createTaskRoutine);
router.patch("/api/task-routines/:id", requireGrowthRoles("MASTER_AGENCY", "AGENCY_OPERATOR"), requireUnrestricted, updateTaskRoutine);
router.delete("/api/task-routines/:id", requireGrowthRoles("MASTER_AGENCY", "AGENCY_OPERATOR"), requireUnrestricted, deleteTaskRoutine);
router.get("/api/clients/routines", requireGrowthRoles("MASTER_AGENCY", "AGENCY_OPERATOR"), requireUnrestricted, listClientRoutines);
router.get("/api/clients/:clientId/task-routines", requireGrowthRoles("MASTER_AGENCY", "AGENCY_OPERATOR"), requireUnrestricted, listRoutinesOfClient);
// Rotinas da própria agência (tarefas internas, sem cliente)
router.get("/api/agency/task-routines", requireGrowthRoles("MASTER_AGENCY", "AGENCY_OPERATOR"), requireUnrestricted, listAgencyRoutines);
router.put("/api/agency/task-routines/:routineId", requireGrowthRoles("MASTER_AGENCY", "AGENCY_OPERATOR"), requireUnrestricted, setAgencyRoutine);
router.put("/api/clients/:clientId/task-routines/:routineId", requireGrowthRoles("MASTER_AGENCY", "AGENCY_OPERATOR"), requireUnrestricted, setClientRoutine);


// Users (Assignees) Route - Agency roles only
router.get("/api/users", requireGrowthRoles("MASTER_AGENCY", "AGENCY_OPERATOR"), async (req: Request, res: Response) => {
  const { assignable } = req.query;
  const members = await prisma.organizationMember.findMany({
    where: { organizationId: req.user!.organizationId, user: { isActive: true } },
    include: { user: true },
    orderBy: { createdAt: "asc" },
  });
  let users = members.map((m) => ({
    id: m.user.id,
    name: m.user.name,
    avatarUrl: m.user.avatarUrl ?? "",
    role: m.role,
  }));
  if (assignable === "true") {
    users = users.filter((u) => u.role !== "CLIENT" && u.role !== "COLLABORATOR");
  }
  res.json({ users });
});

// Launches (SendFlow style - Partes 6, 7, 8, 9)
// Webhook público é autenticado pela própria chave; não há usuário de organização.
router.use("/api/launches", (req, res, next) => {
  if (req.method === "POST" && req.path === "/participant-webhook") return next();
  if (requireOrganization(req, res)) next();
});
router.get("/api/launches", listLaunches);
router.post("/api/launches", createLaunch);

// WhatsApp group routes (placed before :id to prevent Express route shadowing)
router.get("/api/launches/groups", listLaunchGroups);
router.patch("/api/launches/groups/:id", toggleGroupStatus);
router.post("/api/launches/participant-webhook", handleGroupParticipantWebhook);

router.get("/api/launches/:id", requireScopedLaunch, getLaunchById);
router.patch("/api/launches/:id", requireScopedLaunch, updateLaunch);
router.delete("/api/launches/:id", requireScopedLaunch, deleteLaunch);
router.get("/api/launches/:id/dashboard", requireScopedLaunch, getLaunchDashboard);

// Launch Groups
router.get("/api/launches/:id/groups", requireScopedLaunch, listGroups);
router.post("/api/launches/:id/groups", requireScopedLaunch, enqueueGroups);
router.post("/api/launches/:id/groups/link", requireScopedLaunch, linkExistingGroup);
router.get("/api/launches/:id/groups/linkable", requireScopedLaunch, getLinkableGroups);
router.post("/api/launches/:id/groups/sync", requireScopedLaunch, syncGroups);
router.patch("/api/launches/:id/groups/:groupId", requireScopedLaunch, updateGroup);
router.delete("/api/launches/:id/groups/:groupId", requireScopedLaunch, removeGroup);
router.get("/api/launches/:id/groups/:groupId/participants", requireScopedLaunch, getGroupParticipants);
router.get("/api/launches/:id/groups-queue", requireScopedLaunch, listGroupQueue);

// Launch Leads
router.get("/api/launches/:id/leads", requireScopedLaunch, listLaunchLeads);
router.post("/api/launches/:id/leads/enrich", requireScopedLaunch, enrichLeads);
router.get("/api/launches/:id/leads/export.csv", requireScopedLaunch, exportLeadsCsv);

// Launch Messages
router.get("/api/launches/:id/messages", requireScopedLaunch, listLaunchMessages);
router.post("/api/launches/:id/messages", requireScopedLaunch, createLaunchMessage);
router.delete("/api/launches/:id/messages/:messageId", requireScopedLaunch, cancelLaunchMessage);
router.get("/api/launches/:id/private-messages", requireScopedLaunch, listPrivateMessages);
router.post("/api/launches/:id/private-messages", requireScopedLaunch, createPrivateMessage);

// Launch Scheduled Actions
router.get("/api/launches/:id/actions", requireScopedLaunch, listLaunchActions);
router.post("/api/launches/:id/actions", requireScopedLaunch, createLaunchAction);
router.delete("/api/launches/:id/actions/:actionId", requireScopedLaunch, cancelLaunchAction);

// Launch Analytics, Inbox IA, Webhooks
router.get("/api/launches/:id/analytics", requireScopedLaunch, getLaunchAnalytics);
router.get("/api/launches/:id/inbox", requireScopedLaunch, listLaunchInbox);
router.post("/api/launches/:id/inbox/:inboxId/send", requireScopedLaunch, sendInboxReply);
router.post("/api/launches/:id/inbox/:inboxId/reject", requireScopedLaunch, rejectInboxReply);
router.post("/api/launches/:id/inbox/:inboxId/ignore", requireScopedLaunch, ignoreInboxReply);
router.get("/api/launches/:id/webhooks", requireScopedLaunch, listWebhooks);
router.post("/api/launches/:id/webhooks", requireScopedLaunch, createWebhook);
router.post("/api/launches/:id/webhooks/:webhookId/test", requireScopedLaunch, testWebhook);
router.get("/api/launches/:id/webhooks/:webhookId/deliveries", requireScopedLaunch, listWebhookDeliveries);

// WhatsApp Routes
router.get("/api/whatsapp/instances", listInstances);
router.post("/api/whatsapp/instances", createInstance);
router.post("/api/whatsapp/instances/refresh-status", refreshInstancesStatus);
router.patch("/api/whatsapp/instances/:instanceKey", toggleInstanceStatus);
router.get("/api/whatsapp/connect/:instanceKey?", requireQrRiskAccepted, connectInstance);
router.get("/api/whatsapp/chats", listChats);
router.post("/api/whatsapp/chats/open", openChat);
router.post("/api/whatsapp/chats/send", sendChatMessage);
router.post("/api/whatsapp/sendgate/preview", previewSendGate);
router.get("/api/whatsapp/chats/:id/messages", listChatMessages);
router.patch("/api/whatsapp/chats/:id", linkChatLead);
router.get("/api/whatsapp/status", getWhatsAppStatus);
router.put("/api/whatsapp/clients/:clientId/pause", setClientSendsPaused);
router.get("/api/admin/whatsapp/gateway", requireRole(UserRole.OWNER), getGatewaySettings);
router.put("/api/admin/whatsapp/gateway", requireRole(UserRole.OWNER), putGatewaySettings);
router.get("/api/admin/whatsapp/gateway/chips", requireRole(UserRole.OWNER), getGatewayChipTokens);
router.put("/api/admin/whatsapp/gateway/chips/:instanceKey/token", requireRole(UserRole.OWNER), putGatewayChipToken);
router.get("/api/admin/whatsapp/entrada", requireRole(UserRole.OWNER), getEntradaContador);

// CRM, Leads, Sales & Recovery Routes
router.get("/api/crm/leads", listLeads);
router.post("/api/crm/leads", createLead);
router.patch("/api/crm/leads/:id", updateLead);
router.delete("/api/crm/leads/:id", deleteLead);
// Mensagens em massa do CRM (fila do WhatsApp + SendGate)
router.post("/api/crm/:clientId/broadcasts/preview", previewBroadcast);
router.get("/api/crm/:clientId/broadcasts", listBroadcasts);
router.post("/api/crm/:clientId/broadcasts", createBroadcast);
router.get("/api/crm/:clientId/broadcasts/:id", getBroadcast);
router.get("/api/crm/leads/:id/timeline", getLeadTimeline);

router.get("/api/crm/sales", listSales);
router.post("/api/crm/sales", createSale);
router.get("/api/crm/products", listProducts);
router.get("/api/crm/recovery", listRecovery);
router.patch("/api/crm/recovery/:id", updateRecoveryStatus);
router.post("/api/crm/import-csv", importCsv);
router.post("/api/crm/leads/import-csv", importCsv);

// Automations Routes
router.get("/api/crm/automations", listAutomations);
router.patch("/api/crm/automations/:id", updateAutomation);
router.get("/api/crm/automations/birthday-check", checkBirthdayLeads);

// Subscriptions Routes
router.get("/api/crm/subscriptions", listSubscriptions);

// Notifications Routes
router.get("/api/crm/notifications", listNotifications);
router.patch("/api/crm/notifications/:id/read", markNotificationRead);

// Settings Routes
router.get("/api/crm/settings", getCrmSettings);
router.patch("/api/crm/settings", updateCrmSettings);
// Webhooks de venda: URLs com segredo do cliente e tokens oficiais das plataformas
router.get("/api/crm/webhooks", getSalesWebhooks);
router.post("/api/crm/webhooks/regenerate", regenerateSalesWebhookSecret);
router.patch("/api/crm/webhooks", updateSalesWebhookTokens);
// LGPD: export dos dados de um titular e offboarding de cliente (só OWNER/ADMIN; checado no handler)
router.get("/api/crm/leads/:id/export", exportLeadData);
router.post("/api/crm/offboard", offboardClientData);

// Conversions & WhatsApp Triggers Routes (Negócios Locais)
router.get("/api/crm/conversions/rules", listConversionRules);
router.post("/api/crm/conversions/rules", createConversionRule);
router.patch("/api/crm/conversions/rules/:id", updateConversionRule);
router.delete("/api/crm/conversions/rules/:id", deleteConversionRule);

router.get("/api/crm/conversions/review-queue", listReviewQueue);
router.post("/api/crm/conversions/review-queue/:id/approve", approveReviewQueueItem);
router.post("/api/crm/conversions/review-queue/:id/reject", rejectReviewQueueItem);

router.get("/api/crm/conversions/audit-logs", listAuditLogs);
router.patch("/api/crm/conversions/settings", updateConversionSettings);
router.post("/api/whatsapp/click-redirect", createWebsiteTrackingClick);
router.post("/api/whatsapp/inbound-webhook", handleInboundWhatsAppMessage);
// 1.24: aceite de risco do QR por número (só OWNER grava)
router.get("/api/whatsapp/instances/:instanceKey/qr-risk", getQrRisk);
router.post("/api/whatsapp/instances/:instanceKey/qr-risk", requireRole(UserRole.OWNER), postQrRisk);
router.post("/api/crm/conversions/mark-sale", markManualSale);

// Payment & Checkout Webhooks (Identity Graph & CAPI)
router.post("/api/webhooks/kiwify", handleKiwifyWebhook);
router.post("/api/webhooks/hotmart", handleHotmartWebhook);
router.post("/api/webhooks/eduzz", handleEduzzWebhook);
router.post("/api/webhooks/simulate", simulateWebhook);

// Biblioteca de mídia por cliente (upload em partes, download autenticado)
router.use(mediaRoutes);
// Import aqui (hoisted) para não deslocar as linhas que docs/POLITICA_GUARDA cita
import { termsRoutes } from "../modules/terms/terms.routes.js";
router.use(termsRoutes);

// Contagem de aberturas de aba (desligada sem USAGE_COUNT_ENABLED)
import { usageRoutes } from "../modules/usage/usage.routes.js";
router.use(usageRoutes);
// Pedidos do titular (LGPD), só agência
router.get("/api/crm/privacy-requests", listPrivacyRequests);
// 3.2: o que mudou desde o cursor (CHAT_CURSOR_ENABLED=1); fora de /chats/ para o clientResourceGuard não ler "changes" como id.
// No fim do arquivo para não mexer nas linhas citadas pelos documentos.
import { listChatChanges } from "../modules/inbox/changes.controller.js";
router.get("/api/whatsapp/changes", listChatChanges);
// 3.2d: "está vendo" na conversa, só em memória (INBOX_PRESENCE_ENABLED=1); fora de /chats/ pelo mesmo motivo.
import { postPresence } from "../modules/inbox/presence.controller.js";
router.post("/api/whatsapp/presence", postPresence);
// IG.6/c: perguntas iniciais do Direct (ice breakers); 404 sem IG_ICE_BREAKERS_ENABLED=1. No fim pelo mesmo motivo.
import { putIceBreakers } from "../modules/instagram/iceBreakers.controller.js";
router.put("/api/instagram/clients/:clientId/accounts/:accountId/ice-breakers", putIceBreakers);
// IG.8/a: simulador de fluxos, publicação por hash e ativação com trava (AUTOMATIONS_SIMULATOR_ENABLED=1)
import { automationsRoutes } from "./automations.routes.js";
router.use(automationsRoutes);
// IG.9a: lista, criar, editar e desligar (AUTOMATIONS_UI_ENABLED=1)
import { automationsUiRoutes } from "./automationsUi.routes.js";
router.use(automationsUiRoutes);

// IG.9d: controle de envios (AUTOMATIONS_SENDS_UI_ENABLED=1)
import { automationsSendsRoutes } from "./automationsSends.routes.js";
router.use(automationsSendsRoutes);
// IG.dm: caixa de Direct do Instagram (desligada sem IG_DM_INBOX_ENABLED=1: 404 IG_DM_OFF)
import { automationsDirectRoutes } from "./automationsDirect.routes.js";
router.use(automationsDirectRoutes);
// IG.7b/2: link rastreado /r/:token/:ref e lista de domínios liberados (IG_FLOW_STEPS_V1B_ENABLED=1)
import { automationsLinksRoutes } from "./automationsLinks.routes.js";
router.use(automationsLinksRoutes);
import { aiSuggestionsRoutes } from "./aiSuggestions.routes.js";
router.use(aiSuggestionsRoutes);
// FIX-sending-incerto: envios sem confirmação (chaves AI_SUGGESTIONS_REVIEW_ENABLED e AI_SEND_RESOLVE_ENABLED).
import { aiSendResolveRoutes } from "./aiSendResolve.routes.js";
router.use(aiSendResolveRoutes);
import { aiQualificationRoutes } from "./aiQualification.routes.js";
router.use(aiQualificationRoutes);
import { aiKnowledgeRoutes } from "./aiKnowledge.routes.js";
router.use(aiKnowledgeRoutes);
import { aiCommentReplyRoutes } from "./aiCommentReply.routes.js";
router.use(aiCommentReplyRoutes);
// 1C.3: código de uso único da conexão do WhatsApp oficial (WHATSAPP_CONNECTION_START_ENABLED=1; desligada, 404 em app.ts).
import { whatsappConnectionRoutes } from "./whatsappConnection.routes.js";
router.use(whatsappConnectionRoutes);
// 6.8/2: sugestão de resposta da IA no WhatsApp (AI_WHATSAPP_SUGGEST_ENABLED; desligada, a porta em app.ts responde 404).
import { aiWhatsappReplyRoutes } from "./aiWhatsappReply.routes.js";
router.use(aiWhatsappReplyRoutes);
// V3.14b (C3): teto diário do número mestre (WHATSAPP_MASTER_CAP_ENABLED=1; desligada responde 404).
import { getMasterDailyCap, putMasterDailyCap } from "../modules/channels/masterCap.controller.js";
router.get("/api/admin/whatsapp/master/:id/cap", getMasterDailyCap);
router.put("/api/admin/whatsapp/master/:id/cap", putMasterDailyCap);
// 1B.14: qualidade e nível de envio do número mestre e controle de master.send (WHATSAPP_MASTER_QUALITY_ENABLED=1; desligada responde 404).
import { getMasterQuality, putMasterSendSwitch } from "../modules/channels/masterQuality.controller.js";
router.get("/api/admin/whatsapp/master/:id/quality", getMasterQuality);
import { getMessageCosts } from "../modules/costs/messageCost.controller.js";
router.get("/api/admin/whatsapp/message-costs", getMessageCosts);
router.put("/api/admin/whatsapp/master/:id/send", putMasterSendSwitch);
import { assumirConversa, soltarConversa, transferirConversa } from "../modules/inbox/responsavel.js";
// 2.1a: responsável da conversa (CONVERSATION_ASSIGN_ENABLED; desligada = 404)
router.post("/api/whatsapp/chats/:id/assign", assumirConversa);
router.post("/api/whatsapp/chats/:id/release", soltarConversa);
// 2.1b: transferir (mesma chave); o bloqueio do envio fica em sendChatMessage (CONVERSATION_SEND_LOCK_ENABLED)
router.post("/api/whatsapp/chats/:id/transfer", transferirConversa);
import { criarNota, listarNotas, mudarSituacao, tempoResposta } from "../modules/inbox/situacao.js";
// 2.1c: situação, notas internas e tempo da primeira resposta (CONVERSATION_SITUATION_ENABLED; desligada = 404)
router.post("/api/whatsapp/chats/:id/situation", mudarSituacao);
router.get("/api/whatsapp/chats/:id/notes", listarNotas);
router.post("/api/whatsapp/chats/:id/notes", criarNota);
import { lerJanela, enviarModelo } from "../modules/inbox/janelaModelos.js";
// 3.1c: janela de 24 h e envio de modelo na conversa oficial (INBOX_WINDOW_TEMPLATE_ENABLED; desligada = 404)
router.get("/api/whatsapp/chats/:id/janela", lerJanela);
router.post("/api/whatsapp/chats/:id/modelo", enviarModelo);
// Fora de /chats/ para o clientResourceGuard não ler "tempo-resposta" como id de conversa
router.get("/api/whatsapp/tempo-resposta", tempoResposta);
import { inboxRecursos } from "../modules/inbox/recursos.js";
// 3.1a: quais recursos da 2.1 estão ligados (só leitura, sem dados; fora de /chats/ para o clientResourceGuard)
router.get("/api/whatsapp/inbox-recursos", inboxRecursos);

// 0.35: teto diário do chip (atrás de WHATSAPP_CHIP_CAP_RULES_ENABLED)
router.patch("/api/whatsapp/instances/:instanceKey/cap", setInstanceCap);
// Revogação de descadastro do WhatsApp (1.10b-1, 404 sem WHATSAPP_SUPPRESSIONS_ENABLED=1 e WHATSAPP_SUPPRESSION_REVOKE_ENABLED=1)
import { revokeWhatsAppSuppression } from "../modules/whatsapp/suppressionRevoke.controller.js";
router.post("/api/whatsapp/suppressions/revoke", requireRole(UserRole.OWNER, UserRole.ADMIN), revokeWhatsAppSuppression);

// HUB.14: índice de identidade ("de quem é este número?"). HUB_REGISTRY_ENABLED; desligada = 404.
import { hubRegistryRoutes } from "./hubRegistry.routes.js";
router.use(hubRegistryRoutes);

export const apiRoutes = router;


