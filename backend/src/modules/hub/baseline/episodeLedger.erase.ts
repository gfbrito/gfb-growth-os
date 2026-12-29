/**
 * HUB.20: apaga o livro de episódios de um cliente, dentro da transação do desligamento (LGPD). A confirmação
 * semanal (hub_episode_weekly) não tem dado de cliente: fica.
 */
import type { Prisma } from "@prisma/client";

export async function eraseHubEpisodesClient(tx: Prisma.TransactionClient, clientId: string): Promise<number> {
  return (await tx.hubEpisodeLedger.deleteMany({ where: { clientId } })).count;
}
