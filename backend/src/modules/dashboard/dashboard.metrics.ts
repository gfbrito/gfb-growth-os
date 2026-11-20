/**
 * Cálculos puros do dashboard do cliente: datas em BRT, ritmo e projeção linear.
 * Sem banco e sem relógio implícito: tudo recebe a data/hora como argumento (testável).
 */

/** Brasília não tem horário de verão desde 2019: offset fixo de UTC-3. */
const BRT_OFFSET_MS = 3 * 3_600_000;

export interface BrtDay {
  /** YYYY-MM-DD no fuso de Brasília. */
  date: string;
  /** YYYY-MM. */
  month: string;
  year: number;
  /** 1-12. */
  monthNumber: number;
  /** 1-31. */
  day: number;
}

export function brtDay(now: Date): BrtDay {
  const d = new Date(now.getTime() - BRT_OFFSET_MS);
  const year = d.getUTCFullYear();
  const monthNumber = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const mm = String(monthNumber).padStart(2, "0");
  return { date: `${year}-${mm}-${String(day).padStart(2, "0")}`, month: `${year}-${mm}`, year, monthNumber, day };
}

export function daysInMonth(year: number, monthNumber: number): number {
  return new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
}

/** Instante UTC (ISO) em que começa o dia `YYYY-MM-DD` em Brasília (00:00 BRT = 03:00Z). */
export function brtDayStartIso(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d) + BRT_OFFSET_MS).toISOString();
}

/** Intervalo [from, to) em ISO UTC do mês `YYYY-MM` em Brasília. */
export function brtMonthRangeIso(month: string): { from: string; to: string } {
  const [y, m] = month.split("-").map(Number);
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
  return { from: brtDayStartIso(`${month}-01`), to: brtDayStartIso(`${next}-01`) };
}

/** Intervalo [from, to) em ISO UTC do dia `YYYY-MM-DD` em Brasília. */
export function brtDayRangeIso(date: string): { from: string; to: string } {
  const from = brtDayStartIso(date);
  return { from, to: new Date(new Date(from).getTime() + 86_400_000).toISOString() };
}

/** Filtro Prisma [from, to) com Date para coluna timestamptz (Order.createdAt etc.), a partir de um intervalo ISO. */
export function dateRangeFilter(r: { from: string; to: string }): { gte: Date; lt: Date } {
  return { gte: new Date(r.from), lt: new Date(r.to) };
}

export type PaceStatus = "NO_GOAL" | "GOAL_REACHED" | "ON_TRACK" | "BEHIND";

export interface PaceInput {
  /** Faturamento confirmado do mês até agora (inclui hoje), em reais. */
  revenue: number;
  /** Meta do mês em reais; 0 ou negativo = sem meta definida. */
  goal: number;
  /** Dia do mês em Brasília (1-31). */
  dayOfMonth: number;
  /** Dias do mês corrente (28-31). */
  daysInMonth: number;
}

export interface PaceResult {
  dayOfMonth: number;
  daysInMonth: number;
  /** Dias que ainda restam depois de hoje. */
  remainingDays: number;
  /** null quando não há meta. */
  progressPct: number | null;
  remainingAmount: number | null;
  /** Média por dia decorrido (inclui hoje, que ainda está em andamento). */
  currentDailyPace: number;
  /** Quanto precisa entrar por dia nos dias restantes; 0 se a meta já foi batida; null sem meta ou sem dias restantes. */
  requiredDailyPace: number | null;
  /** Projeção linear: ritmo atual × dias do mês. */
  projectedClosing: number;
  /** projectedClosing - goal; null sem meta. */
  projectedDeltaGoal: number | null;
  /** Ritmo atual como % do ritmo que a meta pede (meta ÷ dias do mês); null sem meta. */
  pacePct: number | null;
  status: PaceStatus;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Ritmo e projeção linear simples: projeção = faturamento ÷ dias decorridos × dias do mês.
 * Sem multiplicador, sem banda de confiança. Valores em reais, arredondados a centavos.
 */
export function computePace(input: PaceInput): PaceResult {
  const dim = Math.max(1, Math.floor(input.daysInMonth));
  const day = Math.min(dim, Math.max(1, Math.floor(input.dayOfMonth)));
  const revenue = Number.isFinite(input.revenue) ? Math.max(0, input.revenue) : 0;
  const goal = Number.isFinite(input.goal) && input.goal > 0 ? input.goal : 0;
  const hasGoal = goal > 0;
  const remainingDays = dim - day;

  const currentDailyPace = revenue / day;
  const projectedClosing = currentDailyPace * dim;
  const reached = hasGoal && revenue >= goal;
  const remainingAmount = hasGoal ? Math.max(0, goal - revenue) : null;

  let requiredDailyPace: number | null = null;
  if (hasGoal) {
    if (reached) requiredDailyPace = 0;
    else if (remainingDays > 0) requiredDailyPace = (remainingAmount as number) / remainingDays;
  }

  let status: PaceStatus = "NO_GOAL";
  if (hasGoal) status = reached ? "GOAL_REACHED" : projectedClosing >= goal ? "ON_TRACK" : "BEHIND";

  return {
    dayOfMonth: day,
    daysInMonth: dim,
    remainingDays,
    progressPct: hasGoal ? round2((revenue / goal) * 100) : null,
    remainingAmount: remainingAmount === null ? null : round2(remainingAmount),
    currentDailyPace: round2(currentDailyPace),
    requiredDailyPace: requiredDailyPace === null ? null : round2(requiredDailyPace),
    projectedClosing: round2(projectedClosing),
    projectedDeltaGoal: hasGoal ? round2(projectedClosing - goal) : null,
    pacePct: hasGoal ? round2((currentDailyPace / (goal / dim)) * 100) : null,
    status,
  };
}

/** Saúde da conta: progresso da meta comparado com a fração do mês decorrida (e não um corte fixo de 50%). */
export function healthOf(pace: PaceResult): "HEALTHY" | "ATTENTION_NEEDED" | "NO_GOAL" {
  if (pace.status === "NO_GOAL") return "NO_GOAL";
  return pace.status === "GOAL_REACHED" || pace.status === "ON_TRACK" ? "HEALTHY" : "ATTENTION_NEEDED";
}

export const REPORT_MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export type ReportMonthResult =
  | { ok: true; month: string; isCurrent: boolean; dayOfMonth: number; daysInMonth: number }
  | { ok: false; error: string };

/**
 * Mês pedido em ?mes=AAAA-MM (relatório do mês). Vazio = mês atual (BRT). Mês futuro e formato inválido são recusados.
 * Mês passado conta como fechado: ritmo calculado sobre o mês inteiro.
 */
export function resolveReportMonth(mes: unknown, now: Date): ReportMonthResult {
  const b = brtDay(now);
  if (mes === undefined || mes === null || mes === "") {
    return { ok: true, month: b.month, isCurrent: true, dayOfMonth: b.day, daysInMonth: daysInMonth(b.year, b.monthNumber) };
  }
  if (typeof mes !== "string" || !REPORT_MONTH_RE.test(mes)) return { ok: false, error: "Mês inválido (use AAAA-MM)." };
  if (mes > b.month) return { ok: false, error: "Mês futuro: ainda não há dados." };
  const dim = daysInMonth(Number(mes.slice(0, 4)), Number(mes.slice(5)));
  if (mes === b.month) return { ok: true, month: mes, isCurrent: true, dayOfMonth: b.day, daysInMonth: dim };
  return { ok: true, month: mes, isCurrent: false, dayOfMonth: dim, daysInMonth: dim };
}
