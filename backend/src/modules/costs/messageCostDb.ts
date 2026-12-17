/**
 * V3.13b (C2): leitura do medidor no banco. Sempre dentro da organização (clients.organization_id)
 * e, se pedido, de um cliente dela. Só mensagens de saída (preço ausente = incerto). Sem telefone nem texto.
 */
import { prisma } from "../../services/db.js";
import { DEFAULT_RATE_COUNTRY, DEFAULT_RATE_CURRENCY, META_WHATSAPP_PROVIDER } from "./costRatesCheck.js";
import type { CostRate } from "./costRates.js";
import { limitesDoMes, somarCustos, type CustoCliente, type LinhaMedidor } from "./messageCost.js";

type Db = Pick<typeof prisma, "$queryRaw">;

export async function custoMensagensPorClienteMes(
  organizationId: string,
  mes: string,
  clientId: string | null = null,
  db: Db = prisma,
): Promise<{ mes: string; country: string; currency: string; clientes: CustoCliente[] }> {
  const { inicio, fim } = limitesDoMes(mes);
  // Instante da mensagem: message_at, ou created_at quando o painel não preenche (colunasMensagem). Limites em UTC explícito.
  // Preço ausente conta como incerto (nunca some): só fora quando o número não é da conta oficial e nada foi informado.
  const linhas = await db.$queryRaw<Array<{ client_id: string; dia: string; category: string; billable: boolean | null; n: number }>>`
    SELECT m.client_id, to_char(COALESCE(m.message_at, m.created_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS dia,
           COALESCE(m.pricing_category, 'desconhecida') AS category,
           CASE WHEN m.pricing_category IS NULL AND m.pricing_billable IS NOT FALSE THEN NULL ELSE m.pricing_billable END AS billable,
           count(*)::int AS n
    FROM chat_messages m JOIN clients cl ON cl.id = m.client_id
    WHERE cl.organization_id = ${organizationId}
      AND (${clientId}::text IS NULL OR m.client_id = ${clientId})
      AND m.direction = 'OUT'
      AND (m.pricing_category IS NOT NULL OR m.pricing_billable IS NOT NULL
           OR EXISTS (SELECT 1 FROM whatsapp_cloud_accounts w WHERE w.channel_account_id = m.number_id))
      AND COALESCE(m.message_at, m.created_at) >= (${inicio}::date)::timestamp AT TIME ZONE 'UTC'
      AND COALESCE(m.message_at, m.created_at) < (${fim}::date)::timestamp AT TIME ZONE 'UTC'
    GROUP BY 1, 2, 3, 4`;
  const tarifas = await db.$queryRaw<CostRate[]>`
    SELECT provider, category, country, currency, amount::text AS amount,
           to_char(valid_from, 'YYYY-MM-DD') AS "validFrom", to_char(read_at, 'YYYY-MM-DD') AS "readAt", source_url AS "sourceUrl"
    FROM cost_rates
    WHERE provider = ${META_WHATSAPP_PROVIDER} AND country = ${DEFAULT_RATE_COUNTRY}
      AND currency = ${DEFAULT_RATE_CURRENCY} AND valid_from < ${fim}::date`;
  const medidor: LinhaMedidor[] = linhas.map((l) => ({ clientId: l.client_id, dia: l.dia, category: l.category, billable: l.billable, n: l.n }));
  return {
    mes, country: DEFAULT_RATE_COUNTRY, currency: DEFAULT_RATE_CURRENCY,
    clientes: somarCustos(medidor, tarifas, { provider: META_WHATSAPP_PROVIDER, country: DEFAULT_RATE_COUNTRY, currency: DEFAULT_RATE_CURRENCY }),
  };
}
