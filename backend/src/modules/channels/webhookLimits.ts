/**
 * Limite por conta (numberId) e semáforo global de POSTs simultâneos nos webhooks
 * de entrada do WhatsApp (1.5c).
 *
 * DECISÃO PROVISÓRIA D55: tudo atrás de WHATSAPP_WEBHOOK_LIMITS_ENABLED=1 (desligada
 * por padrão). Com a chave desligada, o comportamento dos webhooks é idêntico ao de antes.
 *
 * Sem timers (nenhum setInterval/setTimeout): toda vaga adquirida é devolvida no finally.
 */

export const DEFAULT_MAX_PER_ACCOUNT = 4;
export const DEFAULT_MAX_GLOBAL = 16;
export const DEFAULT_RETRY_AFTER_S = 2;

export interface WebhookSemaphoreOptions {
  /** Máximo de POSTs simultâneos por conta (numberId / phone_number_id). */
  maxPerAccount?: number;
  /** Máximo de POSTs simultâneos somando todas as contas e provedores. */
  maxGlobal?: number;
  /** Valor curto (em segundos) enviado no cabeçalho Retry-After do 503. */
  retryAfterS?: number;
}

export type AcquireResult =
  | { ok: true; release: () => void }
  | { ok: false; reason: "account" | "global"; retryAfterS: number };

export interface WebhookSemaphore {
  tryAcquire(accountIds: string | readonly string[]): AcquireResult;
  stats(): { global: number; accounts: Record<string, number> };
}

/** DECISÃO PROVISÓRIA D55: só ativa os limites e o semáforo quando vale "1". */
export function isWhatsAppWebhookLimitsEnabled(): boolean {
  return process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED === "1";
}

/** Semáforo síncrono (sem fila e sem timer) por conta e global. */
export function createWebhookSemaphore(opts: WebhookSemaphoreOptions = {}): WebhookSemaphore {
  const maxPerAccount = opts.maxPerAccount ?? DEFAULT_MAX_PER_ACCOUNT;
  const maxGlobal = opts.maxGlobal ?? DEFAULT_MAX_GLOBAL;
  const retryAfterS = opts.retryAfterS ?? DEFAULT_RETRY_AFTER_S;

  if (!Number.isInteger(maxPerAccount) || maxPerAccount <= 0) {
    throw new Error("webhookLimits: maxPerAccount deve ser inteiro positivo");
  }
  if (!Number.isInteger(maxGlobal) || maxGlobal <= 0) {
    throw new Error("webhookLimits: maxGlobal deve ser inteiro positivo");
  }
  if (!Number.isInteger(retryAfterS) || retryAfterS <= 0) {
    throw new Error("webhookLimits: retryAfterS deve ser inteiro positivo");
  }

  let activeGlobal = 0;
  const activeByAccount = new Map<string, number>();

  return {
    tryAcquire(accountIds) {
      const raw = typeof accountIds === "string" ? [accountIds] : accountIds;
      const keys = [...new Set(raw.filter((k) => typeof k === "string" && k.length > 0))];
      if (keys.length === 0) keys.push("unknown");

      for (const k of keys) {
        if ((activeByAccount.get(k) ?? 0) >= maxPerAccount) {
          return { ok: false, reason: "account", retryAfterS };
        }
      }
      if (activeGlobal >= maxGlobal) {
        return { ok: false, reason: "global", retryAfterS };
      }

      activeGlobal += 1;
      for (const k of keys) {
        activeByAccount.set(k, (activeByAccount.get(k) ?? 0) + 1);
      }

      let released = false;
      return {
        ok: true,
        release: () => {
          if (released) return;
          released = true;
          activeGlobal = Math.max(0, activeGlobal - 1);
          for (const k of keys) {
            const next = (activeByAccount.get(k) ?? 0) - 1;
            if (next <= 0) activeByAccount.delete(k);
            else activeByAccount.set(k, next);
          }
        },
      };
    },

    stats() {
      return {
        global: activeGlobal,
        accounts: Object.fromEntries(activeByAccount),
      };
    },
  };
}

/** Instância compartilhada entre as três portas de entrada do WhatsApp no processo. */
export const defaultWebhookSemaphore = createWebhookSemaphore();

/** Extrai as chaves de conta (phone_number_id ou waba) de um POST do WhatsApp Cloud. */
export function cloudAccountKeys(body: unknown, items: ReadonlyArray<{ account: string }>): string[] {
  const fromItems = [...new Set(items.map((i) => i.account).filter(Boolean))];
  if (fromItems.length > 0) return fromItems.map((a) => `cloud:${a}`);

  if (body && typeof body === "object" && Array.isArray((body as { entry?: unknown }).entry)) {
    const entries = (body as { entry: unknown[] }).entry;
    const fromEntry = [
      ...new Set(
        entries
          .map((e) => (e && typeof e === "object" && typeof (e as { id?: unknown }).id === "string" ? (e as { id: string }).id.trim() : ""))
          .filter(Boolean)
      ),
    ];
    if (fromEntry.length > 0) return fromEntry.map((a) => `cloud:${a}`);
  }

  return ["cloud:unknown"];
}
