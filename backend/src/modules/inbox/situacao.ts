/**
 * 2.1c (absorve a 2.4): situação da conversa, notas internas e tempo da primeira resposta.
 * Tudo atrás de CONVERSATION_SITUATION_ENABLED=1; desligada, as rotas respondem 404 e nada grava.
 *
 * POST /api/whatsapp/chats/:id/situation { situation: OPEN | PENDING | RESOLVED }
 *   - trava a linha (FOR UPDATE, depois da trava do cursor) e confere o responsável: com
 *     CONVERSATION_ASSIGN_ENABLED e a conversa com outra pessoa, só ela ou OWNER/ADMIN (403 SITUACAO_PROIBIDA).
 *   - mesma situação: 200 sem regravar. SSE conversation.updated só com ids e o código da situação.
 * GET  /api/whatsapp/chats/:id/notes   notas da conversa, mais antiga primeiro (as últimas 200).
 * POST /api/whatsapp/chats/:id/notes { text }  nota interna (1 a 2000 caracteres).
 *   - nota nunca vai para o contato: tabela própria, sem fila nem mensagem. Sem editar nem apagar
 *     (DECISAO PROVISÓRIA); sai no apagamento LGPD do titular e do cliente (crm/privacy.service.ts).
 *   - autor: id e nome só se ele for membro da organização da conversa.
 *   - texto da nota nunca vai para log; o log leva ids e o tamanho.
 * GET  /api/whatsapp/tempo-resposta?clientId=&dias=  conversas com a primeira entrada no período (padrão 30,
 *   até 90 dias): quantas, respondidas, sem resposta, mediana e p90 em segundos. Só marcos gravados pela
 *   2.1c (D18 PROVISÓRIA: histórico e origem desconhecida não entram). Fora de /chats/ para o
 *   clientResourceGuard não ler "tempo-resposta" como id.
 *
 * Isolamento: conversa e cliente pela organização do usuário (scopedClient) e módulo whatsapp no cliente
 * (restrito só vê clientes dele); fora disso, 404 como se não existisse.
 */
import type { Request, Response } from "express";
import { Prisma, UserRole } from "@prisma/client";
import { prisma, genId } from "../../services/db.js";
import { scopedClient } from "../../middlewares/orgScope.js";
import { hasModule } from "../../middlewares/access.js";
import { logger } from "../../utils/logger.js";
import { chatCursorEnabled, tocarConversas, travarEscrita } from "./chatCursor.js";
import { publish } from "./bus.js";
import { inboxSseEnabled } from "./sse.js";
import { conversaVisivel, TEXTO } from "./responsavel.js";
import { conversationAssignEnabled } from "./responsavelRegras.js";
import {
  conversationSituationEnabled, lerDias, lerNota, lerSituacao, NOTAS_POR_PAGINA, podeMudarSituacao, TEXTO_21C,
} from "./situacaoRegras.js";

export { conversationSituationEnabled, TEXTO_21C };

function naoEncontrada(res: Response): void {
  res.status(404).json({ error: TEXTO.naoEncontrada, code: "NOT_FOUND" });
}

const ehAdmin = (req: Request) => req.user!.role === UserRole.OWNER || req.user!.role === UserRole.ADMIN;

export async function mudarSituacao(req: Request, res: Response): Promise<void> {
  if (!conversationSituationEnabled()) { naoEncontrada(res); return; }
  const conv = await conversaVisivel(req);
  if (!conv) { naoEncontrada(res); return; }
  const nova = lerSituacao(req.body);
  if (!nova) { res.status(400).json({ error: TEXTO_21C.situacaoInvalida, code: "PEDIDO_INVALIDO" }); return; }
  const me = req.user!.id;
  const admin = ehAdmin(req);
  const responsavelLigado = conversationAssignEnabled();
  const cursor = chatCursorEnabled();
  const r = await prisma.$transaction(async (tx) => {
    if (cursor) await travarEscrita(tx, conv.clientId);
    const [atual] = await tx.$queryRaw<Array<{ situation: string | null; assigned_user_id: string | null }>>`
      SELECT situation, assigned_user_id FROM chat_conversations WHERE id = ${conv.id} FOR UPDATE`;
    if (!atual) return { tipo: "sumiu" as const };
    if (!podeMudarSituacao(me, admin, atual.assigned_user_id, responsavelLigado)) return { tipo: "proibido" as const };
    if (atual.situation === nova) return { tipo: "igual" as const, antes: atual.situation };
    await tx.$executeRaw`UPDATE chat_conversations SET situation = ${nova} WHERE id = ${conv.id}`;
    if (cursor) await tocarConversas(tx, conv.clientId, [conv.id]);
    return { tipo: "mudou" as const, antes: atual.situation };
  });
  if (r.tipo === "sumiu") { naoEncontrada(res); return; }
  if (r.tipo === "proibido") { res.status(403).json({ error: TEXTO_21C.situacaoProibida, code: "SITUACAO_PROIBIDA" }); return; }
  if (r.tipo === "mudou") {
    logger.info({ evento: "conversa.situacao", conversationId: conv.id, clientId: conv.clientId, organizationId: conv.organizationId, actorUserId: me, antes: r.antes, depois: nova }, "situação da conversa");
    if (inboxSseEnabled()) {
      publish({
        id: genId("cev"),
        type: "conversation.updated",
        organizationId: conv.organizationId,
        clientId: conv.clientId,
        data: { conversationId: conv.id, situation: nova },
      });
    }
  }
  res.json({ conversation: { id: conv.id, situation: nova } });
}

type NotaLinha = { id: string; authorId: string | null; text: string; createdAt: Date };

/** Autores visíveis: id e nome só de quem é membro da organização da conversa. */
async function autores(ids: string[], organizationId: string): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const membros = await prisma.organizationMember.findMany({
    where: { organizationId, userId: { in: ids } },
    select: { userId: true, user: { select: { name: true } } },
  });
  return new Map(membros.map((m) => [m.userId, m.user.name]));
}

function notaView(n: NotaLinha, nomes: Map<string, string>) {
  const nome = n.authorId ? nomes.get(n.authorId) : undefined;
  return {
    id: n.id,
    text: n.text,
    createdAt: n.createdAt.toISOString(),
    author: n.authorId && nome !== undefined ? { id: n.authorId, name: nome } : null,
  };
}

export async function listarNotas(req: Request, res: Response): Promise<void> {
  if (!conversationSituationEnabled()) { naoEncontrada(res); return; }
  const conv = await conversaVisivel(req);
  if (!conv) { naoEncontrada(res); return; }
  const rows = await prisma.chatConversationNote.findMany({
    where: { clientId: conv.clientId, organizationId: conv.organizationId, conversationId: conv.id },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: NOTAS_POR_PAGINA,
    select: { id: true, authorId: true, text: true, createdAt: true },
  });
  const nomes = await autores([...new Set(rows.map((r) => r.authorId).filter((x): x is string => !!x))], conv.organizationId);
  res.json({ notes: rows.reverse().map((n) => notaView(n, nomes)) });
}

export async function criarNota(req: Request, res: Response): Promise<void> {
  if (!conversationSituationEnabled()) { naoEncontrada(res); return; }
  const conv = await conversaVisivel(req);
  if (!conv) { naoEncontrada(res); return; }
  const text = lerNota(req.body);
  if (!text) { res.status(400).json({ error: TEXTO_21C.notaInvalida, code: "PEDIDO_INVALIDO" }); return; }
  const me = req.user!.id;
  let nota: NotaLinha;
  try {
    nota = await prisma.chatConversationNote.create({
      data: { id: genId("cnote"), clientId: conv.clientId, organizationId: conv.organizationId, conversationId: conv.id, authorId: me, text },
      select: { id: true, authorId: true, text: true, createdAt: true },
    });
  } catch (err) {
    // Conversa apagada no meio (LGPD trava a linha e apaga; a FK recusa a nota): como se não existisse
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2003") { naoEncontrada(res); return; }
    throw err;
  }
  // Só ids e tamanho: o texto da nota nunca vai para log
  logger.info({ evento: "conversa.nota", noteId: nota.id, conversationId: conv.id, clientId: conv.clientId, organizationId: conv.organizationId, actorUserId: me, tamanho: text.length }, "nota interna criada");
  const nomes = await autores([me], conv.organizationId);
  res.status(201).json({ note: notaView(nota, nomes) });
}

type Metrica = { conversas: number; respondidas: number; mediana: number | null; p90: number | null };

export async function tempoResposta(req: Request, res: Response): Promise<void> {
  if (!conversationSituationEnabled()) { res.status(404).json({ error: "Não encontrado", code: "NOT_FOUND" }); return; }
  const clientId = typeof req.query.clientId === "string" ? req.query.clientId : "";
  if (!clientId) { res.status(400).json({ error: "clientId é obrigatório", code: "PEDIDO_INVALIDO" }); return; }
  if (!(await scopedClient(req, clientId)) || !hasModule(req.user, clientId, ["whatsapp"])) {
    res.status(404).json({ error: "Cliente não encontrado", code: "NOT_FOUND" });
    return;
  }
  const dias = lerDias(req.query.dias);
  if (dias === null) { res.status(400).json({ error: TEXTO_21C.diasInvalido, code: "PEDIDO_INVALIDO" }); return; }
  const [m] = await prisma.$queryRaw<Metrica[]>`
    SELECT count(*)::int AS conversas,
      count(first_response_at)::int AS respondidas,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (first_response_at - first_inbound_at)))
        FILTER (WHERE first_response_at IS NOT NULL) AS mediana,
      percentile_cont(0.9) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (first_response_at - first_inbound_at)))
        FILTER (WHERE first_response_at IS NOT NULL) AS p90
    FROM chat_conversations
    WHERE client_id = ${clientId} AND first_inbound_at IS NOT NULL
      AND first_inbound_at >= now() - make_interval(days => ${dias}::int)`;
  const arred = (v: number | null) => (v === null ? null : Math.round(Number(v)));
  res.json({
    clientId,
    dias,
    conversas: m.conversas,
    respondidas: m.respondidas,
    semResposta: m.conversas - m.respondidas,
    medianaSegundos: arred(m.mediana),
    p90Segundos: arred(m.p90),
  });
}
