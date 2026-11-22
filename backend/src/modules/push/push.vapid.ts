/**
 * Chaves VAPID do Web Push (uma par por instalação; os aparelhos inscritos ficam presos à chave pública).
 *
 * - Geradas uma única vez, no primeiro boot que não as encontra, e guardadas em app_settings
 *   (organization_id = SYSTEM_ORG, key = "push.vapid", value = { publicKey, privateKey }).
 * - privateKey é cifrada em repouso pela extensão do Prisma (services/prisma.secrets.ts,
 *   AppSetting.value.privateKey) e entra no inventário do boot (ops/secrets.boot.ts).
 * - Duas réplicas subindo juntas: só um INSERT vence (chave primária); a outra relê a vencedora.
 * - Subject (contato exigido pelos serviços de push): PUSH_VAPID_SUBJECT ("mailto:..." ou "https://..."),
 *   senão FRONTEND_URL se for https, senão https://cliente.gfbdigital.com.br.
 * - Trocar as chaves invalida todas as inscrições (os aparelhos precisam ativar de novo).
 */
import webpush from "web-push";
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";

export const SYSTEM_ORG = "_system";
export const VAPID_KEY = "push.vapid";
export const DEFAULT_VAPID_SUBJECT = "https://cliente.gfbdigital.com.br";

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
  subject: string;
}

/** Subject VAPID a partir do ambiente (puro). */
export function vapidSubject(env: Record<string, string | undefined> = process.env): string {
  const s = (env.PUSH_VAPID_SUBJECT ?? "").trim();
  if (/^mailto:[^@\s]+@[^@\s]+$/.test(s) || /^https:\/\/[^\s]+$/.test(s)) return s;
  const f = (env.FRONTEND_URL ?? "").trim().replace(/\/+$/, "");
  // Apple recusa localhost no subject
  if (/^https:\/\/[^\s/]+/.test(f) && !/localhost|127\.0\.0\.1/.test(f)) return f;
  return DEFAULT_VAPID_SUBJECT;
}

function parseStored(v: unknown): { publicKey: string; privateKey: string } | null {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const publicKey = typeof o.publicKey === "string" ? o.publicKey : "";
  const privateKey = typeof o.privateKey === "string" ? o.privateKey : "";
  if (!/^[A-Za-z0-9_-]{80,100}$/.test(publicKey) || !/^[A-Za-z0-9_-]{40,50}$/.test(privateKey)) return null;
  return { publicKey, privateKey };
}

let cached: VapidKeys | null = null;
let inflight: Promise<VapidKeys> | null = null;

async function loadOrCreate(): Promise<VapidKeys> {
  const subject = vapidSubject();
  const where = { organizationId_key: { organizationId: SYSTEM_ORG, key: VAPID_KEY } };
  const row = await prisma.appSetting.findUnique({ where });
  const got = parseStored(row?.value);
  if (got) return { ...got, subject };
  if (row) throw new Error("Chaves VAPID em app_settings estão em formato inválido (apague a linha push.vapid para gerar de novo)");

  const fresh = webpush.generateVAPIDKeys();
  try {
    await prisma.appSetting.create({ data: { organizationId: SYSTEM_ORG, key: VAPID_KEY, value: { publicKey: fresh.publicKey, privateKey: fresh.privateKey } } });
    logger.info("Web Push: chaves VAPID geradas e guardadas em app_settings");
    return { ...fresh, subject };
  } catch (err) {
    // Outra réplica gravou primeiro (P2002): usa a dela
    const again = parseStored((await prisma.appSetting.findUnique({ where }))?.value);
    if (again) return { ...again, subject };
    throw err;
  }
}

/** Chaves VAPID (lidas uma vez por processo; geradas no primeiro uso se faltarem). */
export async function getVapidKeys(): Promise<VapidKeys> {
  if (cached) return cached;
  inflight ??= loadOrCreate()
    .then((k) => (cached = k))
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** Boot (server.ts): garante as chaves. Nunca lança (push fica indisponível e o resto sobe). */
export async function ensureVapidKeys(): Promise<void> {
  try {
    const k = await getVapidKeys();
    logger.info({ subject: k.subject }, "Web Push: chaves VAPID prontas");
  } catch (err) {
    logger.error({ err: (err as Error)?.message }, "Web Push: falha ao carregar/gerar as chaves VAPID");
  }
}

/** Só para testes. */
export function setVapidKeysForTests(k: VapidKeys | null): void {
  cached = k;
}
