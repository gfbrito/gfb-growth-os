import { requireOrganization, requireScopedClient } from "../../middlewares/orgScope.js";
import type { Request, Response } from "express";
import { UserRole } from "@prisma/client";
import { prisma } from "../../services/prisma.js";
import { isUnrestrictedRole } from "../../middlewares/access.js";
import { REPORT_MONTH_RE } from "./dashboard.metrics.js";
import { SECOES, type SecaoKey } from "../reports/report.types.js";

/**
 * Comentário da agência por cliente e mês (CS-3), mostrado no topo do relatório e nas exportações.
 * GET /api/reports/:clientId/notes/:mes  e  PUT (corpo { texto }).
 * ?secao=<SecaoKey|geral> escolhe o comentário de uma seção; sem secao = "geral" (o do topo, como antes).
 * O acesso ao cliente vem de enforceAccess (CLIENT_IN_PATH) e de clientResourceGuard; aqui só o papel de escrita.
 */
export const NOTE_MAX_CHARS = 4000;

/** OWNER, ADMIN (e SUPER_ADMIN) e GESTOR escrevem; CLIENT e COLLABORATOR só leem. */
export function canWriteReportNote(role: UserRole | string | undefined): boolean {
  if (!role) return false;
  return isUnrestrictedRole(role as UserRole) || role === UserRole.GESTOR;
}

export type NoteSecao = SecaoKey | "geral";

/** ?secao da rota: vazio = "geral"; desconhecida = null (400). */
export function parseNoteSecao(v: unknown): NoteSecao | null {
  if (v === undefined || v === null || v === "") return "geral";
  if (typeof v !== "string") return null;
  if (v === "geral" || (SECOES as string[]).includes(v)) return v as NoteSecao;
  return null;
}

/** Nome de quem salvou; nunca o e-mail (o autor aparece no link público). */
export function noteAuthorName(user: { name?: string | null } | undefined): string {
  const n = (user?.name ?? "").trim();
  return n && !n.includes("@") ? n.slice(0, 120) : "Agência";
}

export type NoteInput = { ok: true; texto: string } | { ok: false; error: string };

/** Texto vazio (só espaços) apaga o comentário. */
export function parseNoteText(body: unknown): NoteInput {
  const raw = body && typeof body === "object" ? (body as any).texto : undefined;
  if (typeof raw !== "string") return { ok: false, error: "Informe o texto do comentário." };
  const texto = raw.replace(/\r\n/g, "\n").trim();
  if (texto.length > NOTE_MAX_CHARS) return { ok: false, error: `O comentário passa de ${NOTE_MAX_CHARS} caracteres.` };
  return { ok: true, texto };
}

export async function getReportNoteText(clientId: string, mes: string): Promise<string | null> {
  const n = await prisma.clientReportNote.findUnique({ where: { clientId_mes_secao: { clientId, mes, secao: "geral" } }, select: { texto: true } });
  return n?.texto ?? null;
}

function paramsOf(req: Request, res: Response): { clientId: string; mes: string; secao: NoteSecao } | null {
  const clientId = String(req.params.clientId || "");
  const mes = String(req.params.mes || "");
  if (!clientId) {
    res.status(400).json({ error: "clientId é obrigatório" });
    return null;
  }
  if (!REPORT_MONTH_RE.test(mes)) {
    res.status(400).json({ error: "Mês inválido (use AAAA-MM)." });
    return null;
  }
  const secao = parseNoteSecao(req.query?.secao);
  if (!secao) {
    res.status(400).json({ error: "Seção inválida." });
    return null;
  }
  return { clientId, mes, secao };
}

export async function getReportNote(req: Request, res: Response): Promise<void> {
  if (!requireOrganization(req, res)) return;
  const p = paramsOf(req, res);
  if (!p || !(await requireScopedClient(req, res, p.clientId))) return;
  const note = await prisma.clientReportNote.findUnique({ where: { clientId_mes_secao: { clientId: p.clientId, mes: p.mes, secao: p.secao } } });
  res.json({
    mes: p.mes,
    secao: p.secao,
    texto: note?.texto ?? "",
    autor: note?.autor ?? null,
    atualizado_em: note?.updatedAt ?? null,
    pode_editar: canWriteReportNote(req.user?.role),
  });
}

export async function putReportNote(req: Request, res: Response): Promise<void> {
  if (!requireOrganization(req, res)) return;
  const p = paramsOf(req, res);
  if (!p || !(await requireScopedClient(req, res, p.clientId))) return;
  if (!canWriteReportNote(req.user?.role)) {
    res.status(403).json({ error: "Seu perfil só lê o comentário da agência.", code: "ACESSO_NEGADO" });
    return;
  }
  const parsed = parseNoteText(req.body);
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  const where = { clientId_mes_secao: { clientId: p.clientId, mes: p.mes, secao: p.secao } };
  if (parsed.texto === "") {
    await prisma.clientReportNote.deleteMany({ where: { clientId: p.clientId, mes: p.mes, secao: p.secao } });
    res.json({ mes: p.mes, secao: p.secao, texto: "", autor: null, atualizado_em: null, pode_editar: true });
    return;
  }
  const autor = noteAuthorName(req.user);
  const note = await prisma.clientReportNote.upsert({
    where,
    create: { clientId: p.clientId, mes: p.mes, secao: p.secao, texto: parsed.texto, autor, autorId: req.user?.id ?? null },
    update: { texto: parsed.texto, autor, autorId: req.user?.id ?? null },
  });
  res.json({ mes: p.mes, secao: p.secao, texto: note.texto, autor: note.autor, atualizado_em: note.updatedAt, pode_editar: true });
}
