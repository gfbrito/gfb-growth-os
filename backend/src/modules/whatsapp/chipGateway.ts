/**
 * V3.3-b: com WHATSAPP_GATEWAY_BY_CHIP_ENABLED=1, o executor acha a organização e o provedor pelo chip da linha.
 * Só SQL cru (o cliente Prisma gerado ainda não tem as colunas da V3.2). Sem a chave, nada daqui roda.
 * O provedor vem de whatsapp_instances.provider: channel_accounts não tem coluna provider.
 */
import type { PrismaClient, Prisma } from "@prisma/client";

type Sql = PrismaClient | Prisma.TransactionClient;

export const chipGatewayEnabled = () => process.env.WHATSAPP_GATEWAY_BY_CHIP_ENABLED === "1";

/** Textos de "não enviado" desta regra (vão para o pacote de textos). */
export const MOTIVOS_CHIP = {
  OUTRA_ORG: "não enviado: o chip é de outra organização",
  SEM_ORG: "não enviado: o chip está sem organização",
  OUTRO_PROVEDOR: "não enviado: o chip usa outro provedor",
  CONTA_DESLIGADA: "não enviado: a conta do chip foi desligada",
} as const;

export interface ChipConta {
  client_id: string | null;
  provider: string | null;
  organization_id: string | null;
  channel_account_id: string | null;
  conta_org: string | null;
  conta_status: string | null;
}

/** Chip e conta pelo instance_key; sem chip, null. */
export async function lerChipConta(db: Sql, instanceKey: string): Promise<ChipConta | null> {
  const linhas = await db.$queryRaw<ChipConta[]>`
    SELECT i.client_id, i.provider, i.organization_id, i.channel_account_id,
           ca.organization_id AS conta_org, ca.status AS conta_status
    FROM whatsapp_instances i LEFT JOIN channel_accounts ca ON ca.id = i.channel_account_id
    WHERE i.instance_key = ${instanceKey}
    LIMIT 1`;
  return linhas[0] ?? null;
}

export type DecisaoChip = { ok: true; org: string } | { ok: false; motivo: string };

/** De qual organização sai o envio. Chip de outra organização nunca usa o gateway da organização do cliente. */
export function decidirGatewayDoChip({ chip, clientOrg }: { chip: ChipConta; clientOrg: string | null }): DecisaoChip {
  // Chip e conta discordando da organização: recusa em vez de escolher uma.
  if (chip.organization_id && chip.conta_org && chip.organization_id !== chip.conta_org) return { ok: false, motivo: MOTIVOS_CHIP.OUTRA_ORG };
  const org = chip.organization_id || chip.conta_org || clientOrg;
  if (!org) return { ok: false, motivo: MOTIVOS_CHIP.SEM_ORG };
  if (org !== clientOrg) return { ok: false, motivo: MOTIVOS_CHIP.OUTRA_ORG };
  if (chip.conta_status === "released") return { ok: false, motivo: MOTIVOS_CHIP.CONTA_DESLIGADA };
  return { ok: true, org };
}

/** Linha antiga (provider nulo) confere com qualquer gateway. */
export const provedorConfere = (chipProvider: string | null, gatewayProvider: string) => !chipProvider || chipProvider === gatewayProvider;
