/**
 * Link público do relatório, sem login (página /r/<token> do frontend):
 *   GET /api/public/reports/:token              ReportPayload (pode_editar=false) + { link: { mes_fixo, ultimo_mes_fechado } }
 *   GET /api/public/reports/:token/thumb/:key   miniatura de criativo do cliente do token
 *
 * Montado em server.ts DEPOIS do authUserMiddleware (que só lê a sessão, sem exigir) e ANTES do
 * requireApiAuth: assim req.user existe quando a equipe abre o link e a visita não é contada.
 * Token inválido, revogado, expirado ou de cliente inativo: o mesmo 404 genérico.
 * Todas as respostas: Cache-Control: no-store e X-Robots-Tag: noindex. Limite por IP.
 */
import { Router, type Request, type Response, type NextFunction } from "express";
import fs from "node:fs";
import { prisma } from "../../services/prisma.js";
import { wrapAsyncRouter } from "../../utils/asyncHandler.js";
import { rateLimit } from "../../middlewares/rateLimit.js";
import { logger } from "../../utils/logger.js";
import { thumbAbsolutePath } from "../traffic/traffic.media.js";
import { createViewDeduper, hashToken, lastClosedMonth, linkIsActive, resolvePublicMonth, shouldCountView, TOKEN_RE } from "./report.links.js";
import { getReportPayload } from "./report.service.js";

export const PUBLIC_REPORTS_PREFIX = "/api/public/reports";
const CREATIVE_KEY_RE = /^(video|image|creative):[A-Za-z0-9_.\-]{1,128}$/;
const ACCOUNT_RE = /^act_[0-9]{1,32}$/;

const router = wrapAsyncRouter(Router());

const payloadLimiter = rateLimit({ windowMs: 60_000, max: 30, key: (req) => `rep-pub:${req.ip ?? ""}` });
const thumbLimiter = rateLimit({ windowMs: 60_000, max: 300, key: (req) => `rep-pub-thumb:${req.ip ?? ""}` });
const takeView = createViewDeduper();

function headers(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
}

const notFound = (res: Response) => res.status(404).json({ error: "Relatório não encontrado ou link expirado.", code: "NOT_FOUND" });

async function activeLink(token: string, now: Date) {
  if (!TOKEN_RE.test(token)) return null;
  const link = await prisma.clientReportLink.findUnique({
    where: { tokenHash: hashToken(token) },
    select: { id: true, clientId: true, mes: true, expiresAt: true, revokedAt: true, client: { select: { isActive: true } } },
  });
  if (!link || !link.client.isActive || !linkIsActive(link, now)) return null;
  return link;
}

/** Tipo real pelo cabeçalho do arquivo (mesma regra da rota de miniatura do tráfego). */
function imageMime(abs: string): string | null {
  let fd: number | null = null;
  try {
    fd = fs.openSync(abs, "r");
    const b = Buffer.alloc(12);
    fs.readSync(fd, b, 0, 12, 0);
    if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
    if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
    if (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
    if (b.subarray(0, 3).toString("latin1") === "GIF") return "image/gif";
    return null;
  } catch {
    return null;
  } finally {
    if (fd != null) fs.closeSync(fd);
  }
}

router.get(`${PUBLIC_REPORTS_PREFIX}/:token`, headers, payloadLimiter, async (req: Request, res: Response) => {
  const now = new Date();
  const link = await activeLink(String(req.params.token || ""), now);
  if (!link) return notFound(res);
  const mes = resolvePublicMonth(link.mes, req.query.mes, now);
  if (!mes) return res.status(400).json({ error: "Mês indisponível neste link.", code: "PARAMETRO_INVALIDO" });

  let payload;
  try {
    payload = await getReportPayload(link.clientId, mes, { podeEditar: false });
  } catch (err) {
    logger.error({ linkId: link.id, mes, err: (err as Error)?.message }, "Relatório público: falha ao montar");
    return res.status(503).json({ error: "Não foi possível carregar o relatório agora. Tente de novo em instantes.", code: "INDISPONIVEL" });
  }

  if (shouldCountView(req.user, () => takeView(`${link.id}|${req.ip ?? ""}`))) {
    await prisma.clientReportLink
      .update({ where: { id: link.id }, data: { viewCount: { increment: 1 }, lastViewedAt: now } })
      .catch((err) => logger.warn({ linkId: link.id, err: (err as Error)?.message }, "Relatório público: falha ao contar visualização"));
  }
  res.json({ ...payload, pode_editar: false, link: { mes_fixo: link.mes !== null, ultimo_mes_fechado: lastClosedMonth(now) } });
});

router.get(`${PUBLIC_REPORTS_PREFIX}/:token/thumb/:key`, headers, thumbLimiter, async (req: Request, res: Response) => {
  const link = await activeLink(String(req.params.token || ""), new Date());
  if (!link) return notFound(res);
  await sendCreativeThumb(res, link.clientId, String(req.params.key || ""), () => notFound(res));
});

/**
 * Miniatura de criativo de um cliente. O payload manda thumb_key = "<conta>|<chave do criativo>"
 * (ver report.builder); aceita também só a chave. Usada pelo link público e pela aba interna
 * (quem só tem o módulo Relatórios não acessa /api/traffic/**).
 */
export async function sendCreativeThumb(res: Response, clientId: string, rawKey: string, onMissing: () => void): Promise<void> {
  const bar = rawKey.indexOf("|");
  const conta = bar > 0 ? rawKey.slice(0, bar) : null;
  const key = bar > 0 ? rawKey.slice(bar + 1) : rawKey;
  if (!CREATIVE_KEY_RE.test(key) || (conta !== null && !ACCOUNT_RE.test(conta))) return onMissing();
  const cr = await prisma.adsCreativeUnique.findFirst({
    where: { clientId, key, ...(conta ? { adAccountId: conta } : {}), thumbPath: { not: null } },
    select: { thumbPath: true },
  });
  if (!cr?.thumbPath) return onMissing();
  let abs: string;
  try {
    abs = thumbAbsolutePath(cr.thumbPath);
  } catch {
    return onMissing();
  }
  const mime = imageMime(abs);
  if (!mime) return onMissing();
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.type(mime);
  res.sendFile(abs, (err) => {
    if (err && !res.headersSent) onMissing();
  });
}

export const publicReportRoutes = router;
