/**
 * GFB Growth OS — Tipos de domínio (contrato JSON da API com o frontend).
 * Os models Prisma espelham estes tipos campo a campo (ver prisma/schema.prisma).
 * Os nomes "Mock*" são históricos (vêm do antigo armazenamento em memória).
 */

export interface MockUser {
  id: string;
  name: string;
  email: string;
  role: "OWNER" | "ADMIN" | "GESTOR" | "CLIENT";
  avatarUrl: string;
  organizationId: string;
}

import {
  BusinessType,
  ConversionRule,
  ConversionAuditLog,
  ConversionReviewQueueItem,
} from "../modules/conversions/conversion.types.js";

export interface MockClient {
  id: string;
  organizationId: string;
  name: string;
  slug: string;
  revenueGoalCents: bigint;
  currentRevenueCents: bigint;
  todayRevenueCents: bigint;
  status: "ACTIVE" | "PAUSED";
  assignedGestorId: string;
  pixelKey: string;
  pixelId: string;
  businessType: BusinessType;
  conversionTrackingEnabled: boolean;
  simulationMode: boolean;
  wabaAccountId?: string;
  wabaDatasetId?: string;
  stages?: string[];
}

export type TaskStatus = "TODO" | "IN_PROGRESS" | "WAITING" | "AWAITING_APPROVAL" | "DONE";
export type TaskPriority = "URGENT" | "HIGH" | "NORMAL" | "LOW";
export type TaskKind = "RECURRING" | "PROJECT";
export type TaskArea = "META_ADS" | "WHATSAPP" | "AUTOMATION" | "CREATIVE" | "SITE_LP" | "CRM" | "OTHER";
export type TaskVisibility = "INTERNAL" | "CLIENT";
export type TaskSource = "MANUAL" | "ROUTINE" | "SYSTEM";
export type RecurrenceFrequency = "WEEKLY" | "BIWEEKLY" | "MONTHLY";

export interface TaskRecurrence {
  frequency: RecurrenceFrequency;
  weekday?: number; // 0 (Sun) - 6 (Sat)
  dayOfMonth?: number; // 1 - 31
  anchorDate: string; // "YYYY-MM-DD"
  /** Séries de rotina: modelo de origem (reconciliação ao mudar os dias da rotina) */
  templateId?: string;
}

export interface MockRoutineTemplate {
  id: string;
  title: string;
  area: TaskArea;
  priority: TaskPriority;
  visibility: TaskVisibility;
  frequency: RecurrenceFrequency;
  /** Semanal/quinzenal: dias da semana (0=Dom … 6=Sáb), cada um vira uma série. */
  weekdays?: number[];
  /** Legado (= weekdays[0]); modelos antigos só têm este campo. */
  weekday?: number;
  dayOfMonth?: number;
  defaultChecklists?: string[];
  descriptionMarkdown?: string;
}

export interface MockTaskRoutine {
  id: string;
  /** Organização dona (S-org4); null = rotina antiga, visível como antes até o backfill. */
  organizationId?: string | null;
  name: string;
  description?: string;
  templates: MockRoutineTemplate[];
  createdAt: string;
  updatedAt: string;
}

export interface MockClientRoutineSubscription {
  clientId: string;
  routineId: string;
  enabled: boolean;
  assignedUserId?: string;
  seriesIds: string[];
  /** Ajuste de dias deste cliente por modelo: { [templateId]: { weekdays?, dayOfMonth? } } */
  scheduleOverrides?: Record<string, { weekdays?: number[]; dayOfMonth?: number }> | null;
}

export interface MockTaskChecklistItem {
  id: string;
  title: string;
  done: boolean;
  position?: number;
}

export interface MockTaskAttachment {
  id: string;
  title: string;
  url: string;
}

export interface MockTask {
  organizationId?: string | null;
  id: string;
  clientId?: string | null;
  title: string;
  descriptionMarkdown?: string;
  status: TaskStatus;
  priority: TaskPriority;
  kind?: TaskKind;
  area?: TaskArea;
  visibility?: TaskVisibility;
  source?: TaskSource;
  sourceRef?: string | null;
  assignedUserId?: string | null;
  dueDate?: string | null;
  waitingReason?: string | null;
  link?: string | null;
  checklists?: MockTaskChecklistItem[];
  attachments?: MockTaskAttachment[];
  timeEstimateMinutes?: number | null;
  timeSpentMinutes?: number | null;
  seriesId?: string | null;
  recurrence?: TaskRecurrence | null;
  seriesEndedAt?: string | null;
  approvedByUserId?: string | null;
  approvedAt?: string | null;
  createdByUserId?: string | null;
  createdAt?: string;
  updatedAt?: string;
  completedAt?: string | null;
  deletedAt?: string | null;
}

export interface MockTaskComment {
  id: string;
  taskId: string;
  authorId: string;
  authorName: string;
  body: string;
  internal: boolean;
  createdAt: string;
}

export interface MockTaskHistoryEvent {
  id: string;
  taskId: string;
  type: string;
  from?: any;
  to?: any;
  /** GT.2: nulo em evento do sistema e no histórico antigo. */
  authorId?: string | null;
  authorName: string;
  createdAt: string;
}

export interface MockLeadAddress {
  street?: string;
  number?: string;
  complement?: string;
  neighborhood?: string;
  city?: string;
  state?: string;
  zipCode?: string;
}

export interface MockLead {
  id: string;
  clientId: string;
  name: string;
  email: string;
  secondaryEmails?: string[];
  phone: string; // E.164
  cpf?: string;
  birthDate?: string; // YYYY-MM-DD
  address?: MockLeadAddress;
  temperature: "HOT" | "WARM" | "COLD" | "INACTIVE";
  stage: "LEAD" | "BUYER" | "RECURRING" | "VIP" | string;
  rfmPoints: number;
  totalSpentCents: bigint;
  purchaseCount: number;
  lastSeen: string;
  firstSeen?: string;
  attributionSource?: string;
  tags?: string[];
  origin?: "ORGANIC" | "ADS" | "INDICATION" | "IMPORT" | "MANUAL";
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmContent?: string;
  utmTerm?: string;
  whatsappOptOut?: boolean;
  whatsappOptOutAt?: string;
  customFields?: Record<string, string | number | boolean>;
  // Rastreamento de Origem WhatsApp e Web
  originType?: "CLICK_TO_WHATSAPP" | "WEBSITE_CLICK" | "UNTRACKED";
  ctwaClid?: string;
  adId?: string;
  adTitle?: string;
  adBody?: string;
  clickTrackingCode?: string;
  fbp?: string;
  fbc?: string;
  currentCycle?: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface MockAutomationRule {
  id: string;
  clientId: string;
  title: string;
  description?: string;
  triggerType: "ABANDONED_CART" | "PENDING_PIX_BOLETO" | "PAYMENT_REFUSED" | "NEW_LEAD" | "BIRTHDAY";
  isActive: boolean;
  delayMinutes: number;
  templateMessage: string;
  sentCount: number;
  convertedCount: number;
  createdAt?: string;
}

export interface MockSubscriptionItem {
  id: string;
  clientId: string;
  leadId?: string;
  customerName: string;
  customerPhone: string;
  customerEmail: string;
  planName: string;
  amountCents: bigint;
  status: "ACTIVE" | "RENEWAL_DUE" | "EXPIRED" | "CANCELED";
  currentPeriodEnd: string;
  autoRenew: boolean;
}

export interface MockOperationalNotification {
  id: string;
  clientId: string;
  title: string;
  message: string;
  severity: "INFO" | "WARNING" | "CRITICAL";
  createdAt: string;
  isRead: boolean;
  actionUrl?: string;
  leadId?: string;
}

export interface MockCrmSettings {
  clientId: string;
  rfmWeights: { recency: number; frequency: number; monetary: number };
  temperatureDays: { warmDays: number; coldDays: number; inactiveDays: number };
  webhookEndpoints: { kiwify: string; hotmart: string; eduzz: string };
  customFieldKeys: { key: string; label: string; type: "text" | "number" | "boolean" }[];
}

export interface MockOrder {
  id: string;
  clientId: string;
  leadName: string;
  leadEmail: string;
  productName: string;
  grossAmountCents: bigint;
  status: "CONFIRMED" | "PENDING" | "REFUNDED" | "CHARGEBACK";
  platform: "KIWIFY" | "HOTMART" | "EDUZZ" | "GENERIC";
  isAttributedToAds: boolean;
  adCampaignName?: string;
  createdAt: string;
  capiStatus: "SENT" | "PENDING" | "FAILED";
}

export interface MockWhatsAppInstance {
  id: string;
  clientId?: string;
  name: string;
  instanceKey: string;
  phone: string;
  status: "CONNECTED" | "DISCONNECTED" | "QR_READY" | "QUARANTINED";
  warmingScore: number;
  banRiskScore: number;
  dailySendCap: number;
  sentTodayCount: number;
  proxy?: string;
  lastActive?: string;
}

export type LaunchStatus = "DRAFT" | "ACTIVE" | "PAUSED" | "CLOSED";
export type LaunchFillOrder = "PROPORTIONAL" | "SEQUENTIAL";

export interface MockLaunch {
  id: string;
  clientId: string;
  name: string;
  slug: string;
  status: LaunchStatus;
  logoUrl?: string | null;
  description?: string;
  instanceKey?: string;
  memberLimitPerGroup: number;
  autoCreateEnabled: boolean;
  autoCreateThresholdPercent: number; // 1-100, padrão 90
  fillOrder: LaunchFillOrder;
  groupNamePattern: string; // "{nome} - Grupo {n}"
  groupDescription: string;
  metaPixelId?: string | null;
  gtmContainerId?: string | null;
  aiEnabled: boolean;
  aiSystemPrompt?: string;
  aiAutoReply: boolean;
  currentMembers: number;
  maxMembers: number;
  groupCount: number;
  totalLeads: number;
  conversionRatePct: number;
  createdAt: string;
  updatedAt?: string;
}

export interface MockProduct {
  id: string;
  clientId: string;
  name: string;
  type: "DIGITAL" | "PHYSICAL" | "SUBSCRIPTION";
  priceCents: bigint;
  status: "ACTIVE" | "INACTIVE";
  salesCount: number;
  isSubscription?: boolean;
  renewalDays?: number;
  renewalLink?: string;
  externalPlatform?: string;
}

export interface MockRecoveryItem {
  id: string;
  clientId: string;
  customerName: string;
  customerPhone: string;
  customerEmail: string;
  productName: string;
  amountCents: bigint;
  type: "ABANDONED_CART" | "PAYMENT_REFUSED" | "PENDING_PIX_BOLETO" | "REFUND";
  status: "PENDING" | "CONTACTED" | "RECOVERED" | "LOST";
  platform: "KIWIFY" | "HOTMART" | "EDUZZ";
  createdAt: string;
}

export interface MockChatMessage {
  id: string;
  sender: "CONTACT" | "AGENT" | "AI";
  text: string;
  time: string;
  status: "SENT" | "DELIVERED" | "READ";
}

export interface MockChatConversation {
  id: string;
  clientId: string;
  leadId: string | null;
  phone: string;
  contactName: string;
  contactPhone: string;
  chipKey: string;
  temperature: "HOT" | "WARM" | "COLD";
  stage: string;
  potentialCents: bigint;
  unreadCount: number;
  lastMessage: string;
  lastMessageTime: string;
  tags: string[];
  notes: string;
  messages: MockChatMessage[];
}

export interface MockLaunchGroup {
  id: string;
  launchId: string;
  name: string;
  number: number;
  memberCount: number;
  maxMembers: number;
  status: "RECEIVING" | "PAUSED" | "FULL";
  inviteUrl: string;
  whatsappGroupId: string;
  position: number;
  createdAt: string;
}
export type MockLaunchGroupItem = MockLaunchGroup;

export interface MockLaunchParticipant {
  id: string;
  launchId: string;
  phone: string;
  name?: string | null;
  crmLeadId?: string | null;
  groupIds: string[];
  status: "ACTIVE" | "LEFT" | "BLOCKED";
  engagementScore: number;
  classification: "HOT" | "WARM" | "COOL" | "COLD";
  joinedAt: string;
  leftAt?: string | null;
}

export interface MockLaunchClick {
  id: string;
  launchId: string;
  visitorId: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  assignedGroupId?: string;
  createdAt: string;
}

export interface MockLaunchQueueItem {
  id: string;
  launchId: string;
  groupNumber: number;
  status: "PENDING" | "CREATING" | "DONE" | "FAILED";
  error?: string;
  createdAt: string;
  processedAt?: string;
}

export interface MockLaunchMessageDelivery {
  targetId: string;
  targetName?: string;
  status: "SENT" | "FAILED" | "SKIPPED";
  sentAt?: string;
  error?: string;
}

export interface MockLaunchMessage {
  id: string;
  launchId: string;
  title: string;
  type: "TEXT" | "IMAGE" | "VIDEO" | "AUDIO" | "DOCUMENT" | "POLL";
  content: string;
  mediaUrl?: string | null;
  pollOptions?: string[];
  pollMaxAnswers?: number;
  scheduledAt?: string | null;
  status: "SCHEDULED" | "SENDING" | "SENT" | "PARTIAL" | "FAILED" | "CANCELED";
  targetType: "ALL_GROUPS" | "SELECTED_GROUPS" | "PRIVATE_ACTIVE_LEADS";
  selectedGroupIds?: string[];
  mentionAll?: boolean;
  linkPreview?: boolean;
  delayMinSeconds: number;
  delayMaxSeconds: number;
  deliveries?: MockLaunchMessageDelivery[];
  createdAt: string;
  updatedAt?: string;
}

export interface MockLaunchScheduledGroupAction {
  id: string;
  launchId: string;
  type: "CHANGE_NAME" | "CHANGE_DESCRIPTION" | "CHANGE_PHOTO" | "LOCK_MESSAGES" | "UNLOCK_MESSAGES";
  payload: string;
  scheduledAt: string;
  applyToFuture: boolean;
  applyToAllGroups: boolean;
  selectedGroupIds?: string[];
  status: "SCHEDULED" | "EXECUTED" | "CANCELED";
  executedAt?: string;
  results?: Array<{ groupId: string; status: "SUCCESS" | "FAILED"; error?: string }>;
  createdAt: string;
}

export interface MockLaunchInboxMessage {
  id: string;
  launchId: string;
  participantPhone: string;
  participantName?: string;
  origin: "GROUP" | "PRIVATE";
  groupId?: string;
  messageText: string;
  status: "PENDING" | "SENT" | "REJECTED" | "IGNORED";
  suggestedReply?: string;
  confidencePercent?: number;
  isAutoReplied?: boolean;
  replyText?: string;
  receivedAt: string;
  repliedAt?: string;
}

export interface MockLaunchWebhook {
  id: string;
  launchId: string;
  name: string;
  targetUrl: string;
  events: Array<"LEAD_JOINED" | "LEAD_LEFT" | "GROUP_CREATED" | "MESSAGE_SENT">;
  secret: string;
  enabled: boolean;
  createdAt: string;
}

export interface MockLaunchWebhookDelivery {
  id: string;
  webhookId: string;
  launchId: string;
  event: string;
  status: number;
  occurredAt: string;
  payload: any;
}
