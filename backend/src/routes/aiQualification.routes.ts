/**
 * 6.5/2: a agência dispara a qualificação por IA de leads de anúncio e acompanha o lote.
 *   POST /api/ai/qualification/batches            { clientId, leadIds? | filtro? }  enfileira um lote
 *   GET  /api/ai/qualification/batches/:loteId?clientId=   contagem do lote por estado
 *
 * Chave AI_LEAD_QUALIFY_UI_ENABLED (desligada por padrão): desligada, tudo responde 404 antes de qualquer checagem
 * (porta em app.ts). A fila em si exige AI_LEAD_QUALIFY_ENABLED e as chaves da 6.2 a 6.4; sem elas o pedido é recusado.
 * Papéis: OWNER, ADMIN e GESTOR, como quem aprova a sugestão (6.11). Escopo: organização e cliente liberado.
 * Só lead de anúncio (origin = ADS). A IA só sugere; nada muda no lead sem aprovação humana.
 */
import { Router, type NextFunction, type Request, type Response } from "express";
import { Prisma, UserRole } from "@prisma/client";
import { requireOrganization, scopedClient } from "../middlewares/orgScope.js";
import { isScopedUser } from "../middlewares/access.js";
import { requireRole } from "../middlewares/scope.js";
import { enfileirarQualificacao, resumoLote } from "../modules/ai/qualify.fila.js";
import { qualifyEnabled, qualifyPrereqsFaltando, qualifyUiEnabled, readQualifyConfig } from "../modules/ai/qualify.js";
import { prisma } from "../services/db.js";
import { wrapAsyncRouter } from "../utils/asyncHandler.js";

function chaveLigada(_req: Request, res: Response, next: NextFunction): void {
  if (!qualifyUiEnabled()) {
    res.status(404).json({ error: "Não encontrado", code: "NOT_FOUND" });
    return;
  }
  next();
}

const texto = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const ID_MAX = 64;

type Filtro = { temperature?: string; stage?: string; search?: string; tag?: string };

function lerFiltro(v: unknown): { ok: true; filtro: Filtro } | { ok: false; error: string } {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return { ok: false, error: "O filtro está em formato inválido." };
  const o = v as Record<string, unknown>;
  const origem = texto(o.origin);
  if (origem && origem !== "ALL" && origem !== "ADS") return { ok: false, error: "A qualificação vale só para lead de anúncio." };
  const f: Filtro = {};
  for (const k of ["temperature", "stage", "search", "tag"] as const) {
    const t = texto(o[k]);
    if (t.length > 200) return { ok: false, error: "O filtro está em formato inválido." };
    if (t && !(t === "ALL" && (k === "temperature" || k === "stage"))) f[k] = t;
  }
  return { ok: true, filtro: f };
}

export function dispararHandler() {
  return async (req: Request, res: Response): Promise<void> => {
    if (!requireOrganization(req, res)) return;
    const corpo = (req.body ?? {}) as { clientId?: unknown; leadIds?: unknown; filtro?: unknown };
    const clientId = texto(corpo.clientId);
    if (!clientId) { res.status(400).json({ error: "Informe o cliente.", code: "MISSING_CLIENT" }); return; }
    const cli = await scopedClient(req, clientId);
    if (!cli) { res.status(404).json({ error: "Cliente não encontrado", code: "NOT_FOUND" }); return; }
    if (!qualifyEnabled()) { res.status(409).json({ error: "A qualificação por IA ainda não está ligada.", code: "DISABLED" }); return; }
    if (qualifyPrereqsFaltando().length) { res.status(409).json({ error: "A qualificação por IA ainda não está pronta para rodar. Fale com o suporte.", code: "NOT_READY" }); return; }
    const config = readQualifyConfig();

    let leadIds: string[] | undefined;
    if (corpo.leadIds !== undefined && corpo.filtro !== undefined) {
      res.status(400).json({ error: "Escolha leads ou use o filtro, não os dois.", code: "INVALID_BODY" });
      return;
    }
    if (corpo.leadIds !== undefined) {
      if (!Array.isArray(corpo.leadIds) || corpo.leadIds.length === 0 || corpo.leadIds.some((x) => typeof x !== "string" || !x || x.length > ID_MAX)) {
        res.status(400).json({ error: "Escolha pelo menos um lead.", code: "INVALID_LEADS" });
        return;
      }
      leadIds = [...new Set(corpo.leadIds as string[])];
      if (leadIds.length > config.maxLeadsLote) { res.status(400).json({ error: `Escolha até ${config.maxLeadsLote} leads por lote.`, code: "LOTE_GRANDE" }); return; }
    } else if (corpo.filtro !== undefined) {
      const f = lerFiltro(corpo.filtro);
      if (!f.ok) { res.status(400).json({ error: f.error, code: "INVALID_FILTER" }); return; }
      const where: Prisma.LeadWhereInput = { clientId, origin: "ADS" };
      if (f.filtro.temperature) where.temperature = f.filtro.temperature;
      if (f.filtro.stage) where.stage = f.filtro.stage;
      if (f.filtro.tag) where.tags = { has: f.filtro.tag };
      if (f.filtro.search) {
        const q = f.filtro.search;
        where.OR = [
          { name: { contains: q, mode: "insensitive" } },
          { email: { contains: q, mode: "insensitive" } },
          { phone: { contains: q } },
          ...(isScopedUser(req.user) ? [] : [{ cpf: { contains: q } }]),
        ];
      }
      const rows = await prisma.lead.findMany({ where, select: { id: true }, orderBy: [{ createdAt: { sort: "desc", nulls: "last" } }, { id: "desc" }], take: config.maxLeadsLote + 1 });
      if (rows.length > config.maxLeadsLote) {
        res.status(400).json({ error: `O filtro tem mais de ${config.maxLeadsLote} leads de anúncio. Refine o filtro e tente de novo.`, code: "LOTE_GRANDE" });
        return;
      }
      if (rows.length === 0) { res.json({ loteId: null, enfileirados: 0, ignorados: 0 }); return; }
      leadIds = rows.map((r) => r.id);
    } else {
      res.status(400).json({ error: "Escolha leads ou use o filtro.", code: "INVALID_BODY" });
      return;
    }

    const r = await enfileirarQualificacao(prisma as never, { organizationId: cli.organizationId, clientId, leadIds, criadoPor: req.user!.id }, { config });
    if (r.ok) { res.status(202).json({ loteId: r.loteId, enfileirados: r.enfileirados, ignorados: r.ignorados }); return; }
    const status = r.code === "CLIENTE" ? 404 : r.code === "DISABLED" || r.code === "CANCELADO" ? 409 : 400;
    res.status(status).json({ error: r.error, code: r.code });
  };
}

export function resumoHandler() {
  return async (req: Request, res: Response): Promise<void> => {
    if (!requireOrganization(req, res)) return;
    const clientId = texto(req.query.clientId);
    if (!clientId) { res.status(400).json({ error: "Informe o cliente.", code: "MISSING_CLIENT" }); return; }
    if (!(await scopedClient(req, clientId))) { res.status(404).json({ error: "Cliente não encontrado", code: "NOT_FOUND" }); return; }
    const loteId = texto(req.params.loteId);
    if (!/^[0-9a-f-]{36}$/i.test(loteId)) { res.status(404).json({ error: "Lote não encontrado", code: "NOT_FOUND" }); return; }
    const estados = await resumoLote(prisma, clientId, loteId);
    const total = Object.values(estados).reduce((a, b) => a + b, 0);
    if (total === 0) { res.status(404).json({ error: "Lote não encontrado", code: "NOT_FOUND" }); return; }
    const emAndamento = (estados.na_fila ?? 0) + (estados.processando ?? 0);
    res.json({ loteId, total, estados, concluido: emAndamento === 0 });
  };
}

const router = wrapAsyncRouter(Router());
const papeis = requireRole(UserRole.OWNER, UserRole.ADMIN, UserRole.GESTOR);
router.post("/api/ai/qualification/batches", chaveLigada, papeis, dispararHandler());
router.get("/api/ai/qualification/batches/:loteId", chaveLigada, papeis, resumoHandler());

export const aiQualificationRoutes = router;
