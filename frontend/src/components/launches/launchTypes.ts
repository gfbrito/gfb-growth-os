export type LaunchStatus = 'DRAFT' | 'ACTIVE' | 'PAUSED' | 'CLOSED';
export type FillOrder = 'PROPORTIONAL' | 'SEQUENTIAL';

export interface Launch {
  id: string;
  clientId: string;
  name: string;
  slug: string;
  status: LaunchStatus;
  logoUrl?: string | null;
  description?: string | null;
  instanceKey: string;
  memberLimitPerGroup: number;
  autoCreateEnabled: boolean;
  autoCreateThresholdPercent: number;
  fillOrder: FillOrder;
  groupNamePattern: string;
  groupDescription: string;
  metaPixelId?: string | null;
  gtmContainerId?: string | null;
  aiEnabled: boolean;
  aiSystemPrompt?: string | null;
  aiAutoReply: boolean;
  currentMembers: number;
  maxMembers: number;
  groupCount: number;
  totalLeads: number;
  /** entradas ÷ visitantes únicos; null sem visitantes */
  conversionRatePct: number | null;
  createdAt: string;
  updatedAt?: string;
}

export interface LaunchGroup {
  id: string;
  launchId: string;
  jid: string;
  name: string;
  inviteUrl: string;
  memberCount: number;
  maxMembers: number;
  position: number;
  status: 'RECEIVING' | 'PAUSED' | 'FULL' | 'CLOSED';
  isSynced: boolean;
  lastSyncAt: string;
}

export interface LaunchParticipant {
  id: string;
  launchId: string;
  phone: string;
  name?: string | null;
  crmLeadId?: string | null;
  groupIds: string[];
  status: 'ACTIVE' | 'LEFT' | 'BLOCKED';
  engagementScore: number;
  classification: 'HOT' | 'WARM' | 'COOL' | 'COLD';
  joinedAt: string;
  leftAt?: string | null;
  crmLead?: {
    id: string;
    email?: string;
    funnelStage?: string;
    totalSpent?: number;
    ordersCount?: number;
  } | null;
}

export interface LaunchMetrics {
  totalLeads: number;
  activeLeads: number;
  totalClicks: number;
  todayClicks: number;
  totalEntries: number;
  todayEntries: number;
  todayExits: number;
  uniqueVisitors?: number;
  conversionRatePct: number | null;
  entriesPerDay: Array<{ date: string; count: number }>;
  /** null = dia sem visitante / sem base ativa (não é 0%) */
  entryRatePerDay: Array<{ date: string; rate: number | null }>;
  exitRatePerDay: Array<{ date: string; rate: number | null }>;
  totalCapacity: number;
  totalOccupied: number;
  totalOccupiedPct: number | null;
  creationQueueCount: number;
  publicLink: string | null;
  publicPath?: string;
  recentActivity: {
    entries7d: number;
    clicks7d: number;
  };
}

export interface LaunchMessage {
  id: string;
  launchId: string;
  type: 'TEXT' | 'IMAGE' | 'VIDEO' | 'AUDIO' | 'DOCUMENT' | 'POLL';
  content: string;
  mediaUrl?: string | null;
  /** image | video | document | audio (só com mediaUrl https público) */
  mediaType?: 'image' | 'video' | 'document' | 'audio';
  caption?: string | null;
  pollOptions?: string[] | null;
  status: 'SCHEDULED' | 'SENDING' | 'SENT' | 'PARTIAL' | 'FAILED' | 'NOT_SENT' | 'CANCELED';
  /** Motivo de "não enviada", falha ou envio parcial (vem do executor) */
  statusReason?: string | null;
  targetType?: 'ALL_GROUPS' | 'SELECTED_GROUPS' | 'PRIVATE_ACTIVE_LEADS';
  selectedGroupIds?: string[];
  deliveries?: Array<{ targetId: string; targetName: string; status: string; sentAt: string | null; error: string | null }>;
  /** Só no envio: 'SPECIFIC' = grupos escolhidos */
  targetGroups?: 'ALL' | 'SPECIFIC';
  targetGroupIds?: string[];
  scheduledAt?: string | null;
  delayMinSeconds: number;
  delayMaxSeconds: number;
  createdAt: string;
  updatedAt?: string;
}

export interface LaunchScheduledGroupAction {
  id: string;
  launchId: string;
  type: 'CHANGE_NAME' | 'CHANGE_DESCRIPTION' | 'CHANGE_PHOTO' | 'LOCK_MESSAGES' | 'UNLOCK_MESSAGES';
  payload: string;
  scheduledAt: string;
  applyToFuture: boolean;
  applyToAllGroups: boolean;
  selectedGroupIds?: string[];
  status: 'SCHEDULED' | 'RUNNING' | 'EXECUTED' | 'PARTIAL' | 'FAILED' | 'NOT_SENT' | 'CANCELED';
  statusReason?: string | null;
  executedAt?: string;
  results?: Array<{ groupId: string; status: 'SUCCESS' | 'FAILED' | 'NOT_SENT'; error?: string }>;
  createdAt: string;
}

export interface LaunchInboxMessage {
  id: string;
  launchId: string;
  participantPhone: string;
  participantName?: string;
  origin: 'GROUP' | 'PRIVATE';
  groupId?: string;
  messageText: string;
  status: 'PENDING' | 'QUEUED' | 'SENT' | 'FAILED' | 'NOT_SENT' | 'REJECTED' | 'IGNORED';
  statusReason?: string | null;
  suggestedReply?: string;
  confidencePercent?: number;
  isAutoReplied?: boolean;
  replyText?: string;
  receivedAt: string;
  repliedAt?: string;
}

export interface LaunchWebhook {
  id: string;
  launchId: string;
  name: string;
  url: string;
  events: string[];
  /** só no envio da criação */
  secretToken?: string;
  /** 4 últimos caracteres do segredo (o inteiro só aparece na criação) */
  secretLast4?: string;
  isActive: boolean;
  createdAt: string;
}

export interface LaunchWebhookDelivery {
  id: string;
  webhookId: string;
  launchId: string;
  event: string;
  /** Só entregue/falhou: o status HTTP do destino não é exposto. */
  ok: boolean;
  occurredAt: string;
  payload: any;
}

export interface LaunchAnalytics {
  leads7d: number;
  entriesToday: number;
  exitsToday: number;
  conversionRatePct: number | null;
  hourlyFlow: Array<{ hour: string; count: number }>;
  /** count = visitantes únicos; pct = participação nos visitantes */
  utmSources: Array<{ source: string; count: number; pct: number | null }>;
  groupPerformance: Array<{ id: string; name: string; memberCount: number; maxMembers: number; occupancyPct: number | null }>;
}

export type LaunchDetailTab =
  | 'dashboard'
  | 'groups'
  | 'leads'
  | 'analytics'
  | 'inbox'
  | 'actions'
  | 'messages'
  | 'private'
  | 'integrations'
  | 'config';
