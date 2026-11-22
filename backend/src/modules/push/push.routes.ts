/**
 * Web Push — API do painel (qualquer usuário logado; mensagens só OWNER/ADMIN e GESTOR nos seus clientes).
 *
 *   GET    /api/push/public-key                 → { publicKey }
 *   POST   /api/push/subscriptions              { subscription: { endpoint, keys: { p256dh, auth } }, deviceLabel? } → { id }
 *   DELETE /api/push/subscriptions              { endpoint } → { ok: true, removed }
 *   DELETE /api/push/subscriptions/:id          → { ok: true, removed }   (remover outro aparelho da lista)
 *   GET    /api/push/subscriptions              → { devices: [{ id, deviceLabel, createdAt, lastSuccessAt }] }
 *   GET    /api/push/preferences                → { events: { <evento disponível>: boolean }, clientIds: string[] | null, available: string[] }
 *   PUT    /api/push/preferences                { events, clientIds } → (mesmo formato do GET)
 *   POST   /api/push/test                       → { sent, failed }
 *   POST   /api/push/campaigns                  { title, body, url?, audience, sendAt? } → 201 { campaign }
 *   GET    /api/push/campaigns                  → { campaigns: CampaignDTO[] } (mais nova primeiro, até 100)
 *   POST   /api/push/campaigns/:id/cancel       → { campaign } (só "agendada")
 *   POST   /api/push/campaigns/preview-audience { audience } → { users, devices }
 */
import { Router, Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../../services/db.js";
import { wrapAsyncRouter } from "../../utils/asyncHandler.js";
import { rateLimit } from "../../middlewares/rateLimit.js";
import { isScopedUser, isUnrestrictedRole } from "../../middlewares/access.js";
import { getVapidKeys } from "./push.vapid.js";
import { availableEvents, isUniqueViolation, pushDisabled, sendToUser } from "./push.service.js";
import { pushUrls, deviceLabelFromUserAgent, parsePreferencesBody, parseSubscriptionBody, readClientIds, readEventPrefs, type PushEvent } from "./push.validation.js";
import { canManagePush, checkAudienceFor, loadAudienceMembers, parseAudience, resolveAudience, type Actor } from "./push.audience.js";
import { campaignDTO, dispatchCampaign, parseCampaignBody } from "./push.campaigns.js";

const router = wrapAsyncRouter(Router({ caseSensitive: true }));
export const MAX_DEVICES_PER_USER = 20;

const userKey = (p: string) => (req: Request) => (req.user?.id ? `${p}:${req.user.id}` : "");
const subLimiter = rateLimit({ windowMs: 60_000, max: 20, key: userKey("pushsub") });
const testLimiter = rateLimit({ windowMs: 60_000, max: 5, key: userKey("pushtest") });
const campaignLimiter = rateLimit({ windowMs: 60_000, max: 10, key: userKey("pushmsg") });

const bad = (res: Response, error: string, status = 400, code = "VALIDATION") => void res.status(status).json({ error, code });
const actorOf = (req: Request): Actor => req.user as unknown as Actor;

router.get("/api/push/public-key", async (_req: Request, res: Response) => {
  const k = await getVapidKeys().catch(() => null);
  if (!k) return bad(res, "Notificações indisponíveis no momento", 503, "PUSH_UNAVAILABLE");
  res.json({ publicKey: k.publicKey });
});

// ---------------------------------------------------------------------------
// Aparelhos
// ---------------------------------------------------------------------------

router.post("/api/push/subscriptions", subLimiter, async (req: Request, res: Response) => {
  const user = req.user!;
  const p = parseSubscriptionBody(req.body);
  if (!p.ok) return bad(res, p.error);
  const ua = String(req.get("user-agent") ?? "").slice(0, 300) || null;
  const label = p.value.deviceLabel ?? deviceLabelFromUserAgent(ua);
  // Upsert por endpoint: o mesmo aparelho com outro login passa a ser deste usuário
  const data = { userId: user.id, organizationId: user.organizationId ?? null, p256dh: p.value.p256dh, auth: p.value.auth, userAgent: ua, deviceLabel: label, failures: 0, lastError: null };
  const save = () => prisma.pushSubscription.upsert({ where: { endpoint: p.value.endpoint }, create: { endpoint: p.value.endpoint, ...data }, update: data, select: { id: true } });
  const row = await save().catch((err) => (isUniqueViolation(err) ? save() : Promise.reject(err)));
  // Teto de aparelhos: sai o mais antigo sem uso
  const all = await prisma.pushSubscription.findMany({ where: { userId: user.id }, orderBy: [{ lastSuccessAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }], select: { id: true } });
  if (all.length > MAX_DEVICES_PER_USER) {
    await prisma.pushSubscription.deleteMany({ where: { id: { in: all.slice(MAX_DEVICES_PER_USER).map((s) => s.id).filter((id) => id !== row.id) } } });
  }
  res.json({ id: row.id });
});

router.delete("/api/push/subscriptions", async (req: Request, res: Response) => {
  const endpoint = typeof req.body?.endpoint === "string" ? req.body.endpoint.trim() : "";
  if (!endpoint || endpoint.length > 2048) return bad(res, "Endereço de push inválido");
  let norm = endpoint;
  try {
    norm = new URL(endpoint).toString();
  } catch {
    /* compara como veio */
  }
  const r = await prisma.pushSubscription.deleteMany({ where: { userId: req.user!.id, endpoint: { in: [...new Set([endpoint, norm])] } } });
  res.json({ ok: true, removed: r.count });
});

router.delete("/api/push/subscriptions/:id", async (req: Request, res: Response) => {
  const r = await prisma.pushSubscription.deleteMany({ where: { id: String(req.params.id), userId: req.user!.id } });
  res.json({ ok: true, removed: r.count });
});

router.get("/api/push/subscriptions", async (req: Request, res: Response) => {
  const rows = await prisma.pushSubscription.findMany({
    where: { userId: req.user!.id },
    orderBy: { createdAt: "desc" },
    select: { id: true, deviceLabel: true, createdAt: true, lastSuccessAt: true },
  });
  res.json({ devices: rows.map((r) => ({ id: r.id, deviceLabel: r.deviceLabel, createdAt: r.createdAt.toISOString(), lastSuccessAt: r.lastSuccessAt?.toISOString() ?? null })) });
});

// ---------------------------------------------------------------------------
// Preferências
// ---------------------------------------------------------------------------

function prefsDTO(available: PushEvent[], events: unknown, clientIds: unknown) {
  const all = readEventPrefs(events);
  return { events: Object.fromEntries(available.map((e) => [e, all[e]])), clientIds: readClientIds(clientIds), available };
}

router.get("/api/push/preferences", async (req: Request, res: Response) => {
  const user = req.user!;
  const row = await prisma.pushPreference.findUnique({ where: { userId: user.id } });
  res.json(prefsDTO(availableEvents(user.role), row?.events ?? {}, row?.clientIds ?? null));
});

router.put("/api/push/preferences", async (req: Request, res: Response) => {
  const user = req.user!;
  const p = parsePreferencesBody(req.body);
  if (!p.ok) return bad(res, p.error);
  const available = availableEvents(user.role);
  // Só grava os eventos que o papel pode receber (os demais são ignorados)
  const events = Object.fromEntries(available.map((e) => [e, p.value.events[e]]));
  let clientIds = p.value.clientIds;
  if (clientIds) {
    if (isScopedUser(user)) {
      if (clientIds.some((c) => !Object.hasOwn(user.access!, c))) return bad(res, "Acesso negado a um dos clientes", 403, "CLIENT_ACCESS_DENIED");
    } else if (clientIds.length) {
      const found = await prisma.client.findMany({ where: { id: { in: clientIds }, organizationId: user.organizationId ?? "" }, select: { id: true } });
      const ok = new Set(found.map((c) => c.id));
      clientIds = clientIds.filter((c) => ok.has(c));
    }
  }
  const ids = clientIds ?? Prisma.DbNull;
  const row = await prisma.pushPreference.upsert({
    where: { userId: user.id },
    create: { userId: user.id, events, clientIds: ids },
    update: { events, clientIds: ids },
  });
  res.json(prefsDTO(available, row.events, row.clientIds));
});

router.post("/api/push/test", testLimiter, async (req: Request, res: Response) => {
  if (pushDisabled()) return res.json({ sent: 0, failed: 0, disabled: true });
  const r = await sendToUser(req.user!.id, {
    title: "Notificações ativadas ✅",
    body: "Pronto! Os avisos do Growth OS vão chegar neste aparelho.",
    url: pushUrls.notifications(),
    tag: "push-teste",
  }, { ttl: 600, urgency: "high" });
  res.json({ sent: r.sent, failed: r.failed });
});

// ---------------------------------------------------------------------------
// Mensagens manuais / agendadas
// ---------------------------------------------------------------------------

function requireManager(req: Request, res: Response): Actor | null {
  const a = actorOf(req);
  if (!canManagePush(a)) {
    bad(res, "Sem permissão para enviar notificações", 403, "PUSH_FORBIDDEN");
    return null;
  }
  return a;
}

router.post("/api/push/campaigns/preview-audience", async (req: Request, res: Response) => {
  const a = requireManager(req, res);
  if (!a) return;
  const p = parseAudience(req.body?.audience);
  if (!p.ok) return bad(res, p.error);
  const members = await loadAudienceMembers(a.organizationId!);
  const denied = checkAudienceFor(a, p.value, members);
  if (denied) return bad(res, denied, 403, "PUSH_FORBIDDEN");
  const users = resolveAudience(p.value, members);
  const devices = users.length ? await prisma.pushSubscription.count({ where: { userId: { in: users } } }) : 0;
  res.json({ users: users.length, devices });
});

router.post("/api/push/campaigns", campaignLimiter, async (req: Request, res: Response) => {
  const a = requireManager(req, res);
  if (!a) return;
  const p = parseCampaignBody(req.body, new Date());
  if (!p.ok) return bad(res, p.error);
  const members = await loadAudienceMembers(a.organizationId!);
  const denied = checkAudienceFor(a, p.value.audience, members);
  if (denied) return bad(res, denied, 403, "PUSH_FORBIDDEN");
  const row = await prisma.pushCampaign.create({
    data: {
      organizationId: a.organizationId!, createdBy: a.id, title: p.value.title, body: p.value.body, url: p.value.url,
      audience: p.value.audience as never, sendAt: p.value.sendAt ?? new Date(), status: "agendada",
    },
  });
  // Envio imediato: sai agora (o agendador pegaria no próximo minuto de qualquer forma)
  if (!p.value.sendAt) await dispatchCampaign(row.id);
  const fresh = (await prisma.pushCampaign.findUnique({ where: { id: row.id } })) ?? row;
  res.status(201).json({ campaign: campaignDTO(fresh, req.user!.name) });
});

router.get("/api/push/campaigns", async (req: Request, res: Response) => {
  const a = requireManager(req, res);
  if (!a) return;
  const rows = await prisma.pushCampaign.findMany({
    // GESTOR vê só as próprias
    where: { organizationId: a.organizationId!, ...(isUnrestrictedRole(a.role) ? {} : { createdBy: a.id }) },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  const ids = [...new Set(rows.map((r) => r.createdBy).filter((v): v is string => !!v))];
  const names = new Map((ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : []).map((u) => [u.id, u.name]));
  res.json({ campaigns: rows.map((r) => campaignDTO(r, r.createdBy ? names.get(r.createdBy) : null)) });
});

router.post("/api/push/campaigns/:id/cancel", async (req: Request, res: Response) => {
  const a = requireManager(req, res);
  if (!a) return;
  const id = String(req.params.id);
  const where = { id, organizationId: a.organizationId!, ...(isUnrestrictedRole(a.role) ? {} : { createdBy: a.id }) };
  const r = await prisma.pushCampaign.updateMany({ where: { ...where, status: "agendada" }, data: { status: "cancelada" } });
  const row = await prisma.pushCampaign.findFirst({ where });
  if (!row) return bad(res, "Mensagem não encontrada", 404, "NOT_FOUND");
  if (!r.count) return bad(res, "Só dá para cancelar mensagem agendada", 409, "NOT_SCHEDULED");
  res.json({ campaign: campaignDTO(row) });
});

export { router as pushRoutes };
