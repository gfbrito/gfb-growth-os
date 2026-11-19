/**
 * Validação de entrada das tarefas e rotinas. Tudo que chega do body passa por aqui
 * antes de ir ao banco: enums fechados, datas YYYY-MM-DD reais e recorrência com
 * valores que não travam o cálculo da próxima ocorrência.
 */
import type {
  TaskStatus,
  TaskPriority,
  TaskKind,
  TaskArea,
  TaskVisibility,
  TaskRecurrence,
  RecurrenceFrequency,
  MockTaskChecklistItem,
  MockTaskAttachment,
} from "../../services/domainTypes.js";
import { prisma, genId } from "../../services/db.js";
import type { Db } from "./task.mapper.js";

export const TASK_STATUSES: readonly TaskStatus[] = ["TODO", "IN_PROGRESS", "WAITING", "AWAITING_APPROVAL", "DONE"];
export const TASK_PRIORITIES: readonly TaskPriority[] = ["URGENT", "HIGH", "NORMAL", "LOW"];
export const TASK_KINDS: readonly TaskKind[] = ["RECURRING", "PROJECT"];
export const TASK_AREAS: readonly TaskArea[] = ["META_ADS", "WHATSAPP", "AUTOMATION", "CREATIVE", "SITE_LP", "CRM", "OTHER"];
export const TASK_VISIBILITIES: readonly TaskVisibility[] = ["INTERNAL", "CLIENT"];
export const RECURRENCE_FREQUENCIES: readonly RecurrenceFrequency[] = ["WEEKLY", "BIWEEKLY", "MONTHLY"];

/** Erro de validação: o controller responde 400 com a mensagem. */
export class TaskValidationError extends Error {
  status = 400;
  code = "VALIDATION_ERROR";
}

function fail(message: string): never {
  throw new TaskValidationError(message);
}

export function parseEnum<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    fail(`Valor inválido para ${field}: ${JSON.stringify(value)}. Use: ${allowed.join(", ")}`);
  }
  return value as T;
}

/** Data YYYY-MM-DD que existe no calendário (rejeita 2026-02-30, 05/02/2026...). */
export function isValidDateOnly(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Prazo: data válida ou null/"" (sem prazo). */
export function parseDueDate(value: unknown): string | null {
  if (value === null || value === "") return null;
  if (!isValidDateOnly(value)) fail("Prazo inválido: use o formato AAAA-MM-DD");
  return value;
}

export function parseTitle(value: unknown): string {
  const t = typeof value === "string" ? value.trim() : "";
  if (!t || t.length > 140) fail("Título é obrigatório e deve ter até 140 caracteres");
  return t;
}

export function parseOptionalText(value: unknown, field: string, max = 20000): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") fail(`${field} deve ser texto`);
  if (value.length > max) fail(`${field} muito longo (máx. ${max} caracteres)`);
  return value;
}

/** Minutos: inteiro >= 0, ou null para limpar. */
export function parseMinutes(value: unknown, field: string): number | null {
  if (value === null || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 100000) fail(`${field} deve ser um número de minutos >= 0`);
  return Math.round(n);
}

export function parseChecklists(value: unknown): MockTaskChecklistItem[] {
  if (!Array.isArray(value)) fail("checklists deve ser uma lista");
  if (value.length > 200) fail("checklist com itens demais (máx. 200)");
  return value.map((c: any, idx: number) => {
    const title = typeof c?.title === "string" ? c.title.trim() : "";
    if (!title || title.length > 300) fail("Cada item do checklist precisa de um título (até 300 caracteres)");
    return {
      id: typeof c.id === "string" && c.id ? c.id : genId(`chk_${idx}`),
      title,
      done: Boolean(c.done),
      position: Number.isFinite(Number(c.position)) ? Number(c.position) : idx,
    };
  });
}

/** Anexos: só links http(s) — evita javascript:/data: e lixo no JSON. */
export function parseAttachments(value: unknown): MockTaskAttachment[] {
  if (!Array.isArray(value)) fail("attachments deve ser uma lista");
  if (value.length > 100) fail("anexos demais (máx. 100)");
  return value.map((a: any, idx: number) => {
    const url = typeof a?.url === "string" ? a.url.trim() : "";
    let ok = false;
    try {
      const u = new URL(url, "https://placeholder.local");
      ok = (u.protocol === "https:" || u.protocol === "http:") && (/^https?:\/\//i.test(url) || (url.startsWith("/") && !url.startsWith("//")));
    } catch {
      ok = false;
    }
    if (!ok) fail("Anexo inválido: use um link http(s)");
    return {
      id: typeof a.id === "string" && a.id ? a.id : genId(`att_${idx}`),
      title: typeof a.title === "string" && a.title.trim() ? a.title.trim().slice(0, 300) : url.slice(0, 300),
      url,
    };
  });
}

/** Dia da semana da data YYYY-MM-DD (0 = domingo). */
function weekdayOf(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** Primeira data >= `date` que cai em `weekday`. */
export function alignToWeekday(date: string, weekday: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  for (let i = 0; i < 7 && dt.getUTCDay() !== weekday; i++) dt.setUTCDate(dt.getUTCDate() + 1);
  return dt.toISOString().slice(0, 10);
}

/**
 * Recorrência validada. weekday 0-6, dayOfMonth 1-31, anchorDate real.
 * Quinzenal: o anchorDate é alinhado ao dia da semana escolhido, para as ocorrências
 * caírem sempre nesse dia.
 */
export function parseRecurrence(value: unknown, fallbackAnchor: string): TaskRecurrence {
  if (!value || typeof value !== "object") fail("Recorrência é obrigatória para tarefa recorrente");
  const r = value as any;
  const frequency = parseEnum(r.frequency ?? "WEEKLY", RECURRENCE_FREQUENCIES, "frequência");
  const out: TaskRecurrence = { frequency, anchorDate: fallbackAnchor };

  if (frequency === "WEEKLY" || frequency === "BIWEEKLY") {
    const w = r.weekday === undefined || r.weekday === null || r.weekday === "" ? undefined : Number(r.weekday);
    if (w !== undefined && !(Number.isInteger(w) && w >= 0 && w <= 6)) fail("Dia da semana inválido (0 a 6)");
    out.weekday = w ?? (frequency === "WEEKLY" ? 1 : undefined);
  }
  if (frequency === "MONTHLY") {
    const dm = r.dayOfMonth === undefined || r.dayOfMonth === null || r.dayOfMonth === "" ? 1 : Number(r.dayOfMonth);
    if (!(Number.isInteger(dm) && dm >= 1 && dm <= 31)) fail("Dia do mês inválido (1 a 31)");
    out.dayOfMonth = dm;
  }

  let anchor = r.anchorDate ?? fallbackAnchor;
  if (!isValidDateOnly(anchor)) fail("Data-base da recorrência inválida (AAAA-MM-DD)");
  if (frequency === "BIWEEKLY") {
    if (out.weekday === undefined) out.weekday = weekdayOf(anchor);
    anchor = alignToWeekday(anchor, out.weekday);
  }
  out.anchorDate = anchor;
  return out;
}

/** Responsável precisa ser membro ativo da equipe (não cliente/colaborador) da organização. */
export async function assertAssignableUser(
  userId: string,
  organizationId: string | null | undefined,
  db: Db = prisma
): Promise<void> {
  const member = await db.organizationMember.findFirst({
    where: {
      userId,
      ...(organizationId ? { organizationId } : {}),
      role: { notIn: ["CLIENT", "COLLABORATOR"] },
      user: { isActive: true },
    },
    select: { userId: true },
  });
  if (!member) fail("Responsável inválido: escolha alguém da equipe da agência");
}

/** Cliente precisa existir (e ser da organização, quando ela é conhecida). */
export async function assertClientExists(
  clientId: string,
  organizationId: string | null | undefined,
  db: Db = prisma
): Promise<void> {
  const client = await db.client.findFirst({
    where: { id: clientId, ...(organizationId ? { organizationId } : {}) },
    select: { id: true },
  });
  if (!client) fail("Cliente não encontrado");
}

/** A tarefa mudou entre a leitura e a gravação (outra pessoa/aba salvou antes): 409. */
export class TaskConflictError extends Error {
  status = 409;
  code = "TASK_CONFLICT";
  constructor(message = "A tarefa foi alterada por outra pessoa. Recarregue e tente de novo.") {
    super(message);
  }
}

/**
 * Converte violação dos índices únicos parciais (uma ocorrência aberta por série,
 * uma tarefa de sistema aberta por sourceRef) em 409, em vez de 500.
 */
export function mapUniqueViolation(err: unknown): never {
  if ((err as any)?.code === "P2002") {
    throw new TaskConflictError("Já existe uma ocorrência aberta desta tarefa. Recarregue a lista.");
  }
  throw err;
}
