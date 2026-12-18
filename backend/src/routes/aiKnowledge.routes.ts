/**
 * 6.6/1: a agência mantém a base de conhecimento de cada cliente (D36: quem escreve é a agência).
 *   GET    /api/ai/knowledge?clientId=                 itens do cliente (ativos e inativos, na ordem do montador) e resumo
 *   POST   /api/ai/knowledge                           { clientId, title, content, kind?, isActive? }  cria (versão 1)
 *   PATCH  /api/ai/knowledge/:id                       { clientId, version, title?, content?, kind?, isActive? }  edita
 *   DELETE /api/ai/knowledge/:id?clientId=&version=    apaga
 *
 * Chave AI_KNOWLEDGE_ENABLED (desligada por padrão): desligada, tudo responde 404 antes de qualquer checagem (porta em
 * app.ts). Papéis: OWNER, ADMIN e GESTOR (agência; GESTOR só nos clientes e módulos liberados a ele) e SUPER_ADMIN.
 * CLIENT e COLLABORATOR não leem nem escrevem. Escopo: organização e cliente em toda consulta; item de outro cliente ou
 * organização responde 404. Edição e exclusão exigem a versão vista (409 se mudou); cada edição soma 1 à versão e grava
 * quem editou. A tela é da 6.6/2.
 */
import { Router, type NextFunction, type Request, type Response } from "express";
import { UserRole } from "@prisma/client";
import { requireOrganization, scopedClient } from "../middlewares/orgScope.js";
import { requireRole } from "../middlewares/scope.js";
import { montarBase } from "../modules/ai/context.js";
import { knowledgeContextEnabled, knowledgeEnabled, readKnowledgeMaxChars, validarItem, type ItemEntrada } from "../modules/ai/knowledge.js";
import { apagarItem, criarItem, editarItem, listarBase, type Recusa } from "../modules/ai/knowledge.store.js";
import { prisma } from "../services/db.js";
import { wrapAsyncRouter } from "../utils/asyncHandler.js";

function chaveLigada(_req: Request, res: Response, next: NextFunction): void {
  if (!knowledgeEnabled()) {
    res.status(404).json({ error: "Não encontrado", code: "NOT_FOUND" });
    return;
  }
  next();
}

const texto = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const ID_MAX = 64;

/** Cliente do pedido, dentro do escopo do usuário (organização e, para GESTOR, os clientes liberados). */
async function clienteDoPedido(req: Request, res: Response, bruto: unknown): Promise<{ organizationId: string; clientId: string } | null> {
  if (!requireOrganization(req, res)) return null;
  const clientId = texto(bruto);
  if (!clientId || clientId.length > ID_MAX) { res.status(400).json({ error: "Informe o cliente.", code: "MISSING_CLIENT" }); return null; }
  const cli = await scopedClient(req, clientId);
  if (!cli) { res.status(404).json({ error: "Cliente não encontrado", code: "NOT_FOUND" }); return null; }
  return { organizationId: cli.organizationId, clientId };
}

function lerVersao(v: unknown): number | null {
  const n = typeof v === "string" && /^\d{1,9}$/.test(v.trim()) ? Number(v) : v;
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 1 ? n : null;
}

function lerId(req: Request): string | null {
  const id = texto(req.params.id);
  return id && id.length <= ID_MAX ? id : null;
}

function responderRecusa(res: Response, r: Recusa): void {
  const status = r.code === "CLIENTE" || r.code === "NOT_FOUND" ? 404 : 409;
  res.status(status).json({ error: r.error, code: r.code === "CLIENTE" ? "NOT_FOUND" : r.code, ...(r.versaoAtual !== undefined ? { versaoAtual: r.versaoAtual } : {}) });
}

export function listarHandler() {
  return async (req: Request, res: Response): Promise<void> => {
    const e = await clienteDoPedido(req, res, req.query.clientId);
    if (!e) return;
    const itens = await listarBase(prisma, e);
    const ativos = itens.filter((i) => i.isActive);
    const teto = readKnowledgeMaxChars();
    // Prévia do que o montador mandaria hoje (sem a máscara do sobrenome, que depende do lead): ids e corte.
    const { usage } = montarBase(ativos, teto);
    // Nomes de quem criou ou editou (só membros da mesma organização); a tela mostra "quem editou" com o nome.
    const ids = [...new Set(itens.flatMap((i) => [i.createdBy, i.updatedBy]).filter((x): x is string => !!x))];
    const membros = ids.length
      ? await prisma.organizationMember.findMany({ where: { organizationId: e.organizationId, userId: { in: ids } }, select: { user: { select: { id: true, name: true } } } })
      : [];
    const pessoas: Record<string, string> = {};
    for (const m of membros) pessoas[m.user.id] = m.user.name;
    res.json({
      itens,
      pessoas,
      resumo: {
        total: itens.length, ativos: ativos.length, semBase: ativos.length === 0, teto, usoNaIa: knowledgeContextEnabled(),
        previa: { enviados: usage.itens.map((i) => i.id), cortado: usage.cortado, omitidos: usage.omitidos },
      },
    });
  };
}

export function criarHandler() {
  return async (req: Request, res: Response): Promise<void> => {
    const corpo = (req.body ?? {}) as ItemEntrada & { clientId?: unknown };
    const e = await clienteDoPedido(req, res, corpo.clientId);
    if (!e) return;
    const v = validarItem(corpo, false);
    if (!v.ok) { res.status(400).json({ error: v.error, code: v.code }); return; }
    const r = await criarItem(prisma, { ...e, userId: req.user!.id }, v.valor);
    if (!r.ok) { responderRecusa(res, r); return; }
    res.status(201).json({ item: r.item });
  };
}

export function editarHandler() {
  return async (req: Request, res: Response): Promise<void> => {
    const corpo = (req.body ?? {}) as ItemEntrada & { clientId?: unknown; version?: unknown };
    const e = await clienteDoPedido(req, res, corpo.clientId);
    if (!e) return;
    const id = lerId(req);
    if (!id) { res.status(404).json({ error: "Item não encontrado.", code: "NOT_FOUND" }); return; }
    const version = lerVersao(corpo.version);
    if (version === null) { res.status(400).json({ error: "Informe a versão que você está editando.", code: "MISSING_VERSION" }); return; }
    const v = validarItem(corpo, true);
    if (!v.ok) { res.status(400).json({ error: v.error, code: v.code }); return; }
    const r = await editarItem(prisma, { ...e, userId: req.user!.id, id, version }, v.valor);
    if (!r.ok) { responderRecusa(res, r); return; }
    res.json({ item: r.item });
  };
}

export function apagarHandler() {
  return async (req: Request, res: Response): Promise<void> => {
    const e = await clienteDoPedido(req, res, req.query.clientId);
    if (!e) return;
    const id = lerId(req);
    if (!id) { res.status(404).json({ error: "Item não encontrado.", code: "NOT_FOUND" }); return; }
    const version = lerVersao(req.query.version);
    if (version === null) { res.status(400).json({ error: "Informe a versão que você está apagando.", code: "MISSING_VERSION" }); return; }
    const r = await apagarItem(prisma, { ...e, id, version });
    if (!r.ok) { responderRecusa(res, r); return; }
    res.status(204).end();
  };
}

const router = wrapAsyncRouter(Router());
const papeis = requireRole(UserRole.OWNER, UserRole.ADMIN, UserRole.GESTOR);
router.get("/api/ai/knowledge", chaveLigada, papeis, listarHandler());
router.post("/api/ai/knowledge", chaveLigada, papeis, criarHandler());
router.patch("/api/ai/knowledge/:id", chaveLigada, papeis, editarHandler());
router.delete("/api/ai/knowledge/:id", chaveLigada, papeis, apagarHandler());

export const aiKnowledgeRoutes = router;
