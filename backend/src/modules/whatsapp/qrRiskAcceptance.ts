/**
 * 1.24: aceite de risco da conexão por QR, por número e por versão do texto.
 * Grava em governance_events (kind 'aprovacao', target 'qr_risco:<instanceKey>'); só SQL cru.
 * O bloqueio do QR só vale com WHATSAPP_QR_RISK_GATE_ENABLED=1.
 */
import type { NextFunction, Request, Response } from "express";
import type { Prisma, PrismaClient } from "@prisma/client";
import { canAccessClient, isScopedUser } from "../../middlewares/access.js";
import type { AuthenticatedUser } from "../../middlewares/auth.js";
import { requireOrganization } from "../../middlewares/orgScope.js";
import { prisma } from "../../services/db.js";

// DECISAO PROVISÓRIA D70: o dono aprova o texto antes da junção.
export const QR_RISCO_VERSAO = "2026-12-15-provisorio";
export const QR_RISCO_TITULO = "Risco da conexão por QR Code";
export const QR_RISCO_TEXTO =
  "Este número vai se conectar por uma ligação não oficial com o WhatsApp. " +
  "O WhatsApp pode limitar ou bloquear o número a qualquer momento, sem aviso. " +
  "A agência não garante que as mensagens sejam entregues nem que o número continue funcionando. " +
  "Quem responde pelo número é o dono dele.";
const MOTIVO = "Aceite de risco da conexão por QR";

export const qrRiskGateOn = (): boolean => process.env.WHATSAPP_QR_RISK_GATE_ENABLED === "1";

const alvo = (instanceKey: string) => `qr_risco:${instanceKey}`;

type Sql = Pick<PrismaClient, "$queryRaw"> | Prisma.TransactionClient;
export type QrRiskDb = Pick<PrismaClient, "$queryRaw" | "$transaction">;

export interface ChipDoAceite {
  instanceKey: string;
  clientId: string | null;
  organizationId: string;
}

type Usuario = Pick<AuthenticatedUser, "id" | "role" | "organizationId" | "access">;

// D15 provisória: só OWNER (SUPER_ADMIN passa, como no requireRole).
export const podeAceitarQrRisk = (user: Pick<Usuario, "role"> | undefined): boolean =>
  user?.role === "OWNER" || user?.role === "SUPER_ADMIN";

/** Chip pela organização da sessão e pelo access do usuário; null = 404. */
export async function chipDoUsuario(db: Sql, user: Usuario | undefined, instanceKey: string): Promise<ChipDoAceite | null> {
  const org = typeof user?.organizationId === "string" ? user.organizationId.trim() : "";
  if (!user || !org || !instanceKey) return null;
  const rows = await db.$queryRaw<Array<{ client_id: string | null; org: string }>>`
    SELECT i.client_id, COALESCE(i.organization_id, c.organization_id) AS org
      FROM whatsapp_instances i
      LEFT JOIN clients c ON c.id = i.client_id
     WHERE i.instance_key = ${instanceKey}
       AND COALESCE(i.organization_id, c.organization_id) = ${org}
       AND (c.organization_id IS NULL OR c.organization_id = ${org})
     LIMIT 1`;
  const r = rows[0];
  if (!r) return null;
  if (isScopedUser(user) && !canAccessClient(user, r.client_id)) return null;
  return { instanceKey, clientId: r.client_id, organizationId: r.org };
}

/** Data do aceite da versão para o número; null = sem aceite. */
export async function qrRiskAccepted(db: Sql, instanceKey: string, versao: string): Promise<Date | null> {
  const rows = await db.$queryRaw<Array<{ created_at: Date }>>`
    SELECT created_at FROM governance_events
     WHERE kind = 'aprovacao' AND target = ${alvo(instanceKey)} AND after->>'versao' = ${versao}
     ORDER BY created_at ASC
     LIMIT 1`;
  return rows[0]?.created_at ?? null;
}

/** Grava o aceite da versão vigente; se já existe, não grava de novo. */
export async function acceptQrRisk(
  db: QrRiskDb,
  p: { instance: ChipDoAceite; user: Pick<Usuario, "id"> },
): Promise<{ criado: boolean; aceitoEm: Date }> {
  const target = alvo(p.instance.instanceKey);
  const after = JSON.stringify({ versao: QR_RISCO_VERSAO });
  return db.$transaction(async (tx) => {
    // Trava por número: dois cliques juntos não gravam duas linhas
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${target}))::text`;
    const ja = await qrRiskAccepted(tx, p.instance.instanceKey, QR_RISCO_VERSAO);
    if (ja) return { criado: false, aceitoEm: ja };
    const rows = await tx.$queryRaw<Array<{ created_at: Date }>>`
      INSERT INTO governance_events (organization_id, client_id, actor_user_id, kind, target, after, motivo, approval_via)
      VALUES (${p.instance.organizationId}, ${p.instance.clientId}, ${p.user.id}, 'aprovacao', ${target},
              ${after}::jsonb, ${MOTIVO}, 'atestado_admin')
      RETURNING created_at`;
    return { criado: true, aceitoEm: rows[0].created_at };
  });
}

const naoEncontrado = (res: Response) => res.status(404).json({ error: "Número não encontrado" });
const chaveDe = (req: Request) => (typeof req.params.instanceKey === "string" ? req.params.instanceKey.trim() : "");

/** Handlers com o banco injetado (o teste passa um banco falso). A organização é exigida nas funções exportadas abaixo. */
export function qrRiskHandlers(db: QrRiskDb) {
  async function requireQrRiskAccepted(req: Request, res: Response, next: NextFunction): Promise<void> {
    if (!qrRiskGateOn()) return next();
    const instanceKey = chaveDe(req);
    if (!instanceKey) {
      res.status(400).json({ error: "Informe o número a conectar", code: "QR_RISCO_SEM_NUMERO" });
      return;
    }
    // Parear é só da agência (D15)
    if (isScopedUser(req.user)) { naoEncontrado(res); return; }
    const chip = await chipDoUsuario(db, req.user, instanceKey);
    if (!chip) { naoEncontrado(res); return; }
    if (await qrRiskAccepted(db, instanceKey, QR_RISCO_VERSAO)) return next();
    res.status(409).json({
      error: "Falta aceitar o risco da conexão por QR Code",
      code: "QR_RISCO_SEM_ACEITE",
      versao: QR_RISCO_VERSAO,
      texto: QR_RISCO_TEXTO,
      podeAceitar: podeAceitarQrRisk(req.user),
    });
  }

  async function getQrRisk(req: Request, res: Response): Promise<void> {
    const instanceKey = chaveDe(req);
    const chip = await chipDoUsuario(db, req.user, instanceKey);
    if (!chip) { naoEncontrado(res); return; }
    const aceitoEm = await qrRiskAccepted(db, instanceKey, QR_RISCO_VERSAO);
    res.json({
      versao: QR_RISCO_VERSAO,
      texto: QR_RISCO_TEXTO,
      aceito: Boolean(aceitoEm),
      aceitoEm: aceitoEm ? aceitoEm.toISOString() : null,
      podeAceitar: podeAceitarQrRisk(req.user),
    });
  }

  async function postQrRisk(req: Request, res: Response): Promise<void> {
    // A rota já tem requireRole(OWNER); a conferência aqui cobre outro uso do handler
    if (!podeAceitarQrRisk(req.user)) {
      res.status(403).json({ error: "Só o dono da agência pode aceitar este risco.", code: "FORBIDDEN_ROLE" });
      return;
    }
    const versao = (req.body as { versao?: unknown } | undefined)?.versao;
    if (versao !== QR_RISCO_VERSAO) {
      res.status(409).json({
        error: "O texto do risco mudou. Leia de novo antes de aceitar.",
        code: "QR_RISCO_VERSAO_ANTIGA",
        versao: QR_RISCO_VERSAO,
        texto: QR_RISCO_TEXTO,
      });
      return;
    }
    const chip = await chipDoUsuario(db, req.user, chaveDe(req));
    if (!chip) { naoEncontrado(res); return; }
    const r = await acceptQrRisk(db, { instance: chip, user: req.user! });
    res.status(r.criado ? 201 : 200).json({ versao: QR_RISCO_VERSAO, aceito: true, aceitoEm: r.aceitoEm.toISOString() });
  }

  return { requireQrRiskAccepted, getQrRisk, postQrRisk };
}

const padrao = qrRiskHandlers(prisma);

// Sem organização, chipDoUsuario dá null (404). O connect segue com a exceção dele no orgScopeRoutes.test.
export async function requireQrRiskAccepted(req: Request, res: Response, next: NextFunction): Promise<void> {
  await padrao.requireQrRiskAccepted(req, res, next);
}

// requireOrganization à vista: a guarda do orgScope (orgScopeRoutes.test) lê o AST
export async function getQrRisk(req: Request, res: Response): Promise<void> {
  if (!requireOrganization(req, res)) return;
  await padrao.getQrRisk(req, res);
}
export async function postQrRisk(req: Request, res: Response): Promise<void> {
  if (!requireOrganization(req, res)) return;
  await padrao.postQrRisk(req, res);
}
