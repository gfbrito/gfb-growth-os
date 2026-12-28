/**
 * GT.6a: gravação das metas do painel de Tráfego (PUT /api/traffic/:clientId/config) com trilha persistente.
 * Só usada com GOV_AUDIT_PERSIST_ENABLED=1 (desligada, a rota segue com repo.saveAccountSettings, como hoje).
 * A mudança é local: as metas e o evento `meta` em governance_events vão na MESMA transação (05 §8.2).
 * Se o evento não grava, a transação inteira volta e as metas ficam como estavam (fail-closed).
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { alvoMeta, registrarEvento } from "../governance/eventos.js";
import type { EventoSensivel, TrilhaDb } from "../governance/eventos.js";

export interface SalvarMetasArgs {
  clientId: string;
  conta: string;
  organizationId: string | null | undefined;
  userId: string | null;
  actorRole: string | null | undefined;
  requestId: string | null | undefined;
  /** settings antes da mudança ({} ou null = sem metas do painel) */
  antes: Record<string, unknown> | null | undefined;
  /** settings que serão gravados ({} no reset) */
  depois: Record<string, unknown>;
  reset: boolean;
}

export type Registrar = (tx: TrilhaDb, ev: EventoSensivel) => Promise<unknown>;

export async function salvarMetasComTrilha(
  db: Pick<PrismaClient, "$transaction">,
  p: SalvarMetasArgs,
  registrar: Registrar = registrarEvento,
): Promise<void> {
  await db.$transaction(async (tx: Prisma.TransactionClient) => {
    await tx.adsAccount.upsert({
      where: { clientId_adAccountId: { clientId: p.clientId, adAccountId: p.conta } },
      create: { clientId: p.clientId, adAccountId: p.conta, settings: p.depois as Prisma.InputJsonValue },
      update: { settings: p.depois as Prisma.InputJsonValue },
    });
    await registrar(tx, {
      kind: "meta",
      organizationId: p.organizationId,
      clientId: p.clientId,
      actorUserId: p.userId,
      actorRole: p.actorRole,
      target: alvoMeta(p.conta),
      before: { conta: p.conta, ...(p.antes ?? {}) },
      after: p.reset ? { conta: p.conta, reset: true } : { conta: p.conta, ...p.depois },
      motivo: p.reset ? "reset" : "ajuste_meta",
      result: "ok",
      requestId: p.requestId,
    });
  });
}
