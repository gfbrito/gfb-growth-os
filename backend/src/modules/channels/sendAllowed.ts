/**
 * Interruptor sem deploy: chaves por recurso em app_settings da organização SYSTEM_ORG.
 * Valor de cada chave: { desligado, motivo, por, em }. Só `desligado === true` segura.
 *
 * sendAllowed é o ponto único que o envio consulta. Lê sempre do banco (sem cache) e nunca pela
 * organização do cliente: uma chave gravada na organização do cliente não vale.
 * WHATSAPP_SENDS_DISABLED continua no sendGate, somado a estas chaves.
 * Até existir governance_events, quem liga ou desliga fica numa linha de log GOV.
 */
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { SYSTEM_ORG } from "../push/push.vapid.js";
import { isSuppressed, type SuppressionQuery } from "./suppressions.js";

export const SWITCH_KEYS = [
  "sends.all",
  "instagram.send",
  "instagram.ingest",
  "automations.run",
  "master.send",
  "ai.run",
  "inbound.record",
] as const;
export type SwitchKey = (typeof SWITCH_KEYS)[number];
export type SwitchValue = { desligado: boolean; motivo: string; por: string; em: string };

export type SendChannel = "whatsapp" | "instagram" | "master";
export type SendVerdict = { ok: true } | { ok: false; motivo: "SENDS_ALL" | "CANAL" | "CLIENTE_PAUSADO" | "CONTA_PAUSADA" };

/** Chave própria de cada canal; whatsapp só obedece sends.all e a pausa. */
const CHANNEL_KEY: Record<SendChannel, SwitchKey | null> = {
  whatsapp: null,
  instagram: "instagram.send",
  master: "master.send",
};

type Fn = (args: any) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export interface SwitchDb {
  appSetting: { findMany: Fn; upsert: Fn };
  client: { findUnique: Fn };
}

/** "1" liga a consulta às chaves no envio (outbox e lançamentos). */
export function sendSwitchesEnabled(): boolean {
  return process.env.SEND_SWITCHES_ENABLED === "1";
}

const isOff = (v: unknown) => !!v && typeof v === "object" && (v as { desligado?: unknown }).desligado === true;

/** Pausa da IA, sempre lida em SYSTEM_ORG e sem cache, inclusive entre tentativas. */
export async function aiRunAllowed(db: Pick<SwitchDb, "appSetting"> = prisma): Promise<boolean> {
  const rows: Array<{ key: string; value: unknown }> = await db.appSetting.findMany({
    where: { organizationId: SYSTEM_ORG, key: { in: ["ai.run"] } },
    select: { key: true, value: true },
  });
  return !rows.some((r) => r.key === "ai.run" && isOff(r.value));
}

/** channelAccountId (pausa da conta) é aceito e ainda ignorado: não há coluna para ela. */
export async function sendAllowed(
  a: { channel: SendChannel; clientId: string | null; channelAccountId?: string | null },
  db: SwitchDb = prisma,
): Promise<SendVerdict> {
  const channelKey = CHANNEL_KEY[a.channel];
  const keys: SwitchKey[] = channelKey ? ["sends.all", channelKey] : ["sends.all"];
  const rows: Array<{ key: string; value: unknown }> = await db.appSetting.findMany({
    where: { organizationId: SYSTEM_ORG, key: { in: keys } },
    select: { key: true, value: true },
  });
  const off = (k: SwitchKey) => rows.some((r) => r.key === k && isOff(r.value));
  if (off("sends.all")) return { ok: false, motivo: "SENDS_ALL" };
  if (channelKey && off(channelKey)) return { ok: false, motivo: "CANAL" };

  const client = a.clientId ? await db.client.findUnique({ where: { id: a.clientId }, select: { whatsappSendsPausedAt: true } }) : null;
  if (client?.whatsappSendsPausedAt) return { ok: false, motivo: "CLIENTE_PAUSADO" };
  return { ok: true };
}

/**
 * Chave do motor (L580): só linha com `desligado === false` libera. Ausente, torta ou
 * `desligado: true` = bloqueado (o contrário de sendAllowed, que trata ausente como liberado).
 */
export async function automationsRunOn(db: Pick<SwitchDb, "appSetting"> = prisma): Promise<boolean> {
  const rows: Array<{ key: string; value: unknown }> = await db.appSetting.findMany({
    where: { organizationId: SYSTEM_ORG, key: { in: ["automations.run"] } },
    select: { key: true, value: true },
  });
  const v = rows.find((r) => r.key === "automations.run")?.value;
  return !!v && typeof v === "object" && !Array.isArray(v) && (v as { desligado?: unknown }).desligado === false;
}

/**
 * AUTOMATIONS_ACCOUNTS (IG.poll): lista de permissão por conta, ids de channel_account separados por vírgula.
 * Preenchida, o motor, a consulta de comentários, o processador de entrada do Instagram e a fila de envio do
 * Instagram só agem nas contas listadas; as outras ficam como se automations.run estivesse desligada. A lista não
 * liga nada: as contas listadas continuam obedecendo automations.run e as outras chaves. null = sem lista (vazia,
 * ausente ou só vírgulas): comportamento de sempre. Lida na hora (sem cache).
 */
export function contasAutomacao(): string[] | null {
  const ids = (process.env.AUTOMATIONS_ACCOUNTS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return ids.length > 0 ? [...new Set(ids)].sort() : null;
}

/**
 * Descadastro do contato para o freio por passo do motor (L384 (b)): o motor só importa
 * sendAllowed de channels/. Sem APP_ENCRYPTION_KEY lança (falha fechada).
 */
export function contatoDescadastrado(db: Parameters<typeof isSuppressed>[0], q: SuppressionQuery): Promise<boolean> {
  return isSuppressed(db, q);
}

/** Motivo solto de quem segura por causa de sendAllowed (o executor põe o prefixo). */
export function switchHoldText(motivo: Exclude<SendVerdict, { ok: true }>["motivo"]): string {
  switch (motivo) {
    case "SENDS_ALL": return "envios desligados pela chave geral";
    case "CANAL": return "envios do canal desligados pela chave";
    case "CLIENTE_PAUSADO": return "envios do cliente pausados (freio de emergência)";
    case "CONTA_PAUSADA": return "envios da conta pausados";
  }
}

type GovLine = { gov: "switch"; chave: SwitchKey; desligado: boolean; por: string; motivo: string; em: string };
const govLog = (line: GovLine) => logger.info(line, `GOV ${line.chave} ${line.desligado ? "desligada" : "ligada"}`);

/** Liga ou desliga uma chave. Sem rota ainda: usado pelo runbook. */
export async function setSwitch(
  chave: SwitchKey,
  desligado: boolean,
  who: { userId: string; motivo: string },
  db: SwitchDb = prisma,
  log: (line: GovLine) => void = govLog,
  now = new Date(),
): Promise<void> {
  if (!(SWITCH_KEYS as readonly string[]).includes(chave)) throw new Error(`chave fora da lista: ${chave}`);
  const motivo = String(who.motivo ?? "").trim();
  if (!motivo) throw new Error("motivo obrigatório");
  const em = now.toISOString();
  const value: SwitchValue = { desligado, motivo, por: who.userId, em };
  await db.appSetting.upsert({
    where: { organizationId_key: { organizationId: SYSTEM_ORG, key: chave } },
    create: { organizationId: SYSTEM_ORG, key: chave, value, updatedBy: who.userId },
    update: { value, updatedBy: who.userId },
  });
  log({ gov: "switch", chave, desligado, por: who.userId, motivo, em });
}
