/**
 * 3.2: cursor "o que mudou desde" da caixa de entrada (conversas e mensagens de chat).
 *
 * Tudo atrás de CHAT_CURSOR_ENABLED=1. Desligada, quem grava não toca em updated_at e a rota
 * GET /api/whatsapp/changes responde 404: nada muda.
 *
 * Gravação: todo caminho que grava conversa ou mensagem chama tocar* NA MESMA TRANSAÇÃO da mudança
 * (travarEscrita no começo dela, antes de qualquer trava de linha). tocar* pega a trava consultiva COMPARTILHADA do cliente (pg_advisory_xact_lock_shared) e só
 * depois grava updated_at = clock_timestamp() (hora do banco, nunca a do Node). A trava fica presa
 * até o commit.
 *
 * Leitura (ponto estável): numa transação curta, pega a trava EXCLUSIVA do mesmo cliente
 * (espera toda transação de escrita em voo daquele cliente terminar e segura as novas), lê
 * clock_timestamp(), solta. O limite é essa hora truncada ao milissegundo menos 1 ms (a coluna é
 * timestamptz(3) e arredonda). Depois lê por keyset (updated_at, id) só até o limite:
 *   - escrita que terminou antes da trava exclusiva: já commitou, a leitura seguinte a vê;
 *   - escrita que começa depois: pegou a trava compartilhada depois de o leitor soltar, então
 *     clock_timestamp() dela é maior que a hora lida, e o valor gravado (arredondado) é maior
 *     que o limite; fica para a próxima consulta.
 * Logo, nenhuma linha com updated_at <= limite ainda pode aparecer depois, e o keyset nunca pula
 * nem repete. Premissa: o relógio do servidor Postgres não anda para trás.
 *
 * Fora do escopo: exclusões (privacy) não aparecem no cursor; linhas antigas com updated_at nulo
 * só aparecem depois da primeira alteração com a chave ligada.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "../../services/db.js";

export const chatCursorEnabled = () => process.env.CHAT_CURSOR_ENABLED === "1";

/** Primeiro inteiro da trava consultiva (espaço próprio da 3.2); o segundo é hashtext(client_id). */
export const TRAVA_NS = 3_202;
export const LIMITE_PADRAO = 100;
export const LIMITE_MAX = 200;
/** Espera máxima pela trava exclusiva; passou, a rota responde 503 e a tela tenta de novo. */
export const ESPERA_TRAVA = "250ms";

type Raw = Pick<Prisma.TransactionClient, "$executeRaw" | "$queryRaw">;

async function travarCompartilhado(tx: Raw, clientIds: string[]): Promise<void> {
  const ids = [...new Set(clientIds.filter(Boolean))].sort();
  if (!ids.length) return;
  await tx.$queryRaw`SELECT pg_advisory_xact_lock_shared(${TRAVA_NS}::int, hashtext(x))::text FROM unnest(${ids}::text[]) AS x`;
}

/** Marca conversas como alteradas. Chamar dentro da transação da mudança. */
export async function tocarConversas(tx: Raw, clientId: string, conversationIds: string[]): Promise<void> {
  if (!conversationIds.length) return;
  await travarCompartilhado(tx, [clientId]);
  await tx.$executeRaw`UPDATE chat_conversations SET updated_at = clock_timestamp() WHERE id = ANY(${conversationIds}::text[])`;
}

/**
 * Marca mensagens como alteradas, só pela chave primária (sem varrer a tabela com a trava presa).
 * client_id vazio (chave da 1.8 desligada) recebe o da conversa: sem ele a mensagem não entra no
 * índice do cursor.
 */
export async function tocarMensagens(tx: Raw, alvo: { ids: string[] }): Promise<void> {
  const ids = alvo.ids;
  if (!ids.length) return;
  const donos = await tx.$queryRaw<Array<{ client_id: string }>>`
    SELECT DISTINCT c.client_id FROM chat_messages m JOIN chat_conversations c ON c.id = m.conversation_id
    WHERE m.id = ANY(${ids}::text[])`;
  await travarCompartilhado(tx, donos.map((d) => d.client_id));
  await tx.$executeRaw`
    UPDATE chat_messages m SET updated_at = clock_timestamp(), client_id = COALESCE(m.client_id, c.client_id)
    FROM chat_conversations c
    WHERE c.id = m.conversation_id AND m.id = ANY(${ids}::text[])`;
}

/**
 * Ids das mensagens de uma linha CHAT da fila, achados ANTES da trava. Sem clientRequestId o sourceId
 * é o próprio id da mensagem (chave primária). Com clientRequestId o sourceId é "cliente:usuário:pedido"
 * e a mensagem só se acha por outbox_id, que não tem índice: a busca varre, mas fora da trava (a mesma
 * varredura que o executor já fazia). Índice chat_messages(outbox_id) fica para uma migração própria.
 */
export async function idsMensagemDaFila(db: unknown, row: { id: string; sourceId: string }): Promise<string[]> {
  if (row.sourceId && !row.sourceId.includes(":")) return [row.sourceId];
  const d = db as { chatMessage: { findMany: (a: unknown) => Promise<Array<{ id: string }>> } };
  return (await d.chatMessage.findMany({ where: { outboxId: row.id }, select: { id: true } })).map((m) => m.id);
}

/**
 * Pega a trava compartilhada do cliente. Quem grava dentro de transação chama isto ANTES da
 * primeira escrita: assim a transação nunca espera a trava segurando trava de linha, e não fecha
 * ciclo com outra escrita que esteja na fila atrás do leitor (sem impasse).
 */
export async function travarEscrita(tx: Raw, clientId: string): Promise<void> {
  await travarCompartilhado(tx, [clientId]);
}

/**
 * Para quem grava fora de transação: com a chave ligada, trava, roda fn e a marcação numa
 * transação só; desligada, roda fn como antes, com o db recebido.
 */
export async function comCursor<D, T>(db: D, clientId: string, fn: (db: D) => Promise<T>, tocar: (tx: Prisma.TransactionClient, r: T) => Promise<void>): Promise<T> {
  if (!chatCursorEnabled()) return fn(db);
  // A transação sai do db recebido (nunca do prisma global): db falso de teste não vai ao banco real
  const comTx = db as unknown as { $transaction?: (f: (tx: Prisma.TransactionClient) => Promise<T>) => Promise<T> };
  if (typeof comTx.$transaction !== "function") throw new Error("CHAT_CURSOR_ENABLED=1 pede um db com $transaction");
  return comTx.$transaction(async (tx) => {
    await travarEscrita(tx, clientId);
    const r = await fn(tx as unknown as D);
    await tocar(tx, r);
    return r;
  });
}

// ---------------------------------------------------------------------------
// Cursor opaco
// ---------------------------------------------------------------------------

/** Posição numa tabela: depois de (t, i); i nulo = depois de tudo em t. */
export type Posicao = { t: string; i: string | null };
export type Cursor = { v: 1; k: string; c: Posicao; m: Posicao };

export function codificar(c: Cursor): string {
  return Buffer.from(JSON.stringify(c), "utf8").toString("base64url");
}

function posicaoValida(p: unknown): p is Posicao {
  if (!p || typeof p !== "object") return false;
  const { t, i } = p as Record<string, unknown>;
  return typeof t === "string" && !Number.isNaN(Date.parse(t)) && (i === null || (typeof i === "string" && i.length > 0 && i.length <= 200));
}

/** Devolve null se não for um cursor desta versão e deste cliente. */
export function decodificar(raw: string, clientId: string): Cursor | null {
  if (raw.length > 2000) return null;
  try {
    const c = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as Record<string, unknown>;
    if (c?.v !== 1 || c.k !== clientId || !posicaoValida(c.c) || !posicaoValida(c.m)) return null;
    return c as unknown as Cursor;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Leitura
// ---------------------------------------------------------------------------

/** Ponto estável do cliente (ver o cabeçalho). Lança se a trava não vier em ESPERA_TRAVA. */
export async function pontoEstavel(clientId: string, antesDeLer?: () => Promise<void>): Promise<Date> {
  const [, , r] = await prisma.$transaction([
    prisma.$executeRawUnsafe(`SET LOCAL lock_timeout = '${ESPERA_TRAVA}'`),
    prisma.$queryRaw`SELECT pg_advisory_xact_lock(${TRAVA_NS}::int, hashtext(${clientId}))::text`,
    prisma.$queryRaw<Array<{ b: Date }>>`SELECT (date_trunc('milliseconds', clock_timestamp()) - interval '1 millisecond') AS b`,
  ]);
  const b = (r as Array<{ b: Date }>)[0].b;
  if (antesDeLer) await antesDeLer();
  return b;
}

function filtroPosicao(p: Posicao) {
  return p.i === null ? { t: new Date(p.t), i: null } : { t: new Date(p.t), i: p.i };
}

type LinhaConversa = Record<string, unknown> & { id: string; updatedAt: Date | null; potentialCents: bigint };
type LinhaMensagem = { id: string; conversationId: string; sender: string; text: string; status: string; statusReason: string | null; createdAt: Date; updatedAt: Date | null; direction: string | null; kind: string | null; origin: string | null };

async function idsDepois(tabela: "c" | "m", clientId: string, p: Posicao, limite: Date, n: number): Promise<Array<{ id: string; updated_at: Date }>> {
  const { t, i } = filtroPosicao(p);
  if (tabela === "c") {
    return i === null
      ? prisma.$queryRaw`SELECT id, updated_at FROM chat_conversations WHERE client_id = ${clientId} AND updated_at > ${t}::timestamptz AND updated_at <= ${limite}::timestamptz ORDER BY updated_at, id LIMIT ${n}`
      : prisma.$queryRaw`SELECT id, updated_at FROM chat_conversations WHERE client_id = ${clientId} AND (updated_at, id) > (${t}::timestamptz, ${i}::text) AND updated_at <= ${limite}::timestamptz ORDER BY updated_at, id LIMIT ${n}`;
  }
  return i === null
    ? prisma.$queryRaw`SELECT id, updated_at FROM chat_messages WHERE client_id = ${clientId} AND updated_at > ${t}::timestamptz AND updated_at <= ${limite}::timestamptz ORDER BY updated_at, id LIMIT ${n}`
    : prisma.$queryRaw`SELECT id, updated_at FROM chat_messages WHERE client_id = ${clientId} AND (updated_at, id) > (${t}::timestamptz, ${i}::text) AND updated_at <= ${limite}::timestamptz ORDER BY updated_at, id LIMIT ${n}`;
}

export type Mudancas = {
  conversations: Array<Record<string, unknown>>;
  messages: Array<Record<string, unknown>>;
  cursor: string;
  hasMore: boolean;
};

/**
 * Sem cursor: só devolve o cursor do ponto estável atual (a tela pede isto ANTES de carregar a lista,
 * e depois pergunta o que mudou). Com cursor: até `limite` conversas e `limite` mensagens alteradas
 * depois do cursor e até o ponto estável, em ordem (updated_at, id). hasMore = há mais até o ponto estável.
 */
export async function lerMudancas(clientId: string, cursor: Cursor | null, limite: number, ganchoTeste?: () => Promise<void>): Promise<Mudancas> {
  const ate = await pontoEstavel(clientId, ganchoTeste);
  if (!cursor) {
    const inicio: Posicao = { t: ate.toISOString(), i: null };
    return { conversations: [], messages: [], cursor: codificar({ v: 1, k: clientId, c: inicio, m: inicio }), hasMore: false };
  }
  const [c, m] = await Promise.all([
    idsDepois("c", clientId, cursor.c, ate, limite + 1),
    idsDepois("m", clientId, cursor.m, ate, limite + 1),
  ]);
  const cPag = c.slice(0, limite);
  const mPag = m.slice(0, limite);
  const ultimaC = cPag[cPag.length - 1];
  const ultimaM = mPag[mPag.length - 1];
  const prox: Cursor = {
    v: 1,
    k: clientId,
    c: ultimaC ? { t: ultimaC.updated_at.toISOString(), i: ultimaC.id } : cursor.c,
    m: ultimaM ? { t: ultimaM.updated_at.toISOString(), i: ultimaM.id } : cursor.m,
  };

  const [convs, msgs] = await Promise.all([
    cPag.length ? prisma.chatConversation.findMany({ where: { id: { in: cPag.map((x) => x.id) } }, omit: { messages: true } }) : [],
    mPag.length
      ? prisma.chatMessage.findMany({
          where: { id: { in: mPag.map((x) => x.id) } },
          select: { id: true, conversationId: true, sender: true, text: true, status: true, statusReason: true, createdAt: true, updatedAt: true, direction: true, kind: true, origin: true },
        })
      : [],
  ]);
  const convPorId = new Map((convs as LinhaConversa[]).map((x) => [x.id, x]));
  const msgPorId = new Map((msgs as LinhaMensagem[]).map((x) => [x.id, x]));
  // A linha relida pode ter mudado de novo depois do ponto estável: volta o estado atual (mais novo),
  // e a mudança nova reaparece na próxima consulta pelo updated_at novo.
  const conversations = cPag.flatMap((x) => {
    const r = convPorId.get(x.id);
    return r ? [{ ...r, potentialCents: Number(r.potentialCents) }] : [];
  });
  const messages = mPag.flatMap((x) => {
    const r = msgPorId.get(x.id);
    return r
      ? [{
          id: r.id,
          conversationId: r.conversationId,
          sender: r.sender,
          text: r.text,
          time: r.createdAt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" }),
          createdAt: r.createdAt.toISOString(),
          updatedAt: r.updatedAt?.toISOString() ?? null,
          status: r.status,
          statusReason: r.statusReason,
          direction: r.direction,
          kind: r.kind,
          origin: r.origin,
        }]
      : [];
  });
  return { conversations, messages, cursor: codificar(prox), hasMore: c.length > limite || m.length > limite };
}
