/** Gateway pedido sem organização: não há configuração a procurar. */
export class GatewaySemOrganizacaoError extends Error {
  constructor() {
    super("gateway pedido sem organização");
    this.name = "GatewaySemOrganizacaoError";
  }
}

/**
 * Configuração do gateway de WhatsApp, sem efeito colateral: não lê env.ts nem abre o banco.
 * Usada por gateway.ts (com a Evolution do ambiente) e pelo script de backfill V3.2 (que só precisa de DATABASE_URL).
 */
export const GATEWAY_KEY = "whatsapp.gateway";

export type GatewayProvider = "evogo" | "evolution";
export interface GatewayConfig {
  provider: GatewayProvider;
  url: string;
  token: string;
  /** EvoGo: chip (whatsapp_instances.instance_key) que o token representa. Opcional. */
  instanceKey?: string;
  /** 1.2-b: token de cada chip (instanceKey → token). Só quem carrega preenche; nunca vem do banco aqui. */
  chipTokens?: Readonly<Record<string, string>>;
}

/** Evolution do ambiente (EVOLUTION_API_URL + EVOLUTION_API_KEY). */
export type EnvGateway = { url?: string; key?: string };

const str = (v: unknown, max = 500) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export function parseGatewayConfig(v: unknown): GatewayConfig {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const instanceKey = str(o.instanceKey, 64);
  return {
    provider: o.provider === "evolution" ? "evolution" : "evogo",
    url: str(o.url).replace(/\/+$/, ""),
    token: str(o.token),
    ...(instanceKey ? { instanceKey } : {}),
  };
}

export const gatewayConfigReady = (c: GatewayConfig | null | undefined): c is GatewayConfig =>
  !!(c && c.url && c.token && /^https?:\/\/\S+$/i.test(c.url));

/**
 * Token da EvoGo para o chip. Sem chipTokens: o token geral (como antes).
 * Com chipTokens: o do chip; o geral só vale para o chip do próprio token (cfg.instanceKey); senão null.
 */
export function evoGoTokenFor(cfg: GatewayConfig, instanceKey: string): string | null {
  if (!cfg.chipTokens) return cfg.token;
  if (Object.prototype.hasOwnProperty.call(cfg.chipTokens, instanceKey) && cfg.chipTokens[instanceKey]) return cfg.chipTokens[instanceKey];
  return cfg.instanceKey && cfg.instanceKey === instanceKey ? cfg.token : null;
}

/** Configuração efetiva: a da organização; sem ela, a Evolution de `envCfg`; senão null. */
export function resolveGatewayConfigCom(stored: unknown, envCfg: EnvGateway): GatewayConfig | null {
  if (stored && typeof stored === "object" && Object.keys(stored).length) {
    const c = parseGatewayConfig(stored);
    return gatewayConfigReady(c) ? c : null;
  }
  const c: GatewayConfig = { provider: "evolution", url: str(envCfg.url).replace(/\/+$/, ""), token: str(envCfg.key) };
  return gatewayConfigReady(c) ? c : null;
}
