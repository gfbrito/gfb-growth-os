/**
 * 6.5/1: fila da qualificação de lead em lote (ai_qualification_jobs), tetos antes de cada chamada e gravação da
 * sugestão em ai_suggestions. Parte pura em qualify.ts; agendador em qualify.agenda.ts.
 *
 * - Enfileirar: um lote por chamada (até maxLeadsLote leads). Um job por lead, versão do prompt e janela (índice
 *   único parcial ai_qualification_jobs_janela_uq, ON CONFLICT DO NOTHING): o mesmo lead não entra duas vezes no
 *   mesmo lote nem na mesma janela. Lead com sugestão de qualificação ainda PENDING não entra. Só `pulado` (nada foi
 *   chamado) libera a janela para um novo lote.
 * - Aluguel: SELECT ... FOR UPDATE SKIP LOCKED numa CTE e UPDATE ... RETURNING; o RETURNING não garante a ordem da
 *   CTE (bug real corrigido em 64f692b), então o SELECT final reimpõe ORDER BY next_at, id.
 * - Tetos antes de ligar, numa transação com trava consultiva por lead e por lote: chamadas do lead nas últimas 24 h
 *   (todos os jobs dele) e chamadas somadas do lote. Passou: o job vira `pulado` sem chamar. Coube: `calls + 1`,
 *   `last_call_at` e `calling = true` na mesma transação. O teto mensal (6.3) fica dentro do cliente de IA.
 * - Não cobra duas vezes: o job só chama de novo quando o provedor recusou sem cobrar (HTTP 429/5xx) ou quando nada
 *   foi chamado. Tempo limite, rede, resposta ilegível ou saída fora do formato terminam em `falhou`. Lock vencido
 *   com `calling` (processo caiu no meio da chamada) vira `falhou`/`resultado_incerto` e também não chama de novo;
 *   se a resposta chegar depois, a gravação ainda vale (a condição é a tentativa, não o dono do lock).
 * - Gravação: sugestão e fim do job na MESMA transação, condicionada à tentativa do job. Quem perdeu a tentativa não
 *   grava (rollback): no máximo uma sugestão por job.
 * - Pausas: `ai.run` desligada (6.3) ou chave desligada: o ciclo nem aluga; se a pausa chegar no meio, o job volta
 *   para a fila sem gastar tentativa e o ciclo para, devolvendo os que faltam.
 * - Log só com ids, códigos e contagens. Nunca nome, telefone, texto do anúncio, contexto ou saída da IA.
 */
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import type { Prisma, PrismaClient } from "@prisma/client";
import type { AiRequest, AiUsage } from "./client.js";
import { buildAiContext, toAiRequest, AiContextError, type AiContext } from "./context.js";
import { knowledgeContextEnabled, readKnowledgeMaxChars, type KnowledgeForContext } from "./knowledge.js";
import { carregarBaseParaContexto } from "./knowledge.store.js";
import {
  CAMPOS_QUALIFICACAO, CONCORRENCIA, JOBS_POR_CICLO, MAX_CHARS_CONTEXTO, MAX_TENTATIVAS, MAX_TOKENS_SAIDA, PROMPT_VERSION,
  SYSTEM_QUALIFICACAO, SYSTEM_QUALIFICACAO_COM_BASE, TIPO_SUGESTAO, destinoDoErro, esperaRepetirMs, inicioJanela, parseQualificacao, qualifyEnabled,
  resumoEntrada, type QualifyConfig,
} from "./qualify.js";

type Db = Pick<PrismaClient, "$queryRaw" | "$executeRaw" | "$transaction" | "lead" | "client">;
type Tx = Prisma.TransactionClient;
export type QualifyLog = (level: "info" | "warn" | "error", fields: Record<string, unknown>, msg: string) => void;
export type AiRun = (req: AiRequest) => Promise<{ text: string; usage: AiUsage; model: string; costUsd: Prisma.Decimal }>;

const DIA_MS = 24 * 60 * 60_000;

// ---------------------------------------------------------------------------
// Enfileirar
// ---------------------------------------------------------------------------

export type EnfileirarArgs = {
  organizationId: string;
  clientId: string;
  /** Leads escolhidos. Ausente: os leads de anúncio mais recentes do cliente ainda sem job na janela. */
  leadIds?: readonly string[];
  /** Usuário que pediu (só o id). */
  criadoPor?: string | null;
};
export type EnfileirarResultado =
  | { ok: true; loteId: string; enfileirados: number; ignorados: number }
  | { ok: false; code: "DISABLED" | "CLIENTE" | "CANCELADO" | "LOTE_GRANDE" | "NAO_ANUNCIO"; error: string };

/**
 * R7 da rev2: barreira por cliente. Lê o cliente FOR KEY SHARE (o offboarding trava a linha FOR UPDATE no começo, então
 * quem chega durante ele espera) e recusa cliente CANCELADO: nada novo é enfileirado, chamado ou gravado para ele.
 */
async function clienteAtivo(tx: Pick<PrismaClient, "$queryRaw">, clientId: string, organizationId?: string): Promise<"ok" | "sumiu" | "cancelado"> {
  const rows = organizationId === undefined
    ? await tx.$queryRaw<Array<{ status: string }>>`SELECT status FROM clients WHERE id = ${clientId} FOR KEY SHARE`
    : await tx.$queryRaw<Array<{ status: string }>>`SELECT status FROM clients WHERE id = ${clientId} AND organization_id = ${organizationId} FOR KEY SHARE`;
  if (!rows.length) return "sumiu";
  return rows[0].status === "CANCELADO" ? "cancelado" : "ok";
}

export async function enfileirarQualificacao(
  db: Db, a: EnfileirarArgs, deps: { config: QualifyConfig; agora?: Date; enabled?: () => boolean },
): Promise<EnfileirarResultado> {
  if (!(deps.enabled ?? qualifyEnabled)()) return { ok: false, code: "DISABLED", error: "Qualificação por IA desligada." };
  const ids = a.leadIds ? [...new Set(a.leadIds.filter((x) => typeof x === "string" && x.length > 0 && x.length <= 64))] : null;
  if (ids && ids.length > deps.config.maxLeadsLote) {
    return { ok: false, code: "LOTE_GRANDE", error: `Escolha até ${deps.config.maxLeadsLote} leads por lote.` };
  }
  return db.$transaction(async (tx): Promise<EnfileirarResultado> => {
    const cliente = await clienteAtivo(tx, a.clientId, a.organizationId);
    if (cliente === "sumiu") return { ok: false, code: "CLIENTE", error: "Cliente não encontrado." };
    if (cliente === "cancelado") return { ok: false, code: "CANCELADO", error: "Cliente cancelado: a qualificação não roda para ele." };
    // R3 da revisão: só lead de anúncio (origin = 'ADS'), com ou sem escolha. Escolher um lead não amplia o público:
    // lead do próprio cliente fora de ADS recusa o lote inteiro. Lead de outro cliente é só ignorado (não revela que existe).
    if (ids?.length) {
      const [{ n }] = await tx.$queryRaw<Array<{ n: number }>>`
        SELECT count(*)::int AS n FROM leads WHERE client_id = ${a.clientId} AND id = ANY(${ids}::text[]) AND origin IS DISTINCT FROM 'ADS'`;
      if (n > 0) return { ok: false, code: "NAO_ANUNCIO", error: `${n} dos leads escolhidos não veio de anúncio; a qualificação vale só para lead de anúncio.` };
    }
    const agora = deps.agora ?? new Date();
    const janela = inicioJanela(agora, deps.config.janelaHoras);
    const loteId = randomUUID();
    const rows = await tx.$queryRaw<Array<{ id: bigint }>>`
      WITH cand AS (
        SELECT l.id FROM leads l
        WHERE l.client_id = ${a.clientId}
          AND (${ids}::text[] IS NULL OR l.id = ANY(${ids}::text[]))
          AND l.origin = 'ADS'
          AND NOT EXISTS (SELECT 1 FROM ai_qualification_jobs j
            WHERE j.client_id = l.client_id AND j.lead_id = l.id AND j.prompt_version = ${PROMPT_VERSION}
              AND j.window_start = ${janela} AND j.state <> 'pulado')
          AND NOT EXISTS (SELECT 1 FROM ai_suggestions s
            WHERE s.client_id = l.client_id AND s.lead_id = l.id AND s.type = ${TIPO_SUGESTAO} AND s.status = 'PENDING')
        ORDER BY l.created_at DESC NULLS LAST, l.id
        LIMIT ${deps.config.maxLeadsLote})
      INSERT INTO ai_qualification_jobs (organization_id, client_id, lead_id, batch_id, prompt_version, window_start, next_at, created_by, created_at, updated_at)
      SELECT ${a.organizationId}, ${a.clientId}, cand.id, ${loteId}, ${PROMPT_VERSION}, ${janela}, ${agora}, ${a.criadoPor ?? null}, ${agora}, ${agora}
      FROM cand
      ON CONFLICT (client_id, lead_id, prompt_version, window_start) WHERE state <> 'pulado' DO NOTHING
      RETURNING id`;
    // ignorados: escolhidos que não entraram (outro cliente, inexistente, já na janela, sugestão pendente). Sem escolha: 0.
    return { ok: true as const, loteId, enfileirados: rows.length, ignorados: ids ? Math.max(0, ids.length - rows.length) : 0 };
  }, { timeout: 15_000, maxWait: 15_000 });
}

/** Contagem por estado de um lote do cliente (para a tela da 6.5/2). Só números e códigos. */
export async function resumoLote(db: Pick<PrismaClient, "$queryRaw">, clientId: string, loteId: string): Promise<Record<string, number>> {
  const rows = await db.$queryRaw<Array<{ state: string; n: number }>>`
    SELECT state, count(*)::int AS n FROM ai_qualification_jobs WHERE client_id = ${clientId} AND batch_id = ${loteId} GROUP BY state`;
  return Object.fromEntries(rows.map((r) => [r.state, r.n]));
}

// ---------------------------------------------------------------------------
// Aluguel
// ---------------------------------------------------------------------------

export type JobQualificacao = {
  id: bigint;
  organization_id: string;
  client_id: string;
  lead_id: string;
  batch_id: string;
  prompt_version: string;
  attempts: number;
};

/**
 * Prazo do aluguel de UM job: uma tentativa HTTP (a qualificação chama com `maxRetries: 0`) mais folga para banco.
 * O ciclo só aluga quando há vaga livre (R4 da revisão), então nenhum job alugado fica esperando vaga.
 */
export function prazoAluguelMs(ai: { timeoutMs: number }): number {
  return Math.max(10 * 60_000, ai.timeoutMs + 3 * 60_000);
}

export async function alugar(db: Pick<PrismaClient, "$queryRaw">, agora: Date, dono: string, n: number, prazoMs: number): Promise<JobQualificacao[]> {
  const ate = new Date(agora.getTime() + prazoMs);
  return db.$queryRaw<JobQualificacao[]>`
    WITH c AS (
      SELECT id FROM ai_qualification_jobs
      WHERE state = 'na_fila' AND next_at <= ${agora}
      ORDER BY next_at, id
      LIMIT ${n}
      FOR UPDATE SKIP LOCKED),
    u AS (
      UPDATE ai_qualification_jobs j SET state = 'processando', attempts = j.attempts + 1, locked_until = ${ate},
        lock_owner = ${dono}, calling = false, updated_at = ${agora}
      FROM c WHERE j.id = c.id
      RETURNING j.id, j.organization_id, j.client_id, j.lead_id, j.batch_id, j.prompt_version, j.attempts, j.next_at)
    SELECT id, organization_id, client_id, lead_id, batch_id, prompt_version, attempts FROM u ORDER BY next_at, id`;
}

/**
 * Lock vencido. Com `calling` (a chamada começou e o desfecho não foi gravado): `falhou`/`resultado_incerto`, sem
 * nova chamada; `calling` fica para a resposta atrasada ainda poder gravar. Sem `calling`: volta para a fila, ou
 * `falhou` na última tentativa.
 */
export async function soltarVencidos(db: Pick<PrismaClient, "$executeRaw">, agora: Date): Promise<number> {
  return db.$executeRaw`
    UPDATE ai_qualification_jobs SET
      state = CASE WHEN calling OR attempts >= ${MAX_TENTATIVAS} THEN 'falhou' ELSE 'na_fila' END,
      last_error = CASE WHEN calling THEN 'resultado_incerto' ELSE 'lock_vencido' END,
      locked_until = NULL, lock_owner = NULL, next_at = ${agora}, updated_at = ${agora}
    WHERE state = 'processando' AND locked_until < ${agora}`;
}

// ---------------------------------------------------------------------------
// Tetos antes de ligar
// ---------------------------------------------------------------------------

export type Teto = "ok" | "teto_lead_dia" | "teto_lote" | "lead_sumiu" | "cliente_cancelado" | "perdeu_lock";

async function travar(tx: Tx, chave: string) {
  await tx.$queryRaw`SELECT 1 AS ok FROM (SELECT pg_advisory_xact_lock(hashtext(${chave}))) AS t`;
}

/**
 * Confere os tetos por lead (24 h) e por lote e, se couber, marca a chamada no job (calls + 1, calling), tudo numa
 * transação sob trava por lead e por lote (sempre nessa ordem). Dois jobs do mesmo lead ou do mesmo lote não passam
 * juntos do teto. A contagem do lead soma `calls` dos jobs com chamada nas últimas 24 h: conta a mais quando um job
 * chamou também antes disso (erra no sentido seguro).
 */
export async function reservarChamada(db: Pick<PrismaClient, "$transaction">, job: JobQualificacao, dono: string, agora: Date, config: QualifyConfig): Promise<Teto> {
  return db.$transaction(async (tx) => {
    await travar(tx, `ai.qualify.lead:${job.client_id}:${job.lead_id}`);
    await travar(tx, `ai.qualify.lote:${job.batch_id}`);
    // Ordem das travas: cliente, lead (a mesma da exclusão LGPD). R7 da rev2: cliente cancelado não é chamado.
    // R5 da revisão: lead apagado (ou em exclusão, que trava a linha FOR UPDATE) não é chamado. FOR KEY SHARE espera a exclusão terminar.
    const cli = await clienteAtivo(tx, job.client_id);
    const vivo = cli === "ok"
      ? await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM leads WHERE id = ${job.lead_id} AND client_id = ${job.client_id} FOR KEY SHARE`
      : [];
    if (!vivo.length) {
      const motivo = cli === "ok" ? "lead_sumiu" : "cliente_cancelado";
      const n = await tx.$executeRaw`
        UPDATE ai_qualification_jobs SET state = 'pulado', last_error = ${motivo}, calling = false, locked_until = NULL, lock_owner = NULL, updated_at = ${agora}
        WHERE id = ${job.id} AND state = 'processando' AND attempts = ${job.attempts} AND lock_owner = ${dono}`;
      return n > 0 ? motivo : "perdeu_lock";
    }
    const desde = new Date(agora.getTime() - DIA_MS);
    const [{ n: doLead }] = await tx.$queryRaw<Array<{ n: number }>>`
      SELECT COALESCE(SUM(calls), 0)::int AS n FROM ai_qualification_jobs
      WHERE client_id = ${job.client_id} AND lead_id = ${job.lead_id} AND last_call_at >= ${desde}`;
    const [{ n: doLote }] = await tx.$queryRaw<Array<{ n: number }>>`
      SELECT COALESCE(SUM(calls), 0)::int AS n FROM ai_qualification_jobs WHERE client_id = ${job.client_id} AND batch_id = ${job.batch_id}`;
    const teto: Teto = doLead >= config.maxPorLeadDia ? "teto_lead_dia" : doLote >= config.maxChamadasLote ? "teto_lote" : "ok";
    if (teto !== "ok") {
      const n = await tx.$executeRaw`
        UPDATE ai_qualification_jobs SET state = 'pulado', last_error = ${teto}, calling = false, locked_until = NULL, lock_owner = NULL, updated_at = ${agora}
        WHERE id = ${job.id} AND state = 'processando' AND attempts = ${job.attempts} AND lock_owner = ${dono}`;
      return n > 0 ? teto : "perdeu_lock";
    }
    const n = await tx.$executeRaw`
      UPDATE ai_qualification_jobs SET calls = calls + 1, last_call_at = ${agora}, calling = true, updated_at = ${agora}
      WHERE id = ${job.id} AND state = 'processando' AND attempts = ${job.attempts} AND lock_owner = ${dono}`;
    return n > 0 ? "ok" : "perdeu_lock";
  }, { timeout: 15_000, maxWait: 15_000 });
}

// ---------------------------------------------------------------------------
// Fim do job
// ---------------------------------------------------------------------------

/** Fecha o job sem sugestão. Só vale para quem ainda tem a tentativa. */
async function fechar(db: Pick<PrismaClient, "$executeRaw">, job: JobQualificacao, dono: string, agora: Date,
  estado: "falhou" | "pulado" | "na_fila", codigo: string, a: { nextAt?: Date; devolverTentativa?: boolean } = {}): Promise<boolean> {
  const n = await db.$executeRaw`
    UPDATE ai_qualification_jobs SET state = ${estado}, last_error = ${codigo}, calling = false, locked_until = NULL, lock_owner = NULL,
      attempts = CASE WHEN ${a.devolverTentativa === true} THEN GREATEST(attempts - 1, 0) ELSE attempts END,
      next_at = ${a.nextAt ?? agora}, updated_at = ${agora}
    WHERE id = ${job.id} AND state = 'processando' AND attempts = ${job.attempts} AND lock_owner = ${dono}`;
  return n > 0;
}

/**
 * R2 da revisão: fecha o job e devolve a chamada reservada no teto (calls - 1), sob as mesmas travas de lead e lote,
 * quando o erro é comprovadamente anterior a qualquer HTTP (chave, pausa, teto mensal, pedido inválido). `last_call_at`
 * volta a nulo se não sobrou chamada; se sobrou (houve HTTP numa tentativa anterior), fica, o que só alarga a janela.
 */
export async function fecharDevolvendoChamada(db: Pick<PrismaClient, "$transaction">, job: JobQualificacao, dono: string, agora: Date,
  estado: "falhou" | "pulado" | "na_fila", codigo: string, a: { nextAt?: Date; devolverTentativa?: boolean } = {}): Promise<boolean> {
  return db.$transaction(async (tx) => {
    await travar(tx, `ai.qualify.lead:${job.client_id}:${job.lead_id}`);
    await travar(tx, `ai.qualify.lote:${job.batch_id}`);
    const n = await tx.$executeRaw`
      UPDATE ai_qualification_jobs SET state = ${estado}, last_error = ${codigo}, calling = false, locked_until = NULL, lock_owner = NULL,
        calls = GREATEST(calls - 1, 0),
        last_call_at = CASE WHEN calls - 1 <= 0 THEN NULL ELSE last_call_at END,
        attempts = CASE WHEN ${a.devolverTentativa === true} THEN GREATEST(attempts - 1, 0) ELSE attempts END,
        next_at = ${a.nextAt ?? agora}, updated_at = ${agora}
      WHERE id = ${job.id} AND state = 'processando' AND attempts = ${job.attempts} AND lock_owner = ${dono} AND calling`;
    return n > 0;
  }, { timeout: 15_000, maxWait: 15_000 });
}

class PerdeuTentativa extends Error {}

/**
 * Grava a sugestão e fecha o job como `feito` na mesma transação. Condição: a tentativa deste job com chamada em curso
 * (`calling`), em `processando` ou já em `falhou` por lock vencido (resposta atrasada). Outro desfecho: rollback.
 */
export async function gravarSugestao(
  db: Pick<PrismaClient, "$transaction">, job: JobQualificacao, agora: Date,
  s: { inputSummary: string; output: string; model: string; inputTokens: number; outputTokens: number; costUsd: Prisma.Decimal },
): Promise<{ ok: true; id: string } | { ok: false; motivo: "perdeu_tentativa" | "lead_sumiu" | "cliente_cancelado" }> {
  try {
    return await db.$transaction(async (tx) => {
      // R7 da rev2: cliente cancelado (ou em offboarding, que trava a linha do cliente) não ganha sugestão; o job fecha
      // como falhou (a resposta paga não é gravada e nunca é chamada de novo).
      const cli = await clienteAtivo(tx, job.client_id);
      if (cli !== "ok") {
        await tx.$executeRaw`
          UPDATE ai_qualification_jobs SET state = 'falhou', last_error = 'cliente_cancelado', calling = false,
            locked_until = NULL, lock_owner = NULL, updated_at = ${agora}
          WHERE id = ${job.id} AND attempts = ${job.attempts} AND calling AND state IN ('processando', 'falhou')`;
        return { ok: false as const, motivo: "cliente_cancelado" as const };
      }
      // R5 da revisão: a exclusão LGPD trava o lead FOR UPDATE antes de apagar as sugestões; aqui FOR KEY SHARE espera
      // ela terminar. Lead apagado: nada é gravado (o job saiu junto, por CASCADE).
      const vivo = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM leads WHERE id = ${job.lead_id} AND client_id = ${job.client_id} FOR KEY SHARE`;
      if (!vivo.length) return { ok: false as const, motivo: "lead_sumiu" as const };
      const sug = await tx.aiSuggestion.create({
        data: {
          organizationId: job.organization_id, clientId: job.client_id, leadId: job.lead_id, type: TIPO_SUGESTAO,
          inputSummary: s.inputSummary, output: s.output, model: s.model,
          inputTokens: s.inputTokens, outputTokens: s.outputTokens, costUsd: s.costUsd, status: "PENDING",
        },
        select: { id: true },
      });
      const n = await tx.$executeRaw`
        UPDATE ai_qualification_jobs SET state = 'feito', suggestion_id = ${sug.id}, calling = false, last_error = NULL,
          locked_until = NULL, lock_owner = NULL, updated_at = ${agora}
        WHERE id = ${job.id} AND attempts = ${job.attempts} AND calling AND state IN ('processando', 'falhou')`;
      if (n === 0) throw new PerdeuTentativa();
      return { ok: true as const, id: sug.id };
    }, { timeout: 15_000, maxWait: 15_000 });
  } catch (e) {
    if (e instanceof PerdeuTentativa) return { ok: false, motivo: "perdeu_tentativa" };
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Processamento
// ---------------------------------------------------------------------------

export type DepsQualificacao = {
  db: Db;
  run: AiRun;
  /** Chave do código do lead (aiLeadRefKey). */
  key: Buffer;
  /** `ai.run` (6.3): false = pausada. */
  allowed: () => Promise<boolean>;
  config: QualifyConfig;
  prazoAluguelMs: number;
  dono?: string;
  agora?: () => Date;
  log?: QualifyLog;
  enabled?: () => boolean;
  /** Montador da 6.4 (AI_CONTEXT_ENABLED); injetável no teste. */
  contextEnabled?: () => boolean;
  /** 6.6/1: base do cliente no contexto (AI_KNOWLEDGE_CONTEXT_ENABLED) e o teto da seção (AI_KNOWLEDGE_MAX_CHARS). */
  knowledgeEnabled?: () => boolean;
  knowledgeMaxChars?: number;
  /** Para de alugar (desligamento do processo). */
  parar?: () => boolean;
};

export type Desfecho = "feito" | "repetir" | "devolvido" | "pulado" | "falhou" | "perdeu_lock";
export type Contagem = Record<Desfecho, number> & { vencidos: number; alugados: number; motivoParada: string | null };

const SELECT_LEAD = {
  id: true, name: true, temperature: true, stage: true, origin: true, originType: true, adTitle: true, adBody: true,
  utmSource: true, utmMedium: true, utmCampaign: true, utmContent: true, utmTerm: true,
} as const;

const tentar = async <T>(fn: () => Promise<T>): Promise<T> => {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) { if (i >= 2) throw e; await new Promise<void>((r) => queueMicrotask(r)); }
  }
};

/** Processa um job alugado. Devolve o desfecho e, se o ciclo deve parar, o motivo. */
export async function processarJob(d: DepsQualificacao, job: JobQualificacao, dono: string): Promise<{ desfecho: Desfecho; parar?: string }> {
  const agora = () => (d.agora ?? (() => new Date()))();
  const log: QualifyLog = d.log ?? (() => undefined);
  const ids = { jobId: job.id.toString(), clientId: job.client_id, loteId: job.batch_id };
  const fim = async (estado: "falhou" | "pulado" | "na_fila", codigo: string, extra: { nextAt?: Date; devolverTentativa?: boolean } = {}) =>
    (await fechar(d.db, job, dono, agora(), estado, codigo, extra)) ? null : "perdeu_lock" as const;

  // Lead lido só com os campos da lista e o nome (que só serve para mascarar sobrenome no texto; não vai à IA).
  const lead = await d.db.lead.findFirst({ where: { id: job.lead_id, clientId: job.client_id }, select: SELECT_LEAD });
  if (!lead) return { desfecho: (await fim("pulado", "lead_sumiu")) ?? "pulado" };

  // 6.6/1: base do cliente (só ativos, organização e cliente do job), lida antes do contexto. Os ids e versões que saem
  // aqui são os que vão no input_summary: o mesmo `ctx` monta o pedido e o resumo.
  let base: { items: KnowledgeForContext[]; maxChars: number } | null = null;
  if ((d.knowledgeEnabled ?? knowledgeContextEnabled)()) {
    const maxChars = d.knowledgeMaxChars ?? readKnowledgeMaxChars();
    base = { items: await carregarBaseParaContexto(d.db, { organizationId: job.organization_id, clientId: job.client_id }), maxChars };
  }

  let ctx: AiContext;
  try {
    ctx = buildAiContext({ clientId: job.client_id, lead, fields: CAMPOS_QUALIFICACAO, maxChars: MAX_CHARS_CONTEXTO, ...(base ? { knowledge: base } : {}) },
      { key: d.key, enabled: d.contextEnabled });
  } catch (e) {
    const codigo = e instanceof AiContextError ? `contexto_${e.code.toLowerCase()}` : "contexto";
    // Chave desligada ou sem APP_ENCRYPTION_KEY: problema de configuração, nada foi chamado; devolve e para.
    if (e instanceof AiContextError && (e.code === "DISABLED" || e.code === "NO_KEY")) {
      return { desfecho: (await fim("na_fila", codigo, { devolverTentativa: true })) ?? "devolvido", parar: codigo };
    }
    return { desfecho: (await fim("falhou", codigo)) ?? "falhou" };
  }

  const teto = await reservarChamada(d.db, job, dono, agora(), d.config);
  if (teto === "perdeu_lock") return { desfecho: "perdeu_lock" };
  if (teto === "lead_sumiu" || teto === "cliente_cancelado") return { desfecho: "pulado" };
  if (teto !== "ok") {
    log("warn", { ai: "qualify_teto", teto, ...ids }, "IA: qualificação pulada pelo teto");
    return { desfecho: "pulado" };
  }

  const req = toAiRequest(ctx, {
    organizationId: job.organization_id, clientId: job.client_id,
    system: ctx.knowledge?.itens.length ? SYSTEM_QUALIFICACAO_COM_BASE : SYSTEM_QUALIFICACAO,
    maxTokens: MAX_TOKENS_SAIDA, ...(d.config.model ? { model: d.config.model } : {}),
    // R1 da revisão: uma tentativa HTTP por reserva no teto; 429/5xx voltam para a fila e passam pelo teto de novo.
    maxRetries: 0,
  });
  let res: Awaited<ReturnType<AiRun>>;
  try {
    res = await d.run(req);
  } catch (e) {
    const dest = destinoDoErro(e);
    log("warn", { ai: "qualify_erro", codigo: dest.codigo, destino: dest.tipo, ...ids }, "IA: chamada da qualificação sem resposta");
    if (dest.semChamada) {
      // Nada saiu para o provedor: devolve a chamada reservada no teto (R2).
      const estado = dest.tipo === "devolver" ? "na_fila" : dest.tipo;
      const extra = dest.tipo === "devolver" ? { devolverTentativa: true, nextAt: new Date(agora().getTime() + 5 * 60_000) } : {};
      const ok = await fecharDevolvendoChamada(d.db, job, dono, agora(), estado, dest.codigo, extra);
      const desfecho: Desfecho = !ok ? "perdeu_lock" : dest.tipo === "devolver" ? "devolvido" : dest.tipo;
      return "pararCiclo" in dest && dest.pararCiclo ? { desfecho, parar: dest.codigo } : { desfecho };
    }
    if (dest.tipo === "repetir") {
      if (job.attempts < MAX_TENTATIVAS) {
        return { desfecho: (await fim("na_fila", dest.codigo, { nextAt: new Date(agora().getTime() + esperaRepetirMs(job.attempts)) })) ?? "repetir" };
      }
      return { desfecho: (await fim("falhou", dest.codigo)) ?? "falhou" };
    }
    const desfecho = (await fim(dest.tipo, dest.codigo)) ?? dest.tipo;
    return dest.pararCiclo ? { desfecho, parar: dest.codigo } : { desfecho };
  }

  // Resposta paga: daqui em diante nunca chama de novo.
  const q = parseQualificacao(res.text);
  if (!q) {
    log("warn", { ai: "qualify_saida_invalida", ...ids, outputTokens: res.usage.outputTokens }, "IA: saída da qualificação fora do formato");
    return { desfecho: (await fim("falhou", "saida_invalida")) ?? "falhou" };
  }
  const inputTokens = res.usage.inputTokens + res.usage.cacheReadTokens + res.usage.cacheWriteTokens;
  try {
    const g = await tentar(() => gravarSugestao(d.db, job, agora(), {
      inputSummary: resumoEntrada(ctx, { loteId: job.batch_id, jobId: job.id.toString() }),
      output: JSON.stringify(q), model: res.model, inputTokens, outputTokens: res.usage.outputTokens, costUsd: res.costUsd,
    }));
    if (!g.ok) {
      log("warn", { ai: `qualify_${g.motivo}`, ...ids }, "IA: qualificação respondida, mas nada gravado (job com outro desfecho ou lead apagado)");
      return { desfecho: g.motivo === "cliente_cancelado" ? "falhou" : "perdeu_lock" };
    }
    log("info", { ai: "qualify_feito", ...ids, suggestionId: g.id, nota: q.nota }, "IA: sugestão de qualificação gravada");
    return { desfecho: "feito" };
  } catch (e) {
    // Banco fora: o job fica com `calling` e vira `falhou`/`resultado_incerto` quando o lock vencer. Não chama de novo.
    log("error", { ai: "qualify_gravacao_falhou", ...ids, err: (e as Error)?.name ?? "erro" }, "IA: resposta paga não gravada");
    return { desfecho: "falhou" };
  }
}

/**
 * Um ciclo: solta vencidos e processa até JOBS_POR_CICLO jobs com CONCORRENCIA vagas. R4 da revisão: cada vaga aluga UM
 * job só quando está livre; nenhum job fica alugado esperando vaga (o aluguel cobre só a chamada dele).
 */
export async function rodarCicloQualificacao(d: DepsQualificacao): Promise<Contagem> {
  const c: Contagem = { feito: 0, repetir: 0, devolvido: 0, pulado: 0, falhou: 0, perdeu_lock: 0, vencidos: 0, alugados: 0, motivoParada: null };
  if (!(d.enabled ?? qualifyEnabled)()) { c.motivoParada = "desligada"; return c; }
  const agora = () => (d.agora ?? (() => new Date()))();
  const dono = d.dono ?? `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
  c.vencidos = await soltarVencidos(d.db, agora());
  if (d.parar?.()) { c.motivoParada = "desligando"; return c; }
  if (!await d.allowed()) { c.motivoParada = "ia_pausada"; return c; }
  let vagasNoCiclo = JOBS_POR_CICLO;
  const trabalhador = async () => {
    for (;;) {
      if (d.parar?.()) c.motivoParada ??= "desligando";
      if (c.motivoParada || vagasNoCiclo <= 0) return;
      vagasNoCiclo--;
      const [job] = await alugar(d.db, agora(), dono, 1, d.prazoAluguelMs);
      if (!job) return;
      c.alugados++;
      let r: { desfecho: Desfecho; parar?: string };
      try { r = await processarJob(d, job, dono); }
      catch (e) {
        // Erro de banco antes da chamada: o job fica alugado e o lock vencido o devolve (sem `calling`) ou o encerra.
        (d.log ?? (() => undefined))("error", { ai: "qualify_job_erro", jobId: job.id.toString(), clientId: job.client_id, err: (e as Error)?.name ?? "erro" }, "IA: erro no job de qualificação");
        r = { desfecho: "falhou" };
      }
      c[r.desfecho]++;
      if (r.parar) c.motivoParada ??= r.parar;
    }
  };
  await Promise.all(Array.from({ length: CONCORRENCIA }, trabalhador));
  return c;
}
