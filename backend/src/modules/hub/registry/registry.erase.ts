/**
 * HUB.10: apaga o cadastro do hub de um cliente, dentro da transação do desligamento (LGPD).
 * Ordem pelas FKs: metas e identidades, afirmações, unidades, vínculo com o grupo econômico.
 */
import type { Prisma } from "@prisma/client";

export async function eraseHubRegistryClient(tx: Prisma.TransactionClient, clientId: string): Promise<Record<string, number>> {
  const hubMetas = (await tx.hubBudgetTarget.deleteMany({ where: { clientId } })).count;
  const hubIdentidades = (await tx.hubIdentity.deleteMany({ where: { clientId } })).count;
  const hubAfirmacoes = (await tx.hubFieldClaim.deleteMany({ where: { clientId } })).count;
  const hubLojas = (await tx.hubStoreUnit.deleteMany({ where: { clientId } })).count;
  const grupos = (await tx.hubEconomicGroupMember.findMany({ where: { clientId }, select: { groupId: true } })).map((m) => m.groupId);
  const hubGrupoMembros = (await tx.hubEconomicGroupMember.deleteMany({ where: { clientId } })).count;
  // Grupo que ficou sem cliente sai junto (nome e evidência eram dele).
  for (const id of grupos) {
    if (await tx.hubEconomicGroupMember.findFirst({ where: { groupId: id }, select: { clientId: true } })) continue;
    await tx.hubIdentity.updateMany({ where: { economicGroupId: id }, data: { economicGroupId: null } });
    await tx.hubEconomicGroup.deleteMany({ where: { id } });
  }
  // "Negado pela loja X" nas identidades dos outros clientes: tira o id do cliente que saiu.
  await tx.$executeRaw`UPDATE hub_identities SET negated_by_client_ids = array_remove(negated_by_client_ids, ${clientId})
    WHERE ${clientId} = ANY(negated_by_client_ids)`;
  return { hubLojas, hubIdentidades, hubAfirmacoes, hubMetas, hubGrupoMembros };
}
