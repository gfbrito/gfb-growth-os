/**
 * 1.22b-a: encerrar cliente numa transação. Só freia e registra; nada é apagado aqui.
 * DECISAO PROVISÓRIA D17: pedido de exclusão aberto com prazo de 30 dias; a exclusão segue
 * manual pelo POST /api/crm/offboard, que fecha o pedido.
 */
import type { Prisma } from "@prisma/client";

type Db = (typeof import("../../services/db.js"))["prisma"];

export const PRAZO_APAGAR_DIAS = 30;
const MOTIVO_MIN = 5;
const MOTIVO_MAX = 300;

export type Validacao = { ok: true; motivo: string } | { ok: false; code: "NOME" | "MOTIVO" };

/** confirm tem que ser igual ao nome do cadastro, sem aparar; motivo aparado de 5 a 300 letras. */
export function validarPedido(a: { confirm: unknown; motivo: unknown; nome: string }): Validacao {
  if (typeof a.confirm !== "string" || a.confirm !== a.nome) return { ok: false, code: "NOME" };
  const motivo = typeof a.motivo === "string" ? a.motivo.trim() : "";
  if (motivo.length < MOTIVO_MIN || motivo.length > MOTIVO_MAX) return { ok: false, code: "MOTIVO" };
  return { ok: true, motivo };
}

export function apagarAte(agora: Date): Date {
  return new Date(agora.getTime() + PRAZO_APAGAR_DIAS * 86_400_000);
}

export interface Encerrado {
  encerradoEm: Date;
  apagarAte: Date;
  contas: number;
  fluxos: number;
}

const contagem = (result: Prisma.JsonValue, k: string): number => {
  const v = result && typeof result === "object" && !Array.isArray(result) ? (result as Record<string, unknown>)[k] : 0;
  return typeof v === "number" ? v : 0;
};

export async function encerrarCliente(
  db: Db,
  a: { clientId: string; organizationId: string; userId: string; motivo: string; agora?: Date },
): Promise<Encerrado> {
  const agora = a.agora ?? new Date();
  return db.$transaction(async (tx) => {
    // FIX-lead-cliente: o vínculo (status) muda aqui. Trava do roteamento primeiro (ordem: roteamento → cliente →
    // linhas); a retirada da prova vai na mesma transação (import tardio: o módulo é usado sem banco nos testes)
    const { applyLinkChange, linkSnapOf, lockClientLink, routingLock, ROUTING_LOCK_WAIT_MS } = await import("../traffic/leadRouting.estado.js");
    await routingLock(tx, ROUTING_LOCK_WAIT_MS);
    // Trava a linha: dois cliques ao mesmo tempo não criam dois pedidos.
    await tx.$queryRaw`SELECT id FROM clients WHERE id = ${a.clientId} FOR UPDATE`;
    const cli = await tx.client.findUniqueOrThrow({
      where: { id: a.clientId },
      select: { status: true, cancellationReason: true, whatsappSendsPausedAt: true },
    });

    const aberto = await tx.privacyRequest.findFirst({
      where: { clientId: a.clientId, kind: "apagar_cliente", status: "aberto" },
      orderBy: { requestedAt: "desc" },
    });
    if (cli.status === "CANCELADO" && aberto) {
      return {
        encerradoEm: aberto.requestedAt,
        apagarAte: aberto.dueAt,
        contas: contagem(aberto.result, "contas"),
        fluxos: contagem(aberto.result, "fluxos"),
      };
    }

    const linkBefore = await lockClientLink(tx, a.clientId);
    const u = await tx.client.update({
      where: { id: a.clientId },
      data: {
        status: "CANCELADO",
        ...(cli.cancellationReason?.trim() ? {} : { cancellationReason: a.motivo }),
        ...(cli.whatsappSendsPausedAt ? {} : { whatsappSendsPausedAt: agora, whatsappSendsPausedBy: a.userId }),
        metaToken: null,
        metaTokenValid: false,
        updatedAt: agora,
      },
    });
    await applyLinkChange(tx, a.clientId, linkBefore, linkSnapOf(u), agora);
    const contas = await tx.channelAccount.updateMany({
      where: { clientId: a.clientId, status: "active" },
      data: { status: "released", releasedAt: agora },
    });
    const fluxos = await tx.automationFlow.updateMany({
      where: { clientId: a.clientId, status: { in: ["no_ar", "em_teste"] } },
      data: { status: "pausada" },
    });
    const pedido = await tx.privacyRequest.create({
      data: {
        organizationId: a.organizationId,
        clientId: a.clientId,
        kind: "apagar_cliente",
        status: "aberto",
        requestedAt: agora,
        dueAt: apagarAte(agora),
        requestedByUserId: a.userId,
        subjectRef: null,
        result: { contas: contas.count, fluxos: fluxos.count },
      },
    });
    await tx.governanceEvent.create({
      data: {
        organizationId: a.organizationId,
        clientId: a.clientId,
        actorUserId: a.userId,
        kind: "pausa",
        target: "cliente.encerrar",
        before: { status: cli.status },
        after: { status: "CANCELADO" },
        motivo: a.motivo,
      },
    });
    return { encerradoEm: pedido.requestedAt, apagarAte: pedido.dueAt, contas: contas.count, fluxos: fluxos.count };
  });
}
