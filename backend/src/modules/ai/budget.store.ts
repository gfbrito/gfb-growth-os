/**
 * 6.3: reserva do teto de IA no banco (ver budget.ts). Uma trava consultiva única por transação serializa
 * reservas e fechamentos: duas chamadas simultâneas nunca leem o mesmo uso e ambas passam do teto.
 *
 * Sem migração, em app_settings de `_system`:
 * - `ai.reserva:<AAAA-MM>:<uuid>` = { organizationId, clientId, month, usd, expiraEm, vencida? }: reserva de uma
 *   tentativa; o id da reserva é `<AAAA-MM>:<uuid>`, e a leitura sob a trava pega só as do mês.
 *   Vencida (processo caiu ou acerto não gravou): o valor vai para a possível cobrança e a linha fica marcada
 *   `vencida: true`; se o acerto chegar depois, desconta da possível cobrança e grava o custo real.
 * - `ai.possivel:<clientId>:<AAAA-MM>` = { usd, organizationId }: possível cobrança (tempo limite, rede,
 *   resposta ilegível ou reserva órfã vencida). Conta no teto; não entra em ai_usage.
 * - `ai.alerta.naocabe:<global|clientId>:<AAAA-MM>`: marca do primeiro alerta "não cabe" do mês (sobrevive a reinício).
 * ai_usage.cost_usd recebe só o custo real, na mesma transação que fecha a reserva; acerto repetido de reserva
 * já fechada não grava de novo (idempotente).
 * Limpeza oportunista dentro da reserva: até LIMPEZA_LOTE linhas de reserva, possível cobrança e marca de
 * alerta de meses anteriores ao mês passado (o mês passado fica para acerto atrasado na virada).
 * Ao bater o teto, a pausa (ai.run ou a do cliente) é gravada na transação; a linha GOV sai depois do commit.
 * Funções de runbook (sem rota): gravar teto global e câmbio, teto do cliente e liberar o cliente.
 */
import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { SYSTEM_ORG } from "../push/push.vapid.js";
import { logger } from "../../utils/logger.js";
import {
  CHAVE_BUDGET, RESERVA_PRAZO_MS, chavePausaCliente, chaveTetoCliente, clientePausado, decideReserve, mesDe, parseBudgetGlobal,
  parseTetoCliente, type AiBudgetStore, type BudgetIdentity, type ReserveResult,
} from "./budget.js";

const TRAVA = "ai.budget";
const QUEM_SISTEMA = "sistema:teto-ia";
export const PREFIXO_RESERVA = "ai.reserva:";
export const PREFIXO_POSSIVEL = "ai.possivel:";
export const PREFIXO_ALERTA_NAO_CABE = "ai.alerta.naocabe:";
export const LIMPEZA_LOTE = 50;
export const chavePossivel = (clientId: string, month: Date) => `${PREFIXO_POSSIVEL}${clientId}:${mesDe(month)}`;

type Tx = Prisma.TransactionClient;
type Reserva = { organizationId: string; clientId: string; month: string; usd: string; expiraEm: string; vencida?: boolean };
const ZERO = new Prisma.Decimal(0);
const D = (v: unknown) => { try { return new Prisma.Decimal(v as string); } catch { return ZERO; } };

async function travar(tx: Tx) {
  await tx.$queryRaw`SELECT 1 AS ok FROM (SELECT pg_advisory_xact_lock(hashtext(${TRAVA}))) AS t`;
}
async function gravar(tx: Pick<Tx, "appSetting">, key: string, value: Prisma.InputJsonObject, por: string) {
  await tx.appSetting.upsert({
    where: { organizationId_key: { organizationId: SYSTEM_ORG, key } },
    create: { organizationId: SYSTEM_ORG, key, value, updatedBy: por },
    update: { value, updatedBy: por },
  });
}
/** Soma ao contador de possível cobrança (sob a trava); delta negativo desconta, sem passar de zero. */
async function somarPossivel(tx: Tx, r: Pick<Reserva, "organizationId" | "clientId" | "month">, delta: Prisma.Decimal) {
  const key = chavePossivel(r.clientId, new Date(r.month));
  const atual = await tx.appSetting.findUnique({ where: { organizationId_key: { organizationId: SYSTEM_ORG, key } } });
  const antes = D((atual?.value as { usd?: unknown } | undefined)?.usd ?? 0);
  const novo = Prisma.Decimal.max(0, antes.plus(delta));
  await gravar(tx, key, { usd: novo.toString(), organizationId: r.organizationId }, QUEM_SISTEMA);
}
/**
 * Remove a reserva. Se ela já tinha vencido, o valor dela sai da possível cobrança (o desfecho agora é
 * conhecido). Devolve a reserva removida, ou null se não existia.
 */
async function fecharReserva(tx: Tx, reservaId: string): Promise<Reserva | null> {
  const key = `${PREFIXO_RESERVA}${reservaId}`;
  const row = await tx.appSetting.findUnique({ where: { organizationId_key: { organizationId: SYSTEM_ORG, key } } });
  if (!row) return null;
  await tx.appSetting.delete({ where: { organizationId_key: { organizationId: SYSTEM_ORG, key } } });
  const r = row.value as Reserva;
  if (r.vencida) await somarPossivel(tx, r, D(r.usd).neg());
  return r;
}

export function createPrismaBudgetStore(db: PrismaClient, now: () => Date = () => new Date()): AiBudgetStore {
  return {
    async reserve(identity, estimateUsd) {
      const gov: Array<() => void> = [];
      const result = await db.$transaction(async (tx): Promise<ReserveResult> => {
        await travar(tx);
        const agora = now();
        const mes = identity.month.toISOString();
        const pausaKey = chavePausaCliente(identity.clientId);
        const tetoKey = chaveTetoCliente(identity.clientId);
        const anterior = new Date(Date.UTC(identity.month.getUTCFullYear(), identity.month.getUTCMonth() - 1, 1));
        const corte = mesDe(anterior);
        // Limpeza oportunista e limitada de meses fechados (antes do mês passado).
        const limpas = await tx.$executeRaw`DELETE FROM app_settings WHERE organization_id = ${SYSTEM_ORG} AND key IN (
          SELECT key FROM app_settings WHERE organization_id = ${SYSTEM_ORG} AND (
            (key LIKE 'ai.reserva:%' AND substr(key, 12, 7) < ${corte})
            OR ((key LIKE 'ai.possivel:%' OR key LIKE 'ai.alerta.naocabe:%') AND right(key, 7) < ${corte}))
          LIMIT ${LIMPEZA_LOTE})`;
        if (limpas > 0) logger.info({ ai: "limpeza", linhas: limpas, antesDe: corte }, "IA: reservas e contadores de meses fechados apagados");
        const rows = await tx.appSetting.findMany({
          where: { organizationId: SYSTEM_ORG, OR: [
            { key: { in: [CHAVE_BUDGET, tetoKey, pausaKey] } },
            { key: { startsWith: `${PREFIXO_RESERVA}${mesDe(identity.month)}:` } },
            { key: { startsWith: PREFIXO_POSSIVEL, endsWith: `:${mesDe(identity.month)}` } },
          ] },
          select: { key: true, value: true },
        });
        const val = (k: string) => rows.find((r) => r.key === k)?.value;
        // Reservas órfãs vencidas viram possível cobrança.
        let abertasGlobal = ZERO, abertasCliente = ZERO;
        const extraPossivel = new Map<string, Prisma.Decimal>(); // clientId -> soma vencida deste mês
        for (const row of rows.filter((r) => r.key.startsWith(PREFIXO_RESERVA))) {
          const r = row.value as Reserva;
          const usd = D(r.usd);
          if (r.vencida) continue; // já está na possível cobrança
          if (new Date(r.expiraEm).getTime() <= agora.getTime()) {
            await gravar(tx, row.key, { ...r, vencida: true }, QUEM_SISTEMA);
            await somarPossivel(tx, r, usd);
            if (r.month === mes) extraPossivel.set(r.clientId, (extraPossivel.get(r.clientId) ?? ZERO).plus(usd));
            logger.warn({ ai: "reserva_vencida", clientId: r.clientId, organizationId: r.organizationId, usd: r.usd }, "IA: reserva órfã vencida contada como possível cobrança");
            continue;
          }
          abertasGlobal = abertasGlobal.plus(usd);
          if (r.clientId === identity.clientId) abertasCliente = abertasCliente.plus(usd);
        }
        let possivelGlobal = ZERO, possivelCliente = ZERO;
        for (const row of rows.filter((r) => r.key.startsWith(PREFIXO_POSSIVEL))) {
          const usd = D((row.value as { usd?: unknown })?.usd ?? 0);
          possivelGlobal = possivelGlobal.plus(usd);
          if (row.key === chavePossivel(identity.clientId, identity.month)) possivelCliente = possivelCliente.plus(usd);
        }
        for (const [cid, usd] of extraPossivel) {
          possivelGlobal = possivelGlobal.plus(usd);
          if (cid === identity.clientId) possivelCliente = possivelCliente.plus(usd);
        }
        const [g, c] = await Promise.all([
          tx.aiUsage.aggregate({ where: { month: identity.month }, _sum: { costUsd: true } }),
          tx.aiUsage.aggregate({ where: { month: identity.month, clientId: identity.clientId }, _sum: { costUsd: true } }),
        ]);
        const decisao = decideReserve({
          identity, estimateUsd,
          global: parseBudgetGlobal(val(CHAVE_BUDGET)),
          tetoCliente: parseTetoCliente(val(tetoKey)),
          pausado: clientePausado(val(pausaKey)),
          registradoGlobal: (g._sum.costUsd ?? ZERO).plus(possivelGlobal),
          abertasGlobal,
          registradoCliente: (c._sum.costUsd ?? ZERO).plus(possivelCliente),
          abertasCliente,
        });
        if (!decisao.ok) {
          const motivo = decisao.denial.texto.slice(0, 500);
          const em = agora.toISOString();
          if (decisao.denial.pausou === "global") {
            await gravar(tx, "ai.run", { desligado: true, motivo, por: QUEM_SISTEMA, em }, QUEM_SISTEMA);
            const line = { gov: "switch", chave: "ai.run", desligado: true, por: QUEM_SISTEMA, motivo, em };
            gov.push(() => logger.info(line, "GOV ai.run desligada"));
          } else if (decisao.denial.pausou === "cliente") {
            await gravar(tx, pausaKey, { desligado: true, motivo, por: QUEM_SISTEMA, em }, QUEM_SISTEMA);
            const line = { gov: "switch", chave: pausaKey, desligado: true, por: QUEM_SISTEMA, motivo, em };
            gov.push(() => logger.info(line, `GOV ${pausaKey} desligada`));
          } else if (decisao.denial.motivo === "NAO_CABE") {
            // Primeira recusa "não cabe" do mês por escopo: alerta ao operador, com a marca no banco.
            const alvo = decisao.denial.escopo === "global" ? "global" : identity.clientId;
            const marca = `${PREFIXO_ALERTA_NAO_CABE}${alvo}:${mesDe(identity.month)}`;
            const criada = await tx.$executeRaw`INSERT INTO app_settings (organization_id, key, value, updated_at, updated_by)
              VALUES (${SYSTEM_ORG}, ${marca}, ${JSON.stringify({ em })}::jsonb, now(), ${QUEM_SISTEMA}) ON CONFLICT DO NOTHING`;
            if (criada > 0) {
              decisao.denial.alerta = { chave: marca, mensagem: `IA: ${decisao.denial.texto}. Primeira recusa deste tipo no mês; as próximas não avisam. ${alvo === "global" ? "Se precisar, suba o teto em ai.budget." : "Se precisar, suba o teto do cliente."}` };
            }
          }
          return decisao;
        }
        const reservaId = `${mesDe(identity.month)}:${randomUUID()}`;
        const reserva: Reserva = { organizationId: identity.organizationId, clientId: identity.clientId, month: mes,
          usd: estimateUsd.toString(), expiraEm: new Date(agora.getTime() + RESERVA_PRAZO_MS).toISOString() };
        await gravar(tx, `${PREFIXO_RESERVA}${reservaId}`, reserva, QUEM_SISTEMA);
        return { ok: true, avisos: decisao.avisos, reservaId };
      }, { timeout: 15_000, maxWait: 15_000 });
      // R6: a linha GOV só sai depois do commit.
      for (const g of gov) g();
      return result;
    },

    async settle(reservaId, identity, costUsd, tokens) {
      await db.$transaction(async (tx) => {
        await travar(tx);
        // Idempotente: reserva já fechada (acerto repetido após COMMIT sem confirmação) não grava de novo.
        if (!await fecharReserva(tx, reservaId)) {
          logger.warn({ ai: "settle_repetido", reservaId, clientId: identity.clientId, costUsd: costUsd.toString() }, "IA: acerto de reserva já fechada ignorado");
          return;
        }
        await tx.aiUsage.upsert({
          where: { organizationId_clientId_month: identity },
          create: { ...identity, costUsd, inputTokens: tokens.inputTokens, outputTokens: tokens.outputTokens },
          update: { costUsd: { increment: costUsd }, inputTokens: { increment: tokens.inputTokens }, outputTokens: { increment: tokens.outputTokens } },
        });
      }, { timeout: 15_000, maxWait: 15_000 });
    },

    async release(reservaId) {
      await db.$transaction(async (tx) => {
        await travar(tx);
        await fecharReserva(tx, reservaId);
      }, { timeout: 15_000, maxWait: 15_000 });
    },

    async keepAsPossibleCharge(reservaId) {
      await db.$transaction(async (tx) => {
        await travar(tx);
        const r = await fecharReserva(tx, reservaId);
        if (r) await somarPossivel(tx, r, D(r.usd));
      }, { timeout: 15_000, maxWait: 15_000 });
    },
  };
}

type Quem = { userId: string; motivo: string };
const exigirMotivo = (who: Quem) => {
  const motivo = String(who?.motivo ?? "").trim();
  if (!who?.userId || !motivo) throw new Error("quem e motivo obrigatórios");
  return { por: who.userId, motivo, em: new Date().toISOString() };
};
const valorUsd = (v: number, nome: string) => {
  if (!Number.isFinite(v) || v < 0) throw new Error(`${nome} inválido`);
  return v;
};

/** Runbook: teto global do mês em US$ e câmbio (R$ por US$) com margem em %, só para a estimativa em reais. */
export async function setAiBudget(
  db: Pick<PrismaClient, "appSetting">,
  a: { globalUsd: number; fxBrlPerUsd?: number; marginPct?: number },
  who: Quem,
): Promise<void> {
  const meta = exigirMotivo(who);
  const value: Prisma.InputJsonObject = {
    globalUsd: valorUsd(a.globalUsd, "teto global"),
    ...(a.fxBrlPerUsd != null ? { fxBrlPerUsd: valorUsd(a.fxBrlPerUsd, "câmbio") } : {}),
    ...(a.marginPct != null ? { marginPct: valorUsd(a.marginPct, "margem") } : {}),
    ...meta,
  };
  await gravar(db, CHAVE_BUDGET, value, meta.por);
}

/** Runbook: teto do mês do cliente em US$. */
export async function setAiClientCap(db: Pick<PrismaClient, "appSetting">, clientId: string, capUsd: number, who: Quem): Promise<void> {
  const meta = exigirMotivo(who);
  await gravar(db, chaveTetoCliente(clientId), { capUsd: valorUsd(capUsd, "teto do cliente"), ...meta }, meta.por);
}

/** Runbook: libera o cliente suspenso pelo teto (ação humana; subir o teto antes, senão a próxima chamada suspende de novo). */
export async function resumeAiClient(db: Pick<PrismaClient, "appSetting">, clientId: string, who: Quem): Promise<void> {
  const meta = exigirMotivo(who);
  await gravar(db, chavePausaCliente(clientId), { desligado: false, ...meta }, meta.por);
}
