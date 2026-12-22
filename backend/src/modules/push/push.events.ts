/**
 * Ganchos de evento do Web Push (chamados pelos módulos de origem). Todos nunca lançam e não bloqueiam.
 *
 *   lead_novo            leadNotify.ts (despachante), 1x por lead, mesmo com o aviso WhatsApp/e-mail do cliente desligado
 *   alerta_conta         ops/alertOps.ts (token da Meta inválido) e traffic.sync (sync falhando seguido); 1x/24 h por cliente e tipo
 *   metrica_ruim         push.metricJob.ts (tarefa diária do monitor às 09:00 BRT); 1x por cliente por dia
 *   tarefa_atribuida     tasks (criar/editar responsável); só o responsável, nunca quem mudou
 *   aprovacao_pendente   tasks (status → AWAITING_APPROVAL, visível ao cliente); usuários CLIENT do cliente
 *   relatorio_disponivel reports (envio mensal/manual com algum destino entregue); usuários do cliente, 1x por mês
 */
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { notifyEvent, pushDisabled } from "./push.service.js";
import { pushUrls } from "./push.validation.js";

const DAY_MS = 86400_000;
export const ALERT_DEDUPE_MS = DAY_MS;

const run = (label: string, p: Promise<unknown>) => {
  p.catch((err) => logger.error({ evento: label, err: (err as Error)?.message }, "Web Push: falha no gancho"));
};

// ---------------------------------------------------------------------------
// lead_novo
// ---------------------------------------------------------------------------

export interface LeadPushInput {
  clientId: string;
  organizationId: string;
  clientName: string;
  leadId: string;
  leadName: string | null;
  formName: string | null;
  /** FIX-lead-cliente (V6-6): conferência de dono, chamada logo antes de cada envio ao transporte. */
  authorize?: () => Promise<boolean>;
}

export function leadPushPayload(l: LeadPushInput) {
  return {
    title: `Novo lead · ${l.clientName}`,
    body: `${l.leadName?.trim() || "Sem nome"} · ${l.formName?.trim() || "Formulário"}`,
    url: pushUrls.trafficLeads(l.clientId),
    tag: `lead-${l.leadId}`,
  };
}

export async function pushNewLead(l: LeadPushInput): Promise<void> {
  await notifyEvent("lead_novo", {
    organizationId: l.organizationId,
    clientId: l.clientId,
    payload: leadPushPayload(l),
    opts: { ttl: 3600, urgency: "high", ...(l.authorize ? { authorize: l.authorize } : {}) },
  });
}

// ---------------------------------------------------------------------------
// alerta_conta
// ---------------------------------------------------------------------------

async function clientInfo(clientId: string) {
  return prisma.client.findUnique({ where: { id: clientId }, select: { organizationId: true, name: true, tradeName: true, metaTokenValid: true } });
}

/** Token da Meta inválido (tráfego ou orgânico). */
export function pushTokenInvalid(clientId: string, origem: "tráfego" | "orgânico" | "Instagram"): void {
  if (pushDisabled()) return;
  run("alerta_conta", (async () => {
    const c = await clientInfo(clientId);
    if (!c) return;
    const nome = c.tradeName || c.name;
    await notifyEvent("alerta_conta", {
      organizationId: c.organizationId,
      clientId,
      payload: {
        title: `${nome}: token da Meta inválido`,
        body: `O sync de ${origem} parou. Reconecte o token no cadastro do cliente.`,
        url: origem === "tráfego" ? pushUrls.trafficStatus(clientId) : pushUrls.organic(clientId),
        tag: `alerta-token-${clientId}`,
      },
      opts: { ttl: DAY_MS / 1000, urgency: "normal" },
      dedupe: { key: `alerta_conta:token:${clientId}`, windowMs: ALERT_DEDUPE_MS },
    });
  })());
}

/** Sync falhando seguido (o token inválido tem alerta próprio e não repete aqui). */
export function pushSyncError(clientId: string, origem: "tráfego" | "orgânico", detail: string): void {
  if (pushDisabled()) return;
  run("alerta_conta", (async () => {
    const c = await clientInfo(clientId);
    if (!c || c.metaTokenValid === false) return;
    const nome = c.tradeName || c.name;
    await notifyEvent("alerta_conta", {
      organizationId: c.organizationId,
      clientId,
      payload: {
        title: `${nome}: sincronização com erro`,
        body: `O sync de ${origem} está falhando: ${detail}`.slice(0, 200),
        url: origem === "tráfego" ? pushUrls.trafficStatus(clientId) : pushUrls.organic(clientId),
        tag: `alerta-sync-${clientId}`,
      },
      opts: { ttl: DAY_MS / 1000, urgency: "normal" },
      dedupe: { key: `alerta_conta:sync:${origem}:${clientId}`, windowMs: ALERT_DEDUPE_MS },
    });
  })());
}

// ---------------------------------------------------------------------------
// Tarefas
// ---------------------------------------------------------------------------

export interface TaskPushInput {
  id: string;
  title: string;
  clientId?: string | null;
  visibility?: string | null;
  assignedUserId?: string | null;
}

/** Responsável definido/trocado. Só o novo responsável, nunca quem fez a mudança. */
export function pushTaskAssigned(task: TaskPushInput, actor: { id: string; name?: string | null; organizationId?: string | null }): void {
  const to = task.assignedUserId;
  if (!to || to === actor.id || pushDisabled()) return;
  run("tarefa_atribuida", notifyEvent("tarefa_atribuida", {
    organizationId: actor.organizationId ?? null,
    clientId: task.clientId ?? null,
    onlyUserIds: [to],
    excludeUserIds: [actor.id],
    clientVisible: task.visibility === "CLIENT",
    payload: {
      title: "Nova tarefa para você",
      body: `${task.title}${actor.name ? ` · por ${actor.name}` : ""}`,
      url: pushUrls.task(task.id, task.clientId),
      tag: `tarefa-${task.id}`,
    },
    opts: { ttl: DAY_MS / 1000, urgency: "normal" },
  }));
}

/** Tarefa entrou em "Aguardando aprovação" e é visível ao cliente → usuários CLIENT do cliente. */
export function pushApprovalPending(task: TaskPushInput, actor: { id: string; organizationId?: string | null }): void {
  if (!task.clientId || task.visibility !== "CLIENT" || pushDisabled()) return;
  run("aprovacao_pendente", notifyEvent("aprovacao_pendente", {
    organizationId: actor.organizationId ?? null,
    clientId: task.clientId,
    excludeUserIds: [actor.id],
    clientVisible: true,
    payload: {
      title: "Aprovação pendente",
      body: `${task.title} aguarda sua aprovação`,
      url: pushUrls.task(task.id, task.clientId),
      tag: `aprovacao-${task.id}`,
    },
    opts: { ttl: 3 * DAY_MS / 1000, urgency: "normal" },
  }));
}

// ---------------------------------------------------------------------------
// relatorio_disponivel
// ---------------------------------------------------------------------------

const MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

/** Relatório do mês ("YYYY-MM") enviado ao cliente → usuários do cliente no app (1x por mês e cliente). */
export function pushReportReady(clientId: string, mes: string): void {
  if (pushDisabled()) return;
  run("relatorio_disponivel", (async () => {
    const c = await clientInfo(clientId);
    if (!c) return;
    const m = /^(\d{4})-(\d{2})$/.exec(mes);
    const nomeMes = m ? MESES[Number(m[2]) - 1] ?? mes : mes;
    await notifyEvent("relatorio_disponivel", {
      organizationId: c.organizationId,
      clientId,
      payload: {
        title: "Relatório disponível",
        body: `Seu relatório de ${nomeMes} está pronto`,
        url: pushUrls.reports(clientId, mes),
        tag: `relatorio-${clientId}-${mes}`,
      },
      opts: { ttl: 3 * DAY_MS / 1000, urgency: "normal" },
      dedupe: { key: `relatorio_disponivel:${clientId}:${mes}`, windowMs: 40 * DAY_MS },
    });
  })());
}
