/**
 * 2.1a: responsável da conversa (assumir e soltar).
 *
 * Tudo atrás de CONVERSATION_ASSIGN_ENABLED=1. Desligada, as duas rotas respondem 404 e nada grava.
 *
 * POST /api/whatsapp/chats/:id/assign  (assumir)
 *   - livre: grava o usuário logado com UPDATE condicional (WHERE assigned_user_id IS NULL), nunca
 *     ler-e-escrever. Dois assumindo juntos: a segunda UPDATE espera a trava da linha, reavalia o
 *     WHERE depois do commit da primeira e não acha linha: um ganha (200), o outro recebe 409.
 *   - já é meu: 200 sem gravar de novo (assignedAt não muda).
 *   - de outro: 409 com id e nome do responsável; o nome só vai se ele for membro da organização
 *     da conversa (sem vazar dado de outra organização).
 * POST /api/whatsapp/chats/:id/release (soltar)
 *   - só o responsável ou OWNER/ADMIN da organização; outro usuário recebe 403. Livre: 200 sem gravar.
 *
 * Conversa fora da organização do usuário, ou de cliente que o usuário restrito não vê (ou sem o módulo
 * whatsapp nesse cliente), responde 404 como se não existisse. Assim o responsável sempre tem acesso ao
 * cliente da conversa no momento em que assume.
 * Usuário apagado: a FK com ON DELETE SET NULL solta a conversa (migração 2.1a-e).
 *
 * Cursor da 3.2: com CHAT_CURSOR_ENABLED=1, a trava compartilhada do cliente vem antes da trava da
 * linha e updated_at é marcado na mesma transação (como as outras escritas de conversa).
 * Evento SSE (INBOX_SSE_ENABLED=1): conversation.updated só com ids.
 * Registro: log estruturado "conversa.responsavel" com ids (DECISAO PROVISÓRIA: governance_events tem
 * CHECK de kind fechado e a 2.1a não leva migração; histórico próprio fica para a 2.1b ou a 2.1c).
 */
import type { Request, Response } from "express";
import { UserRole } from "@prisma/client";
import { prisma, genId } from "../../services/db.js";
import { scopedClient } from "../../middlewares/orgScope.js";
import { hasModule } from "../../middlewares/access.js";
import { chatCursorEnabled, tocarConversas, travarEscrita } from "./chatCursor.js";
import { publish } from "./bus.js";
import { inboxSseEnabled } from "./sse.js";
import { logger } from "../../utils/logger.js";

export const conversationAssignEnabled = () => process.env.CONVERSATION_ASSIGN_ENABLED === "1";

export const TEXTO = {
  naoEncontrada: "Conversa não encontrada",
  comOutroNome: (nome: string) => `Esta conversa já está com ${nome}. Peça para soltar ou fale com um administrador.`,
  comOutro: "Esta conversa já está com outra pessoa. Peça para soltar ou fale com um administrador.",
  soltarProibido: "Só quem está com a conversa ou um administrador pode soltá-la.",
} as const;

type Conversa = { id: string; clientId: string; organizationId: string };
type Estado = { assignedUserId: string | null; assignedAt: Date | null };

function naoEncontrada(res: Response): void {
  res.status(404).json({ error: TEXTO.naoEncontrada, code: "NOT_FOUND" });
}

/** Conversa que o usuário pode ver (organização, cliente e módulo whatsapp); senão null. */
async function conversaVisivel(req: Request): Promise<Conversa | null> {
  if (!req.user?.id) return null;
  const conv = await prisma.chatConversation.findUnique({ where: { id: String(req.params.id) }, select: { id: true, clientId: true } });
  if (!conv) return null;
  const client = await scopedClient(req, conv.clientId);
  if (!client || !hasModule(req.user, conv.clientId, ["whatsapp"])) return null;
  return { id: conv.id, clientId: conv.clientId, organizationId: client.organizationId };
}

function visao(convId: string, e: Estado) {
  return { id: convId, assignedUserId: e.assignedUserId, assignedAt: e.assignedAt ? e.assignedAt.toISOString() : null };
}

function avisar(conv: Conversa, acao: "assumiu" | "soltou", actorUserId: string, antes: string | null, depois: string | null): void {
  logger.info({ evento: "conversa.responsavel", acao, conversationId: conv.id, clientId: conv.clientId, organizationId: conv.organizationId, actorUserId, antes, depois }, "responsável da conversa");
  if (!inboxSseEnabled()) return;
  publish({
    id: genId("cev"),
    type: "conversation.updated",
    organizationId: conv.organizationId,
    clientId: conv.clientId,
    data: { conversationId: conv.id, assignedUserId: depois },
  });
}

type Linha = { assigned_user_id: string | null; assigned_at: Date | null };

/** Uma tentativa de assumir: ganhou (gravou agora) ou o estado atual da linha. */
async function tentarAssumir(conv: Conversa, me: string): Promise<{ ganhou: boolean; estado: Estado } | null> {
  const cursor = chatCursorEnabled();
  return prisma.$transaction(async (tx) => {
    // Trava do cursor antes de qualquer trava de linha (ver chatCursor.ts)
    if (cursor) await travarEscrita(tx, conv.clientId);
    const gravou = await tx.$queryRaw<Linha[]>`
      UPDATE chat_conversations SET assigned_user_id = ${me}, assigned_at = clock_timestamp()
      WHERE id = ${conv.id} AND assigned_user_id IS NULL
      RETURNING assigned_user_id, assigned_at`;
    if (gravou.length) {
      if (cursor) await tocarConversas(tx, conv.clientId, [conv.id]);
      return { ganhou: true, estado: { assignedUserId: gravou[0].assigned_user_id, assignedAt: gravou[0].assigned_at } };
    }
    const atual = await tx.$queryRaw<Linha[]>`SELECT assigned_user_id, assigned_at FROM chat_conversations WHERE id = ${conv.id}`;
    if (!atual.length) return null;
    return { ganhou: false, estado: { assignedUserId: atual[0].assigned_user_id, assignedAt: atual[0].assigned_at } };
  });
}

export async function assumirConversa(req: Request, res: Response): Promise<void> {
  if (!conversationAssignEnabled()) { naoEncontrada(res); return; }
  const conv = await conversaVisivel(req);
  if (!conv) { naoEncontrada(res); return; }
  const me = req.user!.id;
  // Livre na leitura e já ocupada no UPDATE de novo só se alguém soltou no meio: tenta de novo, no máximo 3 vezes
  for (let i = 0; i < 3; i++) {
    const r = await tentarAssumir(conv, me);
    if (!r) { naoEncontrada(res); return; }
    if (r.ganhou) {
      avisar(conv, "assumiu", me, null, me);
      res.json({ conversation: visao(conv.id, r.estado) });
      return;
    }
    if (r.estado.assignedUserId === me) { res.json({ conversation: visao(conv.id, r.estado) }); return; }
    if (r.estado.assignedUserId) {
      const outro = r.estado.assignedUserId;
      // Nome só de quem é membro da organização da conversa
      const membro = await prisma.organizationMember.findFirst({
        where: { userId: outro, organizationId: conv.organizationId },
        select: { user: { select: { name: true } } },
      });
      const nome = membro?.user.name ?? null;
      res.status(409).json({
        error: nome ? TEXTO.comOutroNome(nome) : TEXTO.comOutro,
        code: "CONVERSA_COM_OUTRO",
        assignedUser: membro ? { id: outro, name: nome } : null,
      });
      return;
    }
  }
  res.status(409).json({ error: TEXTO.comOutro, code: "CONVERSA_COM_OUTRO", assignedUser: null });
}

export async function soltarConversa(req: Request, res: Response): Promise<void> {
  if (!conversationAssignEnabled()) { naoEncontrada(res); return; }
  const conv = await conversaVisivel(req);
  if (!conv) { naoEncontrada(res); return; }
  const me = req.user!.id;
  const admin = req.user!.role === UserRole.OWNER || req.user!.role === UserRole.ADMIN;
  const cursor = chatCursorEnabled();
  const r = await prisma.$transaction(async (tx) => {
    if (cursor) await travarEscrita(tx, conv.clientId);
    const atual = await tx.$queryRaw<Linha[]>`SELECT assigned_user_id, assigned_at FROM chat_conversations WHERE id = ${conv.id} FOR UPDATE`;
    if (!atual.length) return { tipo: "sumiu" as const };
    const antes = atual[0].assigned_user_id;
    if (!antes) return { tipo: "livre" as const };
    if (antes !== me && !admin) return { tipo: "proibido" as const };
    await tx.$executeRaw`UPDATE chat_conversations SET assigned_user_id = NULL, assigned_at = NULL WHERE id = ${conv.id} AND assigned_user_id = ${antes}`;
    if (cursor) await tocarConversas(tx, conv.clientId, [conv.id]);
    return { tipo: "soltou" as const, antes };
  });
  if (r.tipo === "sumiu") { naoEncontrada(res); return; }
  if (r.tipo === "proibido") { res.status(403).json({ error: TEXTO.soltarProibido, code: "SOLTAR_PROIBIDO" }); return; }
  if (r.tipo === "soltou") avisar(conv, "soltou", me, r.antes, null);
  res.json({ conversation: visao(conv.id, { assignedUserId: null, assignedAt: null }) });
}
