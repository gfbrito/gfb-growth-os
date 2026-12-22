/**
 * HUB.11b: CNPJ numérico e ALFANUMÉRICO (IN RFB 2.229/2024, válido a partir de jul/2026). Puro: sem banco nem rede.
 *
 * Formato: 12 caracteres [0-9A-Z] (ordem 8 raiz + 4 filial) + 2 dígitos verificadores NUMÉRICOS.
 * DV: módulo 11, valor de cada caractere = código ASCII - 48 ('0'..'9' => 0..9, 'A' => 17 ... 'Z' => 42).
 * Pesos (da direita para a esquerda, ciclo 2..9): DV1 usa 12 caracteres, DV2 usa 13 (12 + DV1).
 * resto = soma % 11; DV = resto < 2 ? 0 : 11 - resto. O CNPJ numérico antigo segue a mesma regra.
 * Sem preenchimento de zeros à esquerda: entrada com menos de 14 caracteres é inválida (ambíguo).
 * Rejeita sequências de um só caractere (ex.: 00000000000000), como a validação clássica.
 * Entrada só ASCII ([0-9A-Za-z] e . - / espaço, validados antes da conversão para maiúsculas): largura total (ＡＢ) e outros alfabetos NÃO são convertidos (falha fechada).
 */

const PESOS = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] as const; // alinhado à direita (13 posições)
const FORMATO_BRUTO = /^[0-9A-Z]{12}[0-9]{2}$/;

/** Maiúsculas e sem pontuação (. - / e espaços). Não valida; devolve null se sobrar caractere fora de [0-9A-Z]. */
export function normalizeCnpj(input: unknown): string | null {
  if (typeof input !== "string") return null;
  // alfabeto ANTES de qualquer conversão: ß, acentos e largura total (que o toUpperCase transformaria) são inválidos
  const bruto = input.trim();
  if (!/^[0-9A-Za-z.\-/ \t]+$/.test(bruto)) return null;
  const s = bruto.replace(/[.\-/ \t]/g, "").toUpperCase();
  return s ? s : null;
}

function valor(ch: string): number {
  return ch.charCodeAt(0) - 48;
}

/** DV (0-9) sobre `base` (12 ou 13 caracteres [0-9A-Z]). */
function calcDv(base: string): number {
  const off = PESOS.length - base.length;
  let soma = 0;
  for (let i = 0; i < base.length; i++) soma += valor(base[i]!) * PESOS[off + i]!;
  const resto = soma % 11;
  return resto < 2 ? 0 : 11 - resto;
}

/** Os 2 dígitos verificadores de uma base de 12 caracteres; null se a base for inválida. */
export function cnpjDigitosVerificadores(base12: string): string | null {
  if (typeof base12 !== "string" || !/^[0-9A-Z]{12}$/.test(base12)) return null;
  const d1 = calcDv(base12);
  const d2 = calcDv(base12 + d1);
  return `${d1}${d2}`;
}

export function isValidCnpj(input: unknown): boolean {
  const n = normalizeCnpj(input);
  if (!n || !FORMATO_BRUTO.test(n)) return false;
  if (/^(.)\1{13}$/.test(n)) return false;
  return cnpjDigitosVerificadores(n.slice(0, 12)) === n.slice(12);
}

/** CNPJ canônico (14 caracteres, maiúsculo, sem pontuação) ou null se inválido. */
export function canonicalCnpj(input: unknown): string | null {
  const n = normalizeCnpj(input);
  return n && isValidCnpj(n) ? n : null;
}

/** XX.XXX.XXX/XXXX-DD; null se inválido. */
export function formatCnpj(input: unknown): string | null {
  const n = canonicalCnpj(input);
  return n ? `${n.slice(0, 2)}.${n.slice(2, 5)}.${n.slice(5, 8)}/${n.slice(8, 12)}-${n.slice(12)}` : null;
}

/** Raiz (8 primeiros) para agrupar matriz e filiais; null se o CNPJ for inválido. */
export function cnpjRaiz(input: unknown): string | null {
  const n = canonicalCnpj(input);
  return n ? n.slice(0, 8) : null;
}

/** Mesma raiz => mesma empresa (matriz/filiais). Inválido nunca agrupa. */
export function mesmaRaizCnpj(a: unknown, b: unknown): boolean {
  const ra = cnpjRaiz(a);
  return ra !== null && ra === cnpjRaiz(b);
}

/** true se o CNPJ válido usa letras (formato alfanumérico). */
export function isCnpjAlfanumerico(input: unknown): boolean {
  const n = canonicalCnpj(input);
  return n !== null && /[A-Z]/.test(n.slice(0, 12));
}
