/**
 * 3.1a: leitura somente dos interruptores de recursos da caixa de entrada
 * (CONVERSATION_ASSIGN_ENABLED e CONVERSATION_SITUATION_ENABLED), sem dados de banco.
 * Exige autenticação e passa pelo enforceAccess do módulo whatsapp (/api/whatsapp/*).
 */
import type { Request, Response } from "express";
import { conversationAssignEnabled } from "./responsavelRegras.js";
import { conversationSituationEnabled } from "./situacaoRegras.js";

export interface RecursosInbox {
  assign: boolean;
  situation: boolean;
}

export function recursosDaCaixa(): RecursosInbox {
  return {
    assign: conversationAssignEnabled(),
    situation: conversationSituationEnabled(),
  };
}

export function inboxRecursos(_req: Request, res: Response): void {
  res.json(recursosDaCaixa());
}
