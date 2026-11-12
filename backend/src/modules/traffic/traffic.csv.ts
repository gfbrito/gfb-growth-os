/**
 * CSV de leads: separador `;`, BOM UTF-8, CRLF, aspas quando preciso e
 * neutralização de injeção de fórmula (prefixo ' quando a célula começa com = + - @ tab CR).
 */

export const CSV_BOM = "﻿";
const FORMULA_START = /^[=+\-@\t\r]/;
/** Telefones (+55 11 9…, (11) 9…-…) não são fórmula: ficam sem o apóstrofo. */
const PHONE_LIKE = /^\+?\d[\d\s().-]*$/;

export function csvCell(v: unknown): string {
  if (v == null) return "";
  let s = typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : JSON.stringify(v);
  if (FORMULA_START.test(s) && !PHONE_LIKE.test(s)) s = `'${s}`;
  if (/[";\r\n]/.test(s) || s !== s.trim()) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function csvLine(cells: unknown[]): string {
  return cells.map(csvCell).join(";");
}

export function toCsv(header: string[], rows: unknown[][]): string {
  return CSV_BOM + [csvLine(header), ...rows.map(csvLine)].join("\r\n") + "\r\n";
}

/** Data/hora BRT legível "dd/mm/aaaa hh:mm". */
export function fmtDateTimeBRT(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const d = new Date(t - 3 * 3600_000).toISOString();
  return `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)} ${d.slice(11, 16)}`;
}
