/**
 * Períodos do CRM no fuso de negócio (America/Sao_Paulo, UTC-3 fixo desde 2019), em dias de calendário
 * (DB-1, KPI-8). Devolve o início do período em ISO UTC, comparável com Order.createdAt (ISO UTC).
 */
import { todayDate } from "../../services/db.js";

export type SalesPeriod = "TODAY" | "7D" | "30D" | "THIS_MONTH" | "ALL";

/** Meia-noite de Brasília do dia "YYYY-MM-DD", em ISO UTC. */
export function brtMidnightIso(day: string): string {
  return `${day}T03:00:00.000Z`;
}

function shiftDay(day: string, deltaDays: number): string {
  const d = new Date(`${day}T12:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

/** Início do período (inclusive). ALL/desconhecido → null (sem filtro). */
export function salesPeriodStart(period: unknown, now: Date = new Date()): string | null {
  const today = todayDate(now);
  switch (period) {
    case "TODAY":
      return brtMidnightIso(today);
    case "7D":
      return brtMidnightIso(shiftDay(today, -6));
    case "30D":
      return brtMidnightIso(shiftDay(today, -29));
    case "THIS_MONTH":
      return brtMidnightIso(`${today.slice(0, 7)}-01`);
    default:
      return null;
  }
}

/** Mês e dia de hoje em Brasília ("MM", "DD") para o aniversário. */
export function brtMonthDay(now: Date = new Date()): { year: number; month: string; day: string } {
  const t = todayDate(now);
  return { year: Number(t.slice(0, 4)), month: t.slice(5, 7), day: t.slice(8, 10) };
}
