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

/** Celular BR de 12 dígitos (55 + DDD + 8, local começando em 6 a 9) ganha o 9. Fixo (2 a 5) fica. */
export function contactKey(raw: string | null | undefined): string | null {
  const d = normalizePhoneDigits(raw);
  if (!d) return null;
  if (d.length === 12 && d.startsWith("55") && /[6-9]/.test(d[4])) return `${d.slice(0, 4)}9${d.slice(4)}`;
  return d;
}

/**
 * Variantes para achar contatos gravados de qualquer jeito. Aceita texto cru ou E.164 e devolve
 * com e sem "+", com e sem 55 e, para celular BR, com e sem o nono dígito. Menos de 8 dígitos: [].
 */
export function phoneVariants(raw: string | null | undefined): string[] {
  const d = String(raw ?? "").replace(/\D/g, "");
  if (d.length < 8) return [];
  const bases = new Set<string>([d]);
  const full = normalizePhoneDigits(raw) ?? d;
  bases.add(full);
  if (full.startsWith("55") && full.length >= 12 && full.length <= 13) {
    const local = full.slice(2);
    bases.add(local);
    if (local.length === 10 && /[6-9]/.test(local[2])) bases.add(`${local.slice(0, 2)}9${local.slice(2)}`);
    if (local.length === 11 && local[2] === "9" && /[6-9]/.test(local[3])) bases.add(`${local.slice(0, 2)}${local.slice(3)}`);
  }
  // Com "+" ou "00" o DDI já está na entrada: número que não é do Brasil não ganha 55.
  const trimmed = String(raw ?? "").trim();
  const foreign = (trimmed.startsWith("+") || trimmed.replace(/\D/g, "").startsWith("00")) && !full.startsWith("55");
  const out = new Set<string>();
  for (const b of bases) {
    out.add(b);
    out.add(`+${b}`);
    // sem DDI: com 55 também
    if (!foreign && b.length <= 11) {
      out.add(`55${b}`);
      out.add(`+55${b}`);
    }
  }
  return [...out];
}
