import { createHash, timingSafeEqual } from "node:crypto";
import { Router, type Request } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../../services/db.js";
import { wrapAsyncRouter } from "../../utils/asyncHandler.js";
import { logger } from "../../utils/logger.js";
import { fixedWindowCounter } from "../../middlewares/rateLimit.js";
import { metaSignatureGuard } from "../webhooks/metaSignature.js";
import { cleanForPg, type ChannelAccountRow } from "../instagram/instagram.webhook.js";
import { dedupeKey } from "./dedupeKey.js";
import { limparSegredos } from "./evogoInbound.js";
import { cloudAccountKeys, defaultWebhookSemaphore, isWhatsAppWebhookLimitsEnabled, type WebhookSemaphore } from "./webhookLimits.js";

export const WHATSAPP_CLOUD_PATH = "/api/webhooks/meta/whatsapp";
const APP = "whatsapp_cloud";
type Item = { waba: string; account: string; sender: string | null; kind: string; key: string; at: Date | null };
const obj = (x: any): x is Record<string, any> => !!x && typeof x === "object" && !Array.isArray(x);
const id = (x: unknown): string | null => typeof x === "string" && /^[\x21-\x7e]{1,512}$/.test(x) ? x : null;
export function splitWhatsAppBody(body: unknown): { items: Item[]; invalidos: number } {
  const items: Item[] = [];
  let invalidos = 0;
  if (!obj(body) || !Array.isArray(body.entry)) return { items, invalidos: 1 };
  for (const entry of body.entry) {
    const waba = id(entry?.id);
    if (!waba || !Array.isArray(entry?.changes)) { invalidos++; continue; }
    for (const change of entry.changes) {
      if (!obj(change) || !obj(change.value) || !id(change.field)) { invalidos++; continue; }
      const value = change.value;
      const hasPhone = value.metadata?.phone_number_id !== undefined;
      const phone = id(value.metadata?.phone_number_id);
      if (hasPhone && !phone) { invalidos++; continue; }
      if (!hasPhone) {
        const key = `account:${change.field}:${createHash("sha256").update(JSON.stringify(change)).digest("hex")}`;
        items.push({ waba, account: waba, sender: null, kind: change.field, key, at: null });
        continue;
      }
      for (const [field, kind] of [["messages", "message"], ["statuses", "status"]] as const) {
        if (!Array.isArray(value[field])) continue;
        for (const event of value[field]) {
          const providerId = id(event?.id), status = kind === "status" ? id(event?.status) : null;
          if (!providerId || (kind === "status" && !status)) { invalidos++; continue; }
          const seconds = Number(event.timestamp), date = Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000) : null;
          const at = date && !Number.isNaN(date.getTime()) ? date : null;
          const key = dedupeKey({ kind, providerId, status, account: phone!, providerAt: at })!;
          items.push({ waba, account: phone!, sender: id(kind === "message" ? event.from : event.recipient_id), kind, key, at });
        }
      }
    }
  }
  return { items, invalidos };
}
export interface WhatsAppCloudDeps {
  enabled: () => boolean;
  secrets: () => Array<string | undefined>;
  token: () => string | undefined;
  save: (body: unknown, bytes: number, items: Item[], invalidos: number) => Promise<number>;
  limitsEnabled?: () => boolean;
  semaphore?: WebhookSemaphore;
}
const digest = (s: string) => createHash("sha256").update(s).digest();
export function createWhatsAppCloudRouter(deps: WhatsAppCloudDeps): Router {
  const router = wrapAsyncRouter(Router());
  const limitsEnabled = deps.limitsEnabled ?? isWhatsAppWebhookLimitsEnabled;
  const semaphore = deps.semaphore ?? defaultWebhookSemaphore;
  router.use(WHATSAPP_CLOUD_PATH, (_req, res, next) => deps.enabled() ? next() : res.sendStatus(404));
  const abuse = fixedWindowCounter({ windowMs: 60_000, max: 60 });
  router.get(WHATSAPP_CLOUD_PATH, (req, res) => {
    const token = deps.token(), supplied = req.query["hub.verify_token"], challenge = req.query["hub.challenge"];
    const authorized = !!token && req.query["hub.mode"] === "subscribe" && typeof supplied === "string" && timingSafeEqual(digest(token), digest(supplied));
    const validChallenge = typeof challenge === "string" && /^[\w.-]{1,256}$/.test(challenge);
    if (!authorized || !validChallenge) {
      const { limited, retryAfterS, firstLimited } = abuse.hit(`ip:${req.ip ?? "unknown"}`);
      if (!limited || firstLimited) logger.warn({ tipo: "whatsapp_cloud_verificacao_recusada" }, "Verificação do webhook WhatsApp recusada");
      if (limited) { res.setHeader("Retry-After", String(retryAfterS)); return void res.sendStatus(429); }
      return void res.sendStatus(authorized ? 400 : 403);
    }
    res.type("text/plain").send(challenge);
  });
  router.post(WHATSAPP_CLOUD_PATH, metaSignatureGuard({ getSecrets: deps.secrets }), async (req, res) => {
    if (!obj(req.body) || req.body.object !== "whatsapp_business_account") {
      res.status(400).json({ error: "Objeto não aceito nesta rota.", code: "WRONG_OBJECT" });
      return;
    }
    let release: (() => void) | undefined;
    try {
      const { items, invalidos } = splitWhatsAppBody(req.body);
      if (limitsEnabled()) {
        const lease = semaphore.tryAcquire(cloudAccountKeys(req.body, items));
        if (!lease.ok) {
          (req as Request & { rawBody?: Buffer }).rawBody = undefined;
          logger.warn({ tipo: "whatsapp_webhook_sobrecarga", provedor: "whatsapp_cloud", motivo: lease.reason, retryAfterS: lease.retryAfterS }, "Webhook WhatsApp Cloud recusado por concorrência");
          res.setHeader("Retry-After", String(lease.retryAfterS));
          res.status(503).json({ error: "Servidor ocupado. Tente novamente em instantes.", code: "WEBHOOK_BUSY", retryAfterS: lease.retryAfterS });
          return;
        }
        release = lease.release;
      }
      const rawReq = req as Request & { rawBody?: Buffer };
      const bytes = rawReq.rawBody?.length ?? 0;
      if (limitsEnabled()) rawReq.rawBody = undefined;
      await deps.save(limparSegredos(req.body), bytes, items, invalidos);
      res.status(200).json({ ok: true });
    } catch {
      logger.error({ tipo: "whatsapp_cloud_falha_gravacao" }, "Webhook WhatsApp: falha ao gravar");
      res.status(500).json({ error: "Falha ao gravar.", code: "STORE_FAILED" });
    } finally {
      release?.();
    }
  });
  return router;
}
async function save(body: unknown, bytes: number, items: Item[], invalidos: number): Promise<number> {
  return prisma.$transaction(async tx => {
    const wabas = [...new Set(items.map(i => i.waba))];
    const accounts = wabas.length ? await tx.$queryRaw<Array<ChannelAccountRow & { waba_id: string }>>(Prisma.sql`SELECT c.id, c.external_id, c.client_id, c.organization_id, c.scope, c.meta_app_key, w.waba_id FROM channel_accounts c JOIN whatsapp_cloud_accounts w ON w.channel_account_id = c.id WHERE c.channel = 'whatsapp' AND c.status = 'active' AND w.waba_id IN (${Prisma.join(wabas)})`) : [];
    const [event] = await tx.$queryRaw<Array<{id: bigint}>>`INSERT INTO inbound_events (channel, meta_app_key, body, body_bytes) VALUES ('whatsapp', ${APP}, ${JSON.stringify(limparSegredos(cleanForPg(body)))}::jsonb, ${bytes}) RETURNING id`;
    let count = 0, sem_dono = 0;
    for (let offset = 0; offset < items.length; offset += 500) {
      const values = items.slice(offset, offset + 500).map(i => {
        const candidates = accounts.filter(a => a.waba_id === i.waba && (i.account === i.waba || a.external_id === i.account) && a.meta_app_key === APP && ((a.scope === "MASTER" && a.organization_id) || (a.scope === "CLIENT" && a.client_id)));
        const owners = new Set(candidates.map(a => `${a.scope}:${a.organization_id}:${a.client_id ?? ""}`));
        const a = owners.size === 1 ? candidates[0] : undefined;
        const valid = !!a;
        if (!valid) sem_dono++;
        const scope = a?.scope === "MASTER" ? "MASTER" : a?.scope === "CLIENT" ? "CLIENT" : "UNKNOWN";
        return Prisma.sql`(${event.id}, 'whatsapp', ${a?.id ?? null}, ${i.account}, ${i.sender}, ${scope === "CLIENT" ? a?.client_id ?? null : null}, ${a?.organization_id ?? null}, ${scope}, ${i.kind}, ${i.key}, ${valid ? "recebido" : "ignorado"}, ${APP}, ${i.at})`;
      });
      count += await tx.$executeRaw`INSERT INTO inbound_items (event_id, channel, channel_account_id, external_account_id, sender_external_id, client_id, organization_id, scope, kind, dedupe_key, state, meta_app_key, provider_at) VALUES ${Prisma.join(values)} ON CONFLICT (channel, external_account_id, dedupe_key) DO NOTHING`;
    }
    logger.info({ tipo: "whatsapp_cloud_webhook", invalidos, sem_dono, gravados: count }, "Webhook WhatsApp recebido");
    if (!count && items.length && !invalidos) await tx.$executeRaw`DELETE FROM inbound_events WHERE id = ${event.id}`;
    return count;
  });
}
export function whatsappCloudDeps(): WhatsAppCloudDeps {
  return { enabled: () => process.env.WHATSAPP_CLOUD_WEBHOOK_ENABLED === "1", secrets: () => process.env.META_APP_SECRET_WHATSAPP?.trim() ? [process.env.META_APP_SECRET_WHATSAPP, process.env.META_APP_SECRET_WHATSAPP_PREV] : [], token: () => process.env.META_WEBHOOK_VERIFY_TOKEN_WHATSAPP, save, limitsEnabled: isWhatsAppWebhookLimitsEnabled, semaphore: defaultWebhookSemaphore };
}
