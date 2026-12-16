/**
 * Fila do WhatsApp para o motor de automações (4.4). Só grava a linha (source_type AUTOMATION,
 * source_id = stepKey); quem envia é o executor da fila, com o portão de sempre (opt-out, teto do
 * chip, horário 08h-21h, chaves). Ninguém envia direto daqui.
 * Ligada só com AUTOMATIONS_WHATSAPP_ENABLED=1 (o motor não roda conta do WhatsApp sem ela).
 */
import type { Prisma } from "@prisma/client";
import { genId, prisma } from "../../services/db.js";
import { reportStepOutcome } from "../automations/index.js";
import { outboxPriorityEnabled, priorityForSource } from "./outboxPriority.js";

export const SOURCE_AUTOMACAO = "AUTOMATION";

type Sql = Pick<Prisma.TransactionClient, "$queryRaw" | "$executeRaw">;

export interface LinhaAutomacao {
  clientId: string;
  organizationId: string;
  channelAccountId: string;
  channelContactId: string;
  sourceId: string;
  texto: string;
  agora: Date;
  expiresAt: Date;
}

/**
 * Grava a linha só se a conta é do WhatsApp, ativa, do cliente e da organização da execução, e o
 * contato é dessa conta e desse cliente. true = a linha existe (nova ou de antes, mesma chave).
 * A coluna priority só entra com WHATSAPP_OUTBOX_PRIORITY_ENABLED=1 (migração da V3.7).
 */
export async function enfileirarAutomacao(tx: Sql, l: LinhaAutomacao): Promise<boolean> {
  const id = genId("wao");
  const prioridade = outboxPriorityEnabled() ? priorityForSource(SOURCE_AUTOMACAO) : null;
  const inseridas = prioridade === null
    ? await tx.$executeRaw`
      INSERT INTO whatsapp_outbox (id, client_id, instance_key, source_type, source_id, recipient, recipient_kind,
        text, status, next_attempt_at, expires_at, created_at, channel_account_id)
      SELECT ${id}, ${l.clientId}, a.external_id, ${SOURCE_AUTOMACAO}, ${l.sourceId}, ct.external_id, 'CONTACT',
        ${l.texto}, 'PENDING', ${l.agora}, ${l.expiresAt}, ${l.agora}, a.id
      FROM channel_accounts a JOIN channel_contacts ct ON ct.channel_account_id = a.id
      WHERE a.id = ${l.channelAccountId} AND a.channel = 'whatsapp' AND a.status = 'active' AND a.scope <> 'MASTER'
        AND a.client_id = ${l.clientId} AND a.organization_id = ${l.organizationId}
        AND ct.id = ${l.channelContactId} AND ct.client_id = ${l.clientId}
      ON CONFLICT (source_type, source_id, recipient) DO NOTHING`
    : await tx.$executeRaw`
      INSERT INTO whatsapp_outbox (id, client_id, instance_key, source_type, source_id, recipient, recipient_kind,
        text, status, next_attempt_at, expires_at, created_at, channel_account_id, priority)
      SELECT ${id}, ${l.clientId}, a.external_id, ${SOURCE_AUTOMACAO}, ${l.sourceId}, ct.external_id, 'CONTACT',
        ${l.texto}, 'PENDING', ${l.agora}, ${l.expiresAt}, ${l.agora}, a.id, ${prioridade}::smallint
      FROM channel_accounts a JOIN channel_contacts ct ON ct.channel_account_id = a.id
      WHERE a.id = ${l.channelAccountId} AND a.channel = 'whatsapp' AND a.status = 'active' AND a.scope <> 'MASTER'
        AND a.client_id = ${l.clientId} AND a.organization_id = ${l.organizationId}
        AND ct.id = ${l.channelContactId} AND ct.client_id = ${l.clientId}
      ON CONFLICT (source_type, source_id, recipient) DO NOTHING`;
  if (inseridas > 0) return true;
  const [ja] = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM whatsapp_outbox WHERE source_type = ${SOURCE_AUTOMACAO} AND source_id = ${l.sourceId} AND client_id = ${l.clientId}`;
  return !!ja;
}

/** Pedaço do Prisma que a volta usa (o executor da fila passa o dele). */
export type DbVolta = Pick<typeof prisma, "$transaction">;

/**
 * Resultado final da linha de volta ao passo: SENT = feito; o resto = falhou, com o motivo da fila.
 * Só o passo do mesmo cliente da linha. Erro aqui não desfaz a linha: a varredura do motor
 * (reconciliarFilaWhatsApp) fecha depois.
 */
export async function reportarAutomacao(
  linha: { sourceId: string; clientId: string },
  status: string,
  motivo: string | null,
  agora: Date,
  db: DbVolta = prisma,
): Promise<boolean> {
  return db.$transaction((tx) => reportStepOutcome(tx, linha.sourceId, status === "SENT" ? "feito" : "falhou", agora, motivo ?? undefined, linha.clientId));
}
