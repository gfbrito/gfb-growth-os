/**
 * HUB.6: gravação do retro no Postgres (hub_retro_account_hour, hub_backfill_progress) e lista das contas.
 * O token vem de Client.metaToken pelo cliente Prisma com a extensão de segredos (decifra em memória);
 * ele só é devolvido a runBackfill, nunca é registrado.
 */
import { Prisma, PrismaClient } from "@prisma/client";
import type { prisma as appPrisma } from "../../../services/db.js";
import type { BackfillAccount, HourRow, ProgressRow, ProgressStatus, RetroStore } from "./retro.js";

type Db = typeof appPrisma;

/** "123" → "act_123", igual ao normAct do agendador (copiado para não carregar o agendador no script). */
export function normAct(id: string): string {
  const s = String(id ?? "").trim();
  return /^\d+$/.test(s) ? `act_${s}` : s;
}

const day = (d: Date | null | undefined): string | null => (d ? d.toISOString().slice(0, 10) : null);
const date = (s: string): Date => new Date(`${s}T00:00:00Z`);
const json = (v: unknown): Prisma.InputJsonValue | typeof Prisma.JsonNull => (v === null || v === undefined ? Prisma.JsonNull : (v as Prisma.InputJsonValue));
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

export function prismaRetroStore(db: Db): RetroStore {
  return {
    async getProgress(job, adAccountId) {
      const r = await db.hubBackfillProgress.findUnique({ where: { job_adAccountId: { job, adAccountId } } });
      if (!r) return null;
      return {
        job: r.job,
        adAccountId: r.adAccountId,
        clientId: r.clientId,
        status: r.status as ProgressStatus,
        since: day(r.since)!,
        until: day(r.until)!,
        timezoneName: r.timezoneName,
        spendDays: r.spendDays === null ? null : strList(r.spendDays),
        covered: Array.isArray(r.covered) ? (r.covered as unknown[]).filter((x): x is [string, string] => Array.isArray(x) && x.length === 2).map((x) => [String(x[0]), String(x[1])] as [string, string]) : [],
        firstHourlyDay: day(r.firstHourlyDay),
        daysOutOfWindow: strList(r.daysOutOfWindow),
        rows: r.rows,
        calls: r.calls,
        maxUsagePct: r.maxUsagePct,
        lastError: r.lastError,
        startedAt: r.startedAt,
        finishedAt: r.finishedAt,
      };
    },

    async saveProgress(p: ProgressRow) {
      const data = {
        clientId: p.clientId,
        status: p.status,
        since: date(p.since),
        until: date(p.until),
        timezoneName: p.timezoneName,
        spendDays: json(p.spendDays),
        covered: p.covered as unknown as Prisma.InputJsonValue,
        firstHourlyDay: p.firstHourlyDay ? date(p.firstHourlyDay) : null,
        daysOutOfWindow: p.daysOutOfWindow as unknown as Prisma.InputJsonValue,
        rows: p.rows,
        calls: p.calls,
        maxUsagePct: p.maxUsagePct,
        lastError: p.lastError ? p.lastError.slice(0, 500) : null,
        startedAt: p.startedAt,
        finishedAt: p.finishedAt,
      };
      await db.hubBackfillProgress.upsert({
        where: { job_adAccountId: { job: p.job, adAccountId: p.adAccountId } },
        create: { job: p.job, adAccountId: p.adAccountId, ...data },
        update: data,
      });
    },

    async upsertHours(rows: HourRow[]) {
      if (!rows.length) return 0;
      const fetchedAt = new Date();
      await db.$transaction(
        rows.map((r) => {
          const data = {
            clientId: r.clientId,
            timezoneName: r.timezoneName,
            currency: r.currency,
            spend: new Prisma.Decimal(r.spend),
            impressions: r.impressions,
            clicks: r.clicks,
            inlineLinkClicks: r.inlineLinkClicks,
            actions: json(r.actions),
            actionValues: json(r.actionValues),
            attributionWindows: r.attributionWindows,
            apiVersion: r.apiVersion,
            job: r.job,
            fetchedAt,
          };
          return db.hubRetroAccountHour.upsert({
            where: { adAccountId_date_hour: { adAccountId: r.adAccountId, date: date(r.date), hour: r.hour } },
            create: { adAccountId: r.adAccountId, date: date(r.date), hour: r.hour, ...data },
            update: data,
          });
        })
      );
      return rows.length;
    },

    async getToken(clientId) {
      const r = await db.client.findUnique({ where: { id: clientId }, select: { metaToken: true } });
      const t = r?.metaToken?.trim();
      return t ? t : null;
    },
  };
}

/**
 * Contas ligadas aos clientes, com o mesmo critério do agendador do sync (traffic.scheduler.ts):
 * cliente ativo, token válido e contas selecionadas. Uma conta em vários clientes vira uma entrada com
 * os clientes em ordem (o primeiro com permissão lê). `only` filtra pela lista do --contas.
 */
export async function listBackfillAccounts(db: Db, only?: string[] | null): Promise<{ accounts: BackfillAccount[]; notFound: string[] }> {
  const clients = await db.client.findMany({
    where: { isActive: true, metaTokenValid: true, AND: [{ metaToken: { not: null } }, { NOT: { metaToken: "" } }], NOT: { selectedAdAccountIds: { isEmpty: true } } },
    select: { id: true, selectedAdAccountIds: true },
    orderBy: { id: "asc" },
  });
  const byAcc = new Map<string, string[]>();
  for (const c of clients) {
    for (const a of new Set(c.selectedAdAccountIds.map(normAct))) {
      if (!/^act_\d+$/.test(a)) continue;
      const l = byAcc.get(a) ?? [];
      l.push(c.id);
      byAcc.set(a, l);
    }
  }
  const want = only?.length ? [...new Set(only.map(normAct))] : null;
  const ids = want ? want.filter((a) => byAcc.has(a)) : [...byAcc.keys()].sort();
  return {
    accounts: ids.map((adAccountId) => ({ adAccountId, clientIds: byAcc.get(adAccountId)! })),
    notFound: want ? want.filter((a) => !byAcc.has(a)) : [],
  };
}

/** Sync do Meta Ads rodando agora (ads_sync_log "rodando" nas últimas 3 h): o backfill não roda junto. */
export async function syncRodando(db: Db, now = new Date()): Promise<number> {
  return db.adsSyncLog.count({ where: { status: "rodando", startedAt: { gte: new Date(now.getTime() - 3 * 3_600_000) } } });
}

/** Chave da trava consultiva do backfill (uma cópia por vez). */
export const BACKFILL_LOCK_KEY = 7426100006n;

export interface Trava {
  ok: boolean;
  /** confere que a trava continua desta sessão (reentrante; se a conexão caiu, tenta pegar de novo) */
  confere(): Promise<boolean>;
  soltar(): Promise<void>;
}

/**
 * Trava consultiva de sessão (pg_try_advisory_lock) numa conexão própria (connection_limit=1), que fica aberta a
 * rodada inteira: uma segunda cópia do script recebe ok=false. `confere` roda antes de cada pedido (via guard).
 */
export async function tomarTrava(databaseUrl: string): Promise<Trava> {
  const u = new URL(databaseUrl);
  u.searchParams.set("connection_limit", "1");
  const c = new PrismaClient({ datasourceUrl: u.toString() });
  const tenta = async () => {
    const r = await c.$queryRaw<Array<{ ok: boolean }>>`SELECT pg_try_advisory_lock(${BACKFILL_LOCK_KEY}::bigint) AS ok`;
    return r[0]?.ok === true;
  };
  let ok = false;
  try {
    ok = await tenta();
  } catch (err) {
    await c.$disconnect();
    throw err;
  }
  return {
    ok,
    confere: async () => (ok ? tenta().catch(() => false) : false),
    soltar: async () => {
      await c.$executeRaw`SELECT pg_advisory_unlock_all()`.catch(() => undefined);
      await c.$disconnect();
    },
  };
}

/**
 * Guard da rodada (R5): antes de cada pedido confere que a trava continua desta cópia e que o sync do Meta Ads
 * não está rodando. Texto = motivo para parar a rodada.
 */
export function backfillGuard(db: Db, trava: Pick<Trava, "confere">): () => Promise<string | null> {
  return async () => {
    if (!(await trava.confere())) return "trava do backfill perdida ou com outra cópia";
    const n = await syncRodando(db);
    return n > 0 ? `${n} sync do Meta Ads rodando (ads_sync_log); retomar quando terminar` : null;
  };
}
