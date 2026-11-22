/**
 * Regras de alerta personalizadas (push_rules): CRUD e teste.
 *
 * Quem pode: OWNER/ADMIN/SUPER_ADMIN (toda a organização) e GESTOR (só regras de clientes que acessa);
 * CLIENT/COLLABORATOR nunca (403 PUSH_FORBIDDEN). Destinatários conferidos por checkAudienceFor.
 */
import { Router, Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../../services/db.js";
import { wrapAsyncRouter } from "../../utils/asyncHandler.js";
import { rateLimit } from "../../middlewares/rateLimit.js";
import { actorHasClient, canManagePush, checkAudienceFor, loadAudienceMembers, type Actor, type Audience } from "./push.audience.js";
import { sendToUsers } from "./push.service.js";
import {
  RULE_CLIENT_SELECT, RULE_SEND_OPTS, buildRulePayload, effectiveWindow, evaluateRuleNow, formatMetricValue, isRuleMetric, parseRuleBody,
  prismaRuleData, type RuleClient, type RuleInput, type RuleMetric,
} from "./push.rules.js";

const router = wrapAsyncRouter(Router({ caseSensitive: true }));
const BASE = "/api/push/rules";

const testLimiter = rateLimit({ windowMs: 60_000, max: 10, key: (req) => (req.user?.id ? `pushrule:${req.user.id}` : "") });

const actorOf = (req: Request): Actor | null => (req.user ? (req.user as unknown as Actor) : null);
const bad = (res: Response, error: string) => res.status(400).json({ error, code: "VALIDATION" });

function guard(req: Request, res: Response): Actor | null {
  const a = actorOf(req);
  if (!a || !canManagePush(a)) {
    res.status(403).json({ error: "Sem permissão para gerenciar alertas personalizados", code: "PUSH_FORBIDDEN" });
    return null;
  }
  return a;
}

const RULE_SELECT = {
  id: true, organizationId: true, createdBy: true, clientId: true, name: true, metric: true, operator: true, threshold: true, window: true,
  enabled: true, recipients: true, cooldownHours: true, lastFiredAt: true, lastValue: true, lastCheckedAt: true, createdAt: true,
  client: { select: RULE_CLIENT_SELECT },
} as const;

type RuleRecord = {
  id: string; organizationId: string; createdBy: string | null; clientId: string; name: string; metric: string; operator: string;
  threshold: number; window: string | null; enabled: boolean; recipients: unknown; cooldownHours: number; lastFiredAt: Date | null;
  lastValue: number | null; lastCheckedAt: Date | null; createdAt: Date; client: RuleClient;
};

function dto(r: RuleRecord) {
  return {
    id: r.id,
    clientId: r.clientId,
    clientName: r.client.tradeName || r.client.name,
    name: r.name,
    metric: r.metric,
    operator: r.operator,
    threshold: r.threshold,
    window: r.window,
    enabled: r.enabled,
    recipients: (r.recipients ?? null) as Audience | null,
    cooldownHours: r.cooldownHours,
    lastFiredAt: r.lastFiredAt?.toISOString() ?? null,
    lastValue: r.lastValue,
    lastCheckedAt: r.lastCheckedAt?.toISOString() ?? null,
    createdBy: r.createdBy,
    createdAt: r.createdAt.toISOString(),
  };
}

async function findRule(a: Actor, id: string): Promise<RuleRecord | null> {
  const r = (await prisma.pushRule.findFirst({ where: { id, organizationId: a.organizationId! }, select: RULE_SELECT })) as RuleRecord | null;
  if (!r || !actorHasClient(a, r.clientId)) return null;
  return r;
}

/** Cliente da organização e ao alcance do autor; recipients permitidos. Devolve o erro ou null. */
async function checkTargets(a: Actor, clientId: string, recipients: Audience | null | undefined): Promise<{ status: number; error: string } | null> {
  const c = await prisma.client.findFirst({ where: { id: clientId, organizationId: a.organizationId! }, select: { id: true } });
  if (!c || !actorHasClient(a, clientId)) return { status: 403, error: "Acesso negado a este cliente" };
  if (recipients) {
    const err = checkAudienceFor(a, recipients, await loadAudienceMembers(a.organizationId!));
    if (err) return { status: 403, error: err };
  }
  return null;
}

router.get(BASE, async (req: Request, res: Response) => {
  const a = guard(req, res);
  if (!a) return;
  const rows = (await prisma.pushRule.findMany({ where: { organizationId: a.organizationId! }, select: RULE_SELECT, orderBy: { createdAt: "desc" } })) as RuleRecord[];
  res.json({ rules: rows.filter((r) => actorHasClient(a, r.clientId)).map(dto) });
});

router.post(BASE, async (req: Request, res: Response) => {
  const a = guard(req, res);
  if (!a) return;
  const p = parseRuleBody(req.body, false);
  if (!p.ok) return void bad(res, p.error);
  const v = p.value as RuleInput;
  const deny = await checkTargets(a, v.clientId, v.recipients);
  if (deny) return void res.status(deny.status).json({ error: deny.error, code: "PUSH_FORBIDDEN" });
  const row = (await prisma.pushRule.create({
    data: {
      organizationId: a.organizationId!, createdBy: a.id, clientId: v.clientId, name: v.name, metric: v.metric, operator: v.operator,
      threshold: v.threshold, window: effectiveWindow(v.metric, v.window), enabled: v.enabled, cooldownHours: v.cooldownHours,
      ...(v.recipients ? { recipients: v.recipients as object } : {}),
    },
    select: RULE_SELECT,
  })) as RuleRecord;
  res.status(201).json({ rule: dto(row) });
});

router.put(`${BASE}/:id`, async (req: Request, res: Response) => {
  const a = guard(req, res);
  if (!a) return;
  const cur = await findRule(a, String(req.params.id));
  if (!cur) return void res.status(404).json({ error: "Regra não encontrada", code: "NOT_FOUND" });
  const p = parseRuleBody(req.body, true);
  if (!p.ok) return void bad(res, p.error);
  const v = p.value;
  if (v.clientId !== undefined || v.recipients) {
    const deny = await checkTargets(a, v.clientId ?? cur.clientId, v.recipients);
    if (deny) return void res.status(deny.status).json({ error: deny.error, code: "PUSH_FORBIDDEN" });
  }
  const metric = (v.metric ?? cur.metric) as RuleMetric;
  const data: Record<string, unknown> = {};
  for (const k of ["clientId", "name", "metric", "operator", "threshold", "enabled", "cooldownHours"] as const) if (v[k] !== undefined) data[k] = v[k];
  if (v.window !== undefined || v.metric !== undefined) data.window = effectiveWindow(metric, v.window !== undefined ? v.window : cur.window);
  // Json? nulo no Prisma é Prisma.DbNull (null = só quem criou)
  if (v.recipients !== undefined) data.recipients = v.recipients === null ? Prisma.DbNull : v.recipients;
  const row = (await prisma.pushRule.update({ where: { id: cur.id }, data: data as never, select: RULE_SELECT })) as RuleRecord;
  res.json({ rule: dto(row) });
});

router.delete(`${BASE}/:id`, async (req: Request, res: Response) => {
  const a = guard(req, res);
  if (!a) return;
  const cur = await findRule(a, String(req.params.id));
  if (!cur) return void res.status(404).json({ error: "Regra não encontrada", code: "NOT_FOUND" });
  await prisma.pushRule.deleteMany({ where: { id: cur.id } });
  res.json({ ok: true });
});

router.post(`${BASE}/:id/test`, testLimiter, async (req: Request, res: Response) => {
  const a = guard(req, res);
  if (!a) return;
  const cur = await findRule(a, String(req.params.id));
  if (!cur) return void res.status(404).json({ error: "Regra não encontrada", code: "NOT_FOUND" });
  if (!isRuleMetric(cur.metric)) return void bad(res, "Métrica inválida");
  const now = new Date();
  const { value, wouldFire } = await evaluateRuleNow(cur, prismaRuleData, now);
  const formatted = formatMetricValue(cur.metric, value);
  if (req.query.send !== "1") return void res.json({ value, wouldFire, formatted });
  const payload = buildRulePayload({ ...cur, metric: cur.metric }, cur.client.tradeName || cur.client.name, value ?? 0);
  if (value === null) payload.body = `${cur.client.tradeName || cur.client.name}: sem dado para esta métrica agora (teste)`;
  const r = await sendToUsers([a.id], payload, RULE_SEND_OPTS);
  res.json({ value, wouldFire, formatted, sent: r.sent, failed: r.failed });
});

export const pushRulesRoutes = router;
