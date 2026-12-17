/** 3.1c: acha a conta oficial (Cloud API) de uma conversa; null para chip EvoGo/Evolution ou conta de outro cliente. */
export interface ContaOficial {
  channelAccountId: string;
  cloudAccountId: string;
}

interface ContaDb {
  whatsAppCloudAccount: { findUnique: (args: unknown) => Promise<{ id: string; status: string | null; channelAccount: { clientId: string | null; organizationId: string; channel: string; status: string; scope: string } | null } | null> };
}

export async function acharContaOficial(db: unknown, clientId: string, numberId: string | null, organizationId: string): Promise<ContaOficial | null> {
  if (!numberId) return null;
  const row = await (db as ContaDb).whatsAppCloudAccount.findUnique({
    where: { channelAccountId: numberId },
    select: { id: true, status: true, channelAccount: { select: { clientId: true, organizationId: true, channel: true, status: true, scope: true } } },
  });
  const ca = row?.channelAccount;
  if (!row || row.status !== "CONNECTED" || !ca || ca.organizationId !== organizationId || ca.channel !== "whatsapp" || ca.status !== "active" || ca.scope !== "CLIENT" || ca.clientId !== clientId) return null;
  return { channelAccountId: numberId, cloudAccountId: row.id };
}
