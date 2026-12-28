/**
 * POST /api/traffic/:clientId/campanhas/status?conta=act_...
 * Corpo: { nivel: 'campanha'|'conjunto'|'anuncio', id, status: 'ACTIVE'|'PAUSED' }.
 *
 * Montado em server.ts logo depois de trafficRoutes: o middleware de cliente de traffic.routes.ts
 * (router.use(BASE, ...)) já rodou e validou login, organização e acesso ao cliente, deixando
 * res.locals.traffic preenchido. Sem ele, respondemos 404 (nunca seguimos sem a checagem).
 * Permissão: a mesma de editar as configurações do tráfego (podeEditar: admin/gestor; CLIENT nunca).
 */
import { Router } from "express";
import type { Request, Response, RequestHandler } from "express";
import { rateLimit } from "../../middlewares/rateLimit.js";
import { logger } from "../../utils/logger.js";
import { podeEditar } from "./traffic.routes.js";
import { alterarStatus, prismaStatusDeps } from "./traffic.write.js";
import type { NivelStatus, StatusAlvo, StatusDeps } from "./traffic.write.js";

export const STATUS_PATH = "/api/traffic/:clientId/campanhas/status";
const ACT_RE = /^act_\d{3,25}$/;
const NUM_ID_RE = /^\d{1,30}$/;
const NIVEIS: NivelStatus[] = ["campanha", "conjunto", "anuncio"];

interface TrafficLocals { clientId: string; organizationId?: string | null; contas: Array<{ id: string }>; fallback: { metaTokenOk: boolean } }

function fail(res: Response, status: number, code: string, error: string): void {
  res.status(status).json({ error, code });
}

function normAct(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  const id = /^\d+$/.test(s) ? `act_${s}` : s;
  return ACT_RE.test(id) ? id : null;
}

export function createTrafficWriteRoutes(deps: StatusDeps = prismaStatusDeps, opts: { maxPorMinuto?: number } = {}): Router {
  const router = Router();
  const somenteEditor: RequestHandler = (req, res, next) => {
    if (!podeEditar(req.user)) return fail(res, 403, "ACESSO_NEGADO", "Seu perfil não pode ligar ou desligar anúncios.");
    next();
  };
  // Trava contra cliques em sequência: no máximo 30 mudanças por minuto por usuário
  const limiter = rateLimit({
    windowMs: 60_000,
    max: opts.maxPorMinuto ?? 30,
    key: (req: Request) => `traffic-status:${req.user?.id ?? ""}`,
    code: "LIMITE_MUDANCAS",
    message: "Muitas mudanças em pouco tempo. Espere um minuto e tente de novo.",
  });

  router.post(STATUS_PATH, somenteEditor, limiter, async (req, res) => {
    try {
      const t = res.locals.traffic as TrafficLocals | undefined;
      if (!t || t.clientId !== String(req.params.clientId)) return fail(res, 404, "CLIENTE_NAO_ENCONTRADO", "Cliente não encontrado.");
      const conta = normAct(req.query.conta);
      if (!conta || !t.contas.some((c) => c.id === conta)) return fail(res, 404, "CONTA_NAO_ENCONTRADA", "Conta de anúncios não vinculada a este cliente.");
      const b = req.body;
      if (!b || typeof b !== "object" || Array.isArray(b)) return fail(res, 400, "CORPO_INVALIDO", "Corpo inválido.");
      if (!NIVEIS.includes(b.nivel)) return fail(res, 400, "PARAMETRO_INVALIDO", "Nível inválido (campanha, conjunto ou anuncio).");
      const id = typeof b.id === "string" || typeof b.id === "number" ? String(b.id) : "";
      if (!NUM_ID_RE.test(id)) return fail(res, 400, "PARAMETRO_INVALIDO", "Id inválido.");
      if (b.status !== "ACTIVE" && b.status !== "PAUSED") return fail(res, 400, "PARAMETRO_INVALIDO", "Status inválido (ACTIVE ou PAUSED).");
      if (!t.fallback.metaTokenOk) return fail(res, 409, "TOKEN_INVALIDO", "O acesso à Meta deste cliente está ausente ou inválido. Reconecte no cadastro do cliente.");
      const r = await alterarStatus(deps, {
        clientId: t.clientId, conta, userId: req.user?.id ?? null, nivel: b.nivel as NivelStatus, id, status: b.status as StatusAlvo,
        organizationId: t.organizationId ?? null, actorRole: req.user?.role ?? null, requestId: req.reqId ?? null,
      });
      if (!r.ok) return fail(res, r.http, r.code, r.error);
      res.json(r.body);
    } catch (e) {
      logger.error({ err: String((e as Error)?.message ?? e).slice(0, 300) }, "[traffic] erro ao ligar/desligar");
      fail(res, 500, "ERRO_INTERNO", "Não foi possível alterar o status agora. Tente de novo.");
    }
  });
  return router;
}

export const trafficWriteRoutes: Router = createTrafficWriteRoutes();
