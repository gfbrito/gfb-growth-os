import type { Prisma } from "@prisma/client";
import { contactKey } from "../../utils/phone.js";
import { chatIdentityEnabled } from "./chatIdentity.js";
import { chatCursorEnabled, comCursor, idsMensagemDaFila, tocarMensagens } from "../inbox/chatCursor.js";
import { outboxPriorityEnabled } from "./outboxPriority.js";
import { isUtilityTemplateRow, processUtilityTemplateOutboxRow, type UtilityTemplateOutboxDeps } from "./utilityTemplateOutbox.js";
import { routingVerdict, type RoutingCheckDeps, type RoutingVerdict } from "./outbox.routing.js";
import { PREFIXO_INCERTO, SOURCE_IA } from "../ai/whatsappReply.js";
/**
 * Executor de envios de WhatsApp (padrão do leadNotify: claim atômico com aluguel, tentativas com espera, estado gravado).
 *
 * A cada TICK_MS:
 *   1. lançamentos: mensagens vencidas viram linhas do outbox, fila de criação de grupos e ações agendadas
 *      (launch.executor.ts);
 *   2. outbox: pega até BATCH linhas vencidas; para cada uma, SendGate (sendGate.ts) → reserva no chip →
 *      aluga a linha (status SENDING, attempts + 1, next_attempt_at = agora + LEASE_MS) → gateway → grava o resultado
 *      (OUTBOX_RESERVE_AFTER_CLAIM=1 troca a ordem: aluga e depois reserva):
 *        - gateway respondeu ok → SENT (sent_at, provider_message_id);
 *        - erro → RETRY em 1, 5 e 15 min; na 4ª falha, FAILED;
 *        - PROVIDER_ERROR_CLASSES_ENABLED=1: número recusado (400/422) → NOT_SENT, sem falha no chip;
 *        - envio aceito e erro ao gravar → log SENT_NAO_GRAVADO, linha fica em SENDING até o aluguel vencer;
 *        - gateway sem suporte / não configurado / opt-out / expirado → NOT_SENT ou SKIPPED (com o motivo).
 *      Reinício no meio do envio: o aluguel vence e a linha volta (pode repetir; é melhor que perder).
 *   3. o estado volta para a origem (mensagem de chat, resposta da inbox, mensagem do lançamento).
 * Nada é marcado SENT sem resposta do gateway.
 * WHATSAPP_EXECUTOR_DISABLED=1 não sobe o executor (as linhas ficam esperando); WHATSAPP_SENDS_DISABLED=1 segura os envios.
 * SEND_SWITCHES_ENABLED=1: antes do portão, consulta sendAllowed (chaves sem deploy) e segura do mesmo jeito.
 * WHATSAPP_GATEWAY_BY_CHIP_ENABLED=1: organização e provedor pelo chip da linha (chipGateway.ts).
 */
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { stopClaiming, trackTimer } from "../../utils/shutdown.js";
import { registerScheduler, runTick } from "../ops/heartbeat.js";
import { ensureSystemTask } from "../tasks/systemTasks.service.js";
import { GatewayUnsupportedError, ProviderSendError, isMediaKind } from "./gateway.js";
import { runLote, LOTE_TAMANHO } from "./outboxLote.js";
import { TickContext } from "./tickContext.js";
import { chipGatewayEnabled, decidirGatewayDoChip, provedorConfere, MOTIVOS_CHIP, type ChipConta } from "./chipGateway.js";
import { chipCompartilhadoServe, chipPertenceAoCliente, SHARED_CHIP_REFUSED } from "./sharedChip.js";
import { SOURCE_PRONTO, TEXTO_PRONTO } from "./descadastroConfirmacao.js";
import { exigeProvaDeMarketing, provaMarketingExigida, temProvaDeMarketing } from "../crm/permissaoWhatsapp.js";
import { NOT_SENT_WHY, notSentText, gateDecision, respectsSendingHours, isOptedOut, recordInstanceResult, releaseSlot, renderText, reserveSlot, sendsGloballyDisabled } from "./sendGate.js";
import { sendAllowed, sendSwitchesEnabled, switchHoldText } from "../channels/sendAllowed.js";
import { runLaunchExecutorOnce, finalizeLaunchMessages } from "../launches/launch.executor.js";
import { reportarAutomacao, SOURCE_AUTOMACAO, type DbVolta } from "./automationOutbox.js";
import { liberarEnvioAutomacao, paradasOn, type DbTransacao } from "../automations/parada.js";

const TICK_MS = 5_000;
const FIRST_TICK_MS = 20_000;
export const BATCH = 10;
export const LEASE_MS = 2 * 60_000;
export const MAX_ATTEMPTS = 4;
export const GATEWAY_LOAD_HOLD = "segurado: erro ao ler a configuração do WhatsApp, nova tentativa em 1 min";
export const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000];
const SWITCH_RECHECK_MS = 5 * 60_000;
/** 1.2-b: chip sem token próprio na EvoGo (WHATSAPP_EVOGO_TOKEN_BY_CHIP_ENABLED=1). */
export const CHIP_SEM_TOKEN_RETRY_MS = 15 * 60_000;
export const CHIP_SEM_TOKEN_HOLD = "segurado: o chip não tem token próprio na EvoGo, nova tentativa em 15 min";
export const CHIP_SEM_TOKEN_NOT_SENT = "não enviado: o chip não tem token próprio na EvoGo";

export const outboxParallelEnabled = () => process.env.WHATSAPP_OUTBOX_PARALLEL_ENABLED === "1";

/** OUTBOX_RESERVE_AFTER_CLAIM=1: reserva no chip depois do claim (dois contêineres no deploy não gastam duas vagas). */
export const reserveAfterClaim = () => process.env.OUTBOX_RESERVE_AFTER_CLAIM === "1";

export type OutboxStatus = "PENDING" | "SENDING" | "RETRY" | "SENT" | "FAILED" | "NOT_SENT" | "SKIPPED" | "CANCELED";
export const OPEN_OUTBOX: OutboxStatus[] = ["PENDING", "SENDING", "RETRY"];
export const TERMINAL_OUTBOX: OutboxStatus[] = ["SENT", "FAILED", "NOT_SENT", "SKIPPED", "CANCELED"];

/**
 * PROVIDER_ERROR_CLASSES_ENABLED=1: 400/422 do provedor viram NOT_SENT e não contam para o chip.
 * Ligar só depois da 0.15 capturar a resposta real de número inválido: 400 de pedido mal montado perde a mensagem.
 */
export const providerErrorClassesEnabled = () => process.env.PROVIDER_ERROR_CLASSES_ENABLED === "1";

const recipientRefused = (err: unknown): err is ProviderSendError =>
  providerErrorClassesEnabled() && err instanceof ProviderSendError && err.kind === "RECIPIENT";

/** O erro conta como falha do chip (quarentena)? */
export const countsForChip = (err: unknown) => !(err instanceof GatewayUnsupportedError) && !recipientRefused(err);

/** Estado depois de uma tentativa com erro do gateway. */
export function failureOutcome(attempt: number, err: unknown): { status: OutboxStatus; reason: string; retryInMs: number | null } {
  const msg = String((err as Error)?.message ?? err).slice(0, 400);
  if (err instanceof GatewayUnsupportedError) return { status: "NOT_SENT", reason: `não enviado: ${msg}`, retryInMs: null };
  if (recipientRefused(err)) return { status: "NOT_SENT", reason: `não enviado: o WhatsApp recusou o número (erro ${err.status})`, retryInMs: null };
  if (attempt < MAX_ATTEMPTS) {
    return { status: "RETRY", reason: `falhou (tentativa ${attempt}): ${msg}`, retryInMs: RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length) - 1] };
  }
  return { status: "FAILED", reason: `falhou ${attempt} vezes: ${msg}`, retryInMs: null };
}

export interface OutboxRow {
  id: string;
  clientId: string;
  instanceKey: string | null;
  channelAccountId?: string | null;
  sourceType: string;
  sourceId: string;
  recipient: string;
  recipientKind: string;
  recipientName: string | null;
  text: string;
  mediaUrl?: string | null;
  mediaType?: string | null;
  status: string;
  attempts: number;
  expiresAt: Date;
}

type Fn = (args: any) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
/** O pedaço do Prisma que o executor usa (os testes passam um falso, sem banco). */
export interface OutboxDb {
  /** findMany e adsLead: só a volta do LEAD_NOTIFY (V3.16a); sem eles, usa o prisma. */
  whatsAppOutbox: { updateMany: Fn; findMany?: Fn };
  adsLead?: { findUnique: Fn; updateMany: Fn };
  whatsAppInstance: { findUnique: Fn };
  chatMessage: { updateMany: Fn };
  launchInboxMessage: { updateMany: Fn };
  whatsAppCloudAccount?: { findUnique: Fn };
  chatConversation?: { findFirst: Fn };
}
export interface OutboxDeps {
  db: OutboxDb;
  gate: {
    reserveSlot: typeof reserveSlot;
    recordInstanceResult: typeof recordInstanceResult;
    isOptedOut: typeof isOptedOut;
    releaseSlot?: typeof releaseSlot;
    /** 1.21: sem ele, a consulta real (permissaoWhatsapp.ts). Só chamado com WHATSAPP_MARKETING_PROOF_ENABLED=1. */
    temProvaDeMarketing?: (clientId: string, phone: string) => Promise<boolean>;
  };
  sendAllowed: (a: Parameters<typeof sendAllowed>[0]) => ReturnType<typeof sendAllowed>;
  ensureSystemTask: typeof ensureSystemTask;
  utilityTemplate?: UtilityTemplateOutboxDeps;
  /**
   * 6.8/2: reconferência da resposta da IA no despacho (portão inteiro, sem depender de chave de supressão). Devolve o
   * motivo da recusa ou null. Sem ele, a consulta real (ai/whatsappReply.store.ts).
   */
  reconferirIa?: (row: OutboxRow, now: Date) => Promise<string | null>;
  /**
   * 6.8/2 (N1 da revisão): fronteira do despacho da resposta da IA, depois da vaga e do claim, logo antes do gateway.
   * Sem ele, a real (ai/whatsappReply.store.ts, marcarDespachoIa), sob as travas do descadastro.
   */
  despacharIa?: (row: OutboxRow, attempt: number, now: Date) => Promise<{ acao: "enviar" } | { acao: "cancelada"; motivo: string } | { acao: "sumiu" }>;
  /** FIX-lead-cliente (R3): motivo para cancelar o aviso de lead cujo lead não é do cliente da linha; sem ele, não confere. */
  leadOwner?: (clientId: string, sourceId: string) => Promise<string | null>;
  /**
   * FIX-lead-cliente (rodada 3): mensagem de automação (AUTOMATION) de execução aberta por um lead de formulário
   * (automation_runs.lead_ref em ads_leads) sem prova de dono. "segurar" = lead ainda sem estado (antes do backfill
   * ou com vínculo mudado): tenta de novo em 10 min; "cancelar" = outro dono ou quarentena. Sem ele, não confere.
   */
  automationLead?: (row: OutboxRow) => Promise<{ acao: "segurar" } | { acao: "cancelar"; motivo: string } | null>;
}
export const defaultOutboxDeps = (): OutboxDeps => ({
  db: prisma,
  gate: { reserveSlot, recordInstanceResult, isOptedOut },
  sendAllowed: (a) => sendAllowed(a),
  ensureSystemTask,
  leadOwner: async (clientId, sourceId) => (await import("../notifications/leadNotify.js")).queuedLeadOwnerHold(clientId, sourceId),
  automationLead: (row) => automationLeadHold(prisma as never, row),
});

/**
 * Lead de formulário da execução de automação dona da linha (source_id = passo). Lê só o estado persistido.
 * Execução sem lead_ref, ou com lead do CRM (tabela leads), não é conferida aqui.
 */
export async function automationLeadHold(
  db: { $queryRaw: <T>(q: TemplateStringsArray, ...v: unknown[]) => Promise<T> },
  row: Pick<OutboxRow, "clientId" | "sourceId">,
): Promise<{ acao: "segurar" } | { acao: "cancelar"; motivo: string } | null> {
  const { leadOwnerGuardOn } = await import("../traffic/leadRouting.js");
  if (!leadOwnerGuardOn()) return null;
  const rows = await db.$queryRaw<Array<{ achou: boolean; routing_state: string | null }>>`
    SELECT (l.id IS NOT NULL) AS achou, l.routing_state FROM automation_run_steps s
    JOIN automation_runs r ON r.id = s.run_id AND r.client_id = s.client_id
    LEFT JOIN ads_leads l ON l.client_id = r.client_id AND l.id = r.lead_ref
    WHERE s.idempotency_key = ${row.sourceId} AND s.client_id = ${row.clientId} AND r.lead_ref IS NOT NULL
    LIMIT 1`;
  const r = rows[0];
  if (!r || !r.achou || r.routing_state === "OWNED") return null;
  if (r.routing_state === null) return { acao: "segurar" };
  const { ROUTING_MARK } = await import("../traffic/leadRouting.estado.js");
  return { acao: "cancelar", motivo: `não enviado: ${ROUTING_MARK} (${r.routing_state === "BLOCKED_OTHER_OWNER" ? "o lead da automação pertence a outro cliente" : "lead da automação em quarentena"})` };
}

/**
 * FIX-lead-cliente: conferência do dono na fronteira do gateway, com a linha já reservada (SENDING, aluguel `lease`).
 * Cancelar: CANCELED. Segurar: volta a RETRY sem gastar a tentativa. Devolve o resultado ou null (pode sair).
 */
export async function routingAtGateway(
  db: OutboxDb, row: OutboxRow, deps: RoutingCheckDeps, o: { lease: Date; attempts: number; now: Date },
): Promise<string | null> {
  const v = await routingVerdict(row, deps);
  return v ? applyRoutingVerdict(db, row, v, o) : null;
}

/** Aplica o veredito do roteamento a uma linha reservada (aluguel `lease`): CANCELED ou RETRY sem gastar tentativa. */
export async function applyRoutingVerdict(
  db: OutboxDb, row: OutboxRow, v: NonNullable<RoutingVerdict>, o: { lease: Date; attempts: number; now: Date },
): Promise<string> {
  if (v.acao === "cancelar") {
    await settle(db, row, { status: "CANCELED", statusReason: v.motivo }, { nextAttemptAt: o.lease });
    return "CANCELED";
  }
  await db.whatsAppOutbox.updateMany({
    where: { id: row.id, nextAttemptAt: o.lease },
    data: { status: "RETRY", attempts: o.attempts, statusReason: v.motivo, nextAttemptAt: new Date(o.now.getTime() + v.esperaMs) },
  });
  return "HOLD";
}

/** Grava o estado final/intermediário de uma linha e repassa para a origem quando terminal. */
async function settle(db: OutboxDb, row: OutboxRow, data: { status: OutboxStatus; statusReason: string | null; nextAttemptAt?: Date; sentAt?: Date; providerMessageId?: string | null; attempts?: number }, where: Record<string, unknown> = {}) {
  const r = await db.whatsAppOutbox.updateMany({ where: { id: row.id, ...where }, data });
  if (r.count && TERMINAL_OUTBOX.includes(data.status)) await syncSource(db, row, data.status, data.statusReason, data.providerMessageId);
  return r.count > 0;
}

/** Leva o resultado para a mensagem de chat / resposta da inbox (as de lançamento são consolidadas em lote). */
async function syncSource(db: OutboxDb, row: OutboxRow, status: OutboxStatus, reason: string | null, providerMessageId?: string | null) {
  // 6.8/2: a resposta da IA aprovada volta para a mensagem da conversa do mesmo jeito que a resposta da caixa.
  if (row.sourceType === "CHAT" || row.sourceType === SOURCE_IA) {
    // 3.2: com CHAT_CURSOR_ENABLED=1 as mesmas gravações vão, pela chave primária, numa transação com a marca do cursor; desligada, igual a antes
    const ids = chatCursorEnabled() ? await idsMensagemDaFila(db, row) : null;
    const alvo = { outboxId: row.id, ...(ids ? { id: { in: ids } } : {}) };
    await comCursor(db, row.clientId, async (db) => {
      await db.chatMessage.updateMany({ where: alvo, data: { status, statusReason: status === "SENT" ? null : reason } });
      // 1.8a: só copia id que veio e só onde ainda não há id (o eco/Receipt da 1.9 também grava)
      if (status === "SENT" && providerMessageId && chatIdentityEnabled()) {
        await db.chatMessage.updateMany({ where: { ...alvo, providerMessageId: null }, data: { providerMessageId } });
      }
    }, (tx) => tocarMensagens(tx, { ids: ids ?? [] }));
  } else if (row.sourceType === "LAUNCH_INBOX") {
    const mapped = status === "SENT" ? "SENT" : status === "FAILED" ? "FAILED" : "NOT_SENT";
    await db.launchInboxMessage.updateMany({
      where: { id: row.sourceId },
      data: { status: mapped, statusReason: status === "SENT" ? null : reason, ...(status === "SENT" ? { repliedAt: new Date() } : {}) },
    });
  } else if (row.sourceType === "LEAD_NOTIFY") {
    // V3.16a: com todas as linhas do envio fechadas, o resultado volta ao lead. Falha aqui não desfaz a linha:
    // o lead fica QUEUED e a varredura do aviso (reconcileQueuedLeads) grava depois.
    try {
      const { syncLeadNotify } = await import("../notifications/leadNotify.outbox.js");
      const ldb = (db.adsLead && db.whatsAppOutbox.findMany ? db : prisma) as import("../notifications/leadNotify.outbox.js").LeadSyncDb;
      await syncLeadNotify(ldb, row);
    } catch (err) {
      logger.error({ outboxId: row.id, clientId: row.clientId, err: (err as Error)?.message }, "Aviso de lead: falha ao gravar o resultado da fila no lead");
    }
  } else if (row.sourceType === SOURCE_AUTOMACAO) {
    // 4.4: só leva o resultado ao passo do motor (source_id = stepKey); nada muda no envio. Falha aqui
    // não desfaz a linha: o passo fica aguardando e a varredura do motor (reconciliarFilaWhatsApp) fecha depois.
    try {
      const vdb = ("$transaction" in db ? db : prisma) as unknown as DbVolta;
      await reportarAutomacao(row, status, reason, new Date(), vdb);
    } catch (err) {
      logger.error({ outboxId: row.id, clientId: row.clientId, err: (err as Error)?.message }, "Automação: falha ao gravar o resultado da fila no passo");
    }
  }
}

/** Processa uma linha do outbox. Devolve o que aconteceu (para estatística/log). */
export async function processOutboxRow(row: OutboxRow, ctx: TickContext, now = new Date(), deps: OutboxDeps = defaultOutboxDeps()): Promise<string> {
  const { db, gate } = deps;
  const open = { status: row.status, attempts: row.attempts };

  // FIX-lead-cliente (R3/rodada 3): aviso de lead e automação aberta por lead de formulário só saem com prova de dono.
  // Conferido aqui e de novo na fronteira do gateway (routingAtGateway), com a linha reservada.
  const routing = await routingVerdict(row, deps);
  if (routing?.acao === "cancelar") {
    await settle(db, row, { status: "CANCELED", statusReason: routing.motivo }, open);
    return "CANCELED";
  }
  if (routing?.acao === "segurar") {
    await db.whatsAppOutbox.updateMany({
      where: { id: row.id, ...open },
      data: { statusReason: routing.motivo, nextAttemptAt: new Date(now.getTime() + routing.esperaMs), ...(row.status === "SENDING" ? { status: "RETRY" } : {}) },
    });
    return "HOLD";
  }

  // 6.8/2: resposta da IA sai uma vez só. Aluguel vencido com a linha em SENDING (reinício no meio do envio) não manda
  // de novo: vira "envio incerto" (pode ter saído; a tela pede para conferir no celular). B1 da revisão: vale também
  // para qualquer tentativa já gasta (attempts > 0), venha a linha como vier (RETRY de um hold, de outro helper).
  // Conservador: tentativa gasta não prova que o gateway foi chamado. No caminho normal sem vaga o `back` devolve a
  // tentativa, mas uma exceção depois do claim (na reserva da vaga ou na fronteira do despacho) deixa a tentativa gasta
  // sem envio, e a linha também termina aqui como incerta (nunca reenviada, mesmo que não tenha saído).
  if (row.sourceType === SOURCE_IA && (row.status === "SENDING" || row.attempts > 0)) {
    await settle(db, row, { status: "FAILED", statusReason: `${PREFIXO_INCERTO} o envio foi interrompido antes da confirmação do WhatsApp. Nada foi reenviado.` }, open);
    return "FAILED";
  }

  // V3.15b: linha de modelo de utilidade (mediaType = TEMPLATE) segue pela Cloud API, atrás de chave desligada.
  // 6.8/3: a resposta da IA fora da janela (AI_REPLY de modelo) também, com a regra acima (uma vez só) já aplicada.
  if (isUtilityTemplateRow(row)) {
    return processUtilityTemplateOutboxRow(row, ctx, now, deps, (data, where) => settle(db, row, data, where), (motivo) => syncSource(db, row, "CANCELED", motivo));
  }

  // Aluguel venceu depois da última tentativa (reinício no meio do envio): encerra sem mandar de novo
  if (row.status === "SENDING" && row.attempts >= MAX_ATTEMPTS) {
    await settle(db, row, { status: "FAILED", statusReason: "envio interrompido (reinício do servidor) na última tentativa" }, open);
    return "FAILED";
  }

  // Freio do ambiente e linha vencida ficam com o gateDecision
  if (sendSwitchesEnabled() && !sendsGloballyDisabled() && now.getTime() <= row.expiresAt.getTime()) {
    const sw = await deps.sendAllowed({ channel: "whatsapp", clientId: row.clientId, channelAccountId: row.instanceKey });
    if (!sw.ok) {
      const why = switchHoldText(sw.motivo);
      const until = new Date(now.getTime() + SWITCH_RECHECK_MS);
      if (until.getTime() > row.expiresAt.getTime()) {
        await settle(db, row, { status: "NOT_SENT", statusReason: `não enviado: ${why} até expirar` }, open);
        return "NOT_SENT";
      }
      await db.whatsAppOutbox.updateMany({ where: { id: row.id, ...open }, data: { statusReason: why, nextAttemptAt: until, ...(row.status === "SENDING" ? { status: "RETRY" } : {}) } });
      return "HOLD";
    }
  }

  const client = await ctx.client(row.clientId);
  const holdLoadError = async () => {
    await db.whatsAppOutbox.updateMany({
      where: { id: row.id, ...open },
      data: { statusReason: GATEWAY_LOAD_HOLD, nextAttemptAt: new Date(now.getTime() + 60_000), ...(row.status === "SENDING" ? { status: "RETRY" } : {}) },
    });
    return "HOLD";
  };
  const live = now.getTime() <= row.expiresAt.getTime();

  // Chave ligada: a organização e o provedor vêm do chip da linha
  let org: string | null = client?.organizationId ?? null;
  let chip: ChipConta | null = null;
  if (chipGatewayEnabled() && row.instanceKey && client) {
    const lido = await ctx.chip(row.instanceKey);
    if (!lido.ok) {
      if (live) return holdLoadError();
      org = null; // vencida: o portão encerra
    } else if (lido.chip) {
      chip = lido.chip;
      const d = decidirGatewayDoChip({ chip, clientOrg: client.organizationId });
      if (!d.ok && live && !sendsGloballyDisabled() && !client.paused) {
        await settle(db, row, { status: "NOT_SENT", statusReason: d.motivo }, open);
        return "NOT_SENT";
      }
      if (d.ok) org = d.org;
    }
  }

  const loaded = org !== null ? await ctx.gateway(org) : null;
  // Erro passageiro ao carregar: espera 1 min e tenta de novo. Vencida a linha, o portão encerra.
  if (loaded && !loaded.ok && live) return holdLoadError();
  const gateway = loaded && loaded.ok ? loaded.gateway : null;
  if (chip && gateway && live && !sendsGloballyDisabled() && !client?.paused && !provedorConfere(chip.provider, gateway.provider)) {
    await settle(db, row, { status: "NOT_SENT", statusReason: MOTIVOS_CHIP.OUTRO_PROVEDOR }, open);
    return "NOT_SENT";
  }
  let instance;
  try {
    instance = row.instanceKey
      ? await db.whatsAppInstance.findUnique({ where: { instanceKey: row.instanceKey }, select: { status: true, clientId: true, organizationId: true, channelAccount: { select: { scope: true } } } })
      : null;
  } catch {
    if (live) return holdLoadError();
    instance = null;
  }
  if (instance?.channelAccount?.scope === "MASTER") {
    await settle(db, row, { status: "NOT_SENT", statusReason: "não enviado: chip vinculado à conta mestre" }, open);
    return "NOT_SENT";
  }
  // Chip de outro cliente não serve; o da agência (sem cliente) segue sharedChip.ts
  const usableInstance = instance && chipPertenceAoCliente(instance, client) && (!chipGatewayEnabled() || chip !== null) && chipCompartilhadoServe({ chipClientId: instance.clientId, rowClientId: row.clientId, sourceType: row.sourceType }) ? instance : null;
  const sharedRefused = !!instance && instance.clientId === null && !chipCompartilhadoServe({ chipClientId: instance.clientId, rowClientId: row.clientId, sourceType: row.sourceType });
  // 1.10b-1: a confirmação do descadastro (OPTOUT_DONE) é a única linha que sai para quem acabou de se descadastrar
  // Exceção estrita: tipo, texto fixo aprovado e origem item: (só descadastroConfirmacao grava assim)
  const confirmacaoDoDescadastro = row.sourceType === SOURCE_PRONTO && row.text === TEXTO_PRONTO && String(row.sourceId ?? "").startsWith("item:");
  const optedOut = row.recipientKind === "CONTACT" && !confirmacaoDoDescadastro ? await gate.isOptedOut(row.clientId, row.recipient) : false;
  // 1.21: marketing só sai para contato com prova de permissão de marketing (atrás da chave)
  const semPermissaoMarketing =
    !optedOut && provaMarketingExigida() && exigeProvaDeMarketing(row)
      ? !(await (gate.temProvaDeMarketing ?? ((c: string, p: string) => temProvaDeMarketing(prisma, c, p)))(row.clientId, row.recipient))
      : false;

  let officialWindow: { lastInboundAt: Date | null } | undefined;
  if (process.env.WHATSAPP_OFFICIAL_WINDOW_ENABLED === "1" && row.channelAccountId) {
    const account = await db.whatsAppCloudAccount!.findUnique({ where: { channelAccountId: row.channelAccountId }, select: { channelAccount: { select: { clientId: true, channel: true, status: true } } } });
    if (account?.channelAccount?.clientId === row.clientId && account.channelAccount.channel === "whatsapp" && account.channelAccount.status === "active") {
      const key = row.recipientKind === "CONTACT" ? contactKey(row.recipient) : null;
      const conversation = key ? await db.chatConversation!.findFirst({ where: { clientId: row.clientId, numberId: row.channelAccountId, contactKey: key }, select: { lastInboundAt: true } }) : null;
      officialWindow = { lastInboundAt: conversation?.lastInboundAt ?? null };
    }
  }

  const gateVerdict = gateDecision({
    now,
    expiresAt: row.expiresAt,
    globalDisabled: sendsGloballyDisabled(),
    clientPaused: !client || client.paused,
    gatewayReady: !!gateway,
    instance: usableInstance,
    instanceKey: row.instanceKey,
    optedOut,
    semPermissaoMarketing,
    // Janela 08h–21h por SENDING_HOURS_BY_SOURCE; tipo fora da tabela respeita
    automatic: respectsSendingHours(row.sourceType),
    ...(officialWindow ? { officialWindow } : {}),
  });
  // Recusa do chip da agência tem motivo próprio, no lugar de "chip não cadastrado"
  const verdict =
    sharedRefused && gateVerdict.action === "NOT_SENT" && gateVerdict.reason === notSentText(NOT_SENT_WHY.CHIP_NOT_FOUND)
      ? { action: "NOT_SENT" as const, reason: SHARED_CHIP_REFUSED }
      : gateVerdict;
  if (verdict.action === "HOLD") {
    await db.whatsAppOutbox.updateMany({ where: { id: row.id, ...open }, data: { statusReason: verdict.reason, nextAttemptAt: verdict.until, ...(row.status === "SENDING" ? { status: "RETRY" } : {}) } });
    return "HOLD";
  }
  if (verdict.action === "NOT_SENT" || verdict.action === "SKIP") {
    await settle(db, row, { status: verdict.action === "SKIP" ? "SKIPPED" : "NOT_SENT", statusReason: verdict.reason }, open);
    return verdict.action;
  }

  // 1.2-b: chip sem token próprio espera antes da vaga e do claim (não gasta tentativa nem conta falha)
  if (gateway?.servesChip && !gateway.servesChip(row.instanceKey!)) {
    const until = new Date(now.getTime() + CHIP_SEM_TOKEN_RETRY_MS);
    if (until.getTime() > row.expiresAt.getTime()) {
      await settle(db, row, { status: "NOT_SENT", statusReason: CHIP_SEM_TOKEN_NOT_SENT }, open);
      return "NOT_SENT";
    }
    await db.whatsAppOutbox.updateMany({ where: { id: row.id, ...open }, data: { statusReason: CHIP_SEM_TOKEN_HOLD, nextAttemptAt: until, ...(row.status === "SENDING" ? { status: "RETRY" } : {}) } });
    return "HOLD";
  }

  // 6.8/2 (condição 2 da revisão da 6.8/1): a resposta da IA confere de novo, no despacho, supressão (sem depender de
  // WHATSAPP_SUPPRESSIONS_ENABLED), SAIR pendente, número protegido, janela, freio e chave.
  if (row.sourceType === SOURCE_IA) {
    const reconferir = deps.reconferirIa ?? (async (r: OutboxRow, n: Date) => (await import("../ai/whatsappReply.store.js")).reconferirRespostaIaAntesDoClaim(r, n, prisma));
    const motivo = await reconferir(row, now);
    if (motivo) {
      await settle(db, row, { status: "SKIPPED", statusReason: `não enviado: ${motivo}` }, open);
      return "SKIPPED";
    }
  }

  let lease = new Date(now.getTime() + LEASE_MS);
  const attempt = row.attempts + 1;
  const claim = () =>
    db.whatsAppOutbox.updateMany({
      where: { id: row.id, ...open },
      data: { status: "SENDING", attempts: { increment: 1 }, nextAttemptAt: lease, statusReason: null },
    });
  // Chave ligada: só quem ganhou o claim gasta vaga no chip; recusada, a linha volta como estava
  const afterClaim = reserveAfterClaim();
  if (outboxParallelEnabled() && stopClaiming()) return "PARADO_DESLIGANDO";
  if (afterClaim && !(await claim()).count) return "SKIP_CLAIM";
  const mine = afterClaim ? { status: "SENDING", attempts: attempt, nextAttemptAt: lease } : open;
  const back = afterClaim ? { status: row.status as OutboxStatus, attempts: row.attempts } : {};

  if (outboxParallelEnabled() && stopClaiming()) {
    if (afterClaim) await db.whatsAppOutbox.updateMany({ where: { id: row.id, ...mine }, data: { ...back, status: row.status === "SENDING" ? "RETRY" : row.status, nextAttemptAt: now } });
    return "PARADO_DESLIGANDO";
  }
  const slot = await gate.reserveSlot(row.instanceKey!, row.clientId, now);
  if (!slot.ok) {
    if (slot.until.getTime() > row.expiresAt.getTime()) {
      await settle(db, row, { status: "NOT_SENT", statusReason: `não enviado: ${slot.reason} até expirar`, ...(afterClaim ? { attempts: row.attempts } : {}) }, mine);
      return "NOT_SENT";
    }
    await db.whatsAppOutbox.updateMany({ where: { id: row.id, ...mine }, data: { statusReason: slot.reason, nextAttemptAt: slot.until, ...back } });
    return "HOLD";
  }

  if (!afterClaim && !(await claim()).count) return "SKIP_CLAIM";

  // 4.7 (só com AUTOMATION_STOPS_ENABLED=1): imediatamente antes do gateway, com a linha em SENDING, trava a
  // execução, confere a parada e marca a linha renovando o aluguel (relógio do banco). Parada já gravada
  // (ou vista agora) cancela a linha; aluguel vencido não marca. Nos dois casos nada sai e a vaga volta.
  if (paradasOn() && row.sourceType === SOURCE_AUTOMACAO) {
    const pdb = ("$transaction" in db ? db : prisma) as unknown as DbTransacao;
    const devolver = () =>
      (gate.releaseSlot ?? releaseSlot)(row.instanceKey!, now, slot.nextSendAt).catch((err) => {
        logger.warn({ outboxId: row.id, clientId: row.clientId, erro: String((err as Error)?.message ?? err).slice(0, 200) }, "Automação: vaga do chip não devolvida");
      });
    let lib;
    try {
      lib = await liberarEnvioAutomacao(pdb, { id: row.id, clientId: row.clientId, sourceId: row.sourceId, attempts: attempt }, now);
    } catch (err) {
      await devolver();
      throw err;
    }
    if (!lib.ok) {
      await devolver();
      return lib.motivo === "parada" ? "CANCELED" : "SKIP_ALUGUEL";
    }
    lease = lib.aluguel;
  }

  // 6.8/2 (N1 da revisão): fronteira do despacho da resposta da IA. Depois da vaga e do claim, sob as travas do
  // descadastro, relê o consentimento e marca a linha; recusada ou cancelada no meio, não chama o gateway e devolve a vaga.
  if (row.sourceType === SOURCE_IA) {
    const despachar = deps.despacharIa ?? (async (r: OutboxRow, a: number, n: Date) => (await import("../ai/whatsappReply.store.js")).marcarDespachoIa(r, a, n, prisma));
    let d: Awaited<ReturnType<typeof despachar>>;
    try {
      d = await despachar(row, attempt, now);
    } catch (err) {
      // Sem conferir, não envia: a linha fica SENDING e o próximo ciclo a encerra como incerta (sem reenvio).
      await (gate.releaseSlot ?? releaseSlot)(row.instanceKey!, now, slot.nextSendAt).catch(() => undefined);
      throw err;
    }
    if (d.acao !== "enviar") {
      await (gate.releaseSlot ?? releaseSlot)(row.instanceKey!, now, slot.nextSendAt).catch(() => undefined);
      if (d.acao === "cancelada") await syncSource(db, row, "CANCELED", d.motivo);
      return "CANCELED";
    }
  }

  // FIX-lead-cliente: fronteira do gateway: a retenção que confirmou durante a vaga/claim não deixa sair
  const stop = await routingAtGateway(db, row, deps, { lease, attempts: row.attempts, now });
  if (stop) {
    await (gate.releaseSlot ?? releaseSlot)(row.instanceKey!, now, slot.nextSendAt).catch(() => undefined);
    return stop;
  }

  let sent: { providerMessageId: string | null };
  try {
    // V3.16a: o aviso de lead já vem pronto (texto do lead pode ter "{...}"; renderText mudaria o texto)
    // 6.8/2: a resposta da IA sai exatamente como foi aprovada (sem variação nem {nome}).
    const text = row.sourceType === "LEAD_NOTIFY" || row.sourceType === SOURCE_IA ? row.text : renderText(row.text, row.recipientKind === "CONTACT" ? row.recipientName : null);
    sent =
      row.mediaUrl && isMediaKind(row.mediaType)
        ? await gateway!.sendMedia(row.instanceKey!, row.recipient, { kind: row.mediaType, url: row.mediaUrl, caption: text })
        : await gateway!.sendText(row.instanceKey!, row.recipient, text);
  } catch (err) {
    const o0 = failureOutcome(attempt, err);
    // 6.8/2: resposta da IA nunca é reenviada. Erro sem recusa clara do provedor vira "envio incerto" (pode ter saído).
    const o = row.sourceType === SOURCE_IA && o0.status !== "NOT_SENT"
      ? { status: "FAILED" as OutboxStatus, reason: `${PREFIXO_INCERTO} o WhatsApp não confirmou o envio (${String((err as Error)?.message ?? err).slice(0, 200)}). Nada foi reenviado.`, retryInMs: null }
      : o0;
    if (countsForChip(err)) {
      const q = await gate.recordInstanceResult(row.instanceKey!, false).catch(() => ({ quarantined: false }));
      if (q.quarantined) {
        logger.error({ instanceKey: row.instanceKey }, "WhatsApp: chip em quarentena por falhas seguidas");
        await deps.ensureSystemTask({
          clientId: usableInstance?.clientId ?? null,
          instanceKey: row.instanceKey,
          sourceRef: `instance-quarantine:${row.instanceKey}`,
          title: `Chip ${row.instanceKey} em quarentena (falhas seguidas no envio)`,
          area: "WHATSAPP",
          priority: "URGENT",
          link: "whatsapp:heater",
        }).catch(() => undefined);
      }
    }
    await settle(
      db,
      row,
      { status: o.status, statusReason: o.reason, ...(o.retryInMs != null ? { nextAttemptAt: new Date(Date.now() + o.retryInMs) } : {}) },
      { nextAttemptAt: lease },
    );
    logger.error({ outboxId: row.id, clientId: row.clientId, tentativa: attempt, status: o.status, err: o.reason }, "WhatsApp: falha no envio");
    return o.status;
  }

  // O provedor aceitou: erro daqui em diante não é falha do chip. A linha fica em SENDING até o aluguel vencer (D22).
  try {
    await gate.recordInstanceResult(row.instanceKey!, true);
    await settle(db, row, { status: "SENT", statusReason: null, sentAt: new Date(), providerMessageId: sent.providerMessageId }, { nextAttemptAt: lease });
  } catch (err) {
    logger.error(
      { code: "SENT_NAO_GRAVADO", outboxId: row.id, providerMessageId: sent.providerMessageId, clientId: row.clientId, tentativa: attempt, err: String((err as Error)?.message ?? err).slice(0, 400) },
      "WhatsApp: SENT_NAO_GRAVADO (enviado, mas o resultado não foi gravado)",
    );
    return "SENT_UNSAVED";
  }
  logger.info({ outboxId: row.id, clientId: row.clientId, source: row.sourceType, tentativa: attempt }, "WhatsApp: enviado");
  return "SENT";
}

export interface RunOutboxDeps {
  findRows: (now: Date) => Promise<OutboxRow[]>;
  process: (row: OutboxRow, ctx: TickContext, now: Date) => Promise<string>;
  holdRest?: (ids: string[], reason: string, until: Date, now: Date) => Promise<void>;
}

export async function holdOutboxRest(ids: string[], reason: string, until: Date, now: Date): Promise<void> {
  const where = { id: { in: ids }, nextAttemptAt: { lte: now } };
  // SENDING já na última tentativa fica como está: o ciclo seguinte encerra sem reenviar.
  // 6.8/2 (B1 da revisão): resposta da IA em SENDING nunca volta a RETRY; o ciclo seguinte a encerra como envio incerto.
  await prisma.whatsAppOutbox.updateMany({ where: { ...where, status: "SENDING", attempts: { lt: MAX_ATTEMPTS }, sourceType: { not: SOURCE_IA } }, data: { status: "RETRY", statusReason: reason, nextAttemptAt: until } });
  await prisma.whatsAppOutbox.updateMany({ where: { ...where, status: { in: ["PENDING", "RETRY"] } }, data: { statusReason: reason, nextAttemptAt: until } });
}

export function outboxOrderBy(): Prisma.WhatsAppOutboxOrderByWithRelationInput | Prisma.WhatsAppOutboxOrderByWithRelationInput[] {
  return outboxPriorityEnabled()
    ? [{ priority: { sort: "asc", nulls: "last" } }, { nextAttemptAt: "asc" }]
    : { nextAttemptAt: "asc" };
}

export function findDueOutboxRows(now: Date, take: number, db: typeof prisma = prisma) {
  return db.whatsAppOutbox.findMany({
      where: { status: { in: OPEN_OUTBOX }, nextAttemptAt: { lte: now } },
      orderBy: outboxOrderBy(),
      take,
      select: {
        id: true, clientId: true, instanceKey: true, channelAccountId: true, sourceType: true, sourceId: true, recipient: true, recipientKind: true,
        recipientName: true, text: true, mediaUrl: true, mediaType: true, status: true, attempts: true, expiresAt: true,
        ...(process.env.WHATSAPP_OFFICIAL_WINDOW_ENABLED === "1" ? { channelAccountId: true } : {}),
      },
    });
}

export function findOutboxRows(now: Date, db: typeof prisma = prisma) {
  return findDueOutboxRows(now, outboxParallelEnabled() ? LOTE_TAMANHO : BATCH, db);
}

export const defaultRunOutboxDeps: RunOutboxDeps = {
  findRows: findOutboxRows,
  process: (row, ctx, now) => processOutboxRow(row, ctx, now),
  holdRest: holdOutboxRest,
};

export async function runOutboxOnce(now = new Date(), deps: RunOutboxDeps = defaultRunOutboxDeps): Promise<Record<string, number>> {
  const stats: Record<string, number> = {};
  const rows = await deps.findRows(now);
  const ctx = new TickContext();
  if (outboxParallelEnabled()) {
    return runLote(rows, { process: row => deps.process(row, ctx, new Date()), holdRest: deps.holdRest ?? defaultRunOutboxDeps.holdRest!, stop: stopClaiming });
  }
  for (let i = 0; i < rows.length; i++) {
    // Desligando: a linha não reservada segue aberta para o próximo contêiner
    if (stopClaiming()) {
      const restantes = rows.length - i;
      stats.PARADO_DESLIGANDO = restantes;
      logger.info({ restantes }, "Desligando: fila do WhatsApp parou de pegar envio novo");
      break;
    }
    const row = rows[i];
    try {
      const k = await deps.process(row, ctx, new Date());
      stats[k] = (stats[k] ?? 0) + 1;
    } catch (err) {
      logger.error({ outboxId: row.id, err: (err as Error)?.message }, "WhatsApp: erro ao processar envio");
    }
  }
  return stats;
}

let started = false;

/**
 * Prazo de cada passo. Lançamento passa do aluguel da fila de grupos (5 min) e a fila passa do LEASE_MS:
 * ciclo novo não pega linha ainda alugada pelo pendurado.
 */
export const STEP_MAX_RUN_MS = { launch: 6 * 60_000, outbox: 3 * 60_000, finalize: 3 * 60_000 } as const;
// Janela do alerta "sem ciclo": cada passo pode esperar os outros dois até o prazo (6 + 3 + 3 min).
const ALERT_INTERVAL_MS = 5 * 60_000;

export interface ExecutorSteps {
  launch: () => Promise<unknown>;
  outbox: () => Promise<unknown>;
  finalize: () => Promise<unknown>;
}
const defaultSteps: ExecutorSteps = {
  launch: () => runLaunchExecutorOnce(),
  outbox: () => runOutboxOnce(),
  finalize: () => finalizeLaunchMessages(),
};
const STEPS = [["whatsapp-launch", "launch"], ["whatsapp-outbox", "outbox"], ["whatsapp-finalize", "finalize"]] as const;

export function registerExecutorSchedulers(): void {
  for (const [name, key] of STEPS) {
    registerScheduler(name, { intervalMs: ALERT_INTERVAL_MS, firstDelayMs: FIRST_TICK_MS, maxRunMs: STEP_MAX_RUN_MS[key] });
  }
}

const logged = new WeakSet<object>();

/**
 * Um ciclo: os três passos em ordem, cada um com trava e prazo próprios (runTick).
 * Passo que estourou o prazo ou deu erro não segura o seguinte.
 */
export async function runExecutorTick(steps: ExecutorSteps = defaultSteps): Promise<void> {
  for (const [name, key] of STEPS) {
    const r = await runTick(name, steps[key], { maxRunMs: STEP_MAX_RUN_MS[key] });
    // Quem entrou no ciclo já em andamento recebe o mesmo resultado: loga uma vez só
    if (!r.ok && !logged.has(r)) {
      logged.add(r);
      logger.error({ passo: name, err: r.error }, "WhatsApp: falha no ciclo do executor");
    }
  }
}

/** Chamado no boot (server.ts). WHATSAPP_EXECUTOR_DISABLED=1 não sobe o executor. */
export function startWhatsAppExecutor(): void {
  if (started) return;
  if (process.env.NODE_ENV === "test" || process.env.WHATSAPP_EXECUTOR_DISABLED === "1") return;
  started = true;
  registerExecutorSchedulers();
  const first = trackTimer(
    setTimeout(() => {
      void runExecutorTick();
      const iv = trackTimer(setInterval(() => void runExecutorTick(), TICK_MS));
      iv.unref?.();
    }, FIRST_TICK_MS),
  );
  first.unref?.();
}
