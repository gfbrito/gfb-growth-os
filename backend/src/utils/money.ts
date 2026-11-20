/**
 * Dinheiro: parser único de valores em reais (BRL) e conversão para centavos (BigInt).
 * Nunca inventa valor: entrada ausente ou inválida devolve null e quem chama decide (400/422).
 * Usado pelos webhooks de venda, pela importação CSV e pela extração de valor das mensagens
 * do WhatsApp (BUG-5, PAY-4, DRIFT-1, TEST-5, BUG-11).
 */

/** Teto de sanidade: R$ 100 milhões em uma venda é erro de dado. */
export const MAX_AMOUNT_CENTS = 10_000_000_000n;

/**
 * Texto em reais → número. Regras:
 * - "R$", espaços e NBSP são ignorados; sinal negativo é recusado.
 * - Ponto seguido de exatamente 3 dígitos (e repetível) é separador de milhar: "1.500" = 1500, "1.234.567,89".
 * - Vírgula ou ponto seguido de 1 ou 2 dígitos no fim é decimal: "150,5", "150.00", "1.500,00", "1,500.00".
 * - Ambíguo/sem dígitos → null.
 */
export function parseBRL(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) && raw >= 0 ? raw : null;
  if (typeof raw !== "string") return null;
  let s = raw.replace(/R\$/gi, "").replace(/[\s ]/g, "");
  if (!s || s.startsWith("-")) return null;
  if (!/^[\d.,]+$/.test(s)) return null;
  const dec = s.match(/[.,](\d{1,2})$/);
  let intPart = s;
  let fracPart = "";
  if (dec) {
    intPart = s.slice(0, s.length - dec[0].length);
    fracPart = dec[1];
  }
  // A parte inteira só pode ter separadores de milhar: grupos de 3 dígitos.
  if (/[.,]/.test(intPart)) {
    if (!/^\d{1,3}([.,]\d{3})+$/.test(intPart)) return null;
    intPart = intPart.replace(/[.,]/g, "");
  }
  if (!/^\d+$/.test(intPart)) return null;
  const n = Number(`${intPart}.${fracPart || "0"}`);
  return Number.isFinite(n) ? n : null;
}

/** Reais (número ou texto BRL) → centavos. null se ausente, inválido, negativo ou acima do teto. */
export function reaisToCents(raw: unknown): bigint | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const n = parseBRL(raw);
  if (n === null) return null;
  const cents = BigInt(Math.round(n * 100));
  return cents > MAX_AMOUNT_CENTS ? null : cents;
}

/** Valor já em centavos (inteiro, número ou texto de dígitos) → BigInt. Decimal/negativo/inválido → null. */
export function centsToBigInt(raw: unknown): bigint | null {
  if (raw === undefined || raw === null || raw === "") return null;
  let n: number;
  if (typeof raw === "number") n = raw;
  else if (typeof raw === "string" && /^\d{1,13}$/.test(raw.trim())) n = Number(raw.trim());
  else return null;
  if (!Number.isSafeInteger(n) || n < 0) return null;
  const cents = BigInt(n);
  return cents > MAX_AMOUNT_CENTS ? null : cents;
}

/** Código de moeda ISO 4217 (3 letras) ou "BRL". */
export function normalizeCurrency(raw: unknown): string {
  return typeof raw === "string" && /^[A-Za-z]{3}$/.test(raw.trim()) ? raw.trim().toUpperCase() : "BRL";
}
