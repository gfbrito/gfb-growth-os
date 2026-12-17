/**
 * IG.8/a: rotas do simulador de fluxos, publicação com hash normalizado e ativação.
 *
 * Chave AUTOMATIONS_SIMULATOR_ENABLED (desligada por padrão):
 * - Desligada: /simulate, /publish e /activate respondem 404 (nenhuma rota nova aberta).
 * - Ligada ("1"): /simulate roda em modo simulacao sem efeito real (OWNER, ADMIN ou GESTOR);
 *   /publish grava hash canônico; /activate (somente OWNER/ADMIN) recusa (409) se a versão
 *   (hash) ainda não foi simulada com sucesso.
 *
 * Escopo: orgScope (requireOrganization + filtro por organização/clientes) e clientResourceGuard.
 */
import { Router, type Request, type Response } from "express";
import { UserRole } from "@prisma/client";
import { denyAttendant } from "../middlewares/access.js";
import { orgScope, requireOrganization } from "../middlewares/orgScope.js";
import { requireRole } from "../middlewares/scope.js";
import {
  ativarFluxo,
  publicarVersaoFluxo,
  simularFluxo,
  type ErroOperacao,
  type SimulacaoContatoInput,
  type SimulacaoEventoInput,
  type SqlSimulacao,
} from "../modules/automations/index.js";
import type { Grafo } from "../modules/automations/graph.js";
import { lerTetoFluxo, MSG_TETO_FLUXO_INVALIDO, MSG_TETO_FLUXO_PAPEL, tetosDiariosOn } from "../modules/automations/tetoDiario.js";
import { sincronizarGatilho } from "../modules/automations/fluxosUi.js";
import { prisma } from "../services/db.js";
import { wrapAsyncRouter } from "../utils/asyncHandler.js";

/** "1" liga o simulador, publicação por hash e trava de ativação da IG.8/a. */
export function automationsSimulatorEnabled(): boolean {
  return process.env.AUTOMATIONS_SIMULATOR_ENABLED === "1";
}

export interface AutomationsRouteDeps {
  db: SqlSimulacao;
  now?: () => Date;
}

function responderErro(res: Response, r: ErroOperacao): void {
  res.status(r.status).json({
    error: r.error,
    code: r.code,
    ...(r.erros ? { erros: r.erros } : {}),
    ...(r.faltantes ? { faltantes: r.faltantes } : {}),
  });
}

function textoOpcional(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : undefined;
}

export function publishFlowHandler(deps: AutomationsRouteDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    if (!automationsSimulatorEnabled()) {
      res.status(404).json({ error: "Não encontrado", code: "NOT_FOUND" });
      return;
    }
    if (!requireOrganization(req, res)) return;

    const flowId = String(req.params.id ?? "").trim();
    const body = (req.body ?? {}) as { grafo?: unknown; tetoDiario?: unknown };
    if (!body.grafo || typeof body.grafo !== "object" || Array.isArray(body.grafo)) {
      res.status(400).json({ error: "Informe o grafo do fluxo para publicar.", code: "MISSING_GRAPH" });
      return;
    }
    // 4.8: teto por dia do fluxo, opcional; com a chave desligada o campo é ignorado (igual a antes).
    let tetoDiario: number | undefined;
    if (tetosDiariosOn() && body.tetoDiario !== undefined && body.tetoDiario !== null) {
      // Matriz de papéis (plano, IG.8/V3.1): GESTOR monta e simula, nunca mexe em teto.
      const papel = req.user?.role;
      if (papel !== UserRole.SUPER_ADMIN && papel !== UserRole.OWNER && papel !== UserRole.ADMIN) {
        res.status(403).json({ error: MSG_TETO_FLUXO_PAPEL, code: "FLOW_CAP_FORBIDDEN" });
        return;
      }
      const t = lerTetoFluxo(body.tetoDiario);
      if (t === null) {
        res.status(400).json({ error: MSG_TETO_FLUXO_INVALIDO, code: "FLOW_CAP_INVALID" });
        return;
      }
      tetoDiario = t;
    }

    const r = await publicarVersaoFluxo(deps.db, {
      flowId,
      grafo: body.grafo as Grafo,
      actorUserId: req.user!.id,
      agora: (deps.now ?? (() => new Date()))(),
      scope: orgScope(req),
      ...(tetoDiario !== undefined ? { tetoDiario } : {}),
    });
    if (!r.ok) {
      responderErro(res, r);
      return;
    }
    res.status(201).json(r);
  };
}

export function simulateFlowHandler(deps: AutomationsRouteDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    if (!automationsSimulatorEnabled()) {
      res.status(404).json({ error: "Não encontrado", code: "NOT_FOUND" });
      return;
    }
    if (denyAttendant(req, res, "simular automações")) return;
    if (!requireOrganization(req, res)) return;

    const flowId = String(req.params.id ?? "").trim();
    const body = (req.body ?? {}) as {
      versionId?: unknown;
      channelContactId?: unknown;
      contato?: unknown;
      texto?: unknown;
      tipoEvento?: unknown;
      eventos?: unknown;
    };

    const tipoEvento =
      body.tipoEvento === "comentario" || body.tipoEvento === "mensagem" ? body.tipoEvento : undefined;
    if (body.tipoEvento !== undefined && !tipoEvento) {
      res.status(400).json({ error: "Tipo de evento inválido. Use comentario ou mensagem.", code: "INVALID_EVENT_TYPE" });
      return;
    }
    if (body.contato !== undefined && (typeof body.contato !== "object" || body.contato === null || Array.isArray(body.contato))) {
      res.status(400).json({ error: "Dados do contato fictício inválidos.", code: "INVALID_CONTACT" });
      return;
    }
    if (body.eventos !== undefined && !Array.isArray(body.eventos)) {
      res.status(400).json({ error: "Lista de eventos inválida.", code: "INVALID_EVENTS" });
      return;
    }

    const r = await simularFluxo(deps.db, {
      flowId,
      versionId: textoOpcional(body.versionId),
      channelContactId: textoOpcional(body.channelContactId),
      contato: body.contato as SimulacaoContatoInput | undefined,
      texto: typeof body.texto === "string" ? body.texto : undefined,
      tipoEvento,
      eventos: body.eventos as SimulacaoEventoInput[] | undefined,
      actorUserId: req.user!.id,
      agora: (deps.now ?? (() => new Date()))(),
      scope: orgScope(req),
    });
    if (!r.ok) {
      responderErro(res, r);
      return;
    }
    res.json(r.resultado);
  };
}

export function activateFlowHandler(deps: AutomationsRouteDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    if (!automationsSimulatorEnabled()) {
      res.status(404).json({ error: "Não encontrado", code: "NOT_FOUND" });
      return;
    }
    if (!requireOrganization(req, res)) return;

    const flowId = String(req.params.id ?? "").trim();
    const body = (req.body ?? {}) as {
      versionId?: unknown;
      status?: unknown;
      motivo?: unknown;
    };
    const targetStatus = body.status === undefined ? undefined : (body.status as "no_ar" | "em_teste");

    const agora = (deps.now ?? (() => new Date()))();
    const r = await ativarFluxo(deps.db, {
      flowId,
      versionId: textoOpcional(body.versionId),
      targetStatus,
      actorUserId: req.user!.id,
      motivo: textoOpcional(body.motivo),
      exigirSimulacao: automationsSimulatorEnabled(),
      agora,
      scope: orgScope(req),
      // IG.9a: as palavras da versão ativada valem no gatilho, na mesma transação da ativação.
      aoAtivar:
        process.env.AUTOMATIONS_UI_ENABLED === "1"
          ? async (tx, c) => {
              const palavras = c.graph.gatilho?.palavras;
              if (Array.isArray(palavras) && palavras.length > 0) {
                await sincronizarGatilho(tx, { flowId: c.flowId, clientId: c.clientId, organizationId: c.organizationId, palavras, agora });
              }
            }
          : undefined,
    });
    if (!r.ok) {
      responderErro(res, r);
      return;
    }
    res.json(r);
  };
}

const defaultDeps: AutomationsRouteDeps = { db: prisma as unknown as SqlSimulacao };
const router = wrapAsyncRouter(Router());

router.use("/api/automations", (req, res, next) => {
  if (requireOrganization(req, res)) next();
});

router.post(
  "/api/automations/flows/:id/publish",
  requireRole(UserRole.OWNER, UserRole.ADMIN, UserRole.GESTOR),
  publishFlowHandler(defaultDeps),
);
router.post(
  "/api/automations/flows/:id/simulate",
  requireRole(UserRole.OWNER, UserRole.ADMIN, UserRole.GESTOR),
  simulateFlowHandler(defaultDeps),
);
router.post(
  "/api/automations/flows/:id/activate",
  requireRole(UserRole.OWNER, UserRole.ADMIN),
  activateFlowHandler(defaultDeps),
);

export const automationsRoutes = router;
