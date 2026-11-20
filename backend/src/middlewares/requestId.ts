import { randomBytes } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import type { Logger } from "pino";
import { logger } from "../utils/logger.js";

declare global {
  namespace Express {
    interface Request {
      /** Id da requisição: vem do X-Request-Id do nginx (ou gerado aqui). Aparece em todo log dela. */
      reqId: string;
      /** Logger filho do pino com `reqId` já vinculado. */
      log: Logger;
    }
  }
}

export const REQUEST_ID_HEADER = "X-Request-Id";
/** Aceita só o que cabe no formato do nginx ($request_id, hex) e ids curtos: nada de quebra de linha ou texto livre no log. */
const VALID_REQUEST_ID = /^[A-Za-z0-9-]{1,64}$/;

/** Devolve o id recebido se for válido; senão gera um novo (16 caracteres hex). */
export function resolveRequestId(incoming: string | string[] | undefined): string {
  if (typeof incoming === "string" && VALID_REQUEST_ID.test(incoming)) return incoming;
  return randomBytes(8).toString("hex");
}

/**
 * Correlação de logs: define req.reqId, req.log (filho com reqId) e devolve o
 * X-Request-Id na resposta. Deve ser o primeiro middleware, para que até os erros
 * de parsing do corpo saiam com o id.
 */
export function requestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const reqId = resolveRequestId(req.headers["x-request-id"]);
  req.reqId = reqId;
  req.log = logger.child({ reqId });
  res.setHeader(REQUEST_ID_HEADER, reqId);
  next();
}
