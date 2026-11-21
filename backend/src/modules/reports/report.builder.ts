// STUB do contrato — o agente "report-data" substitui pela implementação real.
import type { ReportData } from "./report.types.js";

/** Monta todos os dados do relatório de um cliente num mês (AAAA-MM). Sem notas/config (ver report.service). */
export async function buildReportData(clientId: string, mes: string): Promise<ReportData> {
  throw new Error(`buildReportData ainda não implementado (${clientId} ${mes})`);
}
