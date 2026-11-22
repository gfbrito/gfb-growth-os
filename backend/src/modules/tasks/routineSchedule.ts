/**
 * Agenda das rotinas por serviço: vários dias da semana por modelo, ajuste de dias por
 * cliente e o plano de reconciliação das séries quando os dias mudam.
 *
 * Tudo aqui é puro (sem banco) para ser testável; routine.controller.ts lê as séries,
 * pede o plano e aplica.
 *
 * Modelo de séries: cada dia da semana escolhido vira uma série recorrente própria
 * ("3× por semana: seg, qua, sex" = 3 séries, cada uma com no máximo UMA ocorrência
 * aberta — a regra do índice tasks_one_open_per_series_uq continua valendo).
 */
import type { MockRoutineTemplate, RecurrenceFrequency } from "../../services/domainTypes.js";

/** Erro de validação: o handler global responde 400 com a mensagem. */
export class RoutineScheduleError extends Error {
  status = 400;
  code = "VALIDATION_ERROR";
}

function fail(message: string): never {
  throw new RoutineScheduleError(message);
}

export const WEEKDAY_SHORT = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];

/** Ajuste de agenda de um cliente para um modelo (ausente = padrão do modelo). */
export interface ScheduleOverride {
  weekdays?: number[];
  dayOfMonth?: number;
}
export type ScheduleOverrides = Record<string, ScheduleOverride>;

/** Ordena seg→dom (semana de trabalho), que é como a tela mostra. */
export function sortWeekdays(days: number[]): number[] {
  return [...days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
}

/** weekdays vindo do body: inteiros 0-6, sem repetição, 1 a 7 itens. */
export function parseWeekdays(value: unknown, field = "Dias da semana"): number[] {
  if (!Array.isArray(value)) fail(`${field}: envie uma lista de dias (0=Dom … 6=Sáb)`);
  if (value.length < 1 || value.length > 7) fail(`${field}: escolha de 1 a 7 dias`);
  const out: number[] = [];
  for (const v of value) {
    const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 6) fail(`${field}: dia inválido ${JSON.stringify(v)} (use 0 a 6)`);
    if (out.includes(n)) fail(`${field}: dia repetido (${WEEKDAY_SHORT[n]})`);
    out.push(n);
  }
  return sortWeekdays(out);
}

export function parseDayOfMonth(value: unknown, field = "Dia do mês"): number {
  const dm = value === undefined || value === null || value === "" ? 1 : Number(value);
  if (!(Number.isInteger(dm) && dm >= 1 && dm <= 31)) fail(`${field} inválido (1 a 31)`);
  return dm;
}

function safeWeekday(w: unknown): number | null {
  const n = Number(w);
  return w !== null && w !== undefined && w !== "" && Number.isInteger(n) && n >= 0 && n <= 6 ? n : null;
}

/** Dias da semana do modelo: `weekdays` novo, ou o `weekday` legado, ou segunda. */
export function templateWeekdays(tpl: Pick<MockRoutineTemplate, "weekdays" | "weekday">): number[] {
  if (Array.isArray(tpl.weekdays)) {
    const valid = [...new Set(tpl.weekdays.map(safeWeekday).filter((n): n is number => n !== null))];
    if (valid.length > 0) return sortWeekdays(valid);
  }
  return [safeWeekday(tpl.weekday) ?? 1];
}

function templateDayOfMonth(dm: unknown): number {
  const n = Number(dm);
  return Number.isInteger(n) && n >= 1 && n <= 31 ? n : 1;
}

/** Modelo lido do banco (pode ser legado, só com `weekday`) → sempre com `weekdays`. */
export function withWeekdays(tpl: MockRoutineTemplate): MockRoutineTemplate {
  if (tpl.frequency === "MONTHLY") return tpl;
  const weekdays = templateWeekdays(tpl);
  return { ...tpl, weekdays, weekday: weekdays[0] };
}

/** Agenda efetiva de um modelo para um cliente (ajuste do cliente tem precedência). */
export interface EffectiveSchedule {
  frequency: RecurrenceFrequency;
  weekdays?: number[];
  dayOfMonth?: number;
}

export function effectiveSchedule(tpl: MockRoutineTemplate, override?: ScheduleOverride | null): EffectiveSchedule {
  if (tpl.frequency === "MONTHLY") {
    const dm = override?.dayOfMonth !== undefined ? templateDayOfMonth(override.dayOfMonth) : templateDayOfMonth(tpl.dayOfMonth);
    return { frequency: "MONTHLY", dayOfMonth: dm };
  }
  const days = override?.weekdays && override.weekdays.length > 0 ? templateWeekdays({ weekdays: override.weekdays }) : templateWeekdays(tpl);
  return { frequency: tpl.frequency, weekdays: days };
}

function scheduleSignature(s: EffectiveSchedule | null): string {
  if (!s) return "";
  return s.frequency === "MONTHLY" ? `M:${s.dayOfMonth}` : `${s.frequency}:${[...(s.weekdays ?? [])].sort().join(",")}`;
}

/** Uma "vaga" da agenda: um dia da semana (semanal/quinzenal) ou o dia do mês. Vira uma série. */
export interface ScheduleSlot {
  templateId: string;
  frequency: RecurrenceFrequency;
  weekday?: number;
  dayOfMonth?: number;
  key: string;
}

export function slotKey(frequency: RecurrenceFrequency, value: number): string {
  return frequency === "MONTHLY" ? `MONTHLY:d${value}` : `${frequency}:w${value}`;
}

export function desiredSlots(tpl: MockRoutineTemplate, override?: ScheduleOverride | null): ScheduleSlot[] {
  const s = effectiveSchedule(tpl, override);
  if (s.frequency === "MONTHLY") {
    return [{ templateId: tpl.id, frequency: "MONTHLY", dayOfMonth: s.dayOfMonth, key: slotKey("MONTHLY", s.dayOfMonth!) }];
  }
  return s.weekdays!.map((w) => ({ templateId: tpl.id, frequency: s.frequency, weekday: w, key: slotKey(s.frequency, w) }));
}

/**
 * Valida o mapa de ajustes por cliente. Descarta modelos que não existem na rotina,
 * campos que não se aplicam à frequência e ajustes iguais ao padrão. Mapa vazio → null.
 */
export function normalizeOverrides(raw: unknown, templates: MockRoutineTemplate[]): ScheduleOverrides | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) fail("Ajuste de dias inválido: envie { [idDoModelo]: { weekdays | dayOfMonth } }");
  const out: ScheduleOverrides = {};
  for (const [templateId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (value === null || value === undefined) continue;
    if (typeof value !== "object" || Array.isArray(value)) fail("Ajuste de dias inválido para um modelo");
    const tpl = templates.find((t) => t.id === templateId);
    const v = value as Record<string, unknown>;
    // Valida mesmo os que serão descartados (erro de digitação não passa calado)
    const weekdays = v.weekdays !== undefined && v.weekdays !== null ? parseWeekdays(v.weekdays) : undefined;
    const dayOfMonth = v.dayOfMonth !== undefined && v.dayOfMonth !== null ? parseDayOfMonth(v.dayOfMonth) : undefined;
    if (!tpl) continue;
    const ov: ScheduleOverride = {};
    if (tpl.frequency === "MONTHLY" && dayOfMonth !== undefined) ov.dayOfMonth = dayOfMonth;
    if (tpl.frequency !== "MONTHLY" && weekdays !== undefined) ov.weekdays = weekdays;
    if (Object.keys(ov).length === 0) continue;
    if (scheduleSignature(effectiveSchedule(tpl, ov)) === scheduleSignature(effectiveSchedule(tpl))) continue;
    out[templateId] = ov;
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function readOverrides(value: unknown): ScheduleOverrides {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as ScheduleOverrides) : {};
}

// ---------------------------------------------------------------------------
// Datas
// ---------------------------------------------------------------------------

function parseDate(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}
function fmt(d: Date): string {
  return d.toISOString().slice(0, 10);
}
function addDays(s: string, n: number): string {
  const d = parseDate(s);
  d.setUTCDate(d.getUTCDate() + n);
  return fmt(d);
}
/** Segunda-feira da semana da data (semana seg→dom). */
function mondayOf(s: string): string {
  const d = parseDate(s);
  return addDays(s, -((d.getUTCDay() + 6) % 7));
}
function onOrAfterWeekday(today: string, weekday: number): string {
  const d = parseDate(today);
  return addDays(today, (weekday - d.getUTCDay() + 7) % 7);
}

/**
 * Primeiro prazo de uma vaga a partir de hoje (hoje conta se já for o dia).
 * - Semanal: a próxima data com aquele dia da semana.
 * - Quinzenal: todos os dias do modelo caem na MESMA semana do ciclo de 14 dias. Se já
 *   existe uma série do modelo (`refAnchor`), segue a semana dela; senão o ciclo começa
 *   na semana da primeira data possível entre os dias escolhidos.
 * - Mensal: o dia do mês (ou o último dia, se o mês for mais curto), hoje ou depois.
 */
export function firstDueDateForSlot(
  slot: Pick<ScheduleSlot, "frequency" | "weekday" | "dayOfMonth">,
  today: string,
  opts: { allWeekdays?: number[]; refAnchor?: string | null } = {}
): string {
  if (slot.frequency === "MONTHLY") {
    const target = templateDayOfMonth(slot.dayOfMonth);
    let [year, month] = today.split("-").map(Number);
    for (let guard = 0; guard < 24; guard++) {
      const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
      const cand = `${year}-${String(month).padStart(2, "0")}-${String(Math.min(target, lastDay)).padStart(2, "0")}`;
      if (cand >= today) return cand;
      month++;
      if (month > 12) {
        month = 1;
        year++;
      }
    }
    return today;
  }
  const w = safeWeekday(slot.weekday) ?? 1;
  if (slot.frequency === "WEEKLY") return onOrAfterWeekday(today, w);

  // BIWEEKLY
  let cycleMonday: string;
  if (opts.refAnchor && /^\d{4}-\d{2}-\d{2}$/.test(opts.refAnchor)) {
    cycleMonday = mondayOf(opts.refAnchor);
  } else {
    const days = opts.allWeekdays && opts.allWeekdays.length > 0 ? opts.allWeekdays : [w];
    const earliest = days.map((d) => onOrAfterWeekday(today, d)).sort()[0];
    cycleMonday = mondayOf(earliest);
  }
  let cand = addDays(cycleMonday, (w + 6) % 7);
  // Anda em passos de 14 dias (para frente ou para trás) até a primeira data >= hoje
  const diff = Math.floor((parseDate(today).getTime() - parseDate(cand).getTime()) / 86400000);
  if (diff > 0) cand = addDays(cand, Math.ceil(diff / 14) * 14);
  else if (diff <= -14) cand = addDays(cand, Math.ceil(diff / 14) * 14);
  return cand;
}

// ---------------------------------------------------------------------------
// Reconciliação
// ---------------------------------------------------------------------------

/** Resumo de uma série existente da inscrição (montado a partir das ocorrências). */
export interface ExistingSeries {
  seriesId: string;
  /** recurrence.templateId (séries criadas a partir desta versão); null em séries antigas */
  templateId: string | null;
  title: string;
  frequency: RecurrenceFrequency | null;
  weekday?: number | null;
  dayOfMonth?: number | null;
  anchorDate?: string | null;
  ended: boolean;
  /** ocorrências abertas ainda não iniciadas (A Fazer) — removidas ao encerrar */
  openTodo: number;
  /** ocorrências abertas já iniciadas — ficam, só sem gerar a próxima */
  openStarted: number;
  /** posição em subscription.seriesIds (as séries antigas foram criadas na ordem dos modelos) */
  position: number;
}

export function seriesSlotKey(s: ExistingSeries): string | null {
  if (!s.frequency) return null;
  if (s.frequency === "MONTHLY") return slotKey("MONTHLY", templateDayOfMonth(s.dayOfMonth));
  const w = safeWeekday(s.weekday) ?? (s.anchorDate ? parseDate(s.anchorDate).getUTCDay() : null);
  return w === null ? null : slotKey(s.frequency, w);
}

/**
 * A qual modelo a série pertence. Séries novas trazem templateId; nas antigas, pelo título
 * (único entre os modelos, antes ou depois da edição) ou pela posição em seriesIds.
 * null = não identificada → a reconciliação não mexe nela.
 */
export function resolveSeriesTemplate(
  s: ExistingSeries,
  templates: Array<Pick<MockRoutineTemplate, "id" | "title">>,
  previousTemplates: Array<Pick<MockRoutineTemplate, "id" | "title">> = []
): string | null {
  if (s.templateId) return s.templateId;
  const ids = new Set<string>();
  for (const t of [...previousTemplates, ...templates]) if (t.title === s.title) ids.add(t.id);
  if (ids.size === 1) return [...ids][0];
  if (ids.size > 1) {
    const byPos = previousTemplates[s.position] ?? templates[s.position];
    if (byPos && byPos.title === s.title) return byPos.id;
  }
  return null;
}

export interface PlannedCreate {
  template: MockRoutineTemplate;
  slot: ScheduleSlot;
  dueDate: string;
}

export interface ReconcilePlan {
  /** modelos cuja agenda mudou (só eles são reconciliados) */
  touchedTemplateIds: string[];
  create: PlannedCreate[];
  end: ExistingSeries[];
  /** séries de outros modelos (antigos) identificadas, para marcar o templateId */
  identified: Array<{ seriesId: string; templateId: string }>;
}

/**
 * Plano de reconciliação de UMA inscrição.
 * - `allTemplates`: reconcilia todos os modelos (ativação). Senão, só os modelos presentes
 *   antes e depois cuja agenda efetiva (modelo + ajuste do cliente) mudou — adicionar ou
 *   remover modelos de uma rotina continua sem efeito em inscrições existentes.
 * - Por modelo: dia que saiu → encerra a série; dia novo → cria série; dia mantido → nada.
 * - Série já encerrada (ex.: "Encerrar série" manual) ocupa a vaga: não é recriada.
 * - Duas séries ativas na mesma vaga: mantém uma e encerra a sobra.
 */
export function planSubscriptionReconcile(input: {
  previousTemplates: MockRoutineTemplate[];
  templates: MockRoutineTemplate[];
  previousOverrides?: ScheduleOverrides | null;
  overrides?: ScheduleOverrides | null;
  existing: ExistingSeries[];
  today: string;
  allTemplates?: boolean;
}): ReconcilePlan {
  const prevOv = input.previousOverrides ?? {};
  const nextOv = input.overrides ?? {};
  const touched: MockRoutineTemplate[] = [];
  for (const tpl of input.templates) {
    if (input.allTemplates) {
      touched.push(tpl);
      continue;
    }
    const before = input.previousTemplates.find((t) => t.id === tpl.id);
    if (!before) continue;
    if (scheduleSignature(effectiveSchedule(before, prevOv[tpl.id])) !== scheduleSignature(effectiveSchedule(tpl, nextOv[tpl.id]))) {
      touched.push(tpl);
    }
  }

  const byTemplate = new Map<string, ExistingSeries[]>();
  const identified: ReconcilePlan["identified"] = [];
  for (const s of input.existing) {
    const tid = resolveSeriesTemplate(s, input.templates, input.previousTemplates);
    if (!tid) continue;
    if (!s.templateId) identified.push({ seriesId: s.seriesId, templateId: tid });
    if (!byTemplate.has(tid)) byTemplate.set(tid, []);
    byTemplate.get(tid)!.push(s);
  }

  const create: PlannedCreate[] = [];
  const end: ExistingSeries[] = [];
  for (const tpl of touched) {
    const slots = desiredSlots(tpl, nextOv[tpl.id]);
    const series = [...(byTemplate.get(tpl.id) ?? [])].sort((a, b) => a.position - b.position);
    const wanted = new Set(slots.map((s) => s.key));
    const occupied = new Map<string, ExistingSeries>();
    // Ativas primeiro: numa vaga com ativa + encerrada, a ativa é a que fica
    for (const s of [...series].sort((a, b) => Number(a.ended) - Number(b.ended))) {
      const key = seriesSlotKey(s);
      if (key === null) continue; // dados estranhos: não mexe
      const tplKey = key.startsWith(`${tpl.frequency}:`);
      if (!tplKey || !wanted.has(key)) {
        if (!s.ended) end.push(s);
        continue;
      }
      if (occupied.has(key)) {
        if (!s.ended) end.push(s);
        continue;
      }
      occupied.set(key, s);
    }
    // Quinzenal: novas vagas seguem a semana do ciclo de uma série mantida do mesmo modelo
    const refAnchor =
      tpl.frequency === "BIWEEKLY"
        ? [...occupied.values()].find((s) => !s.ended && s.anchorDate)?.anchorDate ?? null
        : null;
    const allWeekdays = slots.map((s) => s.weekday!).filter((w) => w !== undefined);
    for (const slot of slots) {
      if (occupied.has(slot.key)) continue;
      create.push({ template: tpl, slot, dueDate: firstDueDateForSlot(slot, input.today, { allWeekdays, refAnchor }) });
    }
  }

  return { touchedTemplateIds: touched.map((t) => t.id), create, end, identified };
}

/** "3× por semana: seg, qua, sex" / "A cada 15 dias: ter" / "Mensal: dia 5". */
export function describeSchedule(s: EffectiveSchedule): string {
  if (s.frequency === "MONTHLY") return `Mensal: dia ${s.dayOfMonth}`;
  const days = (s.weekdays ?? []).map((d) => WEEKDAY_SHORT[d]).join(", ");
  if (s.frequency === "BIWEEKLY") return `A cada 15 dias: ${days}`;
  return s.weekdays && s.weekdays.length > 1 ? `${s.weekdays.length}× por semana: ${days}` : `Semanal: ${days}`;
}
