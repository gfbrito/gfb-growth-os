/**
 * Mensagens em massa do CRM: funções puras (broadcast.test.ts).
 *
 * - parseAudienceFilters: filtros da tela (temperaturas, estágios, origem, tags) validados contra listas fechadas;
 * - buildAudience: dos contatos que casaram com os filtros, tira opt-out (do próprio contato ou de outro contato
 *   com o mesmo telefone), telefone inválido (utils/phone.ts) e telefone repetido;
 * - broadcastStatus: estado da campanha a partir das contagens reais do whatsapp_outbox;
 * - planBroadcast: bloqueios, motivo de "não enviado" e avisos antes de criar;
 * - normalizeTemplate / estimateMinutes.
 */
import { normalizePhoneDigits } from "../../utils/phone.js";
import { NOT_CONFIGURED } from "../whatsapp/sendGate.js";

export const TEMPERATURES = ["HOT", "WARM", "COLD", "INACTIVE"] as const;
export const STAGES = ["LEAD", "BUYER", "RECURRING", "VIP"] as const;
export const ORIGINS = ["ORGANIC", "ADS", "INDICATION", "IMPORT", "MANUAL"] as const;
export const MAX_TAGS = 20;
export const MAX_MESSAGE_LENGTH = 1000;

export interface AudienceFilters {
  temperatures: string[];
  stages: string[];
  origin: string | null;
  /** Contato com pelo menos uma destas tags (vazio = sem filtro de tag) */
  tags: string[];
}

const pickList = (v: unknown, allowed: readonly string[]): string[] => {
  const arr = Array.isArray(v) ? v : typeof v === "string" && v ? v.split(",") : [];
  const out = new Set<string>();
  for (const x of arr) {
    const s = String(x).trim().toUpperCase();
    if (s && s !== "ALL" && allowed.includes(s)) out.add(s);
  }
  return [...out];
};

/** Filtros vindos do corpo da requisição. Valor fora da lista é ignorado (nunca vira "todos" por engano). */
export function parseAudienceFilters(raw: unknown): { ok: true; filters: AudienceFilters } | { ok: false; error: string } {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const temperatures = pickList(r.temperatures ?? r.temperature, TEMPERATURES);
  const stages = pickList(r.stages ?? r.stage, STAGES);
  const originRaw = typeof r.origin === "string" ? r.origin.trim().toUpperCase() : "";
  if (originRaw && originRaw !== "ALL" && !(ORIGINS as readonly string[]).includes(originRaw)) {
    return { ok: false, error: "Origem inválida" };
  }
  const tagsIn = Array.isArray(r.tags) ? r.tags : typeof r.tags === "string" ? r.tags.split(",") : [];
  const tags = [...new Set(tagsIn.map((t) => String(t).trim()).filter((t) => t && t.length <= 60))];
  if (tags.length > MAX_TAGS) return { ok: false, error: `Use no máximo ${MAX_TAGS} tags` };
  return { ok: true, filters: { temperatures, stages, origin: originRaw && originRaw !== "ALL" ? originRaw : null, tags } };
}

export interface AudienceContact {
  id: string;
  name: string | null;
  phone: string | null;
  whatsappOptOut: boolean | null;
}

export interface AudienceRecipient {
  leadId: string;
  /** Só dígitos, com DDI (formato do whatsapp_outbox.recipient) */
  phone: string;
  name: string | null;
}

export interface Audience {
  matched: number;
  recipients: AudienceRecipient[];
  excludedOptOut: number;
  excludedInvalid: number;
  excludedDuplicate: number;
}

/** Telefone para WhatsApp: normalizado (utils/phone.ts) e com pelo menos DDD + número (10 dígitos). */
export function whatsappDigits(raw: string | null | undefined): string | null {
  const d = normalizePhoneDigits(raw);
  return d && d.length >= 10 ? d : null;
}

/**
 * Monta a audiência. `optedOutPhones`: telefones (qualquer formato) de contatos do cliente com opt-out;
 * quem tem o mesmo número fica fora mesmo que o próprio contato não tenha marcado (contato duplicado).
 * Ordem de exclusão: opt-out → telefone inválido → repetido (o primeiro contato com o número fica).
 */
export function buildAudience(contacts: AudienceContact[], optedOutPhones: Iterable<string> = []): Audience {
  const blocked = new Set<string>();
  for (const p of optedOutPhones) {
    const d = whatsappDigits(p);
    if (d) blocked.add(d);
  }
  const seen = new Set<string>();
  const recipients: AudienceRecipient[] = [];
  let excludedOptOut = 0;
  let excludedInvalid = 0;
  let excludedDuplicate = 0;
  for (const c of contacts) {
    const d = whatsappDigits(c.phone);
    if (c.whatsappOptOut === true || (d && blocked.has(d))) { excludedOptOut++; continue; }
    if (!d) { excludedInvalid++; continue; }
    if (seen.has(d)) { excludedDuplicate++; continue; }
    seen.add(d);
    recipients.push({ leadId: c.id, phone: d, name: c.name?.trim() || null });
  }
  return { matched: contacts.length, recipients, excludedOptOut, excludedInvalid, excludedDuplicate };
}

/** A tela antiga sugeria {primeiro_nome}; o executor entende {nome} (primeiro nome). */
export function normalizeTemplate(text: string): string {
  return String(text ?? "").replace(/\{primeiro_nome\}/gi, "{nome}").trim();
}

/** Minutos estimados para a fila sair num chip, com o intervalo médio entre envios. */
export function estimateMinutes(recipients: number, minIntervalS: number, maxIntervalS: number): number {
  if (recipients <= 0) return 0;
  return Math.ceil((recipients * ((minIntervalS + maxIntervalS) / 2)) / 60);
}

// ---------------------------------------------------------------------------
// Estado da campanha (a partir do whatsapp_outbox)
// ---------------------------------------------------------------------------

export type BroadcastState = "QUEUED" | "SENDING" | "SENT" | "PARTIAL" | "FAILED" | "NOT_SENT";

export interface BroadcastCounts {
  /** Na fila: PENDING, SENDING ou RETRY */
  queued: number;
  sent: number;
  failed: number;
  /** NOT_SENT, SKIPPED (opt-out na hora do envio) e CANCELED */
  notSent: number;
  total: number;
}

export const BROADCAST_STATE_LABELS: Record<BroadcastState, string> = {
  QUEUED: "Na fila",
  SENDING: "Enviando",
  SENT: "Enviada",
  PARTIAL: "Parcial",
  FAILED: "Falhou",
  NOT_SENT: "Não enviada",
};

/** Soma as linhas do outbox por status nas quatro colunas do histórico. Status desconhecido conta como não enviado. */
export function countOutbox(rows: Array<{ status: string; count: number }>): BroadcastCounts {
  const c: BroadcastCounts = { queued: 0, sent: 0, failed: 0, notSent: 0, total: 0 };
  for (const r of rows) {
    const n = Math.max(0, Number(r.count) || 0);
    c.total += n;
    if (r.status === "PENDING" || r.status === "SENDING" || r.status === "RETRY") c.queued += n;
    else if (r.status === "SENT") c.sent += n;
    else if (r.status === "FAILED") c.failed += n;
    else c.notSent += n;
  }
  return c;
}

/** Estado da campanha. Nada vira "Enviada" sem todas as linhas SENT no outbox. */
export function broadcastStatus(c: BroadcastCounts): BroadcastState {
  if (c.total <= 0) return "NOT_SENT";
  if (c.queued > 0) return c.sent + c.failed + c.notSent > 0 ? "SENDING" : "QUEUED";
  if (c.sent === c.total) return "SENT";
  if (c.sent > 0) return "PARTIAL";
  return c.failed > 0 ? "FAILED" : "NOT_SENT";
}

// ---------------------------------------------------------------------------
// Plano: o que impede a campanha (bloqueios), o que a deixa registrada sem envio (notSentReason) e avisos
// ---------------------------------------------------------------------------

export interface PlanInput {
  recipients: number;
  maxRecipients: number;
  gatewayReady: boolean;
  /** Chip escolhido (ou o primeiro conectado); null = nenhum */
  chip: { name: string; status: string } | null;
  /** Pediram um chip que não existe ou não é deste cliente */
  requestedChipMissing: boolean;
  globalDisabled: boolean;
  clientPaused: boolean;
  withinWindow: boolean;
  /** Envios que o cliente ainda pode fazer hoje (teto diário menos enviados e já na fila) */
  clientRemaining: number;
  /** Envios que o chip ainda pode fazer hoje; null = sem chip */
  chipRemaining: number | null;
  holdHours: number;
}

export interface BroadcastPlan {
  /** Impedem a criação (nada é gravado) */
  blockers: string[];
  /** A campanha é gravada com todos os itens "não enviado" por este motivo */
  notSentReason: string | null;
  warnings: string[];
}

export function planBroadcast(p: PlanInput): BroadcastPlan {
  const blockers: string[] = [];
  const warnings: string[] = [];
  if (p.recipients <= 0) blockers.push("Nenhum contato elegível com esses filtros.");
  if (p.recipients > p.maxRecipients) {
    blockers.push(`${p.recipients} destinatários passam do teto de ${p.maxRecipients} por envio. Refine os filtros.`);
  }
  if (p.requestedChipMissing) blockers.push("O chip escolhido não existe ou não é deste cliente.");

  let notSentReason: string | null = null;
  if (!p.gatewayReady) notSentReason = NOT_CONFIGURED;
  else if (!p.chip) notSentReason = "não enviado — nenhum chip de WhatsApp conectado para este cliente";

  if (notSentReason) {
    if (!blockers.length) warnings.push(`Nada será enviado (${notSentReason}). A campanha fica registrada com os itens como não enviados.`);
    return { blockers, notSentReason, warnings };
  }

  if (p.chip && p.chip.status !== "CONNECTED") blockers.push(`O chip ${p.chip.name} não está conectado.`);
  if (!p.withinWindow) blockers.push("Fora da janela de envio (08h às 21h, horário de Brasília). Tente de novo dentro da janela.");
  if (p.recipients > 0 && p.recipients > p.clientRemaining) {
    blockers.push(`O cliente só pode enviar mais ${p.clientRemaining} mensagem(ns) hoje (teto diário, contando o que já está na fila).`);
  }
  if (p.recipients > 0 && p.chipRemaining !== null && p.recipients > p.chipRemaining) {
    blockers.push(`O chip só pode enviar mais ${p.chipRemaining} mensagem(ns) hoje (teto diário do chip).`);
  }
  if (p.globalDisabled) {
    warnings.push(`Envios de WhatsApp desligados no servidor: a fila fica segurada e o que não sair em ${p.holdHours} h vira "não enviado".`);
  }
  if (p.clientPaused) {
    warnings.push(`Envios deste cliente estão pausados (freio): a fila fica segurada e o que não sair em ${p.holdHours} h vira "não enviado".`);
  }
  return { blockers, notSentReason: null, warnings };
}
