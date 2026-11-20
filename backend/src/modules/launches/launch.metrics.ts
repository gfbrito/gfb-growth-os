/**
 * Métricas do lançamento: dias em America/Sao_Paulo e taxas que viram null quando não há base
 * (dia sem visitante não é "0% de conversão").
 */
export const LAUNCH_TZ = "America/Sao_Paulo";

const dayFmt = new Intl.DateTimeFormat("en-CA", { timeZone: LAUNCH_TZ, year: "numeric", month: "2-digit", day: "2-digit" });

/** "YYYY-MM-DD" no fuso de Brasília. */
export function brtDayKey(d: Date): string {
  return dayFmt.format(d);
}

/** Últimos n dias (BRT), do mais antigo para hoje, com rótulo dd/mm do mesmo dia. */
export function lastDaysBrt(n: number, now = new Date()): Array<{ key: string; label: string }> {
  const out: Array<{ key: string; label: string }> = [];
  for (let i = n - 1; i >= 0; i--) {
    const key = brtDayKey(new Date(now.getTime() - i * 86_400_000));
    out.push({ key, label: `${key.slice(8, 10)}/${key.slice(5, 7)}` });
  }
  return out;
}

/** Percentual com 1 casa; null quando o denominador é 0. */
export function ratePct(num: number, den: number): number | null {
  return den > 0 ? Number(((num / den) * 100).toFixed(1)) : null;
}

/** URL pública do link do lançamento: PUBLIC_BASE_URL (ou FRONTEND_URL fora do padrão local); senão só o caminho. */
export function publicLaunchLink(slug: string, env: Record<string, string | undefined> = process.env): { publicPath: string; publicLink: string | null } {
  const publicPath = `/l/${encodeURIComponent(slug)}`;
  const base = (env.PUBLIC_BASE_URL || env.FRONTEND_URL || "").replace(/\/+$/, "");
  const usable = /^https?:\/\//.test(base) && !/\/\/(localhost|127\.0\.0\.1)(:|$)/.test(base);
  return { publicPath, publicLink: usable ? `${base}${publicPath}` : null };
}
