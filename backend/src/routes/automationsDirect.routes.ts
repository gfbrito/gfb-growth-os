/**
 * IG.dm: rotas da caixa de Direct do Instagram por cliente (contrato: IG.dm-desenho.md, seção 4).
 *   GET  /api/automations/direct/status?clientId=
 *   GET  /api/automations/direct/conversations?clientId=&cursor=&limit=
 *   GET  /api/automations/direct/conversations/:id?clientId=
 *   GET  /api/automations/direct/conversations/:id/messages?clientId=&antes=&depois=&limit=
 *   POST /api/automations/direct/conversations/:id/messages?clientId=        { texto, pedidoId }
 *   POST /api/automations/direct/conversations/:id/read?clientId=
 *   POST /api/automations/direct/conversations/:id/automations/pause?clientId=   { pausar }
 *   POST /api/automations/direct/conversations/:id/optout/revoke?clientId=      { motivo }  (OWNER, ADMIN, SUPER_ADMIN)
 *   POST /api/automations/direct/sync?clientId=
 * Chave IG_DM_INBOX_ENABLED (desligada: 404 IG_DM_OFF antes de tudo). Módulo `automacoes` pelo enforceAccess
 * (/api/automations/*); cliente da organização pelo orgScope. Papéis: SUPER_ADMIN, OWNER, ADMIN, GESTOR e
 * COLLABORATOR (CLIENT fica fora: dado de pessoa). Nenhuma resposta traz token, page id ou IGSID.
 */
import { Router, type NextFunction, type Request, type Response } from "express";
import { UserRole } from "@prisma/client";
import { logger } from "../utils/logger.js";
import { requireOrganization, scopedClient } from "../middlewares/orgScope.js";
import { requireRole } from "../middlewares/scope.js";
import { prisma } from "../services/db.js";
import { wrapAsyncRouter } from "../utils/asyncHandler.js";
import {
  acharConversa, automacoesDe, cabecalho, definirPausa, depsEnvioPadrao, desfazerOptOut, enviarMensagem, LIMITE_LISTA_MAX,
  LIMITE_LISTA_PADRAO, LIMITE_MSG_MAX, LIMITE_MSG_PADRAO, lerMensagens, listarConversas, marcarLida, statusCaixa,
  type DepsEnvio, type Papel,
} from "../modules/instagram/dmCaixa.js";
import { podeSincronizar, rodadaBusca } from "../modules/instagram/dmBusca.js";
import { contasDaCaixa, type Db } from "../modules/instagram/dmProjecao.js";
import { dmCaixaLigada, PEDIDO_RE, textoDeEnvio } from "../modules/instagram/dmRegras.js";

export const CODIGO_DM_DESLIGADA = "IG_DM_OFF";

export interface DirectDeps {
  db: Db;
  envio: () => DepsEnvio;
  /** Busca imediata ("Atualizar agora"); sem await na resposta. */
  buscar: (contas: string[]) => Promise<unknown>;
  now: () => Date;
}

const defaultDeps: DirectDeps = {
  db: prisma,
  envio: depsEnvioPadrao,
  buscar: (contas) => rodadaBusca(undefined, contas),
  now: () => new Date(),
};

const naoEncontrado = (res: Response, error = "Não encontrado"): void => {
  res.status(404).json({ error, code: "NOT_FOUND" });
};

function chaveLigada(_req: Request, res: Response, next: NextFunction): void {
  if (!dmCaixaLigada()) {
    res.status(404).json({ error: "Não encontrado", code: CODIGO_DM_DESLIGADA });
    return;
  }
  next();
}

const PAPEIS_CAIXA = [UserRole.OWNER, UserRole.ADMIN, UserRole.GESTOR, UserRole.COLLABORATOR];

const papel = (req: Request): Papel => req.user!.role as Papel;
const clientIdDe = (req: Request): string => (typeof req.query.clientId === "string" ? req.query.clientId.trim() : "");

/** Cliente da query, da organização e do vínculo do usuário. Responde e devolve null se não. */
async function cliente(req: Request, res: Response): Promise<string | null> {
  if (!requireOrganization(req, res)) return null;
  const clientId = clientIdDe(req);
  if (!clientId) {
    res.status(400).json({ error: "Informe o cliente.", code: "MISSING_CLIENT" });
    return null;
  }
  if (!(await scopedClient(req, clientId))) {
    naoEncontrado(res, "Cliente não encontrado");
    return null;
  }
  return clientId;
}

function limite(v: unknown, padrao: number, max: number): number | null {
  if (v === undefined || v === "") return padrao;
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 ? Math.min(n, max) : null;
}

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/** Conversa do :id dentro do cliente da query (que passou por organização e vínculo). Responde e devolve null se não. */
async function conversaDe(db: Db, req: Request, res: Response) {
  const clientId = await cliente(req, res);
  if (!clientId) return null;
  const l = await acharConversa(db, clientId, String(req.params.id ?? ""));
  if (!l) {
    naoEncontrado(res, "Conversa não encontrada");
    return null;
  }
  return l;
}

export function createDirectRouter(deps: DirectDeps = defaultDeps): Router {
  const router = wrapAsyncRouter(Router());

  router.get("/api/automations/direct/status", chaveLigada, requireRole(...PAPEIS_CAIXA), async (req, res) => {
    const clientId = await cliente(req, res);
    if (!clientId) return;
    res.json(await statusCaixa(deps.db, clientId));
  });

  router.get("/api/automations/direct/conversations", chaveLigada, requireRole(...PAPEIS_CAIXA), async (req, res) => {
    const clientId = await cliente(req, res);
    if (!clientId) return;
    const lim = limite(req.query.limit, LIMITE_LISTA_PADRAO, LIMITE_LISTA_MAX);
    if (lim === null) {
      res.status(400).json({ error: "limit inválido", code: "LIMITE_INVALIDO" });
      return;
    }
    const r = await listarConversas(deps.db, { clientId, cursor: str(req.query.cursor), limite: lim, agora: deps.now() });
    if ("erro" in r) {
      res.status(400).json({ error: "Cursor inválido", code: "CURSOR_INVALIDO" });
      return;
    }
    res.json(r);
  });

  router.get("/api/automations/direct/conversations/:id", chaveLigada, requireRole(...PAPEIS_CAIXA), async (req, res) => {
    const l = await conversaDe(deps.db, req, res);
    if (!l) return;
    res.json(await cabecalho(deps.db, l, papel(req), deps.now()));
  });

  router.get("/api/automations/direct/conversations/:id/messages", chaveLigada, requireRole(...PAPEIS_CAIXA), async (req, res) => {
    const l = await conversaDe(deps.db, req, res);
    if (!l) return;
    const lim = limite(req.query.limit, LIMITE_MSG_PADRAO, LIMITE_MSG_MAX);
    if (lim === null) {
      res.status(400).json({ error: "limit inválido", code: "LIMITE_INVALIDO" });
      return;
    }
    const r = await lerMensagens(deps.db, l.id, { antes: str(req.query.antes), depois: str(req.query.depois), limite: lim });
    if ("erro" in r) {
      res.status(400).json({ error: "Cursor inválido", code: "CURSOR_INVALIDO" });
      return;
    }
    res.json(r);
  });

  router.post("/api/automations/direct/conversations/:id/messages", chaveLigada, requireRole(...PAPEIS_CAIXA), async (req, res) => {
    const l = await conversaDe(deps.db, req, res);
    if (!l) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const texto = textoDeEnvio(body.texto);
    const pedidoId = typeof body.pedidoId === "string" && PEDIDO_RE.test(body.pedidoId) ? body.pedidoId : null;
    if (!texto || !pedidoId) {
      res.status(422).json({ error: "Escreva uma mensagem de 1 a 1000 caracteres.", code: "TEXTO_INVALIDO" });
      return;
    }
    const r = await enviarMensagem(deps.db, l, { texto, pedidoId, userId: req.user!.id }, deps.envio());
    logger.info({ audit: "instagram.dm.envio", userId: req.user!.id, clientId: l.client_id, conversa: l.id, http: r.http }, "Caixa de Direct: envio da equipe");
    if ("code" in r) {
      res.status(r.http).json({ error: r.error, code: r.code, ...(r.mensagem ? { mensagem: r.mensagem } : {}) });
      return;
    }
    res.status(r.http).json({ mensagem: r.mensagem });
  });

  router.post("/api/automations/direct/conversations/:id/read", chaveLigada, requireRole(...PAPEIS_CAIXA), async (req, res) => {
    const l = await conversaDe(deps.db, req, res);
    if (!l) return;
    res.json(await marcarLida(deps.db, l, deps.now()));
  });

  router.post("/api/automations/direct/conversations/:id/automations/pause", chaveLigada, requireRole(...PAPEIS_CAIXA), async (req, res) => {
    const l = await conversaDe(deps.db, req, res);
    if (!l) return;
    const pausar = (req.body ?? {}).pausar;
    if (typeof pausar !== "boolean") {
      res.status(400).json({ error: "Informe se é para pausar ou retomar.", code: "INVALID_BODY" });
      return;
    }
    const agora = deps.now();
    await definirPausa(deps.db, l, pausar, agora);
    logger.info({ audit: "instagram.dm.pausa", userId: req.user!.id, clientId: l.client_id, conversa: l.id, pausar }, "Caixa de Direct: pausa do contato");
    const nova = await acharConversa(deps.db, l.client_id, l.id);
    res.json({ automacoes: await automacoesDe(deps.db, nova ?? l, papel(req), agora) });
  });

  router.post("/api/automations/direct/conversations/:id/optout/revoke", chaveLigada, requireRole(UserRole.OWNER, UserRole.ADMIN), async (req, res) => {
    const l = await conversaDe(deps.db, req, res);
    if (!l) return;
    const motivo = typeof (req.body ?? {}).motivo === "string" ? String(req.body.motivo).trim() : "";
    if (!motivo || motivo.length > 500) {
      res.status(400).json({ error: "Escreva o motivo (até 500 caracteres).", code: "INVALID_BODY" });
      return;
    }
    const agora = deps.now();
    const r = await desfazerOptOut(deps.db, l, { userId: req.user!.id, papel: papel(req), motivo, agora });
    if (!r.ok) {
      res.status(r.http).json({ error: r.error, code: r.code });
      return;
    }
    logger.info({ audit: "instagram.dm.optout_desfeito", userId: req.user!.id, clientId: l.client_id, conversa: l.id }, "Caixa de Direct: PARAR desfeito");
    res.json({ automacoes: await automacoesDe(deps.db, l, papel(req), agora) });
  });

  router.post("/api/automations/direct/sync", chaveLigada, requireRole(...PAPEIS_CAIXA), async (req, res) => {
    const clientId = await cliente(req, res);
    if (!clientId) return;
    const contas = (await contasDaCaixa(deps.db)).filter((c) => c.client_id === clientId).map((c) => c.id);
    if (!contas.length) {
      res.status(409).json({ error: "Caixa de Direct ainda não liberada para este cliente", code: "NAO_LIBERADA" });
      return;
    }
    if (!podeSincronizar(clientId, deps.now().getTime())) {
      res.status(429).json({ error: "Aguarde alguns segundos para atualizar de novo.", code: "AGUARDE" });
      return;
    }
    deps.buscar(contas).catch((err: unknown) => {
      logger.warn({ tipo: "instagram_dm_sync_falhou", clientId, erro: String((err as Error)?.name ?? "Error").slice(0, 40) }, "Caixa de Direct: atualizar agora falhou");
    });
    res.status(202).json({ agendada: true });
  });

  return router;
}

export const automationsDirectRoutes = createDirectRouter();
