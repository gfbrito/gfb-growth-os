/**
 * Parses a BRL amount typed by a person: "1.234,56", "1234,56", "1234.56", "R$ 1.234", "1.234".
 * Returns null for empty input, NaN for invalid input.
 */
export function parseMoneyBR(raw: string): number | null {
  let s = raw.replace(/\s| /g, '').replace(/^R\$/i, '');
  if (s === '') return null;
  if (!/^[\d.,]+$/.test(s)) return Number.NaN;
  if (s.includes(',')) {
    // pt-BR: dots are thousand separators, the (single) comma is the decimal separator.
    if ((s.match(/,/g) ?? []).length > 1) return Number.NaN;
    const [int, dec] = s.split(',');
    if (int.includes('.') && !/^\d{1,3}(\.\d{3})+$/.test(int)) return Number.NaN;
    s = `${int.replace(/\./g, '')}.${dec}`;
  } else if (/^\d{1,3}(\.\d{3})+$/.test(s)) {
    s = s.replace(/\./g, ''); // "1.234" → 1234
  } else if ((s.match(/\./g) ?? []).length > 1) {
    return Number.NaN;
  }
  if (s.endsWith('.')) s = s.slice(0, -1);
  const n = Number(s);
  if (!Number.isFinite(n)) return Number.NaN;
  return Math.round(n * 100) / 100;
}

const nf2 = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** 1234.5 → "1.234,50"; null → "" (for input values). */
export function moneyInputValue(n: number | null | undefined): string {
  return typeof n === 'number' && Number.isFinite(n) ? nf2.format(n) : '';
}

/** Integer >= 0; "1.200" accepted. null for empty, NaN for invalid. */
export function parseIntBR(raw: string): number | null {
  const s = raw.replace(/\s| /g, '').replace(/\./g, '');
  if (s === '') return null;
  if (!/^\d+$/.test(s)) return Number.NaN;
  return Number(s);
}

/** Today's date (YYYY-MM-DD) in America/Sao_Paulo. */
export function todayBRT(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
