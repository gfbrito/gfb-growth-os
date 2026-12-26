/**
 * IG.9a: rotas da tela de automações do Instagram (lista, criar, editar, desligar).
 * Publicar, simular e ativar são as da IG.8/a (automations.routes.ts).
 *
 * Chave AUTOMATIONS_UI_ENABLED (desligada por padrão), que também exige AUTOMATIONS_SIMULATOR_ENABLED
 * (ligar sem a trava de simulação não existe): desligada, as quatro rotas respondem 404.
 * Papéis: ler, qualquer usuário do cliente; criar e editar, OWNER, ADMIN e GESTOR; desligar, OWNER e ADMIN
 * (CLIENT e COLLABORATOR só leem, como no plano). Escopo: orgScope e cliente da própria organização.
 * IG.9c (mesma chave, só leitura):
 * IG.poll-ui (mesma chave, só leitura): GET /api/automations/instagram/midias?clientId= (posts recentes para o seletor do
 * gatilho), com os papéis de criar e editar.
 * - GET /api/automations/summary: só contadores (números e datas, nenhum dado de pessoa), por isso fica aberto a qualquer
 *   usuário do cliente, sem requireRole (decisão do coordenador); o teste confere que a resposta não traz dado de pessoa.
 * - GET /api/automations/contacts (?busca=&pagina=), /contacts/export (?busca=&parte=, partes de até 5000) e /contact-runs (?contactId=&pagina=):
 *   dados de pessoas, só OWNER, ADMIN e GESTOR.
 */
import { Router, type NextFunction, type Request, type Response } from "express";
import { UserRole } from "@prisma/client";
import { orgScope, requireOrganization, scopedClient } from "../middlewares/orgScope.js";
import { requireRole } from "../middlewares/scope.js";
import {
  criarFluxo,
  desligarFluxo,
  editarFluxo,
  listarFluxos,
  validarFormulario,
  type ResultadoGravacao,
} from "../modules/automations/fluxosUi.js";
import { listarMidiasRecentes, midiasDepsPadrao, type MidiasDeps } from "../modules/instagram/midiasRecentes.js";
import { modelosDoFluxo } from "../modules/whatsapp/modelosFluxo.js";
import { modelosMotorOn } from "../modules/automations/modeloMotor.js";
import { exportarContatos, historicoDoContato, listarContatos, resumoDaSemana } from "../modules/automations/leituraUi.js";
import type { SqlSimulacao } from "../modules/automations/index.js";
import { prisma } from "../services/db.js";
import { wrapAsyncRouter } from "../utils/asyncHandler.js";
import { automationsSimulatorEnabled } from "./automations.routes.js";

export function automationsUiEnabled(): boolean {
  return process.env.AUTOMATIONS_UI_ENABLED === "1" && automationsSimulatorEnabled();
}

export interface AutomationsUiDeps {
  db: SqlSimulacao;
  now?: () => Date;
  midias?: MidiasDeps;
}

/** Código do 404 das leituras novas quando a chave está desligada: a tela só esconde a seção por este código. */
export const CODIGO_CHAVE_DESLIGADA = "AUTOMATIONS_UI_OFF";
const chaveDesligada = (res: Response): void => {
  res.status(404).json({ error: "Não encontrado", code: CODIGO_CHAVE_DESLIGADA });
};

const naoEncontrado = (res: Response): void => {
  res.status(404).json({ error: "Não encontrado", code: "NOT_FOUND" });
};

function responder(res: Response, r: ResultadoGravacao, okStatus: number): void {
  if (r.ok) res.status(okStatus).json(r);
  else res.status(r.status).json({ error: r.error, code: r.code, ...(r.erros ? { erros: r.erros } : {}) });
}

export function listFlowsHandler(deps: AutomationsUiDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    if (!automationsUiEnabled()) return naoEncontrado(res);
    if (!requireOrganization(req, res)) return;
    const clientId = typeof req.query.clientId === "string" ? req.query.clientId.trim() : "";
    if (!clientId) {
      res.status(400).json({ error: "Informe o cliente.", code: "MISSING_CLIENT" });
      return;
    }
    if (!(await scopedClient(req, clientId))) {
      res.status(404).json({ error: "Cliente não encontrado", code: "NOT_FOUND" });
      return;
    }
    res.json({ fluxos: await listarFluxos(deps.db, orgScope(req), clientId) });
  };
}

export function createFlowHandler(deps: AutomationsUiDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    if (!automationsUiEnabled()) return naoEncontrado(res);
    if (!requireOrganization(req, res)) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const clientId = typeof body.clientId === "string" ? body.clientId.trim() : "";
    if (!clientId) {
      res.status(400).json({ error: "Informe o cliente.", code: "MISSING_CLIENT" });
      return;
    }
    const cliente = await scopedClient(req, clientId);
    if (!cliente) {
      res.status(404).json({ error: "Cliente não encontrado", code: "NOT_FOUND" });
      return;
    }
    const v = validarFormulario(body);
    if (!v.ok) {
      res.status(400).json({ error: v.erros.join(" "), code: "INVALID_FORM", erros: v.erros });
      return;
    }
    const r = await criarFluxo(deps.db, {
      clientId: cliente.id,
      organizationId: cliente.organizationId,
      form: v.valor,
      actorUserId: req.user!.id,
      agora: (deps.now ?? (() => new Date()))(),
      scope: orgScope(req),
    });
    responder(res, r, 201);
  };
}

export function updateFlowHandler(deps: AutomationsUiDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    if (!automationsUiEnabled()) return naoEncontrado(res);
    if (!requireOrganization(req, res)) return;
    const v = validarFormulario(req.body);
    if (!v.ok) {
      res.status(400).json({ error: v.erros.join(" "), code: "INVALID_FORM", erros: v.erros });
      return;
    }
    const r = await editarFluxo(deps.db, {
      flowId: String(req.params.id ?? "").trim(),
      form: v.valor,
      actorUserId: req.user!.id,
      agora: (deps.now ?? (() => new Date()))(),
      scope: orgScope(req),
    });
    responder(res, r, 200);
  };
}

export function deactivateFlowHandler(deps: AutomationsUiDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    if (!automationsUiEnabled()) return naoEncontrado(res);
    if (!requireOrganization(req, res)) return;
    const motivo = typeof (req.body as { motivo?: unknown } | undefined)?.motivo === "string" ? (req.body as { motivo: string }).motivo : undefined;
    const r = await desligarFluxo(deps.db, {
      flowId: String(req.params.id ?? "").trim(),
      motivo,
      actorUserId: req.user!.id,
      agora: (deps.now ?? (() => new Date()))(),
      scope: orgScope(req),
    });
    if (!r.ok) res.status(r.status).json({ error: r.error, code: r.code });
    else res.json(r);
  };
}

/**
 * 4.12: modelos aprovados do número oficial do fluxo (para o passo "enviar modelo" do editor).
 * Só com a chave dos modelos do motor (4.10); papéis iguais aos de montar e publicar (OWNER, ADMIN, GESTOR).
 */
export function flowTemplatesHandler(deps: AutomationsUiDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    if (!automationsUiEnabled() || !modelosMotorOn()) return naoEncontrado(res);
    if (!requireOrganization(req, res)) return;
    const r = await modelosDoFluxo(deps.db, orgScope(req), String(req.params.id ?? "").trim());
    if (!r) return naoEncontrado(res);
    res.json(r);
  };
}

/** Cliente da query, dentro do escopo; responde 400 ou 404 e devolve null quando não passa. */
async function clienteDaQuery(req: Request, res: Response): Promise<string | null> {
  if (!requireOrganization(req, res)) return null;
  const clientId = typeof req.query.clientId === "string" ? req.query.clientId.trim() : "";
  if (!clientId) {
    res.status(400).json({ error: "Informe o cliente.", code: "MISSING_CLIENT" });
    return null;
  }
  if (!(await scopedClient(req, clientId))) {
    res.status(404).json({ error: "Cliente não encontrado", code: "NOT_FOUND" });
    return null;
  }
  return clientId;
}

export function summaryHandler(deps: AutomationsUiDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    if (!automationsUiEnabled()) return chaveDesligada(res);
    const clientId = await clienteDaQuery(req, res);
    if (!clientId) return;
    res.json(await resumoDaSemana(deps.db, orgScope(req), clientId, (deps.now ?? (() => new Date()))()));
  };
}

export function contactsHandler(deps: AutomationsUiDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    if (!automationsUiEnabled()) return chaveDesligada(res);
    const clientId = await clienteDaQuery(req, res);
    if (!clientId) return;
    const p = await listarContatos(deps.db, orgScope(req), clientId, { busca: req.query.busca, pagina: req.query.pagina });
    res.json({ contatos: p.itens, total: p.total, pagina: p.pagina, porPagina: p.porPagina });
  };
}

export function contactsExportHandler(deps: AutomationsUiDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    if (!automationsUiEnabled()) return chaveDesligada(res);
    const clientId = await clienteDaQuery(req, res);
    if (!clientId) return;
    res.json(await exportarContatos(deps.db, orgScope(req), clientId, req.query.busca, { parte: req.query.parte }));
  };
}

export function contactRunsHandler(deps: AutomationsUiDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    if (!automationsUiEnabled()) return chaveDesligada(res);
    const clientId = await clienteDaQuery(req, res);
    if (!clientId) return;
    const contactId = typeof req.query.contactId === "string" ? req.query.contactId.trim() : "";
    if (!contactId) {
      res.status(400).json({ error: "Informe o contato.", code: "MISSING_CONTACT" });
      return;
    }
    const p = await historicoDoContato(deps.db, orgScope(req), clientId, contactId, { pagina: req.query.pagina });
    if (!p) {
      res.status(404).json({ error: "Contato não encontrado", code: "NOT_FOUND" });
      return;
    }
    res.json({ execucoes: p.itens, total: p.total, pagina: p.pagina, porPagina: p.porPagina });
  };
}

export function instagramMidiasHandler(deps: AutomationsUiDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    if (!automationsUiEnabled()) return naoEncontrado(res);
    if (!requireOrganization(req, res)) return;
    const clientId = typeof req.query.clientId === "string" ? req.query.clientId.trim() : "";
    if (!clientId) {
      res.status(400).json({ error: "Informe o cliente.", code: "MISSING_CLIENT" });
      return;
    }
    const cliente = await scopedClient(req, clientId);
    if (!cliente) {
      res.status(404).json({ error: "Cliente não encontrado", code: "NOT_FOUND" });
      return;
    }
    const r = await listarMidiasRecentes(deps.midias ?? midiasDepsPadrao(), { clientId: cliente.id, organizationId: cliente.organizationId });
    if (!r.ok) res.status(r.status).json({ error: r.error, code: r.code });
    else res.json({ midias: r.midias, semConta: r.semConta });
  };
}

/** Leituras da IG.9c: chave desligada responde 404 com código próprio, antes de qualquer checagem de papel. */
function leituraLigada(_req: Request, res: Response, next: NextFunction): void {
  if (!automationsUiEnabled()) return chaveDesligada(res);
  next();
}

/** 4.12: as duas chaves (tela e modelos) respondem 404 antes de qualquer checagem de papel. */
function modelosLigados(_req: Request, res: Response, next: NextFunction): void {
  if (!automationsUiEnabled() || !modelosMotorOn()) return naoEncontrado(res);
  next();
}

/** Chave desligada responde 404 antes de qualquer checagem de papel (nenhuma rota nova aparece). */
function chaveLigada(_req: Request, res: Response, next: NextFunction): void {
  if (!automationsUiEnabled()) return naoEncontrado(res);
  next();
}

const defaultDeps: AutomationsUiDeps = { db: prisma as unknown as SqlSimulacao };
const router = wrapAsyncRouter(Router());

router.get("/api/automations/flows", chaveLigada, listFlowsHandler(defaultDeps));
router.post("/api/automations/flows", chaveLigada, requireRole(UserRole.OWNER, UserRole.ADMIN, UserRole.GESTOR), createFlowHandler(defaultDeps));
router.put("/api/automations/flows/:id", chaveLigada, requireRole(UserRole.OWNER, UserRole.ADMIN, UserRole.GESTOR), updateFlowHandler(defaultDeps));
router.get("/api/automations/flows/:id/whatsapp-templates", modelosLigados, requireRole(UserRole.OWNER, UserRole.ADMIN, UserRole.GESTOR), flowTemplatesHandler(defaultDeps));
router.post("/api/automations/flows/:id/deactivate", chaveLigada, requireRole(UserRole.OWNER, UserRole.ADMIN), deactivateFlowHandler(defaultDeps));

router.get("/api/automations/instagram/midias", chaveLigada, requireRole(UserRole.OWNER, UserRole.ADMIN, UserRole.GESTOR), instagramMidiasHandler(defaultDeps));

router.get("/api/automations/summary", leituraLigada, summaryHandler(defaultDeps));
router.get("/api/automations/contacts", leituraLigada, requireRole(UserRole.OWNER, UserRole.ADMIN, UserRole.GESTOR), contactsHandler(defaultDeps));
router.get("/api/automations/contacts/export", leituraLigada, requireRole(UserRole.OWNER, UserRole.ADMIN, UserRole.GESTOR), contactsExportHandler(defaultDeps));
router.get("/api/automations/contact-runs", leituraLigada, requireRole(UserRole.OWNER, UserRole.ADMIN, UserRole.GESTOR), contactRunsHandler(defaultDeps));

export const automationsUiRoutes = router;
