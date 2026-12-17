/**
 * 1.12, parte 2: fila de mídia recebida (inbound_media_jobs, migração 1.12-e).
 *
 * - Criação: na MESMA transação que grava a chat_message (entradaMensagem.ts), com ON CONFLICT DO NOTHING
 *   sobre (channel_account_id, provider_message_id). Nada é baixado nessa hora. media_ref guarda a referência
 *   tirada do corpo do evento (id da mídia na Meta; URL na EvoGo/Evolution), porque o corpo é limpo depois.
 * - Claim no banco: um UPDATE por job com SELECT ... FOR UPDATE SKIP LOCKED. "Um por vez por cliente" vem
 *   do índice único parcial inbound_media_jobs_one_processing_uq (client_id) WHERE state = 'processando':
 *   duas réplicas que tentem o mesmo cliente ao mesmo tempo, uma leva 23505 e vai para outro cliente.
 * - Justiça: no máximo POR_CLIENTE_POR_CICLO jobs por cliente em cada ciclo e CLIENTES_EM_PARALELO vagas.
 * - Lock: locked_until = agora + LOCK_MS; job 'processando' com lock vencido volta para 'recebido' (ou
 *   'falhou' na última tentativa). Toda escrita de fim confere (id, state, attempts) para quem perdeu o lock
 *   não sobrescrever o job.
 * - Fim (feito, falhou ou ignorado): media_ref = NULL sempre. Falha temporária volta 'recebido' com a
 *   espera de depoisDaFalha (1, 2, 4, 8 min; 5 tentativas) e mantém media_ref.
 * - Sucesso: media_assets com source 'INBOUND' e expires_at = expiraEm(created_at do job) (D17: 90 dias),
 *   na mesma transação que fecha o job. O arquivo final aparece antes da linha; a limpeza diária só apaga
 *   arquivo sem registro com mais de 1 h (CLEANUP_GRACE_MS), e se a transação falhar o arquivo é apagado aqui.
 * - Token da Meta: injetado (DepsFila.tokenMeta), lido como o resto do código lê (loadCloudAccountForSend,
 *   já decifrado pelo Prisma). Nunca vai para log nem para last_error (que guarda só o código).
 * - Log só com ids e código. media_ref, URL e token nunca.
 *
 * Tudo atrás de INBOUND_MEDIA_QUEUE_ENABLED=1. Sem a chave, criarJobMidia não cria nada e o ciclo sai cedo.
 * Ainda não há agendador no boot (como o ciclo de entrada, registrarEntradaWhatsapp): rodarFilaMidia é
 * chamado por runTick quando o agendador entrar (precisa de flag em FLAGS, SCHEDULERS e timerInventory).
 */
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import {
  depoisDaFalha,
  expiraEm,
  inboundMediaConfig,
  inboundMediaLigada,
  MAX_TENTATIVAS,
  MidiaErro,
  refDeTexto,
  refParaTexto,
  baixarMidia,
  checarEspaco,
  refDaMidia,
  type FetchLike,
  type InboundMediaConfig,
  type ProvedorMidia,
} from "./inboundMedia.js";
import { destinoEmDisco } from "./inboundMedia.disk.js";

// Só o que a fila usa do cliente do Prisma (transação e consultas cruas).
type Consulta = {
  $queryRaw<T = unknown>(query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]): Prisma.PrismaPromise<T>;
  $executeRaw(query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]): Prisma.PrismaPromise<number>;
};
export type DbFila = Consulta & { $transaction<R>(fn: (tx: Consulta) => Promise<R>): Promise<R> };

export const LOCK_MS = 10 * 60_000;
/** Prazo do ciclo no heartbeat. O ciclo para de pegar job quando faltar menos que LOCK_MS para ele. */
export const MAX_RUN_MS = 30 * 60_000;
export const CLIENTES_EM_PARALELO = 3;
export const POR_CLIENTE_POR_CICLO = 5;
export const MAX_JOBS_POR_CICLO = 60;
const PROVEDORES: readonly ProvedorMidia[] = ["meta", "evogo", "evolution"];

/** Nome do parcial em media/.tmp: único por job e tentativa; a limpeza diária o reconhece. */
export const parcialDoJob = (jobId: bigint | string, tentativa: number): string => `inj_${jobId}_${tentativa}`;

// ---------------------------------------------------------------------------
// Criação (dentro da transação da entrada)
// ---------------------------------------------------------------------------

export interface DadosJob {
  inboundItemId: bigint;
  clientId: string;
  organizationId: string;
  channelAccountId: string;
  messageId: string;
  providerMessageId: string;
  provedor: ProvedorMidia;
  mediaRef: string;
}

/**
 * Lê a referência da mídia do corpo do evento do item, fora da transação. null = chave desligada, sem
 * provedor conhecido, corpo limpo ou mensagem sem mídia. Só a referência sai do corpo; o conteúdo não.
 */
export async function refDoItem(
  db: Consulta,
  it: { eventId: bigint | null; metaAppKey: string | null; channelAccountId: string },
  providerMessageId: string,
): Promise<{ provedor: ProvedorMidia; mediaRef: string } | null> {
  if (!inboundMediaLigada() || it.eventId === null) return null;
  let provedor: ProvedorMidia | null = it.metaAppKey ? "meta" : null;
  if (!provedor) {
    const [i] = await db.$queryRaw<Array<{ provider: string | null }>>`
      SELECT provider FROM whatsapp_instances WHERE channel_account_id = ${it.channelAccountId} ORDER BY instance_key LIMIT 1`;
    provedor = PROVEDORES.find((p) => p !== "meta" && p === i?.provider) ?? null;
  }
  if (!provedor) return null;
  const [e] = await db.$queryRaw<Array<{ body: unknown }>>`SELECT body FROM inbound_events WHERE id = ${it.eventId}`;
  const ref = e ? refDaMidia(provedor, e.body, providerMessageId) : null;
  return ref ? { provedor, mediaRef: refParaTexto(ref) } : null;
}

/** Cria o job na transação da mensagem. Sem a chave, não faz nada. Devolve se criou. */
export async function criarJobMidia(tx: Consulta, d: DadosJob): Promise<boolean> {
  if (!inboundMediaLigada()) return false;
  const n = await tx.$executeRaw`
    INSERT INTO inbound_media_jobs
      (inbound_item_id, client_id, organization_id, channel_account_id, message_id, provider_message_id, provider, media_ref)
    VALUES (${d.inboundItemId}, ${d.clientId}, ${d.organizationId}, ${d.channelAccountId}, ${d.messageId},
      ${d.providerMessageId}, ${d.provedor}, ${d.mediaRef})
    ON CONFLICT (channel_account_id, provider_message_id) DO NOTHING`;
  return n > 0;
}

// ---------------------------------------------------------------------------
// Claim
// ---------------------------------------------------------------------------

export interface JobMidia {
  id: bigint;
  client_id: string;
  organization_id: string;
  channel_account_id: string;
  provider: string;
  media_ref: string | null;
  attempts: number;
  created_at: Date;
}

function violouUnico(e: unknown): boolean {
  const meta = (e as { meta?: { code?: string } } | null)?.meta;
  const msg = String((e as Error | null)?.message ?? "");
  return meta?.code === "23505" || msg.includes("23505") || msg.includes("inbound_media_jobs_one_processing_uq");
}

/** Job 'processando' com lock vencido volta para a fila (ou falha de vez na última tentativa). */
export async function soltarVencidos(db: Consulta, agora: Date): Promise<number> {
  return db.$executeRaw`
    UPDATE inbound_media_jobs SET
      state = CASE WHEN attempts >= ${MAX_TENTATIVAS} THEN 'falhou' ELSE 'recebido' END,
      media_ref = CASE WHEN attempts >= ${MAX_TENTATIVAS} THEN NULL ELSE media_ref END,
      last_error = 'lock_vencido', locked_until = NULL, next_at = ${agora}, updated_at = ${agora}
    WHERE state = 'processando' AND locked_until < ${agora}`;
}

/**
 * Pega um job pronto de um cliente sem job em andamento e fora de `pular`. Uma instrução só (autocommit):
 * SKIP LOCKED evita disputa pela mesma linha; o índice único parcial barra o segundo job do mesmo cliente.
 */
export async function pegarJob(db: Consulta, agora: Date, pular: readonly string[] = []): Promise<JobMidia | null> {
  for (let i = 0; i < 5; i++) {
    try {
      const [j] = await db.$queryRaw<JobMidia[]>`
        UPDATE inbound_media_jobs SET state = 'processando', attempts = attempts + 1,
          locked_until = ${new Date(agora.getTime() + LOCK_MS)}, updated_at = ${agora}
        WHERE id = (
          SELECT j.id FROM inbound_media_jobs j
          WHERE j.state = 'recebido' AND j.next_at <= ${agora} AND NOT (j.client_id = ANY(${[...pular]}::text[]))
            AND NOT EXISTS (SELECT 1 FROM inbound_media_jobs p WHERE p.client_id = j.client_id AND p.state = 'processando')
          ORDER BY j.next_at, j.id
          LIMIT 1
          FOR UPDATE SKIP LOCKED)
        RETURNING id, client_id, organization_id, channel_account_id, provider, media_ref, attempts, created_at`;
      return j ?? null;
    } catch (e) {
      // Outra réplica pegou um job do mesmo cliente no mesmo instante: tenta de novo (o NOT EXISTS já o tira).
      if (!violouUnico(e)) throw e;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Processamento
// ---------------------------------------------------------------------------

export interface DepsFila {
  db: DbFila;
  fetch: FetchLike;
  config: InboundMediaConfig;
  /** STORAGE_LOCAL_PATH (mediaRoot()). */
  raiz: string;
  cotaCliente: number;
  livreDisco: () => Promise<number | null>;
  /** Token da conta Meta do número (já decifrado). Nunca logado. */
  tokenMeta: (channelAccountId: string) => Promise<string | null>;
  graphVersion: string;
  agora?: () => Date;
  /** Apagar arquivo final quando a transação falha (injetável para teste). */
  apagar?: (abs: string) => Promise<void>;
  log?: (dados: Record<string, unknown>, msg: string) => void;
}

export type FimJob = { estado: "feito"; assetId: string } | { estado: "recebido" | "falhou" | "ignorado"; codigo: string } | { estado: "perdeu_lock" };

async function fechar(db: Consulta, job: JobMidia, agora: Date, estado: "falhou" | "ignorado", codigo: string): Promise<boolean> {
  const n = await db.$executeRaw`
    UPDATE inbound_media_jobs SET state = ${estado}, media_ref = NULL, last_error = ${codigo}, locked_until = NULL, updated_at = ${agora}
    WHERE id = ${job.id} AND state = 'processando' AND attempts = ${job.attempts}`;
  return n > 0;
}

/** Processa um job já pego. Nunca lança por erro da mídia; erro de banco sobe. */
export async function processarJob(job: JobMidia, deps: DepsFila): Promise<FimJob> {
  const agora = deps.agora ?? (() => new Date());
  const provedor = PROVEDORES.find((p) => p === job.provider);
  const ref = provedor ? refDeTexto(provedor, job.media_ref) : null;
  if (!ref) return (await fechar(deps.db, job, agora(), "ignorado", "sem_referencia")) ? { estado: "ignorado", codigo: "sem_referencia" } : { estado: "perdeu_lock" };

  const assetId = randomUUID().replace(/-/g, "");
  let destino: ReturnType<typeof destinoEmDisco> | null = null;
  try {
    const [uso] = await deps.db.$queryRaw<Array<{ total: bigint | null }>>`
      SELECT COALESCE(SUM(size_bytes), 0)::bigint AS total FROM media_assets WHERE client_id = ${job.client_id} AND source = 'INBOUND'`;
    checarEspaco({ usadoCliente: Number(uso?.total ?? 0n), cotaCliente: deps.cotaCliente, maxBytes: deps.config.maxBytes, livreDisco: await deps.livreDisco() });
    destino = destinoEmDisco(deps.raiz, job.client_id, assetId, parcialDoJob(job.id, job.attempts));
    const baixada = await baixarMidia(
      ref,
      { fetch: deps.fetch, config: deps.config, graphVersion: deps.graphVersion, tokenMeta: () => deps.tokenMeta(job.channel_account_id) },
      destino,
    );
    const rel = destino.caminho();
    if (!rel) throw new MidiaErro("disco");
    const fim = agora();
    try {
      const ok = await deps.db.$transaction(async (tx) => {
        const n = await tx.$executeRaw`
          UPDATE inbound_media_jobs SET state = 'feito', asset_id = NULL, media_ref = NULL, last_error = NULL,
            locked_until = NULL, updated_at = ${fim}
          WHERE id = ${job.id} AND state = 'processando' AND attempts = ${job.attempts}`;
        if (!n) return false;
        await tx.$executeRaw`
          INSERT INTO media_assets (id, client_id, uploaded_by_id, original_name, storage_path, mime_type, kind, size_bytes, source, expires_at)
          VALUES (${assetId}, ${job.client_id}, NULL, ${`recebida.${baixada.tipo.ext}`}, ${rel}, ${baixada.tipo.mime},
            ${baixada.tipo.kind}, ${BigInt(baixada.bytes)}, 'INBOUND', ${expiraEm(job.created_at)})`;
        await tx.$executeRaw`UPDATE inbound_media_jobs SET asset_id = ${assetId} WHERE id = ${job.id}`;
        return true;
      });
      if (!ok) {
        await apagarFinal(deps, rel);
        return { estado: "perdeu_lock" };
      }
    } catch (e) {
      await apagarFinal(deps, rel);
      throw e;
    }
    deps.log?.({ jobId: String(job.id), clientId: job.client_id, assetId, bytes: baixada.bytes }, "Mídia recebida: gravada");
    return { estado: "feito", assetId };
  } catch (e) {
    if (!(e instanceof MidiaErro)) {
      // Erro de programa ou de banco: não deixa o job preso até o lock vencer, mas também não perde a tentativa.
      if (destino) await destino.abortar().catch(() => undefined);
      throw e;
    }
    const d = depoisDaFalha(e, job.attempts, agora());
    deps.log?.({ jobId: String(job.id), clientId: job.client_id, codigo: d.codigo, estado: d.estado }, "Mídia recebida: falha");
    if (d.estado === "falhou") {
      return (await fechar(deps.db, job, agora(), "falhou", d.codigo)) ? { estado: "falhou", codigo: d.codigo } : { estado: "perdeu_lock" };
    }
    const n = await deps.db.$executeRaw`
      UPDATE inbound_media_jobs SET state = 'recebido', next_at = ${d.em}, last_error = ${d.codigo}, locked_until = NULL, updated_at = ${agora()}
      WHERE id = ${job.id} AND state = 'processando' AND attempts = ${job.attempts}`;
    return n ? { estado: "recebido", codigo: d.codigo } : { estado: "perdeu_lock" };
  }
}

async function apagarFinal(deps: DepsFila, rel: string): Promise<void> {
  const { resolveInsideRoot } = await import("./media.validation.js");
  const apagar = deps.apagar ?? (async (abs: string) => (await import("node:fs/promises")).unlink(abs));
  await apagar(resolveInsideRoot(deps.raiz, rel)).catch(() => undefined);
}

// ---------------------------------------------------------------------------
// Ciclo
// ---------------------------------------------------------------------------

export interface ContagemCiclo {
  pegos: number;
  feitos: number;
  falhou: number;
  repetir: number;
  ignorados: number;
  soltos: number;
}

/** Um ciclo da fila. Sem a chave, sai sem tocar no banco. */
export async function rodarCicloMidia(deps: DepsFila, opts: { paralelo?: number; porCliente?: number; maxJobs?: number; maxRunMs?: number } = {}): Promise<ContagemCiclo> {
  const c: ContagemCiclo = { pegos: 0, feitos: 0, falhou: 0, repetir: 0, ignorados: 0, soltos: 0 };
  if (!inboundMediaLigada()) return c;
  const agora = deps.agora ?? (() => new Date());
  const porCliente = opts.porCliente ?? POR_CLIENTE_POR_CICLO;
  const maxJobs = opts.maxJobs ?? MAX_JOBS_POR_CICLO;
  const inicio = agora().getTime();
  // Job pego depois deste ponto poderia ter o lock vencido (e ser pego de novo) antes de o ciclo estourar o prazo.
  const limite = inicio + (opts.maxRunMs ?? MAX_RUN_MS) - LOCK_MS;
  c.soltos = await soltarVencidos(deps.db, agora());
  const servidos = new Map<string, number>();
  const vaga = async (): Promise<void> => {
    while (c.pegos < maxJobs && agora().getTime() < limite) {
      const pular = [...servidos].filter(([, n]) => n >= porCliente).map(([id]) => id);
      const job = await pegarJob(deps.db, agora(), pular);
      if (!job) return;
      c.pegos++;
      servidos.set(job.client_id, (servidos.get(job.client_id) ?? 0) + 1);
      try {
        const r = await processarJob(job, deps);
        if (r.estado === "feito") c.feitos++;
        else if (r.estado === "falhou") c.falhou++;
        else if (r.estado === "recebido") c.repetir++;
        else if (r.estado === "ignorado") c.ignorados++;
      } catch (e) {
        // Erro de banco num job: o lock vence e soltarVencidos devolve o job; a vaga segue com os outros.
        deps.log?.({ jobId: String(job.id), clientId: job.client_id, erro: (e as Error)?.name ?? "erro" }, "Mídia recebida: erro no job");
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, opts.paralelo ?? CLIENTES_EM_PARALELO) }, vaga));
  return c;
}

/** Dependências de produção (import tardio: este arquivo não carrega env.ts nem o Prisma no topo). */
export async function depsPadrao(): Promise<DepsFila> {
  const [{ prisma }, storage, validation, gateway, rede, { logger }] = await Promise.all([
    import("../../services/db.js"),
    import("./media.storage.js"),
    import("./media.validation.js"),
    import("../channels/cloudApiGateway.js"),
    import("./inboundMedia.rede.js"),
    import("../../utils/logger.js"),
  ]);
  return {
    db: prisma as unknown as DbFila,
    fetch: rede.fetchSeguro(),
    config: inboundMediaConfig(),
    raiz: storage.mediaRoot(),
    cotaCliente: validation.mediaLimitsFromEnv().clientQuotaBytes,
    livreDisco: storage.freeBytes,
    tokenMeta: async (channelAccountId) => {
      const conta = await gateway.loadCloudAccountForSend(channelAccountId);
      const t = typeof conta?.accessToken === "string" ? conta.accessToken.trim() : "";
      return t && !t.startsWith("enc:") ? t : null;
    },
    graphVersion: gateway.CLOUD_API_GRAPH_VERSION,
    log: (dados, msg) => logger.info(dados, msg),
  };
}

/** Ciclo com sinal de vida (runTick "inbound-media"). Para o agendador que vier. */
export async function rodarFilaMidia(): Promise<void> {
  if (!inboundMediaLigada()) return;
  const { runTick } = await import("../ops/heartbeat.js");
  await runTick("inbound-media", async () => {
    await rodarCicloMidia(await depsPadrao());
  }, { maxRunMs: MAX_RUN_MS });
}

/** Parciais em uso (jobs 'processando'): a limpeza diária não os apaga. */
export async function parciaisEmUso(db: Consulta): Promise<string[]> {
  if (!inboundMediaLigada()) return [];
  const rows = await db.$queryRaw<Array<{ id: bigint; attempts: number }>>`
    SELECT id, attempts FROM inbound_media_jobs WHERE state = 'processando'`;
  return rows.map((r) => parcialDoJob(r.id, r.attempts));
}
