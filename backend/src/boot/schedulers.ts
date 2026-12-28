/**
 * Agendadores que sobem com o servidor, na ordem de subida. O server.ts só percorre esta lista.
 * Agendador novo entra aqui com uma flag de config/flags.ts (pedido à pista B).
 */
import type { FlagName } from "../config/flags.js";
import { startOrganicSyncScheduler } from "../modules/organic/organic.sync.js";
import { startTrafficSyncScheduler } from "../modules/traffic/traffic.scheduler.js";
import { startLeadsMetaSender } from "../modules/traffic/traffic.leadsMeta.js";
import { startCapiOutboxSender } from "../modules/capi/capi.outbox.js";
import { startLeadNotifier } from "../modules/notifications/leadNotify.js";
import { registerMonthlyReportsTask } from "../modules/reports/report.send.js";
import { startOpsMonitor } from "../modules/ops/monitor.js";
import { startWhatsAppExecutor } from "../modules/whatsapp/outbox.executor.js";
import { startChipStatusJob } from "../modules/whatsapp/chipStatus.job.js";
import { startTrackingRetention } from "../modules/tracking/tracking.retention.js";
import { startEntradaWhatsapp } from "../modules/channels/whatsappInbound.agenda.js";
import { startFilaMidiaRecebida } from "../modules/media/inboundMedia.agenda.js";
import { startMediaCleanup } from "../modules/media/media.cleanup.js";
import { startPushCampaignsScheduler } from "../modules/push/push.campaigns.js";
import { startPushRulesScheduler } from "../modules/push/push.rules.js";
import { registerBadMetricPushTask } from "../modules/push/push.metricJob.js";
import { startDataRetention } from "../modules/ops/dataRetention.js";
import { startFilaQualificacao } from "../modules/ai/qualify.agenda.js";
import { startLeadRoutingJob } from "../modules/traffic/leadRouting.estado.js";
import { startConsultaComentariosIg } from "../modules/instagram/commentPoll.agenda.js";
import { startEntradaInstagram } from "../modules/instagram/igInbound.agenda.js";
import { startMotorAutomacoes } from "../modules/ops/motorAutomacoes.agenda.js";
import { startFilaInstagram } from "../modules/instagram/igOutbox.agenda.js";
import { startBuscaDm } from "../modules/instagram/dmBusca.js";

export type Scheduler = { name: string; flag: FlagName; start: () => void };

export const SCHEDULERS: readonly Scheduler[] = [
  { name: "organic-sync", flag: "ORGANIC_SYNC_DISABLED", start: startOrganicSyncScheduler },
  { name: "traffic-sync", flag: "TRAFFIC_SYNC_DISABLED", start: startTrafficSyncScheduler },
  { name: "leads-meta", flag: "LEADS_META_SENDER_DISABLED", start: startLeadsMetaSender },
  { name: "capi-outbox", flag: "CAPI_OUTBOX_DISABLED", start: startCapiOutboxSender },
  { name: "lead-notify", flag: "LEAD_NOTIFY_DISABLED", start: startLeadNotifier },
  // A flag é lida na execução (runMonthlyReports), não no registro.
  { name: "monthly-reports", flag: "REPORTS_SEND_DISABLED", start: registerMonthlyReportsTask },
  { name: "ops-monitor", flag: "OPS_MONITOR_DISABLED", start: startOpsMonitor },
  { name: "whatsapp-executor", flag: "WHATSAPP_EXECUTOR_DISABLED", start: startWhatsAppExecutor },
  { name: "chip-status", flag: "CHIP_STATUS_JOB_DISABLED", start: startChipStatusJob },
  { name: "tracking-retention", flag: "TRACKING_RETENTION_DISABLED", start: startTrackingRetention },
  { name: "media-cleanup", flag: "MEDIA_CLEANUP_DISABLED", start: startMediaCleanup },
  // 1.9-boot: não faz nada sem WHATSAPP_INBOUND_CYCLE_ENABLED=1 e WHATSAPP_SUPPRESSIONS_ENABLED=1 (tratamentosProntos).
  { name: "whatsapp-inbound", flag: "WHATSAPP_INBOUND_CYCLE_DISABLED", start: startEntradaWhatsapp },
  // 1.12-3: não faz nada sem INBOUND_MEDIA_QUEUE_ENABLED=1.
  { name: "inbound-media", flag: "INBOUND_MEDIA_QUEUE_DISABLED", start: startFilaMidiaRecebida },
  { name: "push-campaigns", flag: "PUSH_CAMPAIGNS_DISABLED", start: startPushCampaignsScheduler },
  { name: "push-rules", flag: "PUSH_RULES_DISABLED", start: startPushRulesScheduler },
  // N46: coberto; a execução sai cedo com a flag (push.metricJob.ts:56).
  { name: "push-metric-digest", flag: "PUSH_METRIC_DIGEST_DISABLED", start: registerBadMetricPushTask },
  { name: "data-retention", flag: "DATA_RETENTION_DISABLED", start: startDataRetention },
  // 6.5/1: não faz nada sem AI_LEAD_QUALIFY_ENABLED=1 (e sem AI_CLIENT_ENABLED, AI_CONTEXT_ENABLED e AI_BUDGET_ENABLED).
  { name: "ai-qualify", flag: "AI_LEAD_QUALIFY_DISABLED", start: startFilaQualificacao },
  // FIX-lead-cliente: não faz nada com LEAD_OWNER_GUARD_DISABLED=1.
  { name: "lead-routing", flag: "LEAD_ROUTING_JOB_DISABLED", start: startLeadRoutingJob },
  // IG.poll: não faz nada sem IG_COMMENTS_POLL_ENABLED=1.
  { name: "ig-comments-poll", flag: "IG_COMMENTS_POLL_DISABLED", start: startConsultaComentariosIg },
  // IG.poll: não faz nada sem IG_INBOUND_PROCESS_ENABLED=1.
  { name: "ig-inbound", flag: "IG_INBOUND_PROCESS_DISABLED", start: startEntradaInstagram },
  // IG.poll: não faz nada sem AUTOMATIONS_ENGINE_ENABLED=1; o motor ainda obedece automations.run.
  { name: "automations-engine", flag: "AUTOMATIONS_ENGINE_DISABLED", start: startMotorAutomacoes },
  // IG.poll: não faz nada sem IG_OUTBOX_ENABLED=1; a fila ainda obedece automations.run.
  { name: "ig-outbox", flag: "IG_OUTBOX_DISABLED", start: startFilaInstagram },
  // IG.dm: não faz nada sem IG_DM_INBOX_ENABLED=1 e IG_DM_POLL_ENABLED=1 (e só nas contas de IG_DM_ACCOUNTS).
  { name: "ig-dm-poll", flag: "IG_DM_POLL_DISABLED", start: startBuscaDm },
];
