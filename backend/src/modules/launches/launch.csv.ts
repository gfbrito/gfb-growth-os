/**
 * CSV de participantes do lançamento: mesmo formato e proteção do CSV de tráfego (traffic.csv.ts):
 * separador `;`, BOM, CRLF, aspas quando preciso e neutralização de fórmula (= + - @) em nomes vindos do WhatsApp.
 */
import { fmtDateTimeBRT, toCsv } from "../traffic/traffic.csv.js";

export interface ParticipantCsvRow {
  phone: string;
  name: string | null;
  status: string;
  classification: string;
  engagementScore: number;
  groupIds: string[];
  joinedAt: Date;
  leftAt: Date | null;
}

const STATUS_PT: Record<string, string> = { ACTIVE: "Ativo", LEFT: "Saiu", BLOCKED: "Bloqueado" };

export function participantsCsv(rows: ParticipantCsvRow[], groupNames: Map<string, string>): string {
  return toCsv(
    ["Telefone", "Nome", "Status", "Classificação", "Pontos", "Grupos", "Entrada (BRT)", "Saída (BRT)"],
    rows.map((p) => [
      p.phone,
      p.name ?? "",
      STATUS_PT[p.status] ?? p.status,
      p.classification,
      p.engagementScore,
      p.groupIds.map((g) => groupNames.get(g) ?? g).join(", "),
      fmtDateTimeBRT(p.joinedAt.toISOString()),
      p.leftAt ? fmtDateTimeBRT(p.leftAt.toISOString()) : "",
    ]),
  );
}
