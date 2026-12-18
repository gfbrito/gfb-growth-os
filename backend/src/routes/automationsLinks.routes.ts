/**
 * IG.7b/2: link rastreado das automações do Instagram. Chave IG_FLOW_STEPS_V1B_ENABLED (desligada = 404 em tudo).
 *   GET /r/:token/:ref                         público: redireciona (302) para o destino gravado e conta o clique
 *                                              (automation_link_clicks). 404 com fluxo fora do ar, token desconhecido
 *                                              ou domínio tirado da lista. `/r/:token` (1 segmento) segue sendo o
 *                                              relatório público do SPA.
 *   GET    /api/automations/link-domains       lista de domínios liberados da organização (OWNER e ADMIN)
 *   POST   /api/automations/link-domains       { domain } acrescenta (OWNER e ADMIN da agência, sem restrição de cliente)
 *   DELETE /api/automations/link-domains/:id   tira da lista (o link com esse domínio passa a responder 404)
 * A lista é da organização (vale para todos os clientes dela); subdomínio do domínio liberado também vale.
 * SUPER_ADMIN passa no requireRole como em todo o painel (exceção global de scope.ts). O limite de 60 cliques por
 * minuto é por IP e por processo (rateLimit em memória), não somado entre réplicas.
 */
import { Router, type NextFunction, type Request, type Response } from "express";
import { UserRole } from "@prisma/client";
import { isScopedUser } from "../middlewares/access.js";
import { rateLimit } from "../middlewares/rateLimit.js";
import { requireRole } from "../middlewares/scope.js";
import { resolverClique } from "../modules/automations/linkRastreado.js";
import { dominioValido, ehEncurtador, normalizarDominio, passosV1bOn } from "../modules/automations/passosV1b.js";
import { genId, prisma } from "../services/db.js";
import { wrapAsyncRouter } from "../utils/asyncHandler.js";
import { logger } from "../utils/logger.js";

type Sql = Parameters<typeof resolverClique>[0];

export interface LinksDeps {
  db: Sql;
  now?: () => Date;
}

const naoEncontrado = (res: Response): void => {
  res.status(404).json({ error: "Não encontrado", code: "NOT_FOUND" });
};

const indisponivel = (res: Response): void => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.status(404).type("text/plain").send("Link indisponível.");
};

/** Chave desligada: 404 antes do limite por IP (desligada não conta pedido nem responde 429). */
export function linkLigado(_req: Request, res: Response, next: NextFunction): void {
  if (!passosV1bOn()) return indisponivel(res);
  next();
}

/**
 * Público: sem login. Nunca devolve o token, a execução ou o destino em erro; log só com o resultado. O caminho
 * (token, execução e assinatura) sai mascarado do log HTTP (redactReportPath) e do access log do nginx.
 */
export function cliqueHandler(deps: LinksDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    if (!passosV1bOn()) return indisponivel(res);
    const r = await resolverClique(deps.db, {
      token: String(req.params.token ?? ""),
      ref: String(req.params.ref ?? ""),
      agora: (deps.now ?? (() => new Date()))(),
      userAgent: req.headers["user-agent"],
      contar: req.method === "GET",
    });
    if (!r) return indisponivel(res);
    logger.info({ gravou: r.gravou }, "Link rastreado: clique");
    res.redirect(302, r.destino);
  };
}

function soAgencia(req: Request, res: Response, next: NextFunction): void {
  if (!passosV1bOn()) return naoEncontrado(res);
  if (isScopedUser(req.user as any)) {
    res.status(403).json({ error: "Apenas a agência (sem restrição de cliente) mantém a lista de domínios", code: "SCOPED_USER_DENIED" });
    return;
  }
  if (!req.user?.organizationId) {
    res.status(400).json({ error: "Organização necessária", code: "ORGANIZATION_REQUIRED" });
    return;
  }
  next();
}

export function listarDominiosHandler(deps: LinksDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    const dominios = await deps.db.$queryRaw<Array<{ id: string; domain: string; created_at: Date }>>`
      SELECT id, domain, created_at FROM automation_allowed_domains
      WHERE organization_id = ${req.user!.organizationId} ORDER BY domain`;
    res.json({ dominios: dominios.map((d) => ({ id: d.id, dominio: d.domain, criadoEm: d.created_at })) });
  };
}

export function criarDominioHandler(deps: LinksDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    const bruto = (req.body ?? {}).domain;
    if (!dominioValido(bruto)) {
      res.status(400).json({ error: "Informe só o domínio, como exemplo.com.br (sem https:// e sem caminho).", code: "INVALID_DOMAIN" });
      return;
    }
    const dominio = normalizarDominio(bruto);
    if (ehEncurtador(`https://${dominio}/`)) {
      res.status(400).json({ error: "Encurtador de link não entra na lista: use o domínio do destino final.", code: "SHORTENER_DOMAIN" });
      return;
    }
    const agora = (deps.now ?? (() => new Date()))();
    await deps.db.$executeRaw`
      INSERT INTO automation_allowed_domains (id, organization_id, domain, created_at)
      VALUES (${genId("ald")}, ${req.user!.organizationId}, ${dominio}, ${agora})
      ON CONFLICT (organization_id, domain) DO NOTHING`;
    const [d] = await deps.db.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM automation_allowed_domains WHERE organization_id = ${req.user!.organizationId} AND domain = ${dominio}`;
    res.status(201).json({ id: d?.id, dominio });
  };
}

export function removerDominioHandler(deps: LinksDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    const n = await deps.db.$executeRaw`
      DELETE FROM automation_allowed_domains WHERE id = ${String(req.params.id ?? "")} AND organization_id = ${req.user!.organizationId}`;
    if (!n) return naoEncontrado(res);
    res.json({ ok: true });
  };
}

const deps: LinksDeps = { db: prisma as unknown as Sql };
const router = wrapAsyncRouter(Router());
const limiteClique = rateLimit({ windowMs: 60_000, max: 60, key: (req) => `ig-link:${req.ip ?? ""}` });

router.get("/r/:token/:ref", linkLigado, limiteClique, cliqueHandler(deps));
router.get("/api/automations/link-domains", soAgencia, requireRole(UserRole.OWNER, UserRole.ADMIN), listarDominiosHandler(deps));
router.post("/api/automations/link-domains", soAgencia, requireRole(UserRole.OWNER, UserRole.ADMIN), criarDominioHandler(deps));
router.delete("/api/automations/link-domains/:id", soAgencia, requireRole(UserRole.OWNER, UserRole.ADMIN), removerDominioHandler(deps));

export const automationsLinksRoutes = router;
