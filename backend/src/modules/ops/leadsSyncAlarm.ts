/**
 * Alarme por cliente da busca de leads parada (0.19c).
 * Cliente ativo com aviso de lead ligado cuja busca mais antiga passa de 3 ciclos vira tarefa de
 * sistema no painel. Sem WhatsApp, e-mail ou push. Conta sem busca nenhuma conta a partir da criação.
 */
import { prisma } from "../../services/db.js";
import { ensureSystemTask } from "../tasks/systemTasks.service.js";
import { leadsEveryMs, normAct } from "../traffic/traffic.scheduler.js";

export const STALE_CYCLES = 3;
export const REALERT_MS = 6 * 3600_000;

export interface LeadsSyncRow {
  clientId: string;
  clientName: string;
  /** Busca mais antiga entre as contas do cliente (null = nunca buscou). */
  lastLeadsSyncAt: Date | null;
  /** Criação da conta de anúncio dessa busca, usada quando não há busca. */
  createdAt: Date;
}

export interface StaleClient {
  clientId: string;
  clientName: string;
  ultimaBusca: Date | null;
  ciclosAtrasados: number;
}

/** Devolve os clientes com busca mais velha que 3 ciclos, o mais atrasado primeiro. */
export function staleLeadsSync(rows: LeadsSyncRow[], now: Date): StaleClient[] {
  const out: StaleClient[] = [];
  for (const r of rows) {
    const ref = r.lastLeadsSyncAt ?? r.createdAt;
    // Maior ciclo entre a busca e agora: na virada para o horário comercial a última busca ainda era de 15 min.
    const cycle = Math.max(leadsEveryMs(now), leadsEveryMs(ref));
    const age = now.getTime() - ref.getTime();
    if (age <= STALE_CYCLES * cycle) continue;
    out.push({ clientId: r.clientId, clientName: r.clientName, ultimaBusca: r.lastLeadsSyncAt, ciclosAtrasados: Math.floor(age / cycle) });
  }
  return out.sort((a, b) => b.ciclosAtrasados - a.ciclosAtrasados);
}

/** Parte do prisma que a leitura usa; o teste injeta um falso. */
export interface LeadsSyncDb {
  client: { findMany: (a: any) => Promise<Array<{ id: string; name: string; selectedAdAccountIds?: string[] }>> };
  adsAccount: { findMany: (a: any) => Promise<Array<{ clientId: string; adAccountId?: string; lastLeadsSyncAt: Date | null; createdAt: Date }>> };
}

/** Uma linha por cliente ativo com aviso ligado, com a conta de busca mais antiga. */
export async function loadLeadsSyncRows(db: LeadsSyncDb): Promise<LeadsSyncRow[]> {
  const clients = await db.client.findMany({ where: { isActive: true, leadNotifyEnabled: true }, select: { id: true, name: true, selectedAdAccountIds: true } });
  if (!clients.length) return [];
  const accounts = await db.adsAccount.findMany({
    where: { clientId: { in: clients.map((c) => c.id) } },
    select: { clientId: true, adAccountId: true, lastLeadsSyncAt: true, createdAt: true },
  });
  // Só contas ainda selecionadas: o agendador não busca as desmarcadas.
  const selected = new Map(clients.map((c) => [c.id, new Set((c.selectedAdAccountIds ?? []).map(normAct))]));
  const worst = new Map<string, { lastLeadsSyncAt: Date | null; createdAt: Date }>();
  for (const a of accounts) {
    if (!a.adAccountId || !selected.get(a.clientId)?.has(normAct(a.adAccountId))) continue;
    const cur = worst.get(a.clientId);
    const ref = (x: { lastLeadsSyncAt: Date | null; createdAt: Date }) => (x.lastLeadsSyncAt ?? x.createdAt).getTime();
    if (!cur || ref(a) < ref(cur)) worst.set(a.clientId, { lastLeadsSyncAt: a.lastLeadsSyncAt, createdAt: a.createdAt });
  }
  return clients.flatMap((c) => {
    const w = worst.get(c.id);
    return w ? [{ clientId: c.id, clientName: c.name, ...w }] : [];
  });
}

const brt = (d: Date) => new Date(d.getTime() - 3 * 3600_000);
const two = (n: number) => String(n).padStart(2, "0");

/** "HH:MM de DD/MM" em horário de Brasília. */
export function fmtBusca(d: Date): string {
  const b = brt(d);
  return `${two(b.getUTCHours())}:${two(b.getUTCMinutes())} de ${two(b.getUTCDate())}/${two(b.getUTCMonth() + 1)}`;
}

export interface AlarmDeps {
  load: () => Promise<LeadsSyncRow[]>;
  ensure: typeof ensureSystemTask;
  /** Última vez que cada cliente foi avisado (ms). */
  lastAlertAt: Map<string, number>;
}

const defaultAlertAt = new Map<string, number>();

/** Abre a tarefa de cada cliente parado, no máximo uma vez a cada 6 h por cliente. */
export async function runLeadsSyncAlarm(
  now: Date,
  deps: AlarmDeps = { load: () => loadLeadsSyncRows(prisma as unknown as LeadsSyncDb), ensure: ensureSystemTask, lastAlertAt: defaultAlertAt }
): Promise<number> {
  let abertas = 0;
  for (const c of staleLeadsSync(await deps.load(), now)) {
    const last = deps.lastAlertAt.get(c.clientId);
    if (last != null && now.getTime() - last < REALERT_MS) continue;
    const quando = c.ultimaBusca ? `A última busca de leads da Meta foi às ${fmtBusca(c.ultimaBusca)}.` : "A busca de leads da Meta ainda não rodou para este cliente.";
    try {
      await deps.ensure({
        clientId: c.clientId,
        sourceRef: `leads-sync-stale:${c.clientId}`,
        area: "META_ADS",
        priority: "HIGH",
        title: `Busca de leads parada: ${c.clientName}`,
        descriptionMarkdown: `${quando} Os avisos de lead deste cliente podem estar atrasados. Confira o token e a conta de anúncios.`,
        link: "traffic",
      });
      deps.lastAlertAt.set(c.clientId, now.getTime());
      abertas++;
    } catch (e) {
      console.error("[leadsSyncAlarm] falha ao abrir tarefa", c.clientId, e);
    }
  }
  return abertas;
}
