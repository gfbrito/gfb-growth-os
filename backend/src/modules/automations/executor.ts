/**
 * Executor do motor (IG.3b). Uma chamada é um ciclo: confere a chave automations.run, aluga as
 * execuções vencidas e roda um passo de cada. O efeito só é gravado, por `applyEffect`: em `real`
 * envio vira passo `aguardando` para a fila do Instagram (IG.6); fora de `real` vira passo simulado.
 * Ninguém envia nada aqui. Com AUTOMATIONS_ENGINE_ENABLED=1, o agendador ops/motorAutomacoes.agenda.ts (IG.poll) chama
 * esta função só com o Instagram e com o prazo de frescor do comentário (idadeMaxComentarioMs).
 * SQL cru: o cliente Prisma gerado pode não ter as tabelas do motor.
 */
import { randomInt, randomUUID } from "node:crypto";
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { stopClaiming } from "../../utils/shutdown.js";
import { automationsRunOn, contasAutomacao, contatoDescadastrado, sendAllowed, switchHoldText } from "../channels/sendAllowed.js";
import { applyEffect, DadoNaoGravado, MOTIVO_IMAGEM_PRIMEIRO, puloWhatsApp, type ModoExecucao } from "./efeito.js";
import { passosV1bOn } from "./passosV1b.js";
import { decideNext, MOTIVO, novaExecucao, variaveisDoContato, type Decisao, type Evento, type Execucao } from "./engine.js";
import type { Grafo } from "./graph.js";
import { canalInstagram, politicaInstagramSimulada, politicaWhatsApp, type ContatoCanal } from "./policy.js";

import { automacoesWhatsAppOn } from "./chave.js";
import { condicoesV2On, grafoUsaLead } from "./condicao.js";
import { reportStepOutcome } from "./resultado.js";
import { lerContaOficial, lerLeadCondicao, lerUltimaEntrada } from "./contatoDados.js";
import { modelosMotorOn } from "./modeloMotor.js";
import { conferirParada, paradasOn, varrerParadas } from "./parada.js";
import { desfazerReservas, devolverVagasFluxo, marcarPassoReservado, reservarVagaFluxo, tetosDiariosOn } from "./tetoDiario.js";
export { automacoesWhatsAppOn } from "./chave.js";

export const LOTE = 50;
/** 4.7: parada adiada por envio em voo volta a ser conferida depois disto. */
export const PARADA_ADIADA_MS = 30_000;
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
  /** IG.6/c: id do comentário que abriu a execução; alvo fixo da resposta pública. */
  comentarioOrigem?: string;
  exec?: Execucao;
  /** 4.7: última mensagem da pessoa já isenta de parada (chegou num nó de botões ou pedir dado), ISO. */
  paradaIsentaAte?: string;
  /** IG.5/b: tipo do gatilho do canal que já casou (mensagem, resposta_story, mencao_story, link_ref). */
  gatilhoCasado?: string;
  /**
   * IG.7b/2: hora da última resposta da pessoa consumida (só a hora, sem texto). A validade dos envios seguintes
   * conta dela, não do gatilho: a resposta atual reabre o prazo junto com a janela do Direct.
   */
  ultimaRespostaEm?: string;
  /** IG.poll (rev3 R3-P1-01): fim da última espera deliberada do fluxo (nó espera), ISO. Base do prazo de frescor. */
  esperaAte?: string;
}

/** IG.7b/2: resposta entregue (automation_run_replies) ainda não consumida. */
type RespostaPendente = { id: string; node_id: string; passagem: number; texto: string | null; event_key: string; responded_at: Date };

/**
 * IG.7b/2: lê e consome (na transação do passo, com a execução travada) a resposta pendente. Só vale a que foi
 * entregue para o nó e a passagem em que a execução ainda espera; outra (nó já deixado para trás) é descartada.
 * Consumida ou descartada, o texto sai da linha (fica a marca do evento para o dedupe).
 */
async function consumirResposta(tx: Tx, run: { id: string; client_id: string }, exec: Execucao, agora: Date): Promise<EventoGravado | null> {
  const [p] = await tx.$queryRaw<RespostaPendente[]>`
    SELECT id, node_id, passagem, texto, event_key, responded_at FROM automation_run_replies
    WHERE run_id = ${run.id} AND client_id = ${run.client_id} AND consumed_at IS NULL
    ORDER BY responded_at, id LIMIT 1 FOR UPDATE`;
  if (!p) return null;
  const vale = exec.status === "esperando" && exec.noAtual === p.node_id && (exec.visitas[p.node_id] ?? 0) === p.passagem && typeof p.texto === "string";
  await tx.$executeRaw`
    UPDATE automation_run_replies SET texto = NULL, consumed_at = ${agora}, outcome = ${vale ? "consumida" : "descartada"}
    WHERE id = ${p.id}`;
  return vale ? { id: p.event_key, tipo: "mensagem", texto: p.texto!, em: p.responded_at.toISOString() } : null;
}

/** IG.5/b: o mesmo nome lido pela webhook do Instagram; ausente = desligado. */
const gatilhosMensagemOn = () => process.env.IG_MESSAGING_TRIGGERS_ENABLED === "1";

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
      if (no?.tipo === "mensagem" || no?.tipo === "resposta_publica" || no?.tipo === "modelo") return { status: "esperando", proxima: agora, motivo };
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
 * RETURNING de UPDATE ... FROM não preserva o ORDER BY da CTE; o SELECT final reimpõe a ordem de execução.
 */
export async function alugar(
  db: Db,
  agora: Date,
  dono: string,
  lote = LOTE,
  canais: readonly string[] | null = null,
): Promise<Array<{ id: string; attempts: number }>> {
  const ate = new Date(agora.getTime() + ALUGUEL_MS);
  // IG.poll: com `canais`, só execuções de conta desses canais (o motor agendado roda só o Instagram).
  const todos = canais === null;
  const lista = [...(canais ?? [])];
  // AUTOMATIONS_ACCOUNTS: com a lista preenchida, só execuções das contas listadas (as outras esperam, como com o motor desligado).
  const contas = contasAutomacao();
  const semLista = contas === null;
  return db.$queryRaw<Array<{ id: string; attempts: number }>>`
    WITH c AS (
      SELECT r.id FROM automation_runs r
      WHERE r.status IN ('nova', 'esperando') AND r.next_run_at <= ${agora}
        AND (r.locked_until IS NULL OR r.locked_until <= ${agora})
        AND (${todos} OR EXISTS (
          SELECT 1 FROM channel_accounts a WHERE a.id = r.channel_account_id AND a.channel = ANY(${lista}::text[])))
        AND (${semLista} OR r.channel_account_id = ANY(${contas ?? []}::text[]))
      ORDER BY r.next_run_at, r.id
      LIMIT ${lote}
      FOR UPDATE SKIP LOCKED),
    u AS (
      UPDATE automation_runs r SET locked_until = ${ate}, lock_owner = ${dono}, attempts = r.attempts + 1, updated_at = ${agora}
      FROM c WHERE r.id = c.id
      RETURNING r.id, r.attempts, r.next_run_at)
    SELECT id, attempts FROM u ORDER BY next_run_at, id`;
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
  mode: ModoExecucao;
  lead_ref: string | null;
  next_run_at: Date | null;
};

type Ctx = {
  graph: Grafo;
  channel: string;
  external_id: string;
  last_inbound_at: Date | null;
  human_takeover_until: Date | null;
  scope: string;
  tags: unknown;
  custom_fields: unknown;
  username: string | null;
  display_name: string | null;
  origin_kind: string | null;
  origin_ref: string | null;
};

/** Etiquetas e campos gravados no contato (IG.4b). Só texto entra. */
export function lerContato(tags: unknown, campos: unknown): { etiquetas: string[]; campos: Record<string, string> } {
  const etiquetas = Array.isArray(tags) ? tags.filter((t): t is string => typeof t === "string") : [];
  const obj = typeof campos === "object" && campos !== null && !Array.isArray(campos) ? campos : {};
  // Sem protótipo: chave como `constructor` não vira campo preenchido.
  const lidos: Record<string, string> = Object.create(null);
  for (const [k, v] of Object.entries(obj)) if (typeof v === "string") lidos[k] = v;
  return { etiquetas, campos: lidos };
}

export type Passo =
  | { tipo: "solta" | "segurada" | "expirada"; passos: 0 }
  | { tipo: StatusRun | "continuada"; passos: number };

export interface OpcoesPasso {
  /** Só teste: roda dentro da transação do passo, depois dos efeitos gravados. */
  antesDoCommit?: (tx: Tx, runId: string) => Promise<void>;
  /** Só teste: atraso inicial do envio na fila em ms (padrão: aleatório 3 a 15 s). */
  atrasoEnvioMs?: () => number;
  /**
   * IG.poll (rev3 R3-P1-01): prazo de frescor da execução aberta por comentário. A base é a mais nova entre a hora
   * do comentário, a última resposta da pessoa e o fim da última espera deliberada do fluxo (nó espera). Passo que
   * roda mais que isso depois da base (pausa do motor, freio, atendente) para a execução como "expirado", antes de
   * qualquer efeito, no 1º passo ou depois; e a linha da fila sai com validade até base + isto. O motor agendado
   * passa IG_OUTBOX_MAX_AGE_MIN; ausente, nada muda.
   */
  idadeMaxComentarioMs?: number;
}

/** Um passo de uma execução alugada por `dono`. Tudo numa transação; nada de rede aqui dentro. */
export async function rodarPasso(db: Db, runId: string, agora: Date, dono: string, o: OpcoesPasso = {}): Promise<Passo> {
  return db.$transaction(async (tx) => {
    const [r] = await tx.$queryRaw<RunRow[]>`
      SELECT id, client_id, organization_id, flow_id, flow_version_id, channel_account_id, channel_contact_id,
        status, state, attempts, lock_owner, mode, lead_ref, next_run_at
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
        NULL::timestamptz AS last_inbound_at,
        ct.human_takeover_until, a.scope, ct.tags, ct.custom_fields, ct.username, ct.display_name,
        ct.origin_kind, ct.origin_ref
      FROM automation_flow_versions v, channel_contacts ct, channel_accounts a
      WHERE v.id = ${r.flow_version_id} AND ct.id = ${r.channel_contact_id} AND a.id = ${r.channel_account_id}`;
    if (!c) throw new Error("versão, contato ou conta não encontrados");
    // 4.7: compra, mudança de etapa e resposta da pessoa (D29) param antes de qualquer efeito.
    const p47 = paradasOn() ? await conferirParada(tx, r.id, r.client_id, agora) : null;
    if (p47?.motivo) return { tipo: "parada", passos: 0 } as const;
    if (p47?.adiada) {
      // Envio desta execução em voo: a parada espera o resultado; nada roda antes dela.
      await fechar("esperando", { proxima: new Date(agora.getTime() + PARADA_ADIADA_MS), motivo: "segurada: envio em andamento" });
      return { tipo: "segurada", passos: 0 } as const;
    }
    // A isenção gravada agora entra no state que este passo regrava.
    const estado: EstadoGravado = p47?.isentaAte ? { ...(r.state ?? {}), paradaIsentaAte: p47.isentaAte } : (r.state ?? {});

    // L664: validade conferida na entrada, antes do primeiro passo.
    let validadeS = VALIDADE_MAX_S;
    if (estado.evento) {
      const [t] = await tx.$queryRaw<Array<{ s: number }>>`
        SELECT min(valid_for_seconds)::int AS s FROM automation_triggers
        WHERE flow_id = ${r.flow_id} AND kind = ${(gatilhosMensagemOn() && estado.gatilhoCasado) || estado.evento.tipo} AND valid_for_seconds IS NOT NULL`;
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
    const whatsapp = c.channel === "whatsapp" && automacoesWhatsAppOn();
    if (c.scope === "MASTER" || (c.channel !== "instagram" && !whatsapp)) {
      await fechar("parada", { proxima: null, motivo: "canal sem motor", fim: true });
      return { tipo: "parada", passos: 0 } as const;
    }
    const canal = whatsapp ? "whatsapp" : "instagram";
    const freio = await sendAllowed({ channel: canal, clientId: r.client_id, channelAccountId: r.channel_account_id }, tx);
    if (!freio.ok) {
      await fechar("esperando", { proxima: new Date(agora.getTime() + SEGURA_MS), motivo: `segurada: ${switchHoldText(freio.motivo)}` });
      return { tipo: "segurada", passos: 0 } as const;
    }
    // Descadastro conferido a cada chamada, antes de qualquer efeito (L384 (b)); lança sem a chave do hash.
    const saiu = await contatoDescadastrado(tx, {
      channel: canal,
      clientId: r.client_id,
      organizationId: r.organization_id,
      contactKey: c.external_id,
    });

    // L575: o grafo é sempre o da versão em que a execução entrou.
    const grafo = c.graph;
    const conta = { id: r.channel_account_id, provider: c.channel, scope: c.scope };
    const execucaoGravada = estado.exec ?? novaExecucao({ clientId: r.client_id, runId: r.id, grafo, conta });
    // 4.10 (chave ligada): número oficial lido a cada passo (a conta pode mudar). Desligada, o estado fica como antes.
    const execucao: Execucao = whatsapp && modelosMotorOn()
      ? { ...execucaoGravada, conta: { ...execucaoGravada.conta, oficial: await lerContaOficial(tx, { clientId: r.client_id, accountId: r.channel_account_id }) } }
      : execucaoGravada;
    // IG.7b/2: execução já em andamento só recebe evento quando a resposta da pessoa foi entregue a ela.
    const resposta = passosV1bOn() && estado.exec ? await consumirResposta(tx, r, estado.exec, agora) : null;
    const evento = estado.exec ? lerEvento(resposta ?? undefined) : lerEvento(estado.evento);
    // IG.poll (rev3 R3-P1-01): prazo de frescor da execução de comentário, antes de qualquer efeito.
    let prazoFrescoMs: number | null = null;
    let fimEsperaDeduzido: number | null = null;
    if (o.idadeMaxComentarioMs !== undefined && estado.evento?.tipo === "comentario") {
      // rev4 R4-P1-01: execução parada num nó espera (inclusive gravada antes do esperaAte existir): o fim da espera
      // sai do início dela mais a duração do nó da versão gravada; sem isso, do next_run_at da execução.
      const noAtual = estado.exec?.noAtual ? grafo.nos.find((n) => n.id === estado.exec!.noAtual) : undefined;
      if (noAtual?.tipo === "espera") {
        const desde = Date.parse(estado.exec?.esperandoDesde ?? "");
        const horas = Number((noAtual as { horas?: unknown }).horas);
        fimEsperaDeduzido = Number.isFinite(desde) && Number.isFinite(horas) ? desde + horas * 3_600_000 : r.next_run_at?.getTime() ?? null;
      }
      const marcos = [estado.evento.em, estado.ultimaRespostaEm, resposta?.em, estado.esperaAte]
        .map((t) => (t ? Date.parse(t) : Number.NaN)).concat(fimEsperaDeduzido ?? Number.NaN).filter((t) => !Number.isNaN(t));
      prazoFrescoMs = Math.max(...marcos) + o.idadeMaxComentarioMs;
      if (agora.getTime() > prazoFrescoMs) {
        await fechar("parada", { proxima: null, motivo: "expirado", fim: true });
        return { tipo: "expirada", passos: 0 } as const;
      }
    }
    // Comentário autoriza resposta privada inicial, mas não abre janela de Direct.
    const doEvento = resposta ? new Date(resposta.em) : estado.evento?.tipo === "mensagem" ? new Date(estado.evento.em) : null;
    // Mesma função do simulador (contatoDados.ts): contato, mensagens do Instagram e conversa do WhatsApp (4.4).
    c.last_inbound_at = await lerUltimaEntrada(tx, { clientId: r.client_id, contactId: r.channel_contact_id, accountId: r.channel_account_id });
    const ultima = [c.last_inbound_at, doEvento].filter((d): d is Date => !!d).sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
    const contato: ContatoCanal = {
      id: r.channel_contact_id, ultimaMensagemEm: ultima, saiu, ...lerContato(c.tags, c.custom_fields),
      // IG.7b/2: origem ref do ig.me (só a condição `ref` lê, com a chave ligada).
      origemRef: c.origin_kind === "ref" && typeof c.origin_ref === "string" ? c.origin_ref : null,
    };
    // 4.9: lead (etapa e origem) só é lido com a chave ligada e condição que use; sempre pelo cliente da execução.
    if (condicoesV2On() && grafoUsaLead(grafo)) {
      const [ref] = await tx.$queryRaw<Array<{ lead_ref: string | null }>>`
        SELECT lead_ref FROM channel_contacts WHERE id = ${r.channel_contact_id} AND client_id = ${r.client_id}`;
      contato.lead = await lerLeadCondicao(tx, { clientId: r.client_id, accountId: r.channel_account_id, leadRef: r.lead_ref, contatoLead: ref?.lead_ref ?? null, externalId: c.external_id });
    }
    // IG.7b/2: imagem pulada por ser o 1º envio não gasta a resposta ao comentário.
    const [{ n: enviosAnteriores }] = await tx.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM automation_run_steps
      WHERE run_id = ${r.id} AND effect->>'tipo' = 'enviar' AND outcome IS DISTINCT FROM ${MOTIVO_IMAGEM_PRIMEIRO}`;
    const commentId = !whatsapp && enviosAnteriores === 0 && estado.evento?.tipo === "comentario" ? estado.evento.id : null;
    // IG.6/c: a resposta pública vai sempre ao comentário que abriu a execução (não gasta a resposta privada); no WhatsApp não há comentário.
    // Gravado no estado na criação; execução antiga sem o campo usa o evento só na primeira chamada.
    const comentarioOrigemId = whatsapp ? null : estado.comentarioOrigem ?? (!estado.exec && estado.evento?.tipo === "comentario" ? estado.evento.id : null);
    // Fora de real vários envios cabem numa chamada: o comentário só libera o primeiro.
    let janelasPedidas = 0;
    const politica = whatsapp ? politicaWhatsApp : { ...politicaInstagramSimulada, windowFor: () => canalInstagram(janelasPedidas++ === 0 ? commentId : null, ultima, agora) === "fechado"
      ? { aberta: false, fechaEm: null, motivo: "janela de 24 h" }
      : { aberta: true, fechaEm: null, motivo: null } };
    // Fora de real o envio não espera a fila: a execução segue na mesma chamada.
    const d = decideNext(
      { grafo, execucao, evento, contato, politica, agora, variaveis: variaveisDoContato(c) },
      // WhatsApp: a execução nasce do gatilho do CRM (4.3), que já casou em automation_triggers.
      // IG.5/b: Direct, Story e ig.me casaram no canal; só com a chave ligada.
      { pararNoEnvio: r.mode === "real", maxNos: MAX_PASSOS_SEGUIDOS, gatilhoExterno: whatsapp,
        gatilhoCasado: !whatsapp && !!estado.gatilhoCasado && gatilhosMensagemOn() },
    );

    // IG.7b/2: depois de uma resposta atual, a validade dos envios conta da resposta (a do gatilho já pode ter vencido).
    const bases = [estado.evento?.em, estado.ultimaRespostaEm, resposta?.em].map((t) => (t ? Date.parse(t) : Number.NaN)).filter((t) => !Number.isNaN(t));
    const baseExpMs = bases.length ? Math.max(...bases) : agora.getTime();
    const expiresAt = new Date(Math.min(baseExpMs + validadeS * 1000, prazoFrescoMs ?? Infinity));
    const atrasoMs = () => (o.atrasoEnvioMs ? o.atrasoEnvioMs() : randomInt(ATRASO_ENVIO_MIN_MS, ATRASO_ENVIO_MAX_MS + 1));

    const runEf = {
      id: r.id, clientId: r.client_id, organizationId: r.organization_id,
      channelAccountId: r.channel_account_id, channelContactId: r.channel_contact_id, mode: r.mode,
      canal, leadRef: r.lead_ref, flowVersionId: r.flow_version_id,
    } as const;
    // 4.8 (chave ligada, envio real no WhatsApp): vaga do dia do fluxo reservada antes de gravar o passo, na
    // mesma transação. Teto atingido: nada é gravado e a execução volta no dia seguinte, no mesmo nó.
    const reservados: Array<{ chave: string; dia: string }> = [];
    if (whatsapp && r.mode === "real" && tetosDiariosOn()) {
      for (const e of d.efeitos) {
        // IG.7b/1: envio que vai ser pulado (imagem ou texto vazio) não gasta vaga do dia.
        if (e.tipo !== "enviar" || puloWhatsApp(e)) continue;
        const [ja] = await tx.$queryRaw<Array<{ n: number }>>`SELECT 1 AS n FROM automation_run_steps WHERE idempotency_key = ${e.chave}`;
        if (ja) continue;
        const v = await reservarVagaFluxo(tx, { organizationId: r.organization_id, flowId: r.flow_id, channelAccountId: r.channel_account_id, agora });
        if (!v.ok) {
          if (reservados.length) await desfazerReservas(tx, r.organization_id, r.flow_id, reservados.length, agora);
          await fechar("esperando", { proxima: v.ate, motivo: v.motivo });
          return { tipo: "segurada", passos: 0 } as const;
        }
        if ("dia" in v) reservados.push({ chave: e.chave, dia: v.dia });
      }
    }
    let passos = 0;
    const modelosNovos: string[] = [];
    for (const e of d.efeitos) {
      const n = await applyEffect(tx, runEf, e, { agora, commentId, expiresAt, atrasoMs, ultimaEntrada: ultima, comentarioOrigemId });
      passos += n;
      if (n > 0 && e.tipo === "enviar" && e.modelo && r.mode === "real") modelosNovos.push(e.chave);
    }
    for (const v of reservados) await marcarPassoReservado(tx, v.chave, v.dia);
    // 4.10: modelo que a fila recusou já fechou o passo. "falhou" (semModelo = parar) para a execução com o motivo;
    // nos dois casos a vaga do dia volta.
    let paradaModelo: string | null = null;
    if (modelosNovos.length) {
      const fechados = await tx.$queryRaw<Array<{ chave: string; state: string; outcome: string | null }>>`
        SELECT idempotency_key AS chave, state, outcome FROM automation_run_steps
        WHERE run_id = ${r.id} AND idempotency_key = ANY(${modelosNovos}::text[]) AND state IN ('feito', 'falhou')`;
      if (fechados.length) await devolverVagasFluxo(tx, fechados.map((f) => f.chave), agora);
      paradaModelo = fechados.find((f) => f.state === "falhou")?.outcome ?? null;
    }
    if (paradaModelo) Object.assign(d.proximoEstado, { status: "parada", motivo: paradaModelo });
    // No máximo 1 passo aberto por execução (rodada 2 (2)): o envio para a execução.
    const [{ n: abertos }] = await tx.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM automation_run_steps WHERE run_id = ${r.id} AND state IN ('pendente', 'aguardando')`;
    const { status, proxima, motivo } = paradaModelo
      ? { status: "parada" as const, proxima: null, motivo: paradaModelo }
      : desfecho(d, grafo, agora, abertos);
    const terminal = status === "concluida" || status === "parada" || status === "humano";
    const novoEstado: EstadoGravado = { ...estado, exec: d.proximoEstado, ...(comentarioOrigemId ? { comentarioOrigem: comentarioOrigemId } : {}) };
    if (resposta) novoEstado.ultimaRespostaEm = resposta.em;
    // rev3 R3-P1-01: espera deliberada (nó espera) move a base do prazo de frescor para o fim dela.
    if (prazoFrescoMs !== null && status === "esperando" && proxima && grafo.nos.find((n) => n.id === d.proximoEstado.noAtual)?.tipo === "espera") {
      novoEstado.esperaAte = proxima.toISOString();
    } else if (fimEsperaDeduzido !== null && !(Date.parse(novoEstado.esperaAte ?? "") >= fimEsperaDeduzido)) {
      // rev4 R4-P1-01: a espera deduzida (estado anterior ao esperaAte) vale para os passos seguintes desta execução.
      novoEstado.esperaAte = new Date(fimEsperaDeduzido).toISOString();
    }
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

/** 4.4: passo aguardando com linha AUTOMATION já terminal há mais que isto volta pela varredura. */
export const FILA_PRESA_MS = 10 * 60_000;
/** 4.4: passo aguardando sem linha na fila, mais velho que a validade da linha (6 h) mais esta folga, falha. */
export const FILA_SUMIDA_FOLGA_MS = 30 * 60_000;
export const VALIDADE_FILA_WA_MS = 6 * 3600_000;
export const MOTIVO_FILA_SUMIDA = "envio sumiu da fila do WhatsApp";
const LOTE_VARREDURA = 100;

/**
 * 4.4: a volta da fila (syncSource) só loga em erro; esta varredura fecha o que ficou para trás.
 * Linha AUTOMATION terminal e passo ainda aguardando há > FILA_PRESA_MS: grava o resultado.
 * Passo de conta do WhatsApp aguardando sem linha nenhuma e mais velho que 6 h + folga: falhou.
 * Cada passo na sua transação curta; sem rede.
 */
export async function reconciliarFilaWhatsApp(db: Db, agora: Date): Promise<{ voltaram: number; sumidas: number }> {
  const presos = new Date(agora.getTime() - FILA_PRESA_MS);
  const terminais = await db.$queryRaw<Array<{ chave: string; client_id: string; status: string; motivo: string | null }>>`
    SELECT s.idempotency_key AS chave, s.client_id, o.status, o.status_reason AS motivo
    FROM automation_run_steps s
    JOIN whatsapp_outbox o ON o.source_type = 'AUTOMATION' AND o.source_id = s.idempotency_key AND o.client_id = s.client_id
    WHERE s.state = 'aguardando' AND s.created_at <= ${presos}
      AND o.status IN ('SENT', 'FAILED', 'NOT_SENT', 'SKIPPED', 'CANCELED')
    ORDER BY s.created_at LIMIT ${LOTE_VARREDURA}`;
  let voltaram = 0;
  for (const t of terminais) {
    const ok = await db.$transaction((tx) => reportStepOutcome(tx, t.chave, t.status === "SENT" ? "feito" : "falhou", agora, t.motivo ?? undefined, t.client_id));
    if (ok) voltaram++;
  }
  const velho = new Date(agora.getTime() - VALIDADE_FILA_WA_MS - FILA_SUMIDA_FOLGA_MS);
  const sumidas = await db.$queryRaw<Array<{ chave: string; client_id: string }>>`
    SELECT s.idempotency_key AS chave, s.client_id
    FROM automation_run_steps s
    JOIN automation_runs r ON r.id = s.run_id AND r.client_id = s.client_id
    JOIN channel_accounts a ON a.id = r.channel_account_id AND a.channel = 'whatsapp'
    WHERE s.state = 'aguardando' AND s.created_at <= ${velho}
      AND NOT EXISTS (SELECT 1 FROM whatsapp_outbox o WHERE o.source_type = 'AUTOMATION' AND o.source_id = s.idempotency_key)
    ORDER BY s.created_at LIMIT ${LOTE_VARREDURA}`;
  let n = 0;
  for (const t of sumidas) {
    if (await db.$transaction((tx) => reportStepOutcome(tx, t.chave, "falhou", agora, MOTIVO_FILA_SUMIDA, t.client_id))) n++;
  }
  if (voltaram || n) logger.info({ voltaram, sumidas: n }, "Motor: varredura da fila do WhatsApp fechou passos");
  return { voltaram, sumidas: n };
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
  /**
   * IG.poll: canais do ciclo. Ausente = todos (como antes). Sem "whatsapp" na lista, o ciclo não aluga execução do
   * WhatsApp nem roda as varreduras dele (fila de automação e paradas da 4.7).
   */
  canais?: readonly string[];
  db?: Db;
  lote?: number;
  dono?: string;
  /** Chamado depois do commit de cada passo que deixou envio aguardando. */
  wake?: () => void;
}

/**
 * IG.7b/2: resposta entregue a uma execução que acabou antes de consumir (cancelada, parada, humano, fluxo encerrado
 * por fora do executor) ou que ficou 24 h sem consumo: o texto sai da linha (fica a marca do evento para o dedupe).
 */
export async function descartarRespostasParadas(db: Db, agora: Date, lote = 500): Promise<number> {
  const limite = new Date(agora.getTime() - 24 * 3600_000);
  return db.$executeRaw`
    UPDATE automation_run_replies SET texto = NULL, consumed_at = ${agora}, outcome = 'descartada'
    WHERE id IN (
      SELECT q.id FROM automation_run_replies q
      JOIN automation_runs r ON r.id = q.run_id AND r.client_id = q.client_id
      WHERE q.consumed_at IS NULL AND (r.status NOT IN ('nova', 'esperando', 'aguardando') OR q.created_at < ${limite})
      LIMIT ${lote})`;
}

/**
 * Passos registrados por outros módulos para rodar no começo de cada ciclo, antes de alugar (sem o motor importar
 * esses módulos). IG.dm: a rede de segurança das retomadas da caixa de Direct (instagram/dmRetomada.ts).
 */
type AntesDoCiclo = (db: Db, agora: Date) => Promise<unknown>;
const antesDoCiclo: AntesDoCiclo[] = [];
export function registrarAntesDoCiclo(fn: AntesDoCiclo): void {
  if (!antesDoCiclo.includes(fn)) antesDoCiclo.push(fn);
}

export async function runAutomationsOnce(o: OpcoesCiclo): Promise<ResultadoCiclo> {
  const db = o.db ?? prisma;
  const { agora } = o;
  // L580: chave ausente = bloqueado.
  if (!(await automationsRunOn(db))) return { bloqueado: "automations.run" };
  const cont = ZERO();
  if (stopClaiming()) return cont;
  const comWhatsApp = !o.canais || o.canais.includes("whatsapp");
  if (comWhatsApp) {
    try {
      await reconciliarFilaWhatsApp(db, agora);
    } catch (err) {
      logger.warn({ erro: erroCurto(err) }, "Motor: varredura da fila do WhatsApp falhou; tenta no próximo ciclo");
    }
  }
  if (comWhatsApp && paradasOn()) {
    try {
      const n = await varrerParadas(db, agora);
      if (Object.values(n).some((v) => v > 0)) logger.info({ ...n }, "Motor: varredura de paradas (4.7) parou execuções com envio na fila");
    } catch (err) {
      logger.warn({ erro: erroCurto(err) }, "Motor: varredura de paradas falhou; tenta no próximo ciclo");
    }
  }
  try {
    const n = await descartarRespostasParadas(db, agora);
    if (n > 0) logger.info({ n }, "Motor: respostas pendentes de execuções encerradas descartadas (texto apagado)");
  } catch (err) {
    logger.warn({ erro: erroCurto(err) }, "Motor: limpeza de respostas pendentes falhou; tenta no próximo ciclo");
  }
  for (const passo of antesDoCiclo) {
    try {
      await passo(db, agora);
    } catch (err) {
      logger.warn({ erro: erroCurto(err) }, "Motor: passo de antes do ciclo falhou; tenta no próximo ciclo");
    }
  }
  const dono = o.dono ?? `motor:${randomUUID()}`;
  const runs = await alugar(db, agora, dono, o.lote ?? LOTE, o.canais ?? null);
  cont.alugadas = runs.length;

  for (const [i, run] of runs.entries()) {
    if (stopClaiming()) {
      logger.info({ restantes: runs.length - i }, "Desligando: motor parou no meio do lote; o aluguel vence sozinho");
      break;
    }
    let p: Passo;
    try {
      try {
        p = await rodarPasso(db, run.id, agora, dono, o);
      } catch (err) {
        // IG.7b/2 (rev2): dado recusado na escrita desfez o passo; decide de novo já, com o contato relido.
        if (!(err instanceof DadoNaoGravado)) throw err;
        logger.info({ runId: run.id }, "Motor: dado da pessoa recusado pelo contato; passo decidido de novo");
        p = await rodarPasso(db, run.id, agora, dono, o);
      }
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
