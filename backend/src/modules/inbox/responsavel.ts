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
 * 2.1b (fim do arquivo): transferir (mesma chave) e bloqueio do envio por quem não é o responsável
 * (CONVERSATION_SEND_LOCK_ENABLED, regras em responsavelRegras.ts).
 * Registro: log estruturado "conversa.responsavel" com ids (DECISAO PROVISÓRIA: governance_events tem
 * CHECK de kind fechado e a 2.1a não leva migração; histórico próprio fica para a 2.1b ou a 2.1c).
 */
import type { Request, Response } from "express";
import { UserRole, type Prisma } from "@prisma/client";
import { prisma, genId } from "../../services/db.js";
import { scopedClient } from "../../middlewares/orgScope.js";
import { hasModule } from "../../middlewares/access.js";
import { chatCursorEnabled, tocarConversas, travarEscrita } from "./chatCursor.js";
import { publish } from "./bus.js";
import { inboxSseEnabled } from "./sse.js";
import { logger } from "../../utils/logger.js";

import { conversationAssignEnabled, conversationSendLockEnabled, envioBloqueado, lerPedidoTransferir, podeTransferir, TEXTO_21B } from "./responsavelRegras.js";
import { loadAuthenticatedUser } from "../../middlewares/auth.js";

export { conversationAssignEnabled, conversationSendLockEnabled, TEXTO_21B };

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
export async function conversaVisivel(req: Request): Promise<Conversa | null> {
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

function avisar(conv: Conversa, acao: "assumiu" | "soltou" | "transferiu", actorUserId: string, antes: string | null, depois: string | null): void {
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

/** Id e nome do responsável só se ele for membro da organização da conversa (sem vazar outra organização). */
export async function responsavelVisivel(userId: string, organizationId: string): Promise<{ id: string; name: string } | null> {
  const membro = await prisma.organizationMember.findFirst({
    where: { userId, organizationId },
    select: { user: { select: { name: true } } },
  });
  return membro ? { id: userId, name: membro.user.name } : null;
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
      const u = await responsavelVisivel(outro, conv.organizationId);
      res.status(409).json({
        error: u ? TEXTO.comOutroNome(u.name) : TEXTO.comOutro,
        code: "CONVERSA_COM_OUTRO",
        assignedUser: u,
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

/**
 * 2.1b: POST /api/whatsapp/chats/:id/transfer  { toUserId, expectedAssignedUserId }
 *   - quem transfere: o responsável atual ou OWNER/ADMIN (403 TRANSFERIR_PROIBIDO); conversa livre só OWNER/ADMIN.
 *   - destino: usuário ativo da mesma organização da conversa com o módulo whatsapp no cliente dela;
 *     senão 404 DESTINO_NAO_ENCONTRADO (igual para usuário que não existe, de outra organização ou sem acesso).
 *   - UPDATE condicional: WHERE assigned_user_id IS NOT DISTINCT FROM o responsável que a tela viu; se mudou
 *     (alguém soltou, assumiu ou transferiu no meio), 409 CONVERSA_MUDOU com o responsável de agora.
 *   - destino igual ao atual: 200 sem regravar.
 * Atrás de CONVERSATION_ASSIGN_ENABLED (desligada = 404), com cursor, SSE e log como assumir e soltar.
 */
export async function transferirConversa(req: Request, res: Response): Promise<void> {
  if (!conversationAssignEnabled()) { naoEncontrada(res); return; }
  const conv = await conversaVisivel(req);
  if (!conv) { naoEncontrada(res); return; }
  const pedido = lerPedidoTransferir(req.body);
  if (!pedido) { res.status(400).json({ error: TEXTO_21B.pedidoInvalido, code: "PEDIDO_INVALIDO" }); return; }
  const me = req.user!.id;
  const admin = req.user!.role === UserRole.OWNER || req.user!.role === UserRole.ADMIN;
  if (!podeTransferir(me, admin, pedido.expectedAssignedUserId)) {
    res.status(403).json({ error: TEXTO_21B.transferirProibido, code: "TRANSFERIR_PROIBIDO" });
    return;
  }
  // Destino com acesso ao cliente da conversa, olhando o acesso como no login dele
  const destino = await loadAuthenticatedUser(pedido.toUserId);
  if (!destino || destino.organizationId !== conv.organizationId || !hasModule(destino, conv.clientId, ["whatsapp"])) {
    res.status(404).json({ error: TEXTO_21B.destinoNaoEncontrado, code: "DESTINO_NAO_ENCONTRADO" });
    return;
  }
  const para = destino.id;
  const esperado = pedido.expectedAssignedUserId;
  const cursor = chatCursorEnabled();
  const r = await prisma.$transaction(async (tx) => {
    if (cursor) await travarEscrita(tx, conv.clientId);
    // Mesmo destino que o atual: não regrava (assignedAt fica)
    if (esperado === para) {
      const atual = await tx.$queryRaw<Linha[]>`SELECT assigned_user_id, assigned_at FROM chat_conversations WHERE id = ${conv.id}`;
      if (!atual.length) return { tipo: "sumiu" as const };
      if (atual[0].assigned_user_id === para) return { tipo: "igual" as const, estado: { assignedUserId: para, assignedAt: atual[0].assigned_at } };
      return { tipo: "mudou" as const, atual: atual[0].assigned_user_id };
    }
    const gravou = await tx.$queryRaw<Linha[]>`
      UPDATE chat_conversations SET assigned_user_id = ${para}, assigned_at = clock_timestamp()
      WHERE id = ${conv.id} AND assigned_user_id IS NOT DISTINCT FROM ${esperado}
      RETURNING assigned_user_id, assigned_at`;
    if (gravou.length) {
      if (cursor) await tocarConversas(tx, conv.clientId, [conv.id]);
      return { tipo: "transferiu" as const, estado: { assignedUserId: gravou[0].assigned_user_id, assignedAt: gravou[0].assigned_at } };
    }
    const atual = await tx.$queryRaw<Linha[]>`SELECT assigned_user_id, assigned_at FROM chat_conversations WHERE id = ${conv.id}`;
    if (!atual.length) return { tipo: "sumiu" as const };
    return { tipo: "mudou" as const, atual: atual[0].assigned_user_id };
  });
  if (r.tipo === "sumiu") { naoEncontrada(res); return; }
  if (r.tipo === "mudou") {
    const u = r.atual ? await responsavelVisivel(r.atual, conv.organizationId) : null;
    res.status(409).json({
      error: u ? TEXTO_21B.mudouNome(u.name) : r.atual ? TEXTO_21B.mudou : TEXTO_21B.mudouLivre,
      code: "CONVERSA_MUDOU",
      assignedUser: u,
    });
    return;
  }
  if (r.tipo === "transferiu") avisar(conv, "transferiu", me, esperado, para);
  res.json({ conversation: visao(conv.id, r.estado) });
}

/** Erro que o envio do chat joga dentro da transação quando a conversa está com outro (2.1b). */
export class EnvioBloqueado extends Error {
  constructor(readonly responsavelId: string, readonly clientId: string) {
    super("conversa com outro responsável");
  }
}

/**
 * 2.1b: dentro da transação do envio, depois da trava do cursor: trava a linha da conversa (o envio já
 * grava nela logo depois) e recusa se ela estiver com outro. Assim assumir, soltar ou transferir no meio
 * esperam o envio, ou o envio vê o responsável novo. Chave desligada: não faz nada.
 */
export async function conferirEnvio(tx: Prisma.TransactionClient, conversationId: string, clientId: string, me: string | null | undefined): Promise<void> {
  if (!conversationSendLockEnabled()) return;
  const atual = await tx.$queryRaw<Array<{ assigned_user_id: string | null }>>`
    SELECT assigned_user_id FROM chat_conversations WHERE id = ${conversationId} FOR UPDATE`;
  const resp = atual[0]?.assigned_user_id ?? null;
  if (envioBloqueado(resp, me)) throw new EnvioBloqueado(resp!, clientId);
}

/** Resposta 403 do envio recusado; nome só se o responsável for membro da organização do cliente. */
export async function responderEnvioBloqueado(res: Response, err: EnvioBloqueado): Promise<void> {
  const cli = await prisma.client.findUnique({ where: { id: err.clientId }, select: { organizationId: true } });
  const u = cli ? await responsavelVisivel(err.responsavelId, cli.organizationId) : null;
  res.status(403).json({
    error: u ? TEXTO_21B.envioBloqueadoNome(u.name) : TEXTO_21B.envioBloqueado,
    code: "ENVIO_BLOQUEADO_RESPONSAVEL",
    assignedUser: u,
  });
}
