import { outboxPriorityData } from "../whatsapp/outboxPriority.js";
/**
 * Lado "lançamentos" do executor de WhatsApp (chamado a cada ciclo por modules/whatsapp/outbox.executor.ts).
 *
 * - Mensagens (grupo e privadas) vencidas: claim atômico SCHEDULED → SENDING e, na mesma transação, uma linha do
 *   outbox por destinatário (grupos reais do lançamento ou participantes ativos sem opt-out, até MAX_RECIPIENTS).
 *   Quando não sobra linha aberta, a mensagem vira SENT / PARTIAL / FAILED / NOT_SENT conforme o resultado real.
 * - Fila de criação de grupos: só cria pelo gateway real. Sem gateway (ou gateway que não cria grupo), o item fica
 *   PENDING com o motivo em `error` e tenta de novo mais tarde. Nada de ID ou convite inventado.
 * - Ações agendadas (nome, descrição, foto, travar/destravar): aplicadas grupo a grupo pelo gateway, com o mesmo
 *   intervalo mínimo do chip; resultado por grupo em `results`.
 * Pausa do cliente / WHATSAPP_SENDS_DISABLED seguram tudo (sem gastar); depois de MAX_HOLD_MS, NOT_SENT.
 * Com SEND_SWITCHES_ENABLED=1, sendAllowed (chaves sem deploy) também segura.
 * Com SHUTDOWN_WAIT_TICKS=1, depois do sinal nenhum laço pega item novo; o já reservado termina.
 */
import { Prisma } from "@prisma/client";
import { prisma, genId, toJson } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { stopClaiming } from "../../utils/shutdown.js";
import { refreshLaunchCounters } from "../../services/launchRouterService.js";
import { EVOGO_NO_MEDIA, GatewayUnsupportedError, type GroupChange, type WhatsAppGateway } from "../whatsapp/gateway.js";
import { parseLaunchMessageBody } from "./launch.media.js";
import { MAX_HOLD_MS, MAX_RECIPIENTS, NOT_SENT_WHY, notSentText, optedOutSet, reserveSlot, sendsGloballyDisabled } from "../whatsapp/sendGate.js";
import { TickContext } from "../whatsapp/tickContext.js";
import { sendAllowed, sendSwitchesEnabled, switchHoldText } from "../channels/sendAllowed.js";

const MSG_BATCH = 5;
const QUEUE_BATCH = 3;
const ACTION_BATCH = 2;
const QUEUE_RECHECK_MS = 10 * 60_000;
const QUEUE_MAX_ATTEMPTS = 4;
const QUEUE_LEASE_MS = 5 * 60_000;

// ---------------------------------------------------------------------------
// Funções puras (launch.executor.test.ts)
// ---------------------------------------------------------------------------

/** Grupo com JID e convite reais (os inventados `invite_<slug>_<n>` / `1203630…_linked_` não servem). */
export function isRealGroup(g: { whatsappGroupId: string; inviteUrl: string }): boolean {
  return /^\d{10,}(-\d+)?@g\.us$/.test(g.whatsappGroupId) && !/chat\.whatsapp\.com\/(invite|linked)_/.test(g.inviteUrl);
}

/** Estado final de uma mensagem a partir das contagens do outbox. */
export function messageOutcome(c: { sent: number; failed: number; other: number }): "SENT" | "PARTIAL" | "FAILED" | "NOT_SENT" {
  if (c.sent > 0) return c.failed + c.other > 0 ? "PARTIAL" : "SENT";
  return c.failed > 0 ? "FAILED" : "NOT_SENT";
}

/** Nome do grupo pelo padrão do lançamento. */
export function groupName(pattern: string | null | undefined, launchName: string, n: number): string {
  return (pattern || "{nome} - Grupo {n}").replace("{nome}", launchName).replace("{n}", String(n)).slice(0, 100);
}

/** Tipo de ação agendada → mudança no gateway. null = tipo desconhecido. */
export function actionChange(type: string, payload: string): GroupChange | null {
  switch (type) {
    case "CHANGE_NAME": return { kind: "subject", value: payload.slice(0, 100) };
    case "CHANGE_DESCRIPTION": return { kind: "description", value: payload.slice(0, 2048) };
    case "CHANGE_PHOTO": return { kind: "picture", value: payload };
    case "LOCK_MESSAGES": return { kind: "announce", value: true };
    case "UNLOCK_MESSAGES": return { kind: "announce", value: false };
    default: return null;
  }
}

export const ACTION_TYPES = ["CHANGE_NAME", "CHANGE_DESCRIPTION", "CHANGE_PHOTO", "LOCK_MESSAGES", "UNLOCK_MESSAGES"] as const;

/** Quando venceu (ms) — scheduledAt nulo = na hora da criação. */
const dueTime = (scheduledAt: Date | null, createdAt: Date) => (scheduledAt ?? createdAt).getTime() || Date.now();

// ---------------------------------------------------------------------------
// Pré-condições comuns
// ---------------------------------------------------------------------------

/** Ação agendada que parou: mesmo motivo, com o prefixo das ações. */
const notAppliedText = (why: string) => `não aplicada: ${why}`;

/** `why` é o motivo solto; cada parte monta o próprio texto (não enviado, pendente, não aplicada). */
type Precheck = { kind: "go"; gatewayOrg: string; gateway: WhatsAppGateway } | { kind: "hold"; why: string } | { kind: "stop"; why: string };

type SwitchCheck = (a: Parameters<typeof sendAllowed>[0]) => ReturnType<typeof sendAllowed>;
const defaultCheck: SwitchCheck = (a) => sendAllowed(a);

export async function precheck(ctx: TickContext, clientId: string, instanceKey: string | null, check: SwitchCheck): Promise<Precheck> {
  if (sendsGloballyDisabled()) return { kind: "hold", why: "envios de WhatsApp desligados (WHATSAPP_SENDS_DISABLED)" };
  if (sendSwitchesEnabled()) {
    const sw = await check({ channel: "whatsapp", clientId, channelAccountId: instanceKey });
    if (!sw.ok) return { kind: "hold", why: switchHoldText(sw.motivo) };
  }
  const client = await ctx.client(clientId);
  if (!client) return { kind: "stop", why: "cliente não encontrado" };
  if (client.paused) return { kind: "hold", why: "envios do cliente pausados (freio de emergência)" };
  const loaded = await ctx.gateway(client.organizationId);
  if (!loaded.ok) return { kind: "hold", why: "erro ao ler a configuração do WhatsApp" };
  if (!loaded.gateway) return { kind: "stop", why: NOT_SENT_WHY.NOT_CONFIGURED };
  if (!instanceKey) return { kind: "stop", why: "o lançamento não tem chip de WhatsApp escolhido" };
  return { kind: "go", gatewayOrg: client.organizationId, gateway: loaded.gateway };
}

// ---------------------------------------------------------------------------
// Mensagens → outbox
// ---------------------------------------------------------------------------

async function expandDueMessages(ctx: TickContext, now: Date, check: SwitchCheck): Promise<void> {
  const due = await prisma.launchMessage.findMany({
    where: { status: "SCHEDULED", OR: [{ scheduledAt: null }, { scheduledAt: { lte: now } }] },
    orderBy: { createdAt: "asc" },
    take: MSG_BATCH,
  });
  for (const [i, m] of due.entries()) {
    if (stopClaiming()) {
      logger.info({ restantes: due.length - i }, "Desligando: lançamentos pararam de pegar mensagem nova");
      break;
    }
    const launch = await prisma.launch.findUnique({ where: { id: m.launchId }, select: { clientId: true, instanceKey: true } });
    const dueAt = dueTime(m.scheduledAt, m.createdAt);
    const expired = now.getTime() > dueAt + MAX_HOLD_MS;
    const stop = async (reason: string) => {
      await prisma.launchMessage.updateMany({ where: { id: m.id, status: "SCHEDULED" }, data: { status: "NOT_SENT", statusReason: reason, updatedAt: new Date() } });
    };
    if (!launch) { await stop(notSentText("lançamento não encontrado")); continue; }
    const pre = await precheck(ctx, launch.clientId, launch.instanceKey, check);
    if (pre.kind === "stop") { await stop(notSentText(pre.why)); continue; }
    if (pre.kind === "hold") {
      if (expired) await stop(notSentText(`${pre.why} até expirar`));
      else await prisma.launchMessage.updateMany({ where: { id: m.id, status: "SCHEDULED" }, data: { statusReason: `segurada: ${pre.why}` } });
      continue;
    }
    // Mídia: só pela Evolution API e com URL válida (a EvoGo recusa com mensagem clara)
    const media = m.type === "TEXT" ? null : parseLaunchMessageBody(m.type, m.content, m.mediaUrl);
    if (media && !media.ok) { await stop(notSentText(media.error)); continue; }
    if (media && media.kind !== "TEXT" && pre.gateway.provider === "evogo") { await stop(notSentText(EVOGO_NO_MEDIA)); continue; }
    const mediaUrl = media && media.ok && media.kind !== "TEXT" ? media.url : null;
    const mediaType = media && media.ok && media.kind !== "TEXT" ? media.kind : null;
    const msgText = media && media.ok && media.kind !== "TEXT" ? media.caption : m.content;

    // Destinatários resolvidos na hora do envio
    let recipients: Array<{ recipient: string; kind: "CONTACT" | "GROUP"; name: string | null }>;
    let skippedOptOut = 0;
    if (m.targetType === "PRIVATE_ACTIVE_LEADS") {
      const parts = await prisma.launchParticipant.findMany({
        where: { launchId: m.launchId, status: "ACTIVE" },
        select: { phone: true, name: true },
        orderBy: { joinedAt: "asc" },
      });
      const unique = new Map<string, string | null>();
      for (const p of parts) {
        const d = p.phone.replace(/\D/g, "");
        if (d.length >= 10 && !unique.has(d)) unique.set(d, p.name);
      }
      const out = await optedOutSet(launch.clientId, [...unique.keys()]);
      skippedOptOut = out.size;
      recipients = [...unique].filter(([d]) => !out.has(d)).map(([d, name]) => ({ recipient: d, kind: "CONTACT", name }));
    } else {
      const groups = await prisma.launchGroup.findMany({
        where: {
          launchId: m.launchId,
          status: { not: "PAUSED" },
          ...(m.targetType === "SELECTED_GROUPS" ? { id: { in: m.selectedGroupIds } } : {}),
        },
        orderBy: { position: "asc" },
      });
      recipients = groups.filter(isRealGroup).map((g) => ({ recipient: g.whatsappGroupId, kind: "GROUP", name: g.name }));
    }
    if (recipients.length === 0) {
      await stop(notSentText(skippedOptOut ? "todos os destinatários pediram opt-out" : "nenhum destinatário (grupo real ou participante ativo)"));
      continue;
    }
    if (recipients.length > MAX_RECIPIENTS) {
      await stop(notSentText(`${recipients.length} destinatários passam do teto de ${MAX_RECIPIENTS} por envio`));
      continue;
    }

    const expiresAt = new Date(Math.max(now.getTime(), dueAt) + MAX_HOLD_MS);
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.launchMessage.updateMany({
        where: { id: m.id, status: "SCHEDULED" },
        data: { status: "SENDING", statusReason: skippedOptOut ? `${skippedOptOut} contato(s) com opt-out fora do envio` : null, updatedAt: new Date() },
      });
      if (!claimed.count) return;
      await tx.whatsAppOutbox.createMany({
        data: recipients.map((r) => ({
          id: genId("wob"),
          clientId: launch.clientId,
          instanceKey: launch.instanceKey,
          sourceType: "LAUNCH_MESSAGE",
          ...outboxPriorityData("LAUNCH_MESSAGE"),
          sourceId: m.id,
          launchId: m.launchId,
          recipient: r.recipient,
          recipientKind: r.kind,
          recipientName: r.name,
          text: msgText,
          mediaUrl,
          mediaType,
          expiresAt,
          createdByUserId: m.createdByUserId,
        })),
        skipDuplicates: true,
      });
    });
  }
}

/** Mensagens SENDING sem linha aberta no outbox: grava o estado real e o resumo por destinatário. */
export async function finalizeLaunchMessages(): Promise<void> {
  const sending = await prisma.launchMessage.findMany({ where: { status: "SENDING" }, select: { id: true, statusReason: true }, take: 20 });
  for (const m of sending) {
    const open = await prisma.whatsAppOutbox.count({ where: { sourceType: "LAUNCH_MESSAGE", sourceId: m.id, status: { in: ["PENDING", "SENDING", "RETRY"] } } });
    if (open) continue;
    const rows = await prisma.whatsAppOutbox.findMany({
      where: { sourceType: "LAUNCH_MESSAGE", sourceId: m.id },
      select: { recipient: true, recipientName: true, status: true, statusReason: true, sentAt: true },
    });
    const c = { sent: 0, failed: 0, other: 0 };
    for (const r of rows) c[r.status === "SENT" ? "sent" : r.status === "FAILED" ? "failed" : "other"]++;
    const status = messageOutcome(c);
    const firstReason = rows.find((r) => r.status !== "SENT")?.statusReason ?? null;
    await prisma.launchMessage.updateMany({
      where: { id: m.id, status: "SENDING" },
      data: {
        status,
        statusReason: status === "SENT" ? m.statusReason : [`${c.sent} de ${rows.length} enviados`, firstReason].filter(Boolean).join(" · ").slice(0, 500),
        deliveries: toJson(
          rows.map((r) => ({
            targetId: r.recipient,
            targetName: r.recipientName || r.recipient,
            status: r.status,
            sentAt: r.sentAt ? r.sentAt.toISOString() : null,
            error: r.status === "SENT" ? null : r.statusReason,
          })),
        ),
        updatedAt: new Date(),
      },
    });
  }
}

// ---------------------------------------------------------------------------
// Fila de criação de grupos
// ---------------------------------------------------------------------------

async function processGroupQueue(ctx: TickContext, now: Date, check: SwitchCheck): Promise<void> {
  const items = await prisma.launchQueueItem.findMany({
    where: {
      OR: [
        { status: "PENDING", OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
        { status: "CREATING", nextAttemptAt: { lte: now } }, // aluguel vencido (reinício)
      ],
    },
    orderBy: { createdAt: "asc" },
    take: QUEUE_BATCH,
  });
  for (const [i, it] of items.entries()) {
    if (stopClaiming()) {
      logger.info({ restantes: items.length - i }, "Desligando: lançamentos pararam de pegar grupo novo");
      break;
    }
    const later = (why: string, ms = QUEUE_RECHECK_MS) =>
      prisma.launchQueueItem.updateMany({
        where: { id: it.id, status: it.status, attempts: it.attempts },
        data: { status: "PENDING", error: `pendente: ${why}`, nextAttemptAt: new Date(now.getTime() + ms) },
      });
    const launch = await prisma.launch.findUnique({ where: { id: it.launchId } });
    if (!launch) {
      await prisma.launchQueueItem.updateMany({ where: { id: it.id }, data: { status: "FAILED", error: "lançamento não encontrado", processedAt: new Date() } });
      continue;
    }
    if (it.attempts >= QUEUE_MAX_ATTEMPTS) {
      await prisma.launchQueueItem.updateMany({ where: { id: it.id, status: it.status }, data: { status: "FAILED", error: it.error || "tentativas esgotadas", processedAt: new Date() } });
      continue;
    }
    const pre = await precheck(ctx, launch.clientId, launch.instanceKey, check);
    if (pre.kind !== "go") { await later(pre.why); continue; }
    const slot = await reserveSlot(launch.instanceKey!, launch.clientId, now);
    if (!slot.ok) {
      await prisma.launchQueueItem.updateMany({ where: { id: it.id, status: it.status, attempts: it.attempts }, data: { error: `aguardando: ${slot.reason}`, nextAttemptAt: slot.until } });
      continue;
    }
    const claimed = await prisma.launchQueueItem.updateMany({
      where: { id: it.id, status: it.status, attempts: it.attempts },
      data: { status: "CREATING", attempts: { increment: 1 }, nextAttemptAt: new Date(now.getTime() + QUEUE_LEASE_MS) },
    });
    if (!claimed.count) continue;
    const gw = pre.gateway;
    try {
      const name = groupName(launch.groupNamePattern, launch.name, it.groupNumber);
      const g = await gw.createGroup(launch.instanceKey!, name, launch.groupDescription || "");
      await prisma.$transaction(async (tx) => {
        const n = (await tx.launchGroup.count({ where: { launchId: launch.id } })) + 1;
        await tx.launchGroup.create({
          data: {
            id: genId("grp"),
            launchId: launch.id,
            name,
            number: it.groupNumber,
            memberCount: 0,
            maxMembers: launch.memberLimitPerGroup,
            // Sem link de convite o grupo não recebe ninguém até alguém vincular o convite
            status: g.inviteUrl ? "RECEIVING" : "PAUSED",
            inviteUrl: g.inviteUrl ?? "",
            whatsappGroupId: g.jid,
            position: n,
            createdAt: new Date(),
          },
        });
        await tx.launchQueueItem.update({ where: { id: it.id }, data: { status: "DONE", error: g.inviteUrl ? null : "grupo criado sem link de convite", processedAt: new Date(), nextAttemptAt: null } });
        await refreshLaunchCounters(launch.id, tx);
      });
      logger.info({ launchId: launch.id, groupNumber: it.groupNumber }, "Lançamento: grupo criado no WhatsApp");
    } catch (err) {
      const msg = String((err as Error)?.message ?? err).slice(0, 300);
      if (err instanceof GatewayUnsupportedError) await later(msg, 60 * 60_000);
      else {
        const last = it.attempts + 1 >= QUEUE_MAX_ATTEMPTS;
        await prisma.launchQueueItem.updateMany({
          where: { id: it.id, status: "CREATING" },
          data: last
            ? { status: "FAILED", error: `falhou ${it.attempts + 1} vezes: ${msg}`, processedAt: new Date(), nextAttemptAt: null }
            : { status: "PENDING", error: `falhou (tentativa ${it.attempts + 1}): ${msg}`, nextAttemptAt: new Date(Date.now() + 5 * 60_000) },
        });
      }
      logger.error({ launchId: launch.id, err: msg }, "Lançamento: falha ao criar grupo");
    }
  }
}

// ---------------------------------------------------------------------------
// Ações agendadas
// ---------------------------------------------------------------------------

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function processActions(ctx: TickContext, now: Date, check: SwitchCheck): Promise<void> {
  const due = await prisma.launchScheduledGroupAction.findMany({
    where: { status: "SCHEDULED", scheduledAt: { lte: now } },
    orderBy: { scheduledAt: "asc" },
    take: ACTION_BATCH,
  });
  for (const [i, a] of due.entries()) {
    if (stopClaiming()) {
      logger.info({ restantes: due.length - i }, "Desligando: lançamentos pararam de pegar ação nova");
      break;
    }
    const stop = (reason: string) =>
      prisma.launchScheduledGroupAction.updateMany({ where: { id: a.id, status: "SCHEDULED" }, data: { status: "NOT_SENT", statusReason: reason } });
    const launch = await prisma.launch.findUnique({ where: { id: a.launchId }, select: { clientId: true, instanceKey: true } });
    if (!launch) { await stop(notAppliedText("lançamento não encontrado")); continue; }
    const pre = await precheck(ctx, launch.clientId, launch.instanceKey, check);
    const expired = now.getTime() > a.scheduledAt.getTime() + MAX_HOLD_MS;
    if (pre.kind === "stop") { await stop(notAppliedText(pre.why)); continue; }
    if (pre.kind === "hold") {
      if (expired) await stop(notAppliedText(`${pre.why} até expirar`));
      else await prisma.launchScheduledGroupAction.updateMany({ where: { id: a.id, status: "SCHEDULED" }, data: { statusReason: `segurada: ${pre.why}` } });
      continue;
    }
    const change = actionChange(a.type, a.payload);
    if (!change) { await stop(notAppliedText(`tipo de ação desconhecido (${a.type})`)); continue; }
    const groups = (await prisma.launchGroup.findMany({
      where: { launchId: a.launchId, ...(a.applyToAllGroups ? {} : { id: { in: a.selectedGroupIds } }) },
      orderBy: { position: "asc" },
    })).filter(isRealGroup);
    if (!groups.length) { await stop(notAppliedText("nenhum grupo real no lançamento")); continue; }
    if (groups.length > MAX_RECIPIENTS) { await stop(notAppliedText(`${groups.length} grupos passam do teto de ${MAX_RECIPIENTS}`)); continue; }

    const claimed = await prisma.launchScheduledGroupAction.updateMany({
      where: { id: a.id, status: "SCHEDULED" },
      data: { status: "RUNNING", attempts: { increment: 1 }, statusReason: null },
    });
    if (!claimed.count) continue;
    const gw = pre.gateway;
    const results: Array<{ groupId: string; status: "SUCCESS" | "FAILED" | "NOT_SENT"; error?: string }> = [];
    for (const g of groups) {
      let slot = await reserveSlot(launch.instanceKey!, launch.clientId, new Date());
      if (!slot.ok && slot.until.getTime() - Date.now() <= 60_000) {
        await sleep(Math.max(0, slot.until.getTime() - Date.now()) + 200);
        slot = await reserveSlot(launch.instanceKey!, launch.clientId, new Date());
      }
      if (!slot.ok) { results.push({ groupId: g.id, status: "NOT_SENT", error: slot.reason }); continue; }
      try {
        await gw.updateGroup(launch.instanceKey!, g.whatsappGroupId, change);
        results.push({ groupId: g.id, status: "SUCCESS" });
        if (change.kind === "subject") await prisma.launchGroup.update({ where: { id: g.id }, data: { name: change.value } });
      } catch (err) {
        results.push({ groupId: g.id, status: err instanceof GatewayUnsupportedError ? "NOT_SENT" : "FAILED", error: String((err as Error)?.message ?? err).slice(0, 200) });
      }
    }
    const ok = results.filter((r) => r.status === "SUCCESS").length;
    const failed = results.filter((r) => r.status === "FAILED").length;
    const status = ok === results.length ? "EXECUTED" : ok > 0 ? "PARTIAL" : failed > 0 ? "FAILED" : "NOT_SENT";
    await prisma.launchScheduledGroupAction.update({
      where: { id: a.id },
      data: {
        status,
        executedAt: ok > 0 ? new Date() : null,
        statusReason: status === "EXECUTED" ? null : `${ok} de ${results.length} grupos · ${results.find((r) => r.error)?.error ?? ""}`.slice(0, 500),
        results: results as unknown as Prisma.InputJsonValue,
      },
    });
  }
}

/** Um ciclo do lado de lançamentos. Erro numa parte não impede as outras; desligando, a parte seguinte não começa. */
export async function runLaunchExecutorOnce(now = new Date(), check: SwitchCheck = defaultCheck): Promise<void> {
  const ctx = new TickContext();
  for (const [name, fn] of [["mensagens", expandDueMessages], ["grupos", processGroupQueue], ["ações", processActions]] as const) {
    if (stopClaiming()) break;
    try {
      await fn(ctx, now, check);
    } catch (err) {
      logger.error({ etapa: name, err: (err as Error)?.message }, "Lançamentos: falha no executor");
    }
  }
}
