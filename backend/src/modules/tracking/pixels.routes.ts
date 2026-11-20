/**
 * Pixels do site por cliente (ClientPixel, TRK-3): criar, editar, ativar/desativar e copiar o snippet.
 *
 *   GET   /api/clients/:id/pixels
 *   POST  /api/clients/:id/pixels               { pixelId, capiToken, testCode?, firePageView? }
 *   PATCH /api/clients/:id/pixels/:pixelRowId   { pixelId?, capiToken?, testCode?, isActive?, firePageView? }
 * firePageView (TRK-10, default true): false quando o site já tem o pixel base da Meta.
 *
 * Só OWNER/ADMIN (o access.ts já nega /api/clients/:id/* aos papéis restritos; aqui é a segunda trava).
 * O token CAPI nunca volta para a tela: só mascarado (••••1234). Ele é cifrado em repouso pela extensão
 * do Prisma (services/prisma.secrets.ts). Mudanças ficam em conversion_config_audits (sem o token).
 */
import { Router, type Request, type Response } from "express";
import { wrapAsyncRouter } from "../../utils/asyncHandler.js";
import { prisma } from "../../services/db.js";
import { isUnrestrictedRole } from "../../middlewares/access.js";
import { publicIngestStatus } from "../../middlewares/auth.js";
import { env } from "../../config/env.js";
import { generatePixelKey, maskToken, snippetTag, trackingBaseUrl } from "./tracking.ingest.js";

const router = wrapAsyncRouter(Router({ caseSensitive: true }));

const DATASET_RE = /^\d{5,25}$/;
const TEST_CODE_RE = /^[A-Za-z0-9_-]{1,50}$/;

type PixelRow = { id: string; pixelId: string; pixelKey: string; capiToken: string; testCode: string | null; isActive: boolean; firePageView: boolean; createdAt: Date };

/** Valida o corpo. `partial` = PATCH (campos ausentes ficam como estão). Pura. */
export function parsePixelInput(
  body: Record<string, unknown>,
  partial: boolean
): { ok: true; data: { pixelId?: string; capiToken?: string; testCode?: string | null; isActive?: boolean; firePageView?: boolean } } | { ok: false; error: string } {
  const data: { pixelId?: string; capiToken?: string; testCode?: string | null; isActive?: boolean; firePageView?: boolean } = {};
  if (body.pixelId !== undefined || !partial) {
    const v = typeof body.pixelId === "string" ? body.pixelId.trim() : typeof body.pixelId === "number" ? String(body.pixelId) : "";
    if (!DATASET_RE.test(v)) return { ok: false, error: "Id do pixel (dataset) inválido: só números, de 5 a 25 dígitos." };
    data.pixelId = v;
  }
  // Token: vazio no PATCH = manter o atual
  const tok = typeof body.capiToken === "string" ? body.capiToken.trim() : "";
  if (tok) {
    if (tok.length < 20 || tok.length > 500 || /\s/.test(tok)) return { ok: false, error: "Token da API de Conversões inválido." };
    data.capiToken = tok;
  } else if (!partial) {
    return { ok: false, error: "Informe o token da API de Conversões (gerado no Gerenciador de Eventos)." };
  }
  if (body.testCode !== undefined) {
    const t = typeof body.testCode === "string" ? body.testCode.trim() : "";
    if (t && !TEST_CODE_RE.test(t)) return { ok: false, error: "Código de teste inválido (ex.: TEST12345)." };
    data.testCode = t || null;
  }
  if (body.isActive !== undefined) {
    if (typeof body.isActive !== "boolean") return { ok: false, error: "isActive deve ser verdadeiro ou falso." };
    data.isActive = body.isActive;
  }
  if (body.firePageView !== undefined) {
    if (typeof body.firePageView !== "boolean") return { ok: false, error: "firePageView deve ser verdadeiro ou falso." };
    data.firePageView = body.firePageView;
  }
  return { ok: true, data };
}

function baseUrl(req: Request): string {
  const b = trackingBaseUrl({ PUBLIC_BASE_URL: process.env.PUBLIC_BASE_URL, API_BASE_URL: env.API_BASE_URL });
  // Em dev (localhost), a tela usa o domínio do próprio painel
  return /\/\/(localhost|127\.0\.0\.1)(:|$)/.test(b) ? `${req.protocol}://${req.get("host")}` : b;
}

function serialize(p: PixelRow, base: string, stats?: { lastEventAt: Date | null; events24h: number }) {
  return {
    id: p.id,
    pixelId: p.pixelId,
    pixelKey: p.pixelKey,
    capiTokenMasked: maskToken(p.capiToken),
    testCode: p.testCode,
    testCodeActive: !!p.testCode,
    isActive: p.isActive,
    firePageView: p.firePageView,
    createdAt: p.createdAt,
    snippetUrl: `${base}/s/${p.pixelKey}.js`,
    snippetTag: snippetTag(base, p.pixelKey),
    lastEventAt: stats?.lastEventAt ?? null,
    events24h: stats?.events24h ?? 0,
  };
}

/** Cliente da organização do usuário, só para OWNER/ADMIN. Responde o erro e devolve null. */
async function guard(req: Request, res: Response): Promise<{ id: string } | null> {
  if (!req.user || !isUnrestrictedRole(req.user.role)) {
    res.status(403).json({ error: "Apenas OWNER ou ADMIN configura o pixel do site.", code: "FORBIDDEN" });
    return null;
  }
  const client = await prisma.client.findFirst({
    where: { id: String(req.params.id), ...(req.user.organizationId ? { organizationId: req.user.organizationId } : {}) },
    select: { id: true },
  });
  if (!client) {
    res.status(404).json({ error: "Cliente não encontrado" });
    return null;
  }
  return client;
}

async function audit(req: Request, clientId: string, field: string, before: string | null, after: string | null) {
  await prisma.conversionConfigAudit.create({ data: { clientId, userId: req.user?.id ?? null, userName: req.user?.name ?? null, field, before, after } });
}

router.get("/api/clients/:id/pixels", async (req: Request, res: Response) => {
  const client = await guard(req, res);
  if (!client) return;
  const pixels = await prisma.clientPixel.findMany({ where: { clientId: client.id }, orderBy: { createdAt: "asc" } });
  const keys = pixels.map((p) => p.pixelKey);
  const since = new Date(Date.now() - 24 * 3600_000);
  const [last, recent] = keys.length
    ? await Promise.all([
        prisma.eventRaw.groupBy({ by: ["pixelKey"], where: { pixelKey: { in: keys } }, _max: { createdAt: true } }),
        prisma.eventRaw.groupBy({ by: ["pixelKey"], where: { pixelKey: { in: keys }, createdAt: { gte: since } }, _count: { _all: true } }),
      ])
    : [[], []];
  const base = baseUrl(req);
  res.json({
    pixels: pixels.map((p) =>
      serialize(p, base, {
        lastEventAt: last.find((l) => l.pixelKey === p.pixelKey)?._max.createdAt ?? null,
        events24h: recent.find((r) => r.pixelKey === p.pixelKey)?._count._all ?? 0,
      })
    ),
    // Coleta aberta? (grupo "tracking" de PUBLIC_INGEST_ENABLED)
    ingestOpen: publicIngestStatus().enabled.includes("tracking"),
  });
});

router.post("/api/clients/:id/pixels", async (req: Request, res: Response) => {
  const client = await guard(req, res);
  if (!client) return;
  const parsed = parsePixelInput(req.body ?? {}, false);
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.error, code: "INVALID_PIXEL" });
    return;
  }
  const d = parsed.data;
  const dup = await prisma.clientPixel.findFirst({ where: { clientId: client.id, pixelId: d.pixelId! }, select: { id: true } });
  if (dup) {
    res.status(409).json({ error: "Este pixel já está cadastrado para o cliente.", code: "PIXEL_EXISTS" });
    return;
  }
  const created = await prisma.clientPixel.create({
    data: { clientId: client.id, pixelId: d.pixelId!, capiToken: d.capiToken!, testCode: d.testCode ?? null, isActive: d.isActive ?? true, firePageView: d.firePageView ?? true, pixelKey: generatePixelKey() },
  });
  await audit(req, client.id, `pixel:${created.pixelId}`, null, `criado${created.testCode ? ` (código de teste ${created.testCode})` : ""}`);
  res.status(201).json({ pixel: serialize(created, baseUrl(req)) });
});

router.patch("/api/clients/:id/pixels/:pixelRowId", async (req: Request, res: Response) => {
  const client = await guard(req, res);
  if (!client) return;
  const existing = await prisma.clientPixel.findFirst({ where: { id: String(req.params.pixelRowId), clientId: client.id } });
  if (!existing) {
    res.status(404).json({ error: "Pixel não encontrado" });
    return;
  }
  const parsed = parsePixelInput(req.body ?? {}, true);
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.error, code: "INVALID_PIXEL" });
    return;
  }
  const d = parsed.data;
  if (d.pixelId && d.pixelId !== existing.pixelId) {
    const dup = await prisma.clientPixel.findFirst({ where: { clientId: client.id, pixelId: d.pixelId, id: { not: existing.id } }, select: { id: true } });
    if (dup) {
      res.status(409).json({ error: "Este pixel já está cadastrado para o cliente.", code: "PIXEL_EXISTS" });
      return;
    }
  }
  const updated = await prisma.clientPixel.update({ where: { id: existing.id }, data: d });
  const label = `pixel:${updated.pixelId}`;
  if (d.pixelId !== undefined && d.pixelId !== existing.pixelId) await audit(req, client.id, `${label}.pixelId`, existing.pixelId, d.pixelId);
  if (d.capiToken !== undefined) await audit(req, client.id, `${label}.capiToken`, maskToken(existing.capiToken), maskToken(d.capiToken));
  if (d.testCode !== undefined && d.testCode !== existing.testCode) await audit(req, client.id, `${label}.testCode`, existing.testCode, d.testCode);
  if (d.isActive !== undefined && d.isActive !== existing.isActive) await audit(req, client.id, `${label}.isActive`, String(existing.isActive), String(d.isActive));
  if (d.firePageView !== undefined && d.firePageView !== existing.firePageView) await audit(req, client.id, `${label}.firePageView`, String(existing.firePageView), String(d.firePageView));
  res.json({ pixel: serialize(updated, baseUrl(req)) });
});

export const pixelRoutes = router;
