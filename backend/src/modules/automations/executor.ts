/**
 * Executor do motor (IG.3b). Uma chamada é um ciclo: confere a chave automations.run, aluga as
 * execuções vencidas e roda um passo de cada. O efeito só é gravado: envio vira passo `aguardando`
 * para a fila do Instagram (IG.6) e ninguém envia nada aqui. Nenhum agendador chama esta função.
 * SQL cru: o cliente Prisma gerado pode não ter as tabelas do motor.
 */
import { randomInt, randomUUID } from "node:crypto";
import { genId, prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { stopClaiming } from "../../utils/shutdown.js";
import { automationsRunOn, contatoDescadastrado, sendAllowed, switchHoldText } from "../channels/sendAllowed.js";
import { decideNext, MOTIVO, novaExecucao, type Decisao, type Efeito, type Evento, type Execucao } from "./engine.js";
import type { Grafo } from "./graph.js";
import { canalInstagram, politicaInstagramSimulada } from "./policy.js";

export const LOTE = 50;
export const ALUGUEL_MS = 5 * 60_000;
/** Rodada 2 (3): nós seguidos sem envio nem espera numa vez só. */
export const MAX_PASSOS_SEGUIDOS = 20;
export const MAX_TENTATIVAS = 5;
const MOTIVO_TENTATIVAS = "tentativas esgotadas";
export const ESPERA_BASE_MS = 60_000;
export const SEGURA_MS = 5 * 60_000;
/** L664: a validade do evento nunca passa de 7 dias. */
export const VALIDADE_MAX_S = 7 * 24 * 3600;
/** L904: atraso aleatório de 3 a 15 s no primeiro envio. */
export const ATRASO_ENVIO_MIN_MS = 3_000;
export const ATRASO_ENVIO_MAX_MS = 15_000;

export type Db = typeof prisma;
export type Tx = Parameters<Parameters<Db["$transaction"]>[0]>[0];
export type Sql = Pick<Tx, "$queryRaw" | "$executeRaw">;

export interface Contagens {
  alugadas: number;
  passos: number;
  aguardando: number;
  /** Inclui as passadas para humano. */
  concluidas: number;
  paradas: number;
  seguradas: number;
  /** Bateram o teto de passos seguidos e seguem no ciclo seguinte. */
  continuadas: number;
  expiradas: number;
  falhas: number;
}
export type ResultadoCiclo = Contagens | { bloqueado: "automations.run" };

/** Evento como fica no `state` (datas em ISO). */
export type EventoGravado =
  | { id: string; tipo: "comentario" | "mensagem"; texto: string; em: string }
  | { id: string; tipo: "tempo"; em: string };
export interface EstadoGravado {
  evento?: EventoGravado;
  exec?: Execucao;
}

export function gravarEvento(e: Evento): EventoGravado {
  return e.tipo === "tempo"
    ? { id: e.id, tipo: e.tipo, em: e.em.toISOString() }
    : { id: e.id, tipo: e.tipo, texto: e.texto, em: e.em.toISOString() };
}

export function lerEvento(g: EventoGravado | undefined): Evento | undefined {
  if (!g) return undefined;
  const em = new Date(g.em);
  return g.tipo === "tempo" ? { id: g.id, tipo: g.tipo, em } : { id: g.id, tipo: g.tipo, texto: g.texto, em };
}

/** Única conta do limite: `feitas` = tentativas já gastas (exceção ou aluguel vencido). */
export function tentativasEsgotadas(feitas: number): boolean {
  return feitas >= MAX_TENTATIVAS;
}

/** Espera depois da falha número `tentativas` (1, 2, 4, 8... vezes a base). */
export function esperaDepoisDaFalha(tentativas: number, baseMs = ESPERA_BASE_MS): number {
  return baseMs * 2 ** Math.max(0, tentativas - 1);
}

export type StatusRun = "nova" | "esperando" | "aguardando" | "concluida" | "parada" | "humano";

/** Motivo de execução parada que veio sem motivo. */
export const MOTIVO_PARADA = "parada pelo motor";

/** Status, próxima hora e motivo depois da decisão. `abertos` = passos pendentes ou aguardando. */
export function desfecho(d: Decisao, grafo: Grafo, agora: Date, abertos: number): { status: StatusRun; proxima: Date | null; motivo: string | null } {
  const est = d.proximoEstado;
  const motivo = est.motivo;
  if (abertos > 0) return { status: "aguardando", proxima: null, motivo };
  switch (est.status) {
    case "nova":
      return { status: "parada", proxima: null, motivo: motivo ?? MOTIVO.semGatilho }; // sem gatilho: nada a fazer
    case "parada":
      return { status: "parada", proxima: null, motivo: motivo ?? MOTIVO_PARADA };
    case "esperando": {
      // Teto de passos seguidos: segue já, no ciclo seguinte.
      if (est.continuarEm) return { status: "esperando", proxima: agora, motivo };
      const no = grafo.nos.find((n) => n.id === est.noAtual);
      if (no?.tipo === "espera") return { status: "esperando", proxima: new Date(Date.parse(est.esperandoDesde ?? "") + no.horas * 3_600_000), motivo };
      // Mensagem já saiu (envio feito): segue já.
      if (no?.tipo === "mensagem") return { status: "esperando", proxima: agora, motivo };
      return { status: "esperando", proxima: null, motivo }; // espera a pessoa responder
    }
    default:
      return { status: est.status, proxima: null, motivo };
  }
}

const ZERO = (): Contagens => ({
  alugadas: 0, passos: 0, aguardando: 0, concluidas: 0, paradas: 0, seguradas: 0, continuadas: 0, expiradas: 0, falhas: 0,
});

/**
 * Aluguel: transação curta, sem rede. Pega a linha antes de qualquer vaga (D93 ainda não existe
 * para o Instagram; quando existir, a vaga é reservada depois deste aluguel).
 */
export async function alugar(db: Db, agora: Date, dono: string, lote = LOTE): Promise<Array<{ id: string; attempts: number }>> {
  const ate = new Date(agora.getTime() + ALUGUEL_MS);
  return db.$queryRaw<Array<{ id: string; attempts: number }>>`
    WITH c AS (
      SELECT id FROM automation_runs
      WHERE status IN ('nova', 'esperando') AND next_run_at <= ${agora}
        AND (locked_until IS NULL OR locked_until <= ${agora})
      ORDER BY next_run_at, id
      LIMIT ${lote}
      FOR UPDATE SKIP LOCKED)
    UPDATE automation_runs r SET locked_until = ${ate}, lock_owner = ${dono}, attempts = r.attempts + 1, updated_at = ${agora}
    FROM c WHERE r.id = c.id
    RETURNING r.id, r.attempts`;
}

type RunRow = {
  id: string;
  client_id: string;
  organization_id: string;
  flow_id: string;
  flow_version_id: string;
  channel_account_id: string;
  channel_contact_id: string;
  status: string;
  state: EstadoGravado | null;
  attempts: number;
  lock_owner: string | null;
};

type Ctx = {
  graph: Grafo;
  channel: string;
  external_id: string;
  last_inbound_at: Date | null;
  human_takeover_until: Date | null;
  scope: string;
};

export type Passo =
  | { tipo: "solta" | "segurada" | "expirada"; passos: 0 }
  | { tipo: StatusRun | "continuada"; passos: number };

export interface OpcoesPasso {
  /** Só teste: roda dentro da transação do passo, depois dos efeitos gravados. */
  antesDoCommit?: (tx: Tx, runId: string) => Promise<void>;
  /** Só teste: atraso inicial do envio na fila em ms (padrão: aleatório 3 a 15 s). */
  atrasoEnvioMs?: () => number;
}

/** Um passo de uma execução alugada por `dono`. Tudo numa transação; nada de rede aqui dentro. */
export async function rodarPasso(db: Db, runId: string, agora: Date, dono: string, o: OpcoesPasso = {}): Promise<Passo> {
  return db.$transaction(async (tx) => {
    const [r] = await tx.$queryRaw<RunRow[]>`
      SELECT id, client_id, organization_id, flow_id, flow_version_id, channel_account_id, channel_contact_id,
        status, state, attempts, lock_owner
      FROM automation_runs WHERE id = ${runId} FOR UPDATE`;
    if (!r || r.lock_owner !== dono) return { tipo: "solta", passos: 0 } as const;

    const fechar = async (status: StatusRun | "esperando", campos: { proxima: Date | null; motivo: string | null; fim?: boolean; tentativasZeradas?: boolean }) => {
      await tx.$executeRaw`
        UPDATE automation_runs SET status = ${status}, next_run_at = ${campos.proxima}, reason = ${campos.motivo},
          finished_at = COALESCE(finished_at, ${campos.fim ? agora : null}::timestamptz),
          attempts = CASE WHEN ${campos.tentativasZeradas ?? true} THEN 0 ELSE attempts END,
          locked_until = NULL, lock_owner = NULL, updated_at = ${agora}
        WHERE id = ${r.id}`;
    };

    // Cancelada, parada, concluída ou com humano depois do aluguel: solta e não faz nada.
    if (r.status !== "nova" && r.status !== "esperando") {
      await tx.$executeRaw`UPDATE automation_runs SET locked_until = NULL, lock_owner = NULL WHERE id = ${r.id}`;
      return { tipo: "solta", passos: 0 } as const;
    }
    // O aluguel atual já somou 1: as gastas são attempts - 1.
    if (tentativasEsgotadas(r.attempts - 1)) {
      await fechar("parada", { proxima: null, motivo: MOTIVO_TENTATIVAS, fim: true, tentativasZeradas: false });
      return { tipo: "parada", passos: 0 } as const;
    }

    const [c] = await tx.$queryRaw<Ctx[]>`
      SELECT v.graph, ct.channel, ct.external_id,
        GREATEST(ct.last_inbound_at, (SELECT max(LEAST(i.provider_at, i.created_at)) FROM inbound_items i
          WHERE i.channel = 'instagram' AND i.external_account_id = a.external_id AND i.sender_external_id = ct.external_id AND i.kind = 'message')) AS last_inbound_at,
        ct.human_takeover_until, a.scope
      FROM automation_flow_versions v, channel_contacts ct, channel_accounts a
      WHERE v.id = ${r.flow_version_id} AND ct.id = ${r.channel_contact_id} AND a.id = ${r.channel_account_id}`;
    if (!c) throw new Error("versão, contato ou conta não encontrados");
    const estado: EstadoGravado = r.state ?? {};

    // L664: validade conferida na entrada, antes do primeiro passo.
    let validadeS = VALIDADE_MAX_S;
    if (estado.evento) {
      const [t] = await tx.$queryRaw<Array<{ s: number }>>`
        SELECT min(valid_for_seconds)::int AS s FROM automation_triggers
        WHERE flow_id = ${r.flow_id} AND kind = ${estado.evento.tipo} AND valid_for_seconds IS NOT NULL`;
      validadeS = Math.min(t?.s ?? VALIDADE_MAX_S, VALIDADE_MAX_S);
      if (!estado.exec && agora.getTime() - Date.parse(estado.evento.em) > validadeS * 1000) {
        await fechar("parada", { proxima: null, motivo: "expirado", fim: true });
        return { tipo: "expirada", passos: 0 } as const;
      }
    }

    if (c.human_takeover_until && c.human_takeover_until > agora) {
      await fechar("esperando", { proxima: c.human_takeover_until, motivo: "segurada: pessoa com atendente" });
      return { tipo: "segurada", passos: 0 } as const;
    }
    if (c.scope === "MASTER" || c.channel !== "instagram") {
      await fechar("parada", { proxima: null, motivo: "canal sem motor", fim: true });
      return { tipo: "parada", passos: 0 } as const;
    }
    const freio = await sendAllowed({ channel: "instagram", clientId: r.client_id, channelAccountId: r.channel_account_id }, tx);
    if (!freio.ok) {
      await fechar("esperando", { proxima: new Date(agora.getTime() + SEGURA_MS), motivo: `segurada: ${switchHoldText(freio.motivo)}` });
      return { tipo: "segurada", passos: 0 } as const;
    }
    // Descadastro conferido a cada chamada, antes de qualquer efeito (L384 (b)); lança sem a chave do hash.
    const saiu = await contatoDescadastrado(tx, {
      channel: "instagram",
      clientId: r.client_id,
      organizationId: r.organization_id,
      contactKey: c.external_id,
    });

    // L575: o grafo é sempre o da versão em que a execução entrou.
    const grafo = c.graph;
    const conta = { id: r.channel_account_id, provider: c.channel, scope: c.scope };
    const execucao = estado.exec ?? novaExecucao({ clientId: r.client_id, runId: r.id, grafo, conta });
    const evento = estado.exec ? undefined : lerEvento(estado.evento);
    // Comentário autoriza resposta privada inicial, mas não abre janela de Direct.
    const doEvento = estado.evento?.tipo === "mensagem" ? new Date(estado.evento.em) : null;
    const ultima = [c.last_inbound_at, doEvento].filter((d): d is Date => !!d).sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
    const contato = { id: r.channel_contact_id, ultimaMensagemEm: ultima, saiu, etiquetas: [], campos: {} };
    const [{ n: enviosAnteriores }] = await tx.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM automation_run_steps WHERE run_id = ${r.id} AND effect->>'tipo' = 'enviar'`;
    const commentId = enviosAnteriores === 0 && estado.evento?.tipo === "comentario" ? estado.evento.id : null;
    const politica = { ...politicaInstagramSimulada, windowFor: () => canalInstagram(commentId, ultima, agora) === "fechado"
      ? { aberta: false, fechaEm: null, motivo: "janela de 24 h" }
      : { aberta: true, fechaEm: null, motivo: null } };
    const d = decideNext(
      { grafo, execucao, evento, contato, politica, agora },
      { pararNoEnvio: true, maxNos: MAX_PASSOS_SEGUIDOS },
    );

    const baseExpMs = estado.evento ? Date.parse(estado.evento.em) : agora.getTime();
    const expiresAt = new Date((Number.isNaN(baseExpMs) ? agora.getTime() : baseExpMs) + validadeS * 1000);
    const atrasoMs = () => (o.atrasoEnvioMs ? o.atrasoEnvioMs() : randomInt(ATRASO_ENVIO_MIN_MS, ATRASO_ENVIO_MAX_MS + 1));

    let passos = 0;
    for (const e of d.efeitos) {
      passos += await gravarEfeito(tx, r, e, agora, { commentId, expiresAt, atrasoMs });
    }
    // No máximo 1 passo aberto por execução (rodada 2 (2)): o envio para a execução.
    const [{ n: abertos }] = await tx.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM automation_run_steps WHERE run_id = ${r.id} AND state IN ('pendente', 'aguardando')`;
    const { status, proxima, motivo } = desfecho(d, grafo, agora, abertos);
    const terminal = status === "concluida" || status === "parada" || status === "humano";
    const novoEstado: EstadoGravado = { ...estado, exec: d.proximoEstado };
    await tx.$executeRaw`
      UPDATE automation_runs SET status = ${status}, current_node_id = ${d.proximoEstado.noAtual},
        state = ${JSON.stringify(novoEstado)}::jsonb, next_run_at = ${proxima}, reason = ${motivo},
        handoff_at = COALESCE(handoff_at, ${status === "humano" ? agora : null}::timestamptz),
        finished_at = COALESCE(finished_at, ${terminal ? agora : null}::timestamptz),
        attempts = 0, last_error = NULL, locked_until = NULL, lock_owner = NULL, updated_at = ${agora}
      WHERE id = ${r.id}`;
    if (o.antesDoCommit) await o.antesDoCommit(tx, r.id);
    const continuada = status === "esperando" && !!d.proximoEstado.continuarEm;
    return { tipo: continuada ? "continuada" : status, passos };
  });
}

interface ContextoEnvio {
  commentId: string | null;
  expiresAt: Date;
  atrasoMs: () => number;
}

/**
 * L662: grava o passo e, quando for envio do Instagram (IG.6/a), enfileira em instagram_outbox
 * na mesma transação usando `e.chave` (stepKey) como `source_id`.
 */
async function gravarEfeito(tx: Sql, r: RunRow, e: Efeito, agora: Date, envio: ContextoEnvio): Promise<number> {
  const { chave, ...efeito } = e;
  const aguarda = e.tipo === "enviar";
  const inseridos = await tx.$executeRaw`
    INSERT INTO automation_run_steps (run_id, client_id, organization_id, node_id, passagem, idempotency_key, state, effect, done_at, updated_at)
    VALUES (${r.id}, ${r.client_id}, ${r.organization_id}, ${e.nodeId}, ${e.passagem}, ${chave},
      ${aguarda ? "aguardando" : "feito"}, ${JSON.stringify(efeito)}::jsonb, ${aguarda ? null : agora}::timestamptz, ${agora})
    ON CONFLICT (idempotency_key) DO NOTHING`;
  if (aguarda && inseridos > 0) {
    const atraso = Math.max(0, envio.atrasoMs());
    const nextAttemptAt = new Date(agora.getTime() + atraso);
    const enfileirados = await tx.$executeRaw`
      INSERT INTO instagram_outbox (
        id, client_id, channel_account_id, channel_contact_id, source_type, source_id,
        comment_id, text, status, next_attempt_at, expires_at, created_at, updated_at
      ) VALUES (
        ${genId("igo")}, ${r.client_id}, ${r.channel_account_id}, ${r.channel_contact_id},
        'AUTOMATION', ${chave}, ${envio.commentId}, ${e.texto},
        'PENDING', ${nextAttemptAt}, ${envio.expiresAt}, ${agora}, ${agora}
      )
      ON CONFLICT DO NOTHING`;
    if (!enfileirados && envio.commentId) {
      await tx.$executeRaw`INSERT INTO instagram_outbox (id, client_id, channel_account_id, channel_contact_id, source_type, source_id, comment_id, text, status, next_attempt_at, expires_at, created_at, updated_at)
        VALUES (${genId("igo")}, ${r.client_id}, ${r.channel_account_id}, ${r.channel_contact_id}, 'AUTOMATION', ${chave}, NULL, ${e.texto}, 'PENDING', ${nextAttemptAt}, ${envio.expiresAt}, ${agora}, ${agora}) ON CONFLICT (source_id) DO NOTHING`;
    }
  }
  return inseridos;
}

/** Só o código e o tipo do erro: a mensagem pode trazer dado do contato. */
function erroCurto(err: unknown): string {
  const e = err as { code?: unknown; name?: unknown } | null;
  const code = e && typeof e.code === "string" ? e.code : null;
  const name = e && typeof e.name === "string" ? e.name : "Error";
  return `falha no passo: ${code ?? name}`.slice(0, 200);
}

async function registrarFalha(db: Db, run: { id: string; attempts: number }, agora: Date, dono: string, err: unknown): Promise<void> {
  const msg = erroCurto(err);
  const ultima = tentativasEsgotadas(run.attempts);
  if (ultima) {
    await db.$executeRaw`
      UPDATE automation_runs SET status = 'parada', reason = ${MOTIVO_TENTATIVAS}, last_error = ${msg},
        next_run_at = NULL, finished_at = ${agora}, locked_until = NULL, lock_owner = NULL, updated_at = ${agora}
      WHERE id = ${run.id} AND lock_owner = ${dono} AND status IN ('nova', 'esperando')`;
  } else {
    await db.$executeRaw`
      UPDATE automation_runs SET last_error = ${msg}, next_run_at = ${new Date(agora.getTime() + esperaDepoisDaFalha(run.attempts))},
        locked_until = NULL, lock_owner = NULL, updated_at = ${agora}
      WHERE id = ${run.id} AND lock_owner = ${dono} AND status IN ('nova', 'esperando')`;
  }
  logger.warn({ runId: run.id, tentativa: run.attempts, erro: msg }, ultima ? "Motor: execução parou depois de falhar de vez" : "Motor: passo falhou, tenta de novo depois");
}

export interface OpcoesCiclo extends OpcoesPasso {
  agora: Date;
  db?: Db;
  lote?: number;
  dono?: string;
  /** Chamado depois do commit de cada passo que deixou envio aguardando. */
  wake?: () => void;
}

export async function runAutomationsOnce(o: OpcoesCiclo): Promise<ResultadoCiclo> {
  const db = o.db ?? prisma;
  const { agora } = o;
  // L580: chave ausente = bloqueado.
  if (!(await automationsRunOn(db))) return { bloqueado: "automations.run" };
  const cont = ZERO();
  if (stopClaiming()) return cont;
  const dono = o.dono ?? `motor:${randomUUID()}`;
  const runs = await alugar(db, agora, dono, o.lote ?? LOTE);
  cont.alugadas = runs.length;

  for (const [i, run] of runs.entries()) {
    if (stopClaiming()) {
      logger.info({ restantes: runs.length - i }, "Desligando: motor parou no meio do lote; o aluguel vence sozinho");
      break;
    }
    let p: Passo;
    try {
      p = await rodarPasso(db, run.id, agora, dono, o);
    } catch (err) {
      cont.falhas++;
      await registrarFalha(db, run, agora, dono, err);
      continue;
    }
    cont.passos += p.passos;
    switch (p.tipo) {
      case "aguardando": cont.aguardando++; break;
      case "concluida": case "humano": cont.concluidas++; break;
      case "parada": cont.paradas++; break;
      case "segurada": cont.seguradas++; break;
      case "continuada": cont.continuadas++; break;
      case "expirada": cont.expiradas++; break;
    }
    if (p.tipo === "aguardando" && o.wake) o.wake();
  }
  if (cont.alugadas > 0) logger.info({ ...cont }, "Motor: ciclo terminou");
  return cont;
}
