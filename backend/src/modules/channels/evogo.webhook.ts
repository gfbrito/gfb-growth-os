import { processarEventoChip } from "./evogoQuarantine.js";
import { ensureSystemTask } from "../tasks/systemTasks.service.js";
import { logger } from "../../utils/logger.js";
import { createHash, timingSafeEqual } from "node:crypto";
import { Router, type Request } from "express";
import { prisma } from "../../services/db.js";
import { fixedWindowCounter } from "../../middlewares/rateLimit.js";
import { wrapAsyncRouter } from "../../utils/asyncHandler.js";
import { cleanForPg } from "../instagram/instagram.webhook.js";
import { chavesDoAmbiente, confereAssinatura } from "../webhooks/pathSignature.js";
import { chipTokenKey } from "../whatsapp/chipToken.js";
import { eventoDoChip, itensDoEvento, limparSegredos, tokenDoCorpo, type ContaDoChip } from "./evogoInbound.js";
import { defaultWebhookSemaphore, isWhatsAppWebhookLimitsEnabled, type WebhookSemaphore } from "./webhookLimits.js";

export const EVOGO_PATH = "/api/webhooks/whatsapp/evogo/:numberId/:sig";
type Chip = { instanceKey: string; providerInstanceId: string | null; conta: ContaDoChip; token: string };
export interface EvogoDeps {
  enabled: () => boolean;
  lookup: (id: string, permitirCompartilhado: boolean) => Promise<Chip | null>;
  save: (body: unknown, bytes: number, chip: Chip) => Promise<void>;
  limitsEnabled?: () => boolean;
  semaphore?: WebhookSemaphore;
  numberAbuseMax?: number;
}
const hash = (s: string) => createHash("sha256").update(s).digest();
export function createEvogoRouter(deps: EvogoDeps): Router {
  const router = wrapAsyncRouter(Router());
  const limiter = fixedWindowCounter({ windowMs: 60_000, max: 60 });
  const numberLimiter = fixedWindowCounter({ windowMs: 60_000, max: deps.numberAbuseMax ?? 60 });
  const limitsEnabled = deps.limitsEnabled ?? isWhatsAppWebhookLimitsEnabled;
  const semaphore = deps.semaphore ?? defaultWebhookSemaphore;
  router.post(EVOGO_PATH, async (req, res) => {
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
    if (!confereAssinatura(req.params.numberId, req.params.sig, chavesDoAmbiente())) return void refuse();
    let release: (() => void) | undefined;
    if (limitsEnabled()) {
      const lease = semaphore.tryAcquire(`evogo:${req.params.numberId}`);
      if (!lease.ok) {
        (req as Request & { rawBody?: Buffer }).rawBody = undefined;
        logger.warn({ tipo: "whatsapp_webhook_sobrecarga", provedor: "evogo", motivo: lease.reason, retryAfterS: lease.retryAfterS }, "Webhook evogo recusado por concorrência");
        res.setHeader("Retry-After", String(lease.retryAfterS));
        return void res.sendStatus(503);
      }
      release = lease.release;
    }
    try {
      const event = req.body?.event;
      const permitirCompartilhado = process.env.WHATSAPP_EVOGO_QUARANTINE_ENABLED === "1" && (event === "TemporaryBan" || event === "LoggedOut");
      const chip = await deps.lookup(req.params.numberId, permitirCompartilhado);
      const token = tokenDoCorpo(req.body);
      if (!chip || !token || !timingSafeEqual(hash(chip.token), hash(token)) || !eventoDoChip(req.body, chip)) return void refuse(true);
      const rawReq = req as Request & { rawBody?: Buffer };
      const bytes = rawReq.rawBody?.length ?? 0;
      if (limitsEnabled()) rawReq.rawBody = undefined;
      await deps.save(limparSegredos(req.body), bytes, chip);
      res.sendStatus(200);
    } catch { logger.error({ code: "EVOGO_WEBHOOK_FAILURE" }, "Falha no webhook evogo"); res.sendStatus(500); }
    finally { release?.(); }
  });
  return router;
}
async function lookup(id: string, permitirCompartilhado: boolean): Promise<Chip | null> {
  const rows = await prisma.$queryRaw<Array<ContaDoChip & { instance_key: string }>>`SELECT c.id, c.external_id, c.client_id, c.organization_id, c.scope, c.active_since, i.instance_key FROM channel_accounts c JOIN whatsapp_instances i ON i.channel_account_id = c.id WHERE c.id = ${id} AND c.channel = 'whatsapp' AND c.status = 'active' AND i.provider = 'evogo' AND i.organization_id = c.organization_id AND i.client_id IS NOT DISTINCT FROM c.client_id AND ((i.scope = 'CLIENT' AND c.scope = 'CLIENT') OR (${permitirCompartilhado} AND i.scope = 'AGENCY_SHARED' AND c.scope = 'MASTER'))`;
  const c = rows[0];
  if (!c) return null;
  const setting = await prisma.appSetting.findFirst({ where: { organizationId: c.organization_id, key: chipTokenKey(c.instance_key) }, select: { value: true } });
  const value = setting?.value as { token?: unknown } | undefined;
  if (typeof value?.token !== "string" || !value.token) return null;
  return { instanceKey: c.instance_key, providerInstanceId: c.external_id, conta: c, token: value.token };
}
async function save(body: unknown, bytes: number, chip: Chip): Promise<void> {
  const { items } = itensDoEvento(body, chip.conta);
  if (!items.length) return;
  await prisma.$transaction(async tx => {
    const [event] = await tx.$queryRaw<Array<{ id: bigint }>>`INSERT INTO inbound_events (channel, body, body_bytes) VALUES ('whatsapp', ${JSON.stringify(limparSegredos(cleanForPg(body)))}::jsonb, ${bytes}) RETURNING id`;
    let count = 0;
    for (const i of items) count += await tx.$executeRaw`INSERT INTO inbound_items (event_id, channel, channel_account_id, external_account_id, sender_external_id, client_id, organization_id, scope, kind, dedupe_key, state, optout_candidate, provider_at) VALUES (${event.id}, 'whatsapp', ${i.channelAccountId}, ${i.externalAccountId}, ${i.senderExternalId}, ${i.clientId}, ${i.organizationId}, ${i.scope}, ${i.kind}, ${i.dedupeKey}, ${i.state}, ${i.optoutCandidate}, ${i.providerAt}) ON CONFLICT (channel, external_account_id, dedupe_key) DO NOTHING`;
    if (!count) await tx.$executeRaw`DELETE FROM inbound_events WHERE id = ${event.id}`;
  });
  if (process.env.WHATSAPP_EVOGO_QUARANTINE_ENABLED !== "1") return;
  for (const i of items) {
    if (i.kind !== "chip_banido" && i.kind !== "chip_deslogado") continue;
    const rows = await prisma.$queryRaw<Array<{ id: bigint; name: string }>>`
      SELECT item.id, inst.name FROM inbound_items item
      JOIN whatsapp_instances inst ON inst.channel_account_id = item.channel_account_id
        AND inst.instance_key = ${chip.instanceKey} AND inst.organization_id = item.organization_id
      WHERE item.channel = 'whatsapp' AND item.external_account_id = ${i.externalAccountId}
        AND item.dedupe_key = ${i.dedupeKey} AND item.state IN ('recebido', 'ignorado')`;
    for (const row of rows) await processarEventoChip(true, i.kind, {
      instanceKey: chip.instanceKey, organizationId: chip.conta.organization_id,
      clientId: chip.conta.client_id, name: row.name || chip.instanceKey,
    }, {
      quarantine: async () => {
        const result = await prisma.whatsAppInstance.updateMany({
          where: { instanceKey: chip.instanceKey, organizationId: chip.conta.organization_id, channelAccountId: chip.conta.id },
          data: { status: "QUARANTINED" },
        });
        if (result.count !== 1) throw new Error("Chip não encontrado");
      },
      ensure: ensureSystemTask,
      done: async () => { await prisma.$executeRaw`UPDATE inbound_items SET state = CASE WHEN scope = 'UNKNOWN' THEN 'ignorado' ELSE 'feito' END, updated_at = now() WHERE id = ${row.id} AND state IN ('recebido', 'ignorado')`; },
    });
  }
}
export function evogoDeps(): EvogoDeps { return { enabled: () => process.env.WHATSAPP_EVOGO_WEBHOOK_ENABLED === "1", lookup, save, limitsEnabled: isWhatsAppWebhookLimitsEnabled, semaphore: defaultWebhookSemaphore }; }
