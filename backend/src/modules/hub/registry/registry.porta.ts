/**
 * HUB.14: chave das rotas do cadastro do hub. HUB_REGISTRY_ENABLED="1" liga; HUB_DISABLED="1" (freio geral do hub)
 * vence. Desligada: 404, igual às outras rotas atrás de chave. Sem banco.
 */
import type { NextFunction, Request, Response } from "express";
import { flag } from "../../../config/flags.js";

export function hubRegistryLigado(): boolean {
  return process.env.HUB_REGISTRY_ENABLED === "1" && !flag("HUB_DISABLED");
}

export function portaHubRegistry(_req: Request, res: Response, next: NextFunction): void {
  if (hubRegistryLigado()) return next();
  res.status(404).json({ error: "Não encontrado", code: "NOT_FOUND" });
}
