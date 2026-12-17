import { logger } from "../../utils/logger.js";
import { createHash, timingSafeEqual } from "node:crypto";
import { Router, type Request } from "express";
import { prisma } from "../../services/db.js";
import { fixedWindowCounter } from "../../middlewares/rateLimit.js";
import { wrapAsyncRouter } from "../../utils/asyncHandler.js";
import { cleanForPg } from "../instagram/instagram.webhook.js";
import { chavesDoAmbiente, confereAssinatura } from "../webhooks/pathSignature.js";
import { itensDoEvento, limparSegredos, type ContaDoChip } from "./evogoInbound.js";
import { defaultWebhookSemaphore, isWhatsAppWebhookLimitsEnabled, type WebhookSemaphore } from "./webhookLimits.js";

export const EVOLUTION_PATH = "/api/webhooks/whatsapp/evolution/:numberId/:sig";
type Chip = { instanceKey: string; conta: ContaDoChip };
export interface EvolutionDeps {
  enabled: () => boolean;
  secret: () => string | undefined;
  lookup: (id: string) => Promise<Chip | null>;
  save: (body: unknown, bytes: number, chip: Chip) => Promise<void>;
  limitsEnabled?: () => boolean;
  semaphore?: WebhookSemaphore;
  numberAbuseMax?: number;
}
const hash = (s: string) => createHash("sha256").update(s).digest();
const obj = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);

/** Adapta mensagens e atualizações de estado ao processador comum de inbound. */
export function itensEvolution(body: unknown, conta: ContaDoChip) {
  if (!obj(body)) return [];
  const event = String(body.event).toLowerCase().replace(/_/g, ".");
  if (event !== "messages.upsert" && event !== "messages.update") return [];
  const dados = Array.isArray(body.data) ? body.data : [body.data];
  return dados.flatMap((d: unknown) => {
    if (!obj(d)) return [];
    // DECISAO PROVISÓRIA N12: aceitar também o formato de atualização com campos no topo.
    // A porta Evolution permanece desligada por padrão até validação com fixture real.
    const key = obj(d.key) ? d.key : event === "messages.update" ? { remoteJid: d.remoteJid, id: d.keyId, fromMe: d.fromMe } : null;
    if (!key || typeof key.remoteJid !== "string") return [];
    const seconds = Number(d.messageTimestamp);
    const timestamp = Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000) : null;
    if (timestamp && Number.isNaN(timestamp.getTime())) return [];
    const converted = event === "messages.upsert"
      ? { event: "Message", data: { Info: { Chat: key.remoteJid, ID: key.id, IsFromMe: key.fromMe === true, Timestamp: timestamp?.toISOString() }, Message: d.message } }
      : { event: "Receipt", state: typeof d.status === "string" ? d.status : "", data: { Chat: key.remoteJid, MessageIDs: [key.id], IsFromMe: key.fromMe === true, Timestamp: timestamp?.toISOString() } };
    return itensDoEvento(converted, conta).items;
  });
}

export function createEvolutionRouter(deps: EvolutionDeps): Router {
  const router = wrapAsyncRouter(Router());
  const limiter = fixedWindowCounter({ windowMs: 60_000, max: 60 });
  const numberLimiter = fixedWindowCounter({ windowMs: 60_000, max: deps.numberAbuseMax ?? 60 });
  const limitsEnabled = deps.limitsEnabled ?? isWhatsAppWebhookLimitsEnabled;
  const semaphore = deps.semaphore ?? defaultWebhookSemaphore;
  router.post(EVOLUTION_PATH, async (req, res) => {
    if (!deps.enabled()) return void res.sendStatus(404);
    const refuse = (countNumber = false) => {
      const hit = limiter.hit(req.ip ?? "unknown");
      const numHit = countNumber && limitsEnabled() && req.params.numberId ? numberLimiter.hit(req.params.numberId.slice(0, 128)) : null;
      if (hit.limited || numHit?.limited) {
        const retryAfterS = Math.max(hit.limited ? hit.retryAfterS : 0, numHit?.limited ? numHit.retryAfterS : 0);
        res.setHeader("Retry-After", String(retryAfterS));
        res.sendStatus(429);
      } else {
        res.sendStatus(401);
      }
    };
    const secret = deps.secret();
    const received = req.get("x-webhook-secret");
    if (!secret || secret.length < 32 || !received || !timingSafeEqual(hash(secret), hash(received)) || !confereAssinatura(`evolution:${req.params.numberId}`, req.params.sig, chavesDoAmbiente())) return void refuse();
    let release: (() => void) | undefined;
    if (limitsEnabled()) {
      const lease = semaphore.tryAcquire(`evolution:${req.params.numberId}`);
      if (!lease.ok) {
        (req as Request & { rawBody?: Buffer }).rawBody = undefined;
        logger.warn({ tipo: "whatsapp_webhook_sobrecarga", provedor: "evolution", motivo: lease.reason, retryAfterS: lease.retryAfterS }, "Webhook evolution recusado por concorrência");
        res.setHeader("Retry-After", String(lease.retryAfterS));
        return void res.sendStatus(503);
      }
      release = lease.release;
    }
    try {
      const chip = await deps.lookup(req.params.numberId);
      if (!chip || !obj(req.body) || req.body.instance !== chip.instanceKey) return void refuse(true);
      const rawReq = req as Request & { rawBody?: Buffer };
      const bytes = rawReq.rawBody?.length ?? 0;
      if (limitsEnabled()) rawReq.rawBody = undefined;
      await deps.save(limparSegredos(req.body), bytes, chip);
      res.sendStatus(200);
    } catch { logger.error({ code: "EVOLUTION_WEBHOOK_FAILURE" }, "Falha no webhook evolution"); res.sendStatus(500); }
    finally { release?.(); }
  });
  return router;
}
async function lookup(id: string): Promise<Chip | null> {
  const rows = await prisma.$queryRaw<Array<ContaDoChip & { instance_key: string }>>`SELECT c.id, c.external_id, c.client_id, c.organization_id, c.scope, c.active_since, i.instance_key FROM channel_accounts c JOIN whatsapp_instances i ON i.channel_account_id = c.id WHERE c.id = ${id} AND c.channel = 'whatsapp' AND c.status = 'active' AND i.provider = 'evolution' AND i.organization_id = c.organization_id AND i.client_id IS NOT DISTINCT FROM c.client_id AND i.scope = c.scope`;
  const c = rows[0];
  return c ? { instanceKey: c.instance_key, conta: c } : null;
}
async function save(body: unknown, bytes: number, chip: Chip): Promise<void> {
  // Um lote pode misturar conversas individuais e grupos; não persistir o corpo dos grupos.
  if (process.env.WHATSAPP_FILTER_GROUPS_ENABLED === "1" && obj(body) && Array.isArray(body.data)) {
    body = { ...body, data: body.data.filter((d: unknown) => itensEvolution({ ...body as object, data: d }, chip.conta).length > 0) };
  }
  const items = itensEvolution(body, chip.conta);
  if (!items.length) return;
  await prisma.$transaction(async tx => {
    const [event] = await tx.$queryRaw<Array<{ id: bigint }>>`INSERT INTO inbound_events (channel, body, body_bytes) VALUES ('whatsapp', ${JSON.stringify(limparSegredos(cleanForPg(body)))}::jsonb, ${bytes}) RETURNING id`;
    let count = 0;
    for (const i of items) count += await tx.$executeRaw`INSERT INTO inbound_items (event_id, channel, channel_account_id, external_account_id, sender_external_id, client_id, organization_id, scope, kind, dedupe_key, state, optout_candidate, provider_at) VALUES (${event.id}, 'whatsapp', ${i.channelAccountId}, ${i.externalAccountId}, ${i.senderExternalId}, ${i.clientId}, ${i.organizationId}, ${i.scope}, ${i.kind}, ${i.dedupeKey}, ${i.state}, ${i.optoutCandidate}, ${i.providerAt}) ON CONFLICT (channel, external_account_id, dedupe_key) DO NOTHING`;
    if (!count) await tx.$executeRaw`DELETE FROM inbound_events WHERE id = ${event.id}`;
  });
}
export function evolutionDeps(): EvolutionDeps { return { enabled: () => process.env.WHATSAPP_EVOLUTION_WEBHOOK_ENABLED === "1", secret: () => process.env.WHATSAPP_EVOLUTION_WEBHOOK_SECRET, lookup, save, limitsEnabled: isWhatsAppWebhookLimitsEnabled, semaphore: defaultWebhookSemaphore }; }
