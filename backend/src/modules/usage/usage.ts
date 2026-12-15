/**
 * Contagem diária de aberturas por aba (V0-c). Só contagem: sem id de usuário, sem conteúdo de tela.
 * Tabela: usage_tab_daily. Só conta com USAGE_COUNT_ENABLED=1.
 */
import { Prisma } from "@prisma/client";

/** Abas do cliente e telas da agência que entram na contagem. O resto é recusado. */
export const ABAS_CONTADAS = [
  "dashboard", "reports", "organic", "traffic", "crm", "automacoes", "whatsapp", "media", "tasks",
  "clients", "users", "report-templates", "lead-notify", "whatsapp-gateway", "notifications", "push-campaigns",
] as const;

const SET_ABAS: ReadonlySet<string> = new Set(ABAS_CONTADAS);

export function abaContavel(tab: unknown): tab is (typeof ABAS_CONTADAS)[number] {
  return typeof tab === "string" && SET_ABAS.has(tab);
}

export function usageCountEnabled(): boolean {
  return process.env.USAGE_COUNT_ENABLED === "1";
}

/** Data (AAAA-MM-DD) em America/Sao_Paulo. */
export function diaBrasil(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export interface Abertura {
  organizationId: string;
  clientId: string | null;
  role: string;
  tab: string;
  day: string;
}

export interface UsageDb {
  $executeRaw(query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]): Promise<number>;
}

/** Soma 1 na linha do dia. Dois únicos parciais: um com cliente, outro sem. */
export async function contarAbertura(db: UsageDb, a: Abertura): Promise<void> {
  if (a.clientId) {
    await db.$executeRaw`
      INSERT INTO usage_tab_daily (day, organization_id, client_id, role, tab, opens, updated_at)
      VALUES (${a.day}::date, ${a.organizationId}, ${a.clientId}, ${a.role}, ${a.tab}, 1, now())
      ON CONFLICT (day, organization_id, client_id, role, tab) WHERE client_id IS NOT NULL
      DO UPDATE SET opens = usage_tab_daily.opens + 1, updated_at = now()`;
    return;
  }
  await db.$executeRaw`
    INSERT INTO usage_tab_daily (day, organization_id, role, tab, opens, updated_at)
    VALUES (${a.day}::date, ${a.organizationId}, ${a.role}, ${a.tab}, 1, now())
    ON CONFLICT (day, organization_id, role, tab) WHERE client_id IS NULL
    DO UPDATE SET opens = usage_tab_daily.opens + 1, updated_at = now()`;
}
