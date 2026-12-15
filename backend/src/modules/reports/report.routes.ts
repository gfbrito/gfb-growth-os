import { clientWhere, requireOrganization } from "../../middlewares/orgScope.js";
/**
 * Rotas internas do relatório v2 (aba Relatórios). Montadas em api.routes.ts, atrás do login.
 *
 *   GET    /api/reports/templates                  modelos da organização (cria os iniciais uma vez)
 *   POST   /api/reports/templates                  { nome, descricao?, layout }            (escrita)
 *   PUT    /api/reports/templates/:id              parcial                                 (escrita)
 *   DELETE /api/reports/templates/:id                                                      (escrita)
 *   GET    /api/reports/:clientId/config           ReportConfig (destinos do envio só para quem escreve)
 *   PUT    /api/reports/:clientId/config           parcial { secoes_visiveis?, layout?, envio? }  (escrita)
 *   POST   /api/reports/:clientId/aplicar-modelo   { templateId } → ReportConfig            (escrita)
 *   GET    /api/reports/:clientId/links            LinkDTO[]                               (escrita)
 *   POST   /api/reports/:clientId/links            { mes?, expira_dias? } → LinkDTO + url  (escrita)
 *   DELETE /api/reports/:clientId/links/:id        revoga                                  (escrita)
 *   POST   /api/reports/:clientId/enviar           { mes } → { enviados, erros }           (escrita)
 *   GET    /api/reports/:clientId/:mes/completo    ReportPayload
 *   GET    /api/reports/:clientId/thumb/:key       miniatura de criativo (thumb_key do payload)
 *
 * Modelos são da organização: o GESTOR lista/edita mesmo sem cliente vinculado (exceção em
 * enforceAccess, isOrgTemplatePathFor); CLIENT/COLLABORATOR só leem, pela regra do módulo reports.
 * Escrita = OWNER/ADMIN/GESTOR (canWriteReportNote). Além dos portões globais, cada rota com
 * :clientId confere aqui que o cliente é da organização do usuário e, para usuário restrito, que ele
 * tem o módulo reports nesse cliente (404 caso contrário).
 */
import { Router, type Request, type Response } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../../services/prisma.js";
import { wrapAsyncRouter } from "../../utils/asyncHandler.js";
import { rateLimit } from "../../middlewares/rateLimit.js";
import { canAccessClient, hasModule, isScopedUser } from "../../middlewares/access.js";
import { canWriteReportNote } from "../dashboard/reports.notes.js";
import { resolveReportMonth } from "../dashboard/dashboard.metrics.js";
import { logger } from "../../utils/logger.js";
import { configFromRow, defaultTemplates, envioToJson, parseLayout, validateConfigInput, validateTemplateInput, type TemplateInput } from "./report.config.js";
import { createReportLink, linkDTO, MAX_LINKS_ATIVOS, parseLinkInput } from "./report.links.js";
import { getReportPayload, loadReportConfig } from "./report.service.js";
import { scheduledMonthDue, sendReport } from "./report.send.js";
import { sendCreativeThumb } from "./report.public.js";
import type { ReportConfig, ReportTemplate } from "./report.types.js";

const router = wrapAsyncRouter(Router());

const fail = (res: Response, status: number, code: string, error: string) => {
  res.status(status).json({ error, code });
};

function requireWriter(req: Request, res: Response): boolean {
  if (canWriteReportNote(req.user?.role)) return true;
  fail(res, 403, "ACESSO_NEGADO", "Seu perfil só consulta o relatório.");
  return false;
}

/** Cliente da rota, já conferido para o usuário; null = já respondeu 404. */
async function clientOf(req: Request, res: Response): Promise<{ id: string; organizationId: string } | null> {
  const clientId = String(req.params.clientId || "");
  const user = req.user;
  if (!requireOrganization(req, res)) return null;
  const client = clientId ? await prisma.client.findFirst({ where: { AND: [{ id: clientId }, clientWhere(req)] }, select: { id: true, organizationId: true } }) : null;
  const ok =
    !!client &&
    !!user &&
    (!isScopedUser(user) || (canAccessClient(user, client.id) && hasModule(user, client.id, ["reports"])));
  if (!ok) {
    fail(res, 404, "NOT_FOUND", "Cliente não encontrado.");
    return null;
  }
  return client;
}

/** Quem só lê não vê os destinos do envio (telefones e e-mails). */
export function configForViewer(cfg: ReportConfig, podeEditar: boolean): ReportConfig {
  if (podeEditar) return cfg;
  return { ...cfg, envio: { ...cfg.envio, whatsapp: [], emails: [] } };
}

async function saveConfig(clientId: string, cfg: ReportConfig, userId: string | null, ultimoEnvioMes?: string | null): Promise<ReportConfig> {
  const data = {
    secoesVisiveis: cfg.secoes_visiveis,
    layout: cfg.layout ? (cfg.layout as unknown as Prisma.InputJsonValue) : Prisma.JsonNull,
    envio: envioToJson(cfg.envio) as Prisma.InputJsonValue,
    updatedBy: userId,
    ...(ultimoEnvioMes !== undefined ? { ultimoEnvioMes } : {}),
  };
  const row = await prisma.clientReportConfig.upsert({ where: { clientId }, create: { clientId, ...data }, update: data });
  return configFromRow(row);
}

// ---------------------------------------------------------------------------
// Modelos (antes das rotas com :clientId: "/api/reports/templates/..." não pode cair nelas)
// ---------------------------------------------------------------------------

const SEEDED_KEY = "reports.templatesSeeded";

function templateDTO(t: { id: string; nome: string; descricao: string | null; layout: unknown; updatedAt: Date }): ReportTemplate {
  const l = parseLayout(t.layout);
  return { id: t.id, nome: t.nome, descricao: t.descricao, layout: l.ok ? l.value : { versao: 1, blocos: [] }, atualizado_em: t.updatedAt.toISOString() };
}

/** Cria os modelos iniciais na primeira vez (marca em app_settings; apagar todos não os recria). */
async function seedTemplates(organizationId: string): Promise<void> {
  try {
    await prisma.$transaction(async (tx) => {
      await tx.appSetting.create({ data: { organizationId, key: SEEDED_KEY, value: { em: new Date().toISOString() } } });
      await tx.reportTemplate.createMany({
        data: defaultTemplates().map((t) => ({ organizationId, nome: t.nome, descricao: t.descricao, layout: t.layout as unknown as Prisma.InputJsonValue })),
      });
    });
  } catch (err) {
    if ((err as { code?: string })?.code !== "P2002") logger.warn({ err: (err as Error)?.message }, "Relatórios: falha ao criar modelos iniciais");
  }
}

function orgOf(req: Request, res: Response): string | null {
  const org = req.user?.organizationId;
  if (!org) fail(res, 403, "ACESSO_NEGADO", "Usuário sem organização.");
  return org ?? null;
}

router.get("/api/reports/templates", async (req: Request, res: Response) => {
  const org = orgOf(req, res);
  if (!org) return;
  const seeded = await prisma.appSetting.findUnique({ where: { organizationId_key: { organizationId: org, key: SEEDED_KEY } }, select: { key: true } });
  if (!seeded) await seedTemplates(org);
  const rows = await prisma.reportTemplate.findMany({ where: { organizationId: org }, orderBy: [{ nome: "asc" }, { createdAt: "asc" }], take: 200 });
  res.json({ modelos: rows.map(templateDTO), pode_editar: canWriteReportNote(req.user?.role) });
});

router.post("/api/reports/templates", async (req: Request, res: Response) => {
  const org = orgOf(req, res);
  if (!org || !requireWriter(req, res)) return;
  const v = validateTemplateInput(req.body);
  if (!v.ok) return fail(res, 400, "PARAMETRO_INVALIDO", v.error);
  if ((await prisma.reportTemplate.count({ where: { organizationId: org } })) >= 200) return fail(res, 409, "LIMITE", "Limite de 200 modelos atingido.");
  const row = await prisma.reportTemplate.create({
    data: { organizationId: org, nome: v.value.nome, descricao: v.value.descricao, layout: v.value.layout as unknown as Prisma.InputJsonValue, createdBy: req.user?.id ?? null },
  });
  res.status(201).json(templateDTO(row));
});

async function templateOf(req: Request, res: Response, org: string) {
  const row = await prisma.reportTemplate.findUnique({ where: { id: String(req.params.id || "") } });
  if (!row || row.organizationId !== org) {
    fail(res, 404, "NOT_FOUND", "Modelo não encontrado.");
    return null;
  }
  return row;
}

router.put("/api/reports/templates/:id", async (req: Request, res: Response) => {
  const org = orgOf(req, res);
  if (!org || !requireWriter(req, res)) return;
  const row = await templateOf(req, res, org);
  if (!row) return;
  const atual = templateDTO(row);
  const base: TemplateInput = { nome: atual.nome, descricao: atual.descricao, layout: atual.layout };
  const v = validateTemplateInput(req.body, base);
  if (!v.ok) return fail(res, 400, "PARAMETRO_INVALIDO", v.error);
  const up = await prisma.reportTemplate.update({
    where: { id: row.id },
    data: { nome: v.value.nome, descricao: v.value.descricao, layout: v.value.layout as unknown as Prisma.InputJsonValue },
  });
  res.json(templateDTO(up));
});

router.delete("/api/reports/templates/:id", async (req: Request, res: Response) => {
  const org = orgOf(req, res);
  if (!org || !requireWriter(req, res)) return;
  const row = await templateOf(req, res, org);
  if (!row) return;
  await prisma.reportTemplate.delete({ where: { id: row.id } });
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Configuração
// ---------------------------------------------------------------------------

router.get("/api/reports/:clientId/config", async (req: Request, res: Response) => {
  const c = await clientOf(req, res);
  if (!c) return;
  const podeEditar = canWriteReportNote(req.user?.role);
  res.json({ ...configForViewer(await loadReportConfig(c.id), podeEditar), pode_editar: podeEditar });
});

router.put("/api/reports/:clientId/config", async (req: Request, res: Response) => {
  const c = await clientOf(req, res);
  if (!c || !requireWriter(req, res)) return;
  const atual = await loadReportConfig(c.id);
  const v = validateConfigInput(req.body, atual);
  if (!v.ok) return fail(res, 400, "PARAMETRO_INVALIDO", v.error);
  // Ligar o envio depois do dia/hora deste mês não dispara o mês anterior na hora (use "Enviar agora");
  // o primeiro envio automático é o do próximo dia configurado.
  let ultimo: string | null | undefined;
  if (v.value.envio.ativo && !atual.envio.ativo) {
    const pendente = scheduledMonthDue(new Date(), { ...v.value.envio, ultimo_envio_mes: atual.envio.ultimo_envio_mes });
    if (pendente) ultimo = pendente;
  }
  const saved = await saveConfig(c.id, v.value, req.user?.id ?? null, ultimo);
  res.json({ ...saved, pode_editar: true });
});

router.post("/api/reports/:clientId/aplicar-modelo", async (req: Request, res: Response) => {
  const c = await clientOf(req, res);
  if (!c || !requireWriter(req, res)) return;
  const templateId = typeof req.body?.templateId === "string" ? req.body.templateId : "";
  const t = templateId ? await prisma.reportTemplate.findUnique({ where: { id: templateId } }) : null;
  if (!t || t.organizationId !== c.organizationId) return fail(res, 404, "NOT_FOUND", "Modelo não encontrado.");
  const l = parseLayout(t.layout);
  if (!l.ok) return fail(res, 409, "MODELO_INVALIDO", "Este modelo está com o layout inválido; edite-o antes de aplicar.");
  const atual = await loadReportConfig(c.id);
  const saved = await saveConfig(c.id, { ...atual, layout: l.value }, req.user?.id ?? null);
  res.json({ ...saved, pode_editar: true });
});

// ---------------------------------------------------------------------------
// Links públicos
// ---------------------------------------------------------------------------

const linkLimiter = rateLimit({ windowMs: 60_000, max: 20, key: (req) => `rep-link:${req.user?.id ?? ""}` });
const sendLimiter = rateLimit({ windowMs: 60_000, max: 5, key: (req) => `rep-send:${req.user?.id ?? ""}`, message: "Muitos envios seguidos. Aguarde um minuto." });

router.get("/api/reports/:clientId/links", async (req: Request, res: Response) => {
  const c = await clientOf(req, res);
  if (!c || !requireWriter(req, res)) return;
  const rows = await prisma.clientReportLink.findMany({ where: { clientId: c.id }, orderBy: { createdAt: "desc" }, take: 100 });
  const now = new Date();
  res.json({ links: rows.map((r) => linkDTO(r, now)) });
});

router.post("/api/reports/:clientId/links", linkLimiter, async (req: Request, res: Response) => {
  const c = await clientOf(req, res);
  if (!c || !requireWriter(req, res)) return;
  const now = new Date();
  const p = parseLinkInput(req.body, now);
  if (!p.ok) return fail(res, 400, "PARAMETRO_INVALIDO", p.error);
  const ativos = await prisma.clientReportLink.count({
    where: { clientId: c.id, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
  });
  if (ativos >= MAX_LINKS_ATIVOS) return fail(res, 409, "LIMITE", `Este cliente já tem ${MAX_LINKS_ATIVOS} links ativos; revogue algum antes.`);
  const { row, url } = await createReportLink({ clientId: c.id, mes: p.mes, expiraDias: p.expiraDias, origem: "manual", createdBy: req.user?.id ?? null, now });
  res.status(201).json(linkDTO(row, now, url));
});

router.delete("/api/reports/:clientId/links/:id", async (req: Request, res: Response) => {
  const c = await clientOf(req, res);
  if (!c || !requireWriter(req, res)) return;
  const row = await prisma.clientReportLink.findUnique({ where: { id: String(req.params.id || "") } });
  if (!row || row.clientId !== c.id) return fail(res, 404, "NOT_FOUND", "Link não encontrado.");
  const up = row.revokedAt ? row : await prisma.clientReportLink.update({ where: { id: row.id }, data: { revokedAt: new Date() } });
  res.json(linkDTO(up, new Date()));
});

// ---------------------------------------------------------------------------
// Envio manual
// ---------------------------------------------------------------------------

router.post("/api/reports/:clientId/enviar", sendLimiter, async (req: Request, res: Response) => {
  const c = await clientOf(req, res);
  if (!c || !requireWriter(req, res)) return;
  const rm = resolveReportMonth(req.body?.mes, new Date());
  if (!req.body?.mes || !rm.ok) return fail(res, 400, "PARAMETRO_INVALIDO", rm.ok ? "Informe o mês (AAAA-MM)." : rm.error);
  const r = await sendReport(c.id, rm.month, { origem: "manual", userId: req.user?.id ?? null });
  res.status(r.enviados.length ? 200 : 422).json(r);
});

// ---------------------------------------------------------------------------
// Relatório completo
// ---------------------------------------------------------------------------

// Miniatura dos criativos do relatório: quem só tem o módulo Relatórios não acessa /api/traffic/**.
router.get("/api/reports/:clientId/thumb/:key", async (req: Request, res: Response) => {
  const c = await clientOf(req, res);
  if (!c) return;
  res.setHeader("Cache-Control", "private, max-age=86400");
  await sendCreativeThumb(res, c.id, String(req.params.key || ""), () => fail(res, 404, "MIDIA_NAO_ENCONTRADA", "Miniatura não encontrada."));
});

router.get("/api/reports/:clientId/:mes/completo", async (req: Request, res: Response) => {
  const c = await clientOf(req, res);
  if (!c) return;
  const rm = resolveReportMonth(req.params.mes, new Date());
  if (!rm.ok) return fail(res, 400, "PARAMETRO_INVALIDO", rm.error);
  const payload = await getReportPayload(c.id, rm.month, { podeEditar: canWriteReportNote(req.user?.role) });
  res.setHeader("Cache-Control", "private, no-store");
  res.json(payload);
});

export const reportRoutes = router;
