/**
 * 0.29: registro de cada pedido do titular atendido (L809). Só ids e contagens (L441).
 * A linha entra na mesma transação da exclusão: ou as duas ficam, ou nenhuma.
 */
import type { Prisma } from "@prisma/client";

/** Prazo legal para atender o pedido, em dias (L809). */
export const PRAZO_DIAS = 15;
const DIA_MS = 86_400_000;

export type KindPedido = "apagar_titular" | "exportar_titular" | "apagar_cliente";

/** Quem pediu. O controller passa o usuário na onda 2; até lá fica nulo. */
export interface PedidoOpts {
  requestedByUserId?: string;
}

export interface LinhaPedidoEntrada {
  kind: KindPedido;
  organizationId: string;
  clientId: string;
  subjectRef: string | null;
  result: Record<string, unknown>;
  requestedByUserId?: string | null;
  agora: Date;
}

export interface LinhaPedido {
  kind: KindPedido;
  organizationId: string;
  clientId: string;
  subjectRef: string | null;
  requestedByUserId: string | null;
  requestedAt: Date;
  dueAt: Date;
  status: "concluido";
  completedAt: Date;
  result: Record<string, number>;
}

/** Monta a linha de um pedido já atendido. Do result só ficam os números. */
export function linhaDoPedido(e: LinhaPedidoEntrada): LinhaPedido {
  const result: Record<string, number> = {};
  for (const [k, v] of Object.entries(e.result ?? {})) if (typeof v === "number" && Number.isFinite(v)) result[k] = v;
  return {
    kind: e.kind,
    organizationId: e.organizationId,
    clientId: e.clientId,
    subjectRef: e.subjectRef ?? null,
    requestedByUserId: e.requestedByUserId ?? null,
    requestedAt: e.agora,
    dueAt: new Date(e.agora.getTime() + PRAZO_DIAS * DIA_MS),
    status: "concluido",
    completedAt: e.agora,
    result,
  };
}

type Tx = Pick<Prisma.TransactionClient, "privacyRequest">;

export async function registrarPedido(tx: Tx, linha: LinhaPedido): Promise<void> {
  await tx.privacyRequest.create({ data: linha });
}

export const SITUACOES = ["todos", "abertos", "vencidos"] as const;
export type Situacao = (typeof SITUACOES)[number];

export function situacaoValida(v: unknown): v is Situacao {
  return typeof v === "string" && (SITUACOES as readonly string[]).includes(v);
}

/** Filtro da lista. Vencido = aberto com prazo antes de agora (prazo igual a agora não vence). */
export function filtroDaSituacao(situacao: string, agora: Date): Prisma.PrivacyRequestWhereInput {
  if (!situacaoValida(situacao)) throw new Error(`situacao inválida: ${situacao}`);
  if (situacao === "abertos") return { status: "aberto" };
  if (situacao === "vencidos") return { status: "aberto", dueAt: { lt: agora } };
  return {};
}

/** Conclui os pedidos abertos do cliente. status e completedAt andam juntos (CHECK do banco). */
export async function fecharPedidosAbertos(
  db: Pick<Prisma.TransactionClient, "privacyRequest">,
  clientId: string,
  kind: KindPedido,
  agora: Date,
): Promise<number> {
  const r = await db.privacyRequest.updateMany({
    where: { clientId, kind, status: "aberto" },
    data: { status: "concluido", completedAt: agora },
  });
  return r.count;
}
