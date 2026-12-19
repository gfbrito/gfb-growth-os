import { createHash, timingSafeEqual } from "node:crypto";
import { Router, type Request } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../../services/db.js";
import { wrapAsyncRouter } from "../../utils/asyncHandler.js";
import { logger } from "../../utils/logger.js";
import { fixedWindowCounter } from "../../middlewares/rateLimit.js";
import { metaSignatureGuard } from "../webhooks/metaSignature.js";
import { cleanForPg, type ChannelAccountRow } from "../instagram/instagram.webhook.js";
import { flag } from "../../config/flags.js";
import { dedupeKey } from "./dedupeKey.js";
import { limparSegredos } from "./evogoInbound.js";
import { extractTemplateWebhookUpdates, masterGuardActive, masterMarketingReclassifiedText } from "./masterCap.js";
import {
  applyMasterQualityAmbiguousTx,
  applyMasterQualityUpdateTx,
  dispatchMasterQualityPostActions,
  extractPhoneQualityUpdates,
  masterQualityEnabled,
  type MasterQualityPostAction,
  type MasterQualityPostHooks,
} from "./masterQuality.js";
import { lerChaveStatus } from "../whatsapp/statusEstado.js";
import { gravarParDePreco } from "../whatsapp/statusMensagem.js";
import { pricingMeterEnabled, precoDoStatus } from "./messagePricing.js";
import { templatesEnabled } from "./templateParams.js";
import { optoutDiretoEnabled, pediuSaidaWhatsapp, tipoDaMensagemWhatsapp } from "../whatsapp/optout.js";
import { textFromMetaMessage } from "./masterReplies.js";
import { cloudAccountKeys, defaultWebhookSemaphore, isWhatsAppWebhookLimitsEnabled, type WebhookSemaphore } from "./webhookLimits.js";

export const WHATSAPP_CLOUD_PATH = "/api/webhooks/meta/whatsapp";
const APP = "whatsapp_cloud";
/** `tipo`: SIM/ENTRAR (1.10b-1) só vale para conta CLIENT; no mestre o item continua `message` (masterReplies). */
type Item = { waba: string; account: string; sender: string | null; kind: string; key: string; at: Date | null; optout?: boolean; tipo?: string };
const obj = (x: any): x is Record<string, any> => !!x && typeof x === "object" && !Array.isArray(x);
const id = (x: unknown): string | null => typeof x === "string" && /^[\x21-\x7e]{1,512}$/.test(x) ? x : null;
/**
 * 1.10b-2 (WHATSAPP_OPTOUT_DIRECT_ENABLED): "Parar promoções" da Meta vira item extra kind 'optout_meta'
 * (optout_candidate = true, mesma conta e remetente), além do item normal. Três sinais, todos sem texto livre:
 *  - mensagem type "button" cujo payload ou texto é o botão de saída de marketing ("Stop promotions" /
 *    "Parar promoções"); chave optout_meta:botao:<id da mensagem>;
 *  - status "failed" com o erro 131050 (a pessoa parou o marketing desta empresa); chave optout_meta:131050:<id>;
 *  - user_preferences com category marketing_messages e value stop; chave optout_meta:pref:<hash de wa_id e hora>.
 * Com a chave desligada nada disso é lido.
 *
 * FIX-cloud-sair: o texto da mensagem do contato passa por pediuSaidaWhatsapp, como no chip (evogoInbound.ts).
 * SAIR/PARAR/CANCELAR marca o próprio item `message` com optout_candidate = true (sem item extra, mesma chave
 * `message:<id>`, então webhook repetido não duplica), sempre, com qualquer chave: quem decide o que fazer é a
 * entrada (entradaMensagem.ts no chip do cliente; inbound.cycle.ts + masterReplies.ts no mestre). SIM e ENTRAR
 * ganham kind próprio só em conta CLIENT e só com a chave da 1.10b-1 (tipoDaMensagemWhatsapp). Texto nunca vai a log.
 */
const BOTOES_PARAR = new Set(["stop promotions", "parar promocoes"]);
const normalizarBotao = (v: unknown): string | null => typeof v === "string"
  ? v.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim()
  : null;
export function botaoPararPromocoes(event: unknown): boolean {
  if (!obj(event) || event.type !== "button" || !obj(event.button)) return false;
  return [event.button.payload, event.button.text].some(v => { const n = normalizarBotao(v); return !!n && BOTOES_PARAR.has(n); });
}
export const ERRO_META_PAROU_MARKETING = 131050;
export function erroParouMarketing(event: unknown): boolean {
  return obj(event) && event.status === "failed" && Array.isArray(event.errors)
    && event.errors.some((e: unknown) => obj(e) && Number(e.code) === ERRO_META_PAROU_MARKETING);
}
export function splitWhatsAppBody(body: unknown, opts: { optoutMeta?: boolean } = {}): { items: Item[]; invalidos: number } {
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
          const sender = id(kind === "message" ? event.from : event.recipient_id);
          const item: Item = { waba, account: phone!, sender, kind, key, at };
          if (kind === "message" && sender && obj(event)) {
            const texto = textFromMetaMessage(event);
            if (pediuSaidaWhatsapp(texto)) item.optout = true;
            else {
              const tipo = tipoDaMensagemWhatsapp(texto);
              if (tipo !== "message") item.tipo = tipo;
            }
          }
          items.push(item);
          if (opts.optoutMeta && sender) {
            if (kind === "message" && botaoPararPromocoes(event)) {
              items.push({ waba, account: phone!, sender, kind: "optout_meta", key: `optout_meta:botao:${providerId}`, at, optout: true });
            } else if (kind === "status" && erroParouMarketing(event)) {
              items.push({ waba, account: phone!, sender, kind: "optout_meta", key: `optout_meta:131050:${providerId}`, at, optout: true });
            }
          }
        }
      }
      if (opts.optoutMeta && Array.isArray(value.user_preferences)) {
        for (const pref of value.user_preferences) {
          const sender = obj(pref) ? id(pref.wa_id) : null;
          if (!sender || pref.category !== "marketing_messages" || pref.value !== "stop") continue;
          const seconds = Number(pref.timestamp), date = Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000) : null;
          const at = date && !Number.isNaN(date.getTime()) ? date : null;
          const h = createHash("sha256").update(`${sender}:${String(pref.timestamp ?? "")}`).digest("hex").slice(0, 32);
          items.push({ waba, account: phone!, sender, kind: "optout_meta", key: `optout_meta:pref:${h}`, at, optout: true });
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
      const { items, invalidos } = splitWhatsAppBody(req.body, { optoutMeta: optoutDiretoEnabled() });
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
export interface WhatsAppCloudSaveOptions {
  masterQualityHooks?: MasterQualityPostHooks;
}
function createSave(opts: WhatsAppCloudSaveOptions = {}) {
  return async function save(body: unknown, bytes: number, items: Item[], invalidos: number): Promise<number> {
  const masterMarketingAlerts: Array<{ orgId: string; accountId: string; name: string; language: string }> = [];
  const masterQualityPostActions: MasterQualityPostAction[] = [];
  const count = await prisma.$transaction(async tx => {
    const wabas = [...new Set(items.map(i => i.waba))];
    const accounts = wabas.length
      ? await tx.$queryRaw<Array<ChannelAccountRow & { waba_id: string; cloud_account_id: string }>>(
          Prisma.sql`SELECT c.id, c.external_id, c.client_id, c.organization_id, c.scope, c.meta_app_key, w.waba_id, w.id AS cloud_account_id FROM channel_accounts c JOIN whatsapp_cloud_accounts w ON w.channel_account_id = c.id WHERE c.channel = 'whatsapp' AND c.status = 'active' AND w.waba_id IN (${Prisma.join(wabas)})`,
        )
      : [];
    const [event] = await tx.$queryRaw<Array<{id: bigint}>>`INSERT INTO inbound_events (channel, meta_app_key, body, body_bytes) VALUES ('whatsapp', ${APP}, ${JSON.stringify(limparSegredos(cleanForPg(body)))}::jsonb, ${bytes}) RETURNING id`;
    let inserted = 0, sem_dono = 0;
    const insertedDedupeKeys = new Set<string>();
    for (let offset = 0; offset < items.length; offset += 500) {
      const values = items.slice(offset, offset + 500).map(i => {
        const candidates = accounts.filter(a => a.waba_id === i.waba && (i.account === i.waba || a.external_id === i.account) && a.meta_app_key === APP && ((a.scope === "MASTER" && a.organization_id) || (a.scope === "CLIENT" && a.client_id)));
        const owners = new Set(candidates.map(a => `${a.scope}:${a.organization_id}:${a.client_id ?? ""}`));
        const a = owners.size === 1 ? candidates[0] : undefined;
        const valid = !!a;
        if (!valid) sem_dono++;
        const scope = a?.scope === "MASTER" ? "MASTER" : a?.scope === "CLIENT" ? "CLIENT" : "UNKNOWN";
        return Prisma.sql`(${event.id}, 'whatsapp', ${a?.id ?? null}, ${i.account}, ${i.sender}, ${scope === "CLIENT" ? a?.client_id ?? null : null}, ${a?.organization_id ?? null}, ${scope}, ${scope === "CLIENT" && i.tipo ? i.tipo : i.kind}, ${i.key}, ${valid ? "recebido" : "ignorado"}, ${APP}, ${i.at}, ${valid && i.optout === true})`;
      });
      const insertedRows = await tx.$queryRaw<Array<{ dedupe_key: string }>>`INSERT INTO inbound_items (event_id, channel, channel_account_id, external_account_id, sender_external_id, client_id, organization_id, scope, kind, dedupe_key, state, meta_app_key, provider_at, optout_candidate) VALUES ${Prisma.join(values)} ON CONFLICT (channel, external_account_id, dedupe_key) DO NOTHING RETURNING dedupe_key`;
      inserted += insertedRows.length;
      for (const r of insertedRows) insertedDedupeKeys.add(r.dedupe_key);
    }
    if (pricingMeterEnabled() && !flag("WHATSAPP_CLOUD_WEBHOOK_DISABLED")) {
      // V3.13b: status repetido (outro webhook) não vira item novo; se ele traz o preço e a mensagem ainda não tem, grava aqui.
      for (const i of items) {
        if (i.kind !== "status" || insertedDedupeKeys.has(i.key)) continue;
        const chave = lerChaveStatus(i.key);
        const owners = accounts.filter(a => a.waba_id === i.waba && a.external_id === i.account && a.meta_app_key === APP && a.scope === "CLIENT" && a.client_id);
        if (!chave || owners.length !== 1) continue;
        const preco = precoDoStatus(body, { phoneNumberId: i.account, providerMessageId: chave.providerMessageId, estado: chave.estado });
        if (!preco) continue;
        const gravou = await gravarParDePreco(tx, { clientId: owners[0].client_id!, numberId: owners[0].id, providerMessageId: chave.providerMessageId }, preco);
        if (!gravou) {
          // mensagem ainda não existe: o item original, se não terminou, passa a ler este corpo (que traz o preço)
          await tx.$executeRaw`UPDATE inbound_items SET event_id = ${event.id} WHERE channel = 'whatsapp' AND external_account_id = ${i.account} AND dedupe_key = ${i.key} AND client_id = ${owners[0].client_id} AND state <> 'feito'`;
        }
      }
    }
    if (templatesEnabled() && !flag("WHATSAPP_CLOUD_WEBHOOK_DISABLED")) {
      const tplUpdates = extractTemplateWebhookUpdates(body);
      for (const u of tplUpdates) {
        const candidates = accounts.filter(
          a => a.waba_id === u.wabaId && a.meta_app_key === APP && ((a.scope === "MASTER" && a.organization_id) || (a.scope === "CLIENT" && a.client_id)),
        );
        const owners = new Set(candidates.map(a => `${a.scope}:${a.organization_id}:${a.client_id ?? ""}`));
        if (owners.size !== 1) continue;
        const ownerOrgId = candidates[0].organization_id!;
        const cloudIds = [...new Set(candidates.map(a => a.cloud_account_id))];
        // UPDATE atômico só no campo do evento (categoria OU situação/motivo), sem tocar synced_at nem missing_since.
        if (u.field === "template_category_update" && u.newCategory) {
          const updated = await tx.$queryRaw<Array<{ id: string; whatsapp_cloud_account_id: string }>>(Prisma.sql`
            UPDATE whatsapp_templates
               SET category = ${u.newCategory},
                   meta_template_id = COALESCE(meta_template_id, ${u.metaTemplateId}),
                   version = version + 1,
                   updated_at = now()
             WHERE organization_id = ${ownerOrgId}
               AND whatsapp_cloud_account_id IN (${Prisma.join(cloudIds)})
               AND name = ${u.name}
               AND language = ${u.language}
               AND category IS DISTINCT FROM ${u.newCategory}
             RETURNING id, whatsapp_cloud_account_id`);
          for (const row of updated) {
            logger.info(
              { tipo: "whatsapp_cloud_template_webhook_atualizado", accountId: row.whatsapp_cloud_account_id, field: u.field, templateName: u.name, language: u.language, category: u.newCategory },
              "Webhook WhatsApp: categoria do modelo atualizada",
            );
            if (masterGuardActive() && candidates[0].scope === "MASTER" && u.newCategory === "MARKETING") {
              masterMarketingAlerts.push({ orgId: ownerOrgId, accountId: row.whatsapp_cloud_account_id, name: u.name, language: u.language });
            }
          }
        } else if (u.field === "message_template_status_update" && u.newStatus) {
          const updated = await tx.$queryRaw<Array<{ id: string; whatsapp_cloud_account_id: string }>>(Prisma.sql`
            UPDATE whatsapp_templates
               SET status = ${u.newStatus},
                   status_reason = ${u.statusReason},
                   meta_template_id = COALESCE(meta_template_id, ${u.metaTemplateId}),
                   version = version + 1,
                   updated_at = now()
             WHERE organization_id = ${ownerOrgId}
               AND whatsapp_cloud_account_id IN (${Prisma.join(cloudIds)})
               AND name = ${u.name}
               AND language = ${u.language}
               AND (status IS DISTINCT FROM ${u.newStatus} OR status_reason IS DISTINCT FROM ${u.statusReason})
             RETURNING id, whatsapp_cloud_account_id`);
          for (const row of updated) {
            logger.info(
              { tipo: "whatsapp_cloud_template_webhook_atualizado", accountId: row.whatsapp_cloud_account_id, field: u.field, templateName: u.name, language: u.language, status: u.newStatus },
              "Webhook WhatsApp: situação do modelo atualizada",
            );
          }
        }
      }
    }
    if (masterQualityEnabled() && !flag("WHATSAPP_CLOUD_WEBHOOK_DISABLED")) {
      const qualityUpdates = extractPhoneQualityUpdates(body).filter(u => insertedDedupeKeys.has(u.dedupeKey));
      if (qualityUpdates.length) {
        const qualityWabas = [...new Set(qualityUpdates.map(u => u.wabaId))];
        // Busca todas as contas MASTER desses WABAs (ativas e não ativas) à parte para decidir pausa/alerta com segurança.
        const allMasterAccounts = await tx.$queryRaw<
          Array<{ id: string; external_id: string; organization_id: string | null; status: string; waba_id: string; cloud_account_id: string }>
        >(
          Prisma.sql`SELECT c.id, c.external_id, c.organization_id, c.status, w.waba_id, w.id AS cloud_account_id FROM channel_accounts c JOIN whatsapp_cloud_accounts w ON w.channel_account_id = c.id WHERE c.channel = 'whatsapp' AND c.scope = 'MASTER' AND c.meta_app_key = ${APP} AND w.waba_id IN (${Prisma.join(qualityWabas)})`,
        );
        for (const u of qualityUpdates) {
          const allMasters = allMasterAccounts.filter(
            a => a.waba_id === u.wabaId && !!a.organization_id && (!u.phoneNumberId || a.external_id === u.phoneNumberId),
          );
          const activeMasters = allMasters.filter(a => a.status === "active");
          if (allMasters.length === 1 && activeMasters.length === 1) {
            const target = activeMasters[0];
            const postAction = await applyMasterQualityUpdateTx(tx, {
              organizationId: target.organization_id!,
              cloudAccountId: target.cloud_account_id,
              update: u,
            });
            if (postAction) masterQualityPostActions.push(postAction);
          } else if (allMasters.length >= 2) {
            // 2+ contas MASTER no mesmo WABA (ativas ou inativas): alerta crítico sempre; pausa master.send em RED/FLAGGED/DOWNGRADE.
            const postAction = await applyMasterQualityAmbiguousTx(tx, {
              reason: "multiple_masters",
              wabaId: u.wabaId,
              candidateOrgIds: allMasters.map(a => a.organization_id!).filter(Boolean),
              candidateCount: allMasters.length,
              update: u,
            });
            masterQualityPostActions.push(postAction);
          } else if (allMasters.length === 1 && activeMasters.length === 0) {
            // WABA só com conta MASTER inativa (DECISAO PROVISÓRIA): alerta crítico, sem pausar master.send.
            const postAction = await applyMasterQualityAmbiguousTx(tx, {
              reason: "inactive_master",
              wabaId: u.wabaId,
              candidateOrgIds: allMasters.map(a => a.organization_id!).filter(Boolean),
              candidateCount: 1,
              update: u,
            });
            masterQualityPostActions.push(postAction);
          } else {
            // WABA sem nenhuma conta MASTER (ativa ou inativa): conta CLIENT ativa é ignorada; WABA desconhecido ou CLIENT inativa só gera log e aviso (nunca pausa).
            const wabaActiveAccounts = accounts.filter(a => a.waba_id === u.wabaId && a.meta_app_key === APP);
            if (wabaActiveAccounts.length > 0 && wabaActiveAccounts.every(a => a.scope === "CLIENT")) continue;
            masterQualityPostActions.push({
              kind: "unknown_waba",
              wabaId: u.wabaId,
              qualityRating: u.qualityRating,
              messagingLimit: u.messagingLimit,
              event: u.event,
            });
          }
        }
      }
    }
    logger.info({ tipo: "whatsapp_cloud_webhook", invalidos, sem_dono, gravados: inserted }, "Webhook WhatsApp recebido");
    if (!inserted && items.length && !invalidos) await tx.$executeRaw`DELETE FROM inbound_events WHERE id = ${event.id}`;
    return inserted;
  });
  if (masterMarketingAlerts.length) {
    try {
      const { alertOps } = await import("../ops/alertOps.js");
      for (const a of masterMarketingAlerts) {
        logger.warn(
          { tipo: "whatsapp_templates_reclassificado_marketing", accountId: a.accountId, templateName: a.name, language: a.language },
          "WhatsApp mestre: modelo reclassificado como MARKETING pelo webhook da Meta",
        );
        await alertOps(
          `master-marketing:${a.orgId}:${a.accountId}:${a.name}:${a.language}`,
          masterMarketingReclassifiedText(a.name, a.language),
        );
      }
    } catch (err) {
      logger.warn(
        { tipo: "whatsapp_templates_alerta_falhou", err: String((err as Error)?.message ?? err).slice(0, 120) },
        "WhatsApp mestre: falha ao avisar reclassificação pelo webhook",
      );
    }
  }
  if (masterQualityPostActions.length) {
    await dispatchMasterQualityPostActions(masterQualityPostActions, opts.masterQualityHooks);
  }
  return count;
};
}
const save = createSave();
export function whatsappCloudDeps(opts: WhatsAppCloudSaveOptions = {}): WhatsAppCloudDeps {
  return { enabled: () => process.env.WHATSAPP_CLOUD_WEBHOOK_ENABLED === "1", secrets: () => process.env.META_APP_SECRET_WHATSAPP?.trim() ? [process.env.META_APP_SECRET_WHATSAPP, process.env.META_APP_SECRET_WHATSAPP_PREV] : [], token: () => process.env.META_WEBHOOK_VERIFY_TOKEN_WHATSAPP, save: opts.masterQualityHooks ? createSave(opts) : save, limitsEnabled: isWhatsAppWebhookLimitsEnabled, semaphore: defaultWebhookSemaphore };
}
