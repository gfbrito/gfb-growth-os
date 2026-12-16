/**
 * IG.8/c: limites do Instagram, tudo atrás de IG_SEND_LIMITS_ENABLED (desligada = nada muda).
 *
 * - Teto do app: soma das tentativas de envio de todas as contas na última hora e no último dia.
 *   No teto, a linha espera (volta à fila); a 80%, alerta ao operador.
 * - Parada automática do fluxo: mais de 20% de falha na última hora, com 20 ou mais envios
 *   concluídos, leva o fluxo `no_ar` para `pausado_por_sinal`, grava o motivo em governance_events
 *   e cancela o que está aberto (cancelOpenFor fluxo). Nunca volta sozinho.
 * - Linha da fila de fluxo que não está `no_ar` é cancelada antes de chamar a Meta.
 *
 * DECISAO PROVISÓRIA D93 (conservadora, a calibrar no piloto):
 * - teto do app: 600 tentativas por hora (abaixo das 750/h da Meta, lidas como do app inteiro, N51)
 *   e 4.800 por dia; nunca acima de 200/h vezes as contas do Instagram ativas; o ADMIN pode só
 *   baixar, em app_settings `instagram.appCap` {"porHora": n, "porDia": n} da organização do sistema;
 * - parada: janela de 60 min pela hora da última tentativa, só depois da última pausa do fluxo
 *   (governance_events kind pausa; religar não re-pausa com falha velha); mínimo de 20 envios concluídos; pausa
 *   com falhas * 100 > 20 * total (21% pausa, 20% não). Falha = FAILED, NOT_SENT ou SKIPPED depois
 *   de tentativa, ou CANCELED por comentário apagado; sucesso = SENT (inclusive presumido).
 * Logs só com ids e contagens.
 */
import type { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { alertOps } from "../ops/alertOps.js";
import { SYSTEM_ORG } from "../push/push.vapid.js";
import { cancelOpenFor, limitesIgLigados } from "../automations/cancel.js";

export { limitesIgLigados };

type Db = typeof prisma;
type Tx = Parameters<Parameters<Db["$transaction"]>[0]>[0];
type Sql = Pick<Tx, "$queryRaw" | "$executeRaw">;

export const TETO_APP_HORA_PADRAO = 600;
export const TETO_APP_DIA_PADRAO = 4_800;
export const TETO_CONTA_HORA = 200;
export const ALERTA_TETO_PCT = 80;
export const PARADA_JANELA_MS = 3_600_000;
export const PARADA_MIN_ENVIOS = 20;
export const PARADA_LIMITE_PCT = 20;

export const MOTIVO_TETO_APP = "teto do app";
export const MOTIVO_FLUXO_FORA = "fluxo fora do ar";
/** Texto para a tela do fluxo (IG.9) e para a trilha. */
export const AVISO_FLUXO_PARADO = "Pausada pelo sistema: muitas falhas na última hora";
export const motivoParada = (falhas: number, total: number): string =>
  `${AVISO_FLUXO_PARADO} (${falhas} de ${total} envios falharam). Só volta quando alguém religar.`;
/** Motivo curto das execuções e linhas canceladas pela parada. */
export const MOTIVO_CANCELADO_PARADA = "fluxo pausado pelo sistema";

export interface TetoApp {
  porHora: number;
  porDia: number;
}

const inteiroPositivo = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null);

/** Teto vigente: padrão da D93, baixado pelo valor do ADMIN e pela soma dos tetos das contas ativas. */
export async function lerTetoApp(tx: Pick<Sql, "$queryRaw">): Promise<TetoApp> {
  const [cfg] = await tx.$queryRaw<Array<{ value: unknown }>>`
    SELECT value FROM app_settings WHERE organization_id = ${SYSTEM_ORG} AND key = 'instagram.appCap'`;
  const [contas] = await tx.$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM channel_accounts WHERE channel = 'instagram' AND status = 'active'`;
  const v = cfg?.value && typeof cfg.value === "object" && !Array.isArray(cfg.value) ? (cfg.value as Record<string, unknown>) : {};
  const porHora = Math.min(TETO_APP_HORA_PADRAO, inteiroPositivo(v.porHora) ?? Infinity, TETO_CONTA_HORA * Math.max(1, contas?.n ?? 0));
  const porDia = Math.min(TETO_APP_DIA_PADRAO, inteiroPositivo(v.porDia) ?? Infinity);
  return { porHora, porDia };
}

export type VagaApp = { ok: true; hora: number; dia: number } | { ok: false; deferUntil: Date; hora: number; dia: number };

/**
 * Confere o teto do app dentro da transação da reserva (depois da trava da conta). Trava global
 * por transação: duas contas não passam juntas do teto. Não grava nada; quem chama devolve a linha.
 */
export async function vagaNoTetoApp(tx: Sql, agora: Date, alerta: (k: string, m: string) => void = (k, m) => void alertOps(k, m)): Promise<VagaApp> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('ig_outbox_app'))`;
  const teto = await lerTetoApp(tx);
  const hora = new Date(agora.getTime() - 3_600_000);
  const dia = new Date(agora.getTime() - 24 * 3_600_000);
  const [s] = await tx.$queryRaw<Array<{ na_hora: number; no_dia: number; velha_hora: Date | null; velha_dia: Date | null }>>`
    SELECT count(*) FILTER (WHERE t > ${hora})::int AS na_hora,
      count(*)::int AS no_dia,
      min(t) FILTER (WHERE t > ${hora}) AS velha_hora,
      min(t) AS velha_dia
    FROM instagram_outbox CROSS JOIN LATERAL unnest(attempt_times) AS t
    WHERE last_attempt_at > ${dia} AND t > ${dia}`;
  const naHora = s?.na_hora ?? 0;
  const noDia = s?.no_dia ?? 0;
  if (naHora * 100 >= teto.porHora * ALERTA_TETO_PCT || noDia * 100 >= teto.porDia * ALERTA_TETO_PCT) {
    alerta("ig-teto-app", `Instagram: envios do app chegaram a ${ALERTA_TETO_PCT}% do teto (${naHora} de ${teto.porHora} na hora, ${noDia} de ${teto.porDia} no dia). No teto, o excedente espera.`);
  }
  let ate = 0;
  if (naHora >= teto.porHora) ate = Math.max(ate, (s?.velha_hora?.getTime() ?? agora.getTime()) + 3_600_000);
  if (noDia >= teto.porDia) ate = Math.max(ate, (s?.velha_dia?.getTime() ?? agora.getTime()) + 24 * 3_600_000);
  if (ate > 0) return { ok: false, deferUntil: new Date(Math.max(ate, agora.getTime() + 1_000)), hora: naHora, dia: noDia };
  return { ok: true, hora: naHora, dia: noDia };
}

/** Linha de fluxo: o fluxo dela está `no_ar`? Sem passo, execução ou fluxo achados = não (falha fechada). */
export async function fluxoDaLinhaNoAr(db: Pick<Sql, "$queryRaw">, clientId: string, sourceId: string): Promise<boolean> {
  const [r] = await db.$queryRaw<Array<{ status: string }>>`
    SELECT f.status FROM automation_run_steps s
    JOIN automation_runs r ON r.id = s.run_id AND r.client_id = s.client_id
    JOIN automation_flows f ON f.id = r.flow_id AND f.client_id = r.client_id AND f.organization_id = r.organization_id
    WHERE s.idempotency_key = ${sourceId} AND s.client_id = ${clientId}`;
  return r?.status === "no_ar";
}

export interface FluxoParado {
  flowId: string;
  clientId: string;
  falhas: number;
  total: number;
  execucoes: number;
  fila: number;
}

/**
 * Para os fluxos `no_ar` com mais de 20% de falha na última hora. Seguro com dois ciclos ao mesmo
 * tempo: só quem leva o fluxo de `no_ar` para `pausado_por_sinal` grava o evento e cancela.
 */
export async function pararFluxosPorFalha(
  db: Db,
  agora: Date,
  alerta: (k: string, m: string) => void = (k, m) => void alertOps(k, m),
): Promise<FluxoParado[]> {
  if (!limitesIgLigados()) return [];
  const desde = new Date(agora.getTime() - PARADA_JANELA_MS);
  const candidatos = await db.$queryRaw<Array<{ flow_id: string; client_id: string; falhas: number; total: number }>>`
    SELECT r.flow_id, r.client_id,
      count(*) FILTER (WHERE o.status <> 'SENT')::int AS falhas,
      count(*)::int AS total
    FROM instagram_outbox o
    JOIN automation_run_steps s ON s.idempotency_key = o.source_id AND s.client_id = o.client_id
    JOIN automation_runs r ON r.id = s.run_id AND r.client_id = s.client_id
    JOIN automation_flows f ON f.id = r.flow_id AND f.client_id = r.client_id AND f.organization_id = r.organization_id AND f.status = 'no_ar'
    WHERE o.source_type = 'AUTOMATION' AND o.attempts > 0
      AND o.last_attempt_at > ${desde} AND o.last_attempt_at <= ${agora}
      -- Religado dentro da janela: só contam tentativas depois da última pausa do fluxo.
      AND o.last_attempt_at > COALESCE((SELECT max(g.created_at) FROM governance_events g
        WHERE g.kind = 'pausa' AND g.target = r.flow_id AND g.client_id = r.client_id), '-infinity'::timestamptz)
      AND (o.status IN ('SENT', 'FAILED', 'NOT_SENT', 'SKIPPED')
        OR (o.status = 'CANCELED' AND o.last_error = 'comentário apagado'))
    GROUP BY r.flow_id, r.client_id
    HAVING count(*) >= ${PARADA_MIN_ENVIOS}
      AND count(*) FILTER (WHERE o.status <> 'SENT') * 100 > ${PARADA_LIMITE_PCT} * count(*)`;

  const parados: FluxoParado[] = [];
  for (const c of candidatos) {
    const p = await db.$transaction(async (tx) => {
      const [f] = await tx.$queryRaw<Array<{ organization_id: string }>>`
        UPDATE automation_flows SET status = 'pausado_por_sinal', updated_at = ${agora}
        WHERE id = ${c.flow_id} AND client_id = ${c.client_id} AND status = 'no_ar'
        RETURNING organization_id`;
      if (!f) return null;
      const depois = JSON.stringify({ status: "pausado_por_sinal", falhas: c.falhas, total: c.total, janelaMin: PARADA_JANELA_MS / 60_000 });
      await tx.$executeRaw`
        INSERT INTO governance_events (created_at, organization_id, client_id, actor_user_id, kind, target, before, after, motivo)
        VALUES (${agora}, ${f.organization_id}, ${c.client_id}, NULL, 'pausa', ${c.flow_id},
                '{"status":"no_ar"}'::jsonb, ${depois}::jsonb, ${motivoParada(c.falhas, c.total)})`;
      const n = await cancelOpenFor(tx, { tipo: "fluxo", clientId: c.client_id, flowId: c.flow_id }, MOTIVO_CANCELADO_PARADA, agora);
      return { flowId: c.flow_id, clientId: c.client_id, falhas: c.falhas, total: c.total, execucoes: n.execucoes, fila: n.fila ?? 0 };
    });
    if (!p) continue;
    parados.push(p);
    logger.warn({ code: "IG_FLUXO_PARADO_FALHA", ...p }, "Instagram: fluxo pausado pelo sistema por falha");
    alerta(`ig-fluxo-parado:${p.flowId}`, `Instagram: automação ${p.flowId} do cliente ${p.clientId} pausada pelo sistema (${p.falhas} de ${p.total} envios falharam na última hora). Só volta quando alguém religar.`);
  }
  return parados;
}
