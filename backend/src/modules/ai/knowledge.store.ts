/**
 * 6.6/1: base de conhecimento por cliente no banco (knowledge_items). Parte pura em knowledge.ts.
 *
 * - Leitura para o montador (`carregarBaseParaContexto`): só itens ATIVOS da organização e do cliente, na ordem do
 *   montador, até MAX_ITENS_POR_CLIENTE, com o conteúdo INTEIRO (o CHECK limita a 50.000 caracteres). R1 da revisão:
 *   cortar no SQL antes da máscara podia mandar pedaço de e-mail à IA e esconder o corte; a máscara roda sobre o texto
 *   inteiro e só depois o montador aplica o teto, registrando o corte real (`cortado`, `omitidos`).
 * - Escrita (só pelas rotas da agência): toda consulta filtra organização E cliente. Travas na ordem do repositório,
 *   cliente e depois o resto: o cliente FOR KEY SHARE primeiro (espera o offboarding, que trava a linha FOR UPDATE, e
 *   recusa cliente CANCELADO); na criação, depois, a trava consultiva da base do cliente (teto de itens sem corrida).
 * - Edição e exclusão exigem a versão que a pessoa viu: outra versão = conflito (409), nada muda. Cada edição soma 1 à
 *   versão e grava updated_by. Sem histórico: a versão antiga do texto não fica guardada.
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { maskFreeText, type AiContextMasked } from "./context.js";
import { MAX_ITENS_POR_CLIENTE, compareKnowledge, type ItemValido, type KnowledgeForContext } from "./knowledge.js";

type Tx = Prisma.TransactionClient;
type Db = Pick<PrismaClient, "$transaction" | "$queryRaw" | "knowledgeItem">;

export async function carregarBaseParaContexto(
  db: Pick<PrismaClient, "$queryRaw">, a: { organizationId: string; clientId: string },
): Promise<KnowledgeForContext[]> {
  // ORDER BY igual a compareKnowledge: tipo na ordem de KNOWLEDGE_KINDS (o teste confere), created_at, id em bytes.
  const rows = await db.$queryRaw<Array<{ id: string; version: number; kind: string; title: string; content: string; created_at: Date }>>`
    SELECT id, version, kind, title, content, created_at
      FROM knowledge_items
     WHERE organization_id = ${a.organizationId} AND client_id = ${a.clientId} AND is_active
     ORDER BY CASE kind WHEN 'NUNCA_PROMETER' THEN 0 WHEN 'TOM' THEN 1 WHEN 'SERVICOS' THEN 2 WHEN 'PRECOS' THEN 3
                        WHEN 'HORARIOS' THEN 4 WHEN 'OUTROS' THEN 5 ELSE 6 END,
              created_at, id COLLATE "C"
     LIMIT ${MAX_ITENS_POR_CLIENTE}::int`;
  return rows.map((r) => ({ id: r.id, version: r.version, kind: r.kind, title: r.title, content: r.content, createdAt: r.created_at }));
}

export type ItemBase = {
  id: string; kind: string; title: string; content: string; isActive: boolean; version: number;
  createdAt: Date; updatedAt: Date; createdBy: string | null; updatedBy: string | null;
  /** O que a máscara vai esconder da IA neste item (telefone, e-mail, CPF escritos). Só contagem. */
  mascaras: Omit<AiContextMasked, "sobrenome">;
};

const SELECT_ITEM = {
  id: true, kind: true, title: true, content: true, isActive: true, version: true, createdAt: true, updatedAt: true, createdBy: true, updatedBy: true,
} as const;
type Linha = Prisma.KnowledgeItemGetPayload<{ select: typeof SELECT_ITEM }>;

function comMascaras(l: Linha): ItemBase {
  const c: AiContextMasked = { telefone: 0, email: 0, cpf: 0, sobrenome: 0 };
  maskFreeText(l.title, [], c);
  maskFreeText(l.content, [], c);
  return { ...l, mascaras: { telefone: c.telefone, email: c.email, cpf: c.cpf } };
}

export type Escopo = { organizationId: string; clientId: string };

/** Todos os itens do cliente (ativos e inativos), na ordem do montador. */
export async function listarBase(db: Pick<PrismaClient, "knowledgeItem">, e: Escopo): Promise<ItemBase[]> {
  const rows = await db.knowledgeItem.findMany({ where: { organizationId: e.organizationId, clientId: e.clientId }, select: SELECT_ITEM, take: MAX_ITENS_POR_CLIENTE + 1 });
  return rows.sort(compareKnowledge).map(comMascaras);
}

export type Recusa = { ok: false; code: "CLIENTE" | "CANCELADO" | "LIMITE" | "NOT_FOUND" | "VERSION_CONFLICT"; error: string; versaoAtual?: number };

/**
 * Cliente da organização, FOR KEY SHARE (barreira do offboarding). Primeira trava da transação. Cliente CANCELADO:
 * nada é criado nem editado; apagar continua valendo (tirar dado nunca é bloqueado pelo cancelamento).
 */
async function travarCliente(tx: Tx, e: Escopo, a: { aceitaCancelado?: boolean } = {}): Promise<Recusa | null> {
  const rows = await tx.$queryRaw<Array<{ status: string }>>`
    SELECT status FROM clients WHERE id = ${e.clientId} AND organization_id = ${e.organizationId} FOR KEY SHARE`;
  if (!rows.length) return { ok: false, code: "CLIENTE", error: "Cliente não encontrado." };
  if (rows[0].status === "CANCELADO" && !a.aceitaCancelado) return { ok: false, code: "CANCELADO", error: "Cliente cancelado: a base não pode mudar." };
  return null;
}

const OPCOES = { timeout: 15_000, maxWait: 15_000 } as const;

/** A contagem da máscara roda depois da transação (sem CPU sob trava). */
async function comMascarasDepois<T extends { ok: boolean }>(p: Promise<T | ({ ok: true; linha: Linha })>): Promise<T | { ok: true; item: ItemBase }> {
  const r = await p;
  return r.ok && "linha" in r ? { ok: true, item: comMascaras((r as { linha: Linha }).linha) } : (r as T);
}

export async function criarItem(db: Db, e: Escopo & { userId: string }, v: ItemValido): Promise<{ ok: true; item: ItemBase } | Recusa> {
  if (v.title === undefined || v.content === undefined) throw new Error("título e conteúdo obrigatórios");
  return comMascarasDepois<Recusa>(db.$transaction(async (tx) => {
    const r = await travarCliente(tx, e);
    if (r) return r;
    await tx.$queryRaw`SELECT 1 AS ok FROM (SELECT pg_advisory_xact_lock(hashtext(${`ai.knowledge:${e.clientId}`}))) AS t`;
    const n = await tx.knowledgeItem.count({ where: { organizationId: e.organizationId, clientId: e.clientId } });
    if (n >= MAX_ITENS_POR_CLIENTE) return { ok: false as const, code: "LIMITE" as const, error: `A base aceita até ${MAX_ITENS_POR_CLIENTE} itens por cliente. Junte ou apague itens antigos.` };
    const item = await tx.knowledgeItem.create({
      data: {
        organizationId: e.organizationId, clientId: e.clientId, title: v.title!, content: v.content!, kind: v.kind ?? "OUTROS",
        isActive: v.isActive ?? true, createdBy: e.userId, updatedBy: e.userId,
      },
      select: SELECT_ITEM,
    });
    return { ok: true as const, linha: item };
  }, OPCOES));
}

/** Conflito ou inexistente: distingue sem revelar item de outro cliente (fora do escopo = NOT_FOUND). */
async function recusaDaVersao(tx: Tx, e: Escopo, id: string): Promise<Recusa> {
  const atual = await tx.knowledgeItem.findFirst({ where: { id, organizationId: e.organizationId, clientId: e.clientId }, select: { version: true } });
  if (!atual) return { ok: false, code: "NOT_FOUND", error: "Item não encontrado." };
  return { ok: false, code: "VERSION_CONFLICT", error: "O item mudou desde que você abriu. Recarregue e tente de novo.", versaoAtual: atual.version };
}

export async function editarItem(db: Db, e: Escopo & { userId: string; id: string; version: number }, v: ItemValido): Promise<{ ok: true; item: ItemBase } | Recusa> {
  return comMascarasDepois<Recusa>(db.$transaction(async (tx) => {
    const r = await travarCliente(tx, e);
    if (r) return r;
    const n = await tx.knowledgeItem.updateMany({
      where: { id: e.id, organizationId: e.organizationId, clientId: e.clientId, version: e.version },
      data: { ...v, version: { increment: 1 }, updatedBy: e.userId },
    });
    if (n.count === 0) return recusaDaVersao(tx, e, e.id);
    const item = await tx.knowledgeItem.findFirstOrThrow({ where: { id: e.id, organizationId: e.organizationId, clientId: e.clientId }, select: SELECT_ITEM });
    return { ok: true as const, linha: item };
  }, OPCOES));
}

export async function apagarItem(db: Db, e: Escopo & { id: string; version: number }): Promise<{ ok: true } | Recusa> {
  return db.$transaction(async (tx) => {
    const r = await travarCliente(tx, e, { aceitaCancelado: true });
    if (r) return r;
    const n = await tx.knowledgeItem.deleteMany({ where: { id: e.id, organizationId: e.organizationId, clientId: e.clientId, version: e.version } });
    if (n.count === 0) return recusaDaVersao(tx, e, e.id);
    return { ok: true as const };
  }, OPCOES);
}
