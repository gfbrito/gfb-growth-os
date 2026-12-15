/**
 * 1.2-a: token da EvoGo de cada chip, guardado em app_settings ("whatsapp.evogo.chip:<instanceKey>", valor { token }).
 * O token é cifrado pela extensão do Prisma (AppSetting.value.token). Nada aqui chama a EvoGo.
 * Quem chama passa o cliente do banco; loadChipTokens é lido pela 1.2-b.
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { GatewaySemOrganizacaoError } from "./gatewayConfig.js";

export const CHIP_TOKEN_PREFIX = "whatsapp.evogo.chip:";

const INSTANCE_KEY_RE = /^(?!.*\.\.)[A-Za-z0-9](?:[A-Za-z0-9_.-]{0,62}[A-Za-z0-9])?$/;
const RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const chaveValida = (k: string) => INSTANCE_KEY_RE.test(k) && !RESERVED_KEYS.has(k);

export class ChaveDoChipInvalidaError extends Error {
  constructor() {
    super("chave do chip inválida");
    this.name = "ChaveDoChipInvalidaError";
  }
}

/** Chave de app_settings do chip. Lança se o instanceKey tiver espaço, barra, dois-pontos ou passar de 64. */
export function chipTokenKey(instanceKey: unknown): string {
  const k = typeof instanceKey === "string" ? instanceKey.trim() : "";
  if (!chaveValida(k)) throw new ChaveDoChipInvalidaError();
  return CHIP_TOKEN_PREFIX + k;
}

export function instanceKeyFromSettingKey(key: string): string | null {
  if (typeof key !== "string" || !key.startsWith(CHIP_TOKEN_PREFIX)) return null;
  const k = key.slice(CHIP_TOKEN_PREFIX.length);
  return chaveValida(k) ? k : null;
}

function exigeOrganizacao(organizationId: unknown): asserts organizationId is string {
  if (typeof organizationId !== "string" || !organizationId.trim()) throw new GatewaySemOrganizacaoError();
}

type Db = Pick<PrismaClient, "appSetting"> | Prisma.TransactionClient;
type Sql = Pick<PrismaClient, "$queryRaw"> | Prisma.TransactionClient;

/** Token de cada chip da organização, já decifrado pela extensão. Token vazio fica de fora. */
export async function loadChipTokens(db: Db, organizationId: string): Promise<Record<string, string>> {
  exigeOrganizacao(organizationId);
  const rows = await db.appSetting.findMany({
    where: { organizationId, key: { startsWith: CHIP_TOKEN_PREFIX } },
    select: { key: true, value: true },
  });
  const out: Record<string, string> = Object.create(null);
  for (const r of rows) {
    const k = instanceKeyFromSettingKey(r.key);
    const v = r.value as { token?: unknown } | null;
    const token = v && typeof v === "object" && typeof v.token === "string" ? v.token.trim() : "";
    if (k && token) out[k] = token;
  }
  return out;
}

/**
 * Chip é da organização pelo cliente dele ou pela coluna organization_id (V3.2, só SQL cru).
 * Chip sem cliente e sem organization_id dá false.
 */
export async function chipDaOrganizacao(db: Sql, organizationId: string, instanceKey: string): Promise<boolean> {
  exigeOrganizacao(organizationId);
  const rows = await db.$queryRaw<Array<{ ok: number }>>`
    SELECT 1 AS ok
      FROM whatsapp_instances i
      LEFT JOIN clients c ON c.id = i.client_id
     WHERE i.instance_key = ${instanceKey}
       AND COALESCE(i.organization_id, c.organization_id) = ${organizationId}
       AND (c.organization_id IS NULL OR c.organization_id = ${organizationId})
     LIMIT 1`;
  return rows.length > 0;
}
