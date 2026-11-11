/**
 * GFB Growth OS — Role-Based Access Control (RBAC) Middleware
 * Perfis:
 * - MASTER_AGENCY (SUPER_ADMIN / OWNER): Acesso irrestrito a todos os clientes, CAPI, finanças e configurações.
 * - AGENCY_OPERATOR (GESTOR / ADMIN): Opera contas atribuídas, cria campanhas e opera Mini ClickUp.
 * - CLIENT_OWNER (CLIENT): Dono da conta do infoproduto (dashboards de vendas, CRM, relatórios).
 * - CLIENT_ATTENDANT (COLLABORATOR): Atendente de WhatsApp (visão restrita apenas ao Inbox de mensagens).
 *
 * O perfil vem do usuário autenticado (middlewares/auth.ts). O antigo header
 * X-User-Role (que definia o perfil pelo navegador) foi removido.
 */

import { Request, Response, NextFunction } from "express";
import { authUserMiddleware, GrowthOsRole } from "./auth.js";

export { authUserMiddleware };
export type { GrowthOsRole };

/**
 * Guardião de permissão RBAC
 */
export function requireGrowthRoles(...allowedRoles: GrowthOsRole[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    const currentGrowthRole = req.user?.growthRole;

    if (!currentGrowthRole) {
      res.status(401).json({ error: "Authentication required", code: "UNAUTHORIZED" });
      return;
    }

    if (!allowedRoles.includes(currentGrowthRole)) {
      res.status(403).json({
        error: "Acesso Negado (RBAC)",
        message: `O seu perfil (${currentGrowthRole}) não possui permissão para acessar este recurso.`,
        requiredRoles: allowedRoles,
      });
      return;
    }

    next();
  };
}
