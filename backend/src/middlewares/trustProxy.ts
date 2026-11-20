/**
 * Valor de `app.set("trust proxy", ...)` a partir de TRUST_PROXY.
 * Padrão 2: Traefik (Easypanel) → nginx do frontend → backend. Com 2 saltos
 * confiáveis, req.ip é o IP público do cliente (o primeiro que o Traefik anotou).
 * Aceita número de saltos, true/false ou lista de IPs/sub-redes (ex.: "loopback, 10.0.0.0/8").
 */
export function parseTrustProxy(raw: string | undefined): number | boolean | string {
  const v = (raw ?? "").trim();
  if (!v) return 2;
  if (/^\d+$/.test(v)) return Number(v);
  if (v === "true") return true;
  if (v === "false") return false;
  return v;
}
