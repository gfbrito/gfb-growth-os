/**
 * Reenvio manual de avisos (tela Leads do Tráfego → selecionar → "Reenviar aviso").
 *
 * - Fila única do processo: um lead por vez, com RESEND_GAP_MS entre o fim de um envio e o início do próximo
 *   (vale para todos os clientes juntos, então a EvoGo nunca recebe dois reenvios em menos de 10 s).
 * - Usa os canais e o formato configurados no formulário (painel admin), mesmo que o formulário esteja desativado
 *   e mesmo que o lead seja antigo: é uma ação explícita de quem selecionou.
 * - Só envia se, na hora do envio, o cliente ainda estiver com os avisos ligados.
 * - Fila em memória: um deploy/reinício no meio descarta o que faltava (a tela mostra quantos ainda estão na fila).
 * - V3.16a (LEAD_NOTIFY_OUTBOX_ENABLED=1 e chip do aviso apontado): o WhatsApp do reenvio vira linhas novas da fila
 *   (sourceId "<lead>#r<marca>"); o lead fica QUEUED e o executor grava o resultado (leadNotify.outbox.ts).
 */
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import {
  LEAD_SELECT, MAX_ATTEMPTS, ROUTE_SELECT, formQuestionKeys, stillOwned, leadNotifyOutboxEnabled, loadOrgChannels, notifyOutcome, parseChannels, parseFieldCfg, sendLeadNotification,
} from "./leadNotify.js";
import { leadSourceId, queueLeadNotify, resolveOutboxChip } from "./leadNotify.outbox.js";
import { isReleased } from "../traffic/leadRouting.js";

/** Marca do reenvio no sourceId: cada reenvio é uma linha nova. */
export const resendTag = (now = Date.now()) => `${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export const RESEND_GAP_MS = 10_000;

interface Item {
  clientId: string;
  leadId: string;
}

const queue: Item[] = [];
let running = false;
let current: Item | null = null;
let lastEnd = 0;

const keyOf = (i: Item) => `${i.clientId}:${i.leadId}`;

/** Quantos avisos deste cliente ainda vão sair (inclui o que está sendo enviado agora). */
export function resendPending(clientId: string): number {
  return queue.filter((i) => i.clientId === clientId).length + (current?.clientId === clientId ? 1 : 0);
}

/** Põe os leads na fila (sem repetir os que já estão nela). Retorna quantos entraram e a posição do último. */
export function enqueueResend(clientId: string, leadIds: string[]): { enfileirados: number; repetidos: number; posicaoFinal: number } {
  const seen = new Set([...queue.map(keyOf), ...(current ? [keyOf(current)] : [])]);
  let enfileirados = 0;
  for (const leadId of leadIds) {
    const it = { clientId, leadId };
    if (seen.has(keyOf(it))) continue;
    seen.add(keyOf(it));
    queue.push(it);
    enfileirados++;
  }
  const posicaoFinal = queue.length + (current ? 1 : 0);
  if (!running) void drain();
  return { enfileirados, repetidos: leadIds.length - enfileirados, posicaoFinal };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms).unref?.());

async function sendOne(it: Item): Promise<void> {
  const c = await prisma.client.findUnique({
    where: { id: it.clientId },
    select: { id: true, organizationId: true, name: true, tradeName: true, leadNotifyEnabled: true, leadNotifyWhatsapp: true, leadNotifyEmail: true },
  });
  if (!c?.leadNotifyEnabled) return;
  const found = await prisma.adsLead.findUnique({ where: { clientId_id: { clientId: it.clientId, id: it.leadId } }, select: { ...LEAD_SELECT, ...ROUTE_SELECT } });
  if (!found) return;
  const { routingState, routingReleasedAt: _r, routingVersion, ...lead } = found;
  // FIX-lead-cliente: nem o reenvio manual avisa lead sem prova de dono (outro cliente, quarentena ou sem estado)
  if (!isReleased(routingState)) {
    logger.warn({ tipo: "lead_roteamento", origem: "aviso", leadgen_id: lead.id, cliente_job: lead.clientId, estado: routingState ?? null, acao: "reenvio_recusado" }, "Reenvio de aviso recusado: lead sem prova de dono");
    return;
  }
  const [form, cfg, qs, org] = await Promise.all([
    prisma.adsLeadForm.findUnique({ where: { clientId_id: { clientId: lead.clientId, id: lead.formId } }, select: { name: true } }),
    prisma.leadNotifyForm.findUnique({ where: { clientId_formId: { clientId: lead.clientId, formId: lead.formId } } }),
    formQuestionKeys(lead.clientId, lead.formId).catch(() => []),
    loadOrgChannels(c.organizationId),
  ]);
  const chip = leadNotifyOutboxEnabled() ? await resolveOutboxChip(c.organizationId, c.id) : null;
  // FIX-lead-cliente r4: ponto final do envio: a prova lida (OWNED, mesma versão) ainda vale
  if (!(await stillOwned(prisma, { clientId: lead.clientId, id: lead.id, routingVersion }))) {
    logger.warn({ tipo: "lead_roteamento", origem: "aviso", leadgen_id: lead.id, cliente_job: lead.clientId, acao: "reenvio_cancelado_prova_perdida" }, "Reenvio de aviso cancelado: prova do dono perdida antes do envio");
    return;
  }
  // O despachante automático não deve mandar de novo um lead que acabou de ser reenviado
  await prisma.adsLead.updateMany({ where: { clientId: lead.clientId, id: lead.id, notifiedAt: null }, data: { notifiedAt: new Date() } });
  let plan: { phones: string[]; text: string } | null = null;
  const r = await sendLeadNotification(
    c,
    { ...lead, formName: form?.name ?? null, formQuestions: qs },
    {
      channels: parseChannels(cfg?.channels), fields: parseFieldCfg(cfg?.fields), org,
      ...(chip ? { outbox: (phones: string[], text: string) => { plan = { phones, text }; } } : {}),
      // FIX-lead-cliente: cada canal confere de novo a prova lida
      authorize: () => stillOwned(prisma, { clientId: lead.clientId, id: lead.id, routingVersion }),
    }
  );
  const queued = plan as { phones: string[]; text: string } | null;
  if (chip && queued) {
    // Linha nova por reenvio; o e-mail já foi resolvido acima (notified_at gravado antes do envio)
    const mailOnly = notifyOutcome({ ...r, whatsapp: { sent: 0, failed: 0, skipped: null } }, MAX_ATTEMPTS);
    await queueLeadNotify({
      clientId: lead.clientId, leadId: lead.id, sourceId: leadSourceId(lead.id, resendTag()), instanceKey: chip,
      phones: queued.phones, text: queued.text, guard: {}, email: r.email, note: mailOnly.error, now: new Date(),
    });
    logger.info({ clientId: c.id, leadId: lead.id, status: "QUEUED", ...r }, "Aviso de lead reenviado pela fila do WhatsApp");
    return;
  }
  // Grava o resultado para a tela de Leads (sem nova tentativa automática: é uma ação manual)
  const o = notifyOutcome(r, MAX_ATTEMPTS);
  await prisma.adsLead.updateMany({
    where: { clientId: lead.clientId, id: lead.id },
    data: { notifyStatus: o.status, notifyError: o.error, notifyNextAt: null },
  });
  logger.info({ clientId: c.id, leadId: lead.id, status: o.status, ...r }, "Aviso de lead reenviado");
}

async function drain(): Promise<void> {
  if (running) return;
  running = true;
  try {
    while (queue.length) {
      // 10 s desde o fim do último envio, mesmo que ele tenha sido de um lote anterior
      const wait = lastEnd + RESEND_GAP_MS - Date.now();
      if (wait > 0) await sleep(wait);
      current = queue.shift()!;
      try {
        await sendOne(current);
      } catch (err) {
        logger.error({ clientId: current.clientId, leadId: current.leadId, err: (err as Error)?.message }, "Reenvio de aviso: falha");
      } finally {
        current = null;
        lastEnd = Date.now();
      }
    }
  } finally {
    running = false;
  }
}
