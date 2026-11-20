/**
 * Telefone: normalizador único do sistema (SA-3, DRIFT-6, TRK-13).
 * Mesma regra de `traffic.leadsMeta.normalizePhone`, que já tratava os casos difíceis:
 * - "+..." ou "00..." → já tem DDI (mantém os dígitos, sem o 00);
 * - zeros de operadora/tronco na frente (ex.: 011 9...) são removidos;
 * - 10 ou 11 dígitos (DDD + número brasileiro) → ganha 55 na frente. Isso cobre o DDD 55
 *   (Santa Maria/RS): "55 99999-8888" tem 11 dígitos e vira 5555999998888;
 * - 12 ou 13 dígitos começando com 55 → já tem DDI;
 * - menos de 8 ou mais de 15 dígitos → inválido.
 * Não insere o nono dígito (fixos de 8 dígitos ficam como estão; o hash da Meta casa com o número real).
 */

/** Só dígitos, com DDI (ex.: "5511987654321"), ou null se inválido. Formato do hash `ph` da Meta. */
export function normalizePhoneDigits(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  let d = trimmed.replace(/\D+/g, "");
  if (!d) return null;
  if (trimmed.startsWith("+")) return d.length >= 8 && d.length <= 15 ? d : null;
  if (d.startsWith("00")) {
    d = d.replace(/^00+/, "");
    return d.length >= 8 && d.length <= 15 ? d : null;
  }
  d = d.replace(/^0+/, "");
  if (d.length === 10 || d.length === 11) d = `55${d}`;
  return d.length >= 8 && d.length <= 15 ? d : null;
}

/** E.164 ("+5511987654321") ou "" se inválido. Formato gravado em leads.phone. */
export function normalizePhoneE164(raw: string | null | undefined): string {
  const d = normalizePhoneDigits(raw);
  return d ? `+${d}` : "";
}

/**
 * Variantes para achar contatos gravados antes da normalização única
 * (ex.: "+11999998888" sem DDI, gravado pelo antigo createLead do CRM).
 */
export function phoneVariants(e164: string): string[] {
  if (!e164) return [];
  const digits = e164.replace(/\D/g, "");
  const out = new Set<string>([e164]);
  if (digits.startsWith("55") && digits.length >= 12) out.add(`+${digits.slice(2)}`);
  return [...out];
}
