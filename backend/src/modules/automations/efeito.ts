/**
 * Ponto único de efeito do motor (IG.8/b, L514). Só grava, dentro da transação do passo; rede
 * fica para depois do commit (L662). Fora de `real` o efeito vira só um passo `simulated = true`.
 */
import { genId } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import type { Efeito } from "./engine.js";
import type { Sql } from "./executor.js";
import type { SideEffect } from "./graph.js";
import { automacoesWhatsAppOn, MOTIVO_NO_SEM_CHAVE, NOS_DA_CHAVE } from "./chave.js";
import { porta } from "./portas.js";
import { chavePublica, FATOR_ATRASO_PUBLICA, respostaPublicaLigada } from "./respostaPublica.js";
import { modelosMotorOn, pulado } from "./modeloMotor.js";
import { MARCA_LINK } from "./passosV1b.js";
import { tokenDoLink, urlRastreada } from "./linkRastreado.js";

export const MODOS = ["simulacao", "sem_envio", "real"] as const;
export type ModoExecucao = (typeof MODOS)[number];

export const CATEGORIA_POR_EFEITO = {
  enviar: "envio",
  etiqueta: "contato",
  campo: "contato",
  humano: "atendimento",
  iniciar_lead: "crm",
  mover_etapa: "crm",
  criar_tarefa: "atendimento",
  responder_publico: "publico",
  pular: "envio",
} as const satisfies Record<Efeito["tipo"], Exclude<SideEffect, "nenhum">>;

/** DECISAO PROVISÓRIA (IG.4b): limites de etiqueta e campo por contato. */
export const ETIQUETA_MAX_CHARS = 40;
export const ETIQUETAS_MAX = 50;
export const CAMPO_CHAVE = /^[a-z0-9_]{1,40}$/;
export const CAMPO_VALOR_MAX_CHARS = 500;
export const CAMPOS_MAX = 50;

const chars = (s: string) => Array.from(s).length;

export function etiquetaValida(t: unknown): t is string {
  return typeof t === "string" && t === t.trim() && chars(t) >= 1 && chars(t) <= ETIQUETA_MAX_CHARS;
}

export function campoValido(k: unknown, v: unknown): boolean {
  return typeof k === "string" && CAMPO_CHAVE.test(k) && typeof v === "string" && chars(v) <= CAMPO_VALOR_MAX_CHARS;
}

export interface RunEfeito {
  id: string;
  clientId: string;
  organizationId: string;
  channelAccountId: string;
  channelContactId: string;
  mode: ModoExecucao;
  /** Canal da conta; sem ele vale instagram (IG.6). */
  canal?: "instagram" | "whatsapp";
  /** Lead do CRM que abriu a execução (4.3); sem lead, mover etapa é pulado. */
  leadRef?: string | null;
  /** IG.7b/2: versão em que a execução entrou (acha o destino do link rastreado). */
  flowVersionId?: string;
}

export { registrarPortasEfeito, limparPortasEfeito, type PortasEfeito } from "./portas.js";

/**
 * DECISAO PROVISÓRIA (4.4): a mensagem de automação no WhatsApp vence 6 h depois de entrar na
 * fila (plano, Fase 4: "chip parado segura a execução, e depois de 6 h vira NOT_SENT").
 */
export const VALIDADE_WHATSAPP_MS = 6 * 3600_000;
export const JANELA_WHATSAPP_MS = 24 * 3600_000;

/** Vence no que vier primeiro: 6 h na fila ou a janela de 24 h desde a última mensagem do contato. */
export function validadeWhatsApp(agora: Date, ultimaEntrada: Date | null): Date {
  const fila = agora.getTime() + VALIDADE_WHATSAPP_MS;
  const janela = ultimaEntrada ? ultimaEntrada.getTime() + JANELA_WHATSAPP_MS : fila;
  return new Date(Math.min(fila, janela));
}
export const prefixoTarefa = "automacao:";

export interface ContextoEfeito {
  agora: Date;
  /** Última mensagem do contato (WhatsApp: a linha vence quando a janela de 24 h fecha). */
  ultimaEntrada?: Date | null;
  commentId: string | null;
  expiresAt: Date;
  atrasoMs: () => number;
  /** IG.6/c: comentário que abriu a execução (alvo da resposta pública); sem ele a resposta pública é pulada. */
  comentarioOrigemId?: string | null;
}

/** Motivos fixos (sem texto do cliente) do passo de resposta pública que não entra na fila. */
export const MOTIVO_PUBLICA = {
  semComentario: "sem comentário para responder em público",
  jaRespondido: "comentário já tem resposta pública",
} as const;

/** IG.7b/1: passo de imagem numa execução do WhatsApp. */
export const MOTIVO_IMAGEM_WHATSAPP = "pulado: imagem só no Instagram";
/**
 * IG.7b/2: imagem como 1º envio de execução aberta por comentário (versão publicada sem a regra, ou chave ligada
 * depois): a resposta ao comentário só leva texto, e um Direct para quem nunca escreveu seria recusado.
 * O passo fecha pulado e não conta como envio (o texto seguinte ainda usa o comentário).
 */
export const MOTIVO_IMAGEM_PRIMEIRO = "pulado: imagem não pode ser o primeiro envio";
/** IG.7b/2: versão sem destino gravado para o link do nó (publicada com a chave desligada). */
export const MOTIVO_LINK_SEM_DESTINO = "pulado: link sem destino gravado (publique de novo)";
/** IG.7b/1: texto vazio nunca entra na fila do WhatsApp. */
export const MOTIVO_TEXTO_VAZIO_WHATSAPP = "pulado: texto vazio";

/** Envio do WhatsApp que não sai (imagem ou texto vazio sem modelo): motivo do pulo, ou null. */
export function puloWhatsApp(e: Extract<Efeito, { tipo: "enviar" }>): string | null {
  if (e.imagem !== undefined) return MOTIVO_IMAGEM_WHATSAPP;
  if (!e.modelo && !e.texto.trim()) return MOTIVO_TEXTO_VAZIO_WHATSAPP;
  return null;
}

export function modoValido(m: unknown): m is ModoExecucao {
  return typeof m === "string" && (MODOS as readonly string[]).includes(m);
}

/** Devolve quantos passos novos gravou (0 quando a chave já existia). */
export async function applyEffect(tx: Sql, run: RunEfeito, efeito: Efeito, ctx: ContextoEfeito): Promise<number> {
  // Chave da IG.6/c desligada: o efeito novo é desconhecido, como antes dela.
  if (!Object.hasOwn(CATEGORIA_POR_EFEITO, efeito.tipo) || (efeito.tipo === "responder_publico" && !respostaPublicaLigada())) {
    throw new Error(`efeito desconhecido: ${String(efeito.tipo)}`);
  }
  if (!modoValido(run.mode)) throw new Error(`modo de execução desconhecido: ${String(run.mode)}`);
  if ((NOS_DA_CHAVE as readonly string[]).includes(efeito.tipo) && !automacoesWhatsAppOn()) throw new Error(MOTIVO_NO_SEM_CHAVE);
  // 4.10 desligada: passo pulado e envio de modelo são desconhecidos, como antes dela.
  // IG.7b/2: o pulo do dado que não coube no contato (dadoDaPessoa) não depende da 4.10.
  if (((efeito.tipo === "pular" && !efeito.dadoDaPessoa) || (efeito.tipo === "enviar" && efeito.modelo)) && !modelosMotorOn()) {
    throw new Error(`efeito desconhecido: ${efeito.tipo === "pular" ? "pular" : "enviar modelo"}`);
  }
  if (efeito.tipo === "pular") {
    return gravarPasso(tx, run, efeito, ctx.agora, { estado: "feito", simulado: run.mode !== "real", outcome: pulado(efeito.motivo) });
  }
  if (run.mode !== "real") return gravarPasso(tx, run, efeito, ctx.agora, { estado: "feito", simulado: true });

  switch (efeito.tipo) {
    case "enviar": {
      if (efeito.modelo && run.canal !== "whatsapp") throw new Error("modelo só existe no WhatsApp");
      // IG.7b/1: a fila do WhatsApp só leva texto. Imagem ou texto vazio fecham o passo como pulado, sem enfileirar.
      const pulo = run.canal === "whatsapp" ? puloWhatsApp(efeito) : null;
      if (pulo) {
        const n = await gravarPasso(tx, run, efeito, ctx.agora, { estado: "feito", simulado: false, outcome: pulo });
        if (n > 0) logger.warn({ runId: run.id, nodeId: efeito.nodeId, motivo: pulo }, "Motor: envio do WhatsApp pulado, nada entrou na fila");
        return n;
      }
      // IG.7b/2: imagem nunca vai como resposta ao comentário; o passo fecha pulado em vez de virar Direct recusado.
      if (run.canal !== "whatsapp" && efeito.imagem !== undefined && ctx.commentId) {
        const n = await gravarPasso(tx, run, efeito, ctx.agora, { estado: "feito", simulado: false, outcome: MOTIVO_IMAGEM_PRIMEIRO });
        if (n > 0) logger.warn({ runId: run.id, nodeId: efeito.nodeId }, "Motor: imagem como primeiro envio pulada, nada entrou na fila");
        return n;
      }
      // IG.7b/2: o link entra só na linha da fila; o passo guarda o texto com a marca (sem token).
      let paraFila = efeito;
      if (run.canal !== "whatsapp" && efeito.link && efeito.texto.includes(MARCA_LINK)) {
        const token = run.flowVersionId ? await tokenDoLink(tx, { clientId: run.clientId, flowVersionId: run.flowVersionId, nodeId: efeito.nodeId }) : null;
        if (!token) {
          const n = await gravarPasso(tx, run, efeito, ctx.agora, { estado: "feito", simulado: false, outcome: MOTIVO_LINK_SEM_DESTINO });
          if (n > 0) logger.warn({ runId: run.id, nodeId: efeito.nodeId }, "Motor: mensagem com link sem destino gravado, nada entrou na fila");
          return n;
        }
        paraFila = { ...efeito, texto: efeito.texto.split(MARCA_LINK).join(urlRastreada(token, run.id)) };
      }
      const n = await gravarPasso(tx, run, efeito, ctx.agora, { estado: "aguardando", simulado: false });
      if (n > 0 && efeito.modelo) await enfileirarModeloWhatsApp(tx, run, efeito, efeito.modelo, ctx);
      else if (n > 0 && run.canal === "whatsapp") await enfileirarWhatsApp(tx, run, efeito, ctx);
      else if (n > 0) await enfileirar(tx, run, paraFila, ctx);
      return n;
    }
    case "mover_etapa": {
      if (!run.leadRef) return gravarPasso(tx, run, efeito, ctx.agora, { estado: "feito", simulado: false, outcome: "pulado: sem lead" });
      const mover = porta("moverEtapa");
      const n = await gravarPasso(tx, run, efeito, ctx.agora, { estado: "feito", simulado: false });
      if (n > 0) {
        const r = await mover(tx, { clientId: run.clientId, leadId: run.leadRef, etapa: efeito.etapa, agora: ctx.agora });
        await tx.$executeRaw`UPDATE automation_run_steps SET outcome = ${r} WHERE idempotency_key = ${efeito.chave}`;
      }
      return n;
    }
    case "criar_tarefa": {
      const criar = porta("criarTarefa");
      const n = await gravarPasso(tx, run, efeito, ctx.agora, { estado: "feito", simulado: false });
      if (n > 0) await criar(tx, { clientId: run.clientId, organizationId: run.organizationId, sourceRef: prefixoTarefa + efeito.chave, titulo: efeito.titulo });
      return n;
    }
    case "responder_publico": {
      const n = await gravarPasso(tx, run, efeito, ctx.agora, { estado: "aguardando", simulado: false });
      if (n > 0) await enfileirarPublica(tx, run, efeito, ctx);
      return n;
    }
    case "etiqueta":
    case "campo": {
      // A linha do passo decide: reprocessar a mesma chave não escreve de novo.
      const n = await gravarPasso(tx, run, efeito, ctx.agora, { estado: "feito", simulado: false });
      const recusa = n > 0 ? await escreverNoContato(tx, run, efeito, ctx.agora) : null;
      // IG.7b/2 (rev2): dado da pessoa que o contato recusou na escrita (ex.: outro processo encheu os campos entre a
      // leitura e o UPDATE) desfaz a transação do passo inteira, inclusive o consumo da resposta e o caminho "valido".
      // O executor decide de novo com o contato relido (cheio: segue por "invalido").
      if (recusa && efeito.tipo === "campo" && efeito.dadoDaPessoa) throw new DadoNaoGravado(recusa);
      return n;
    }
    case "humano":
    case "iniciar_lead":
      return gravarPasso(tx, run, efeito, ctx.agora, { estado: "feito", simulado: false });
    default: {
      const nunca: never = efeito;
      throw new Error(`efeito desconhecido: ${String((nunca as { tipo?: unknown }).tipo)}`);
    }
  }
}

type Recusa = { runId: string; nodeId: string; motivo: string } & Record<string, unknown>;
const recusar = (r: Recusa): string => {
  logger.info(r, "Motor: etiqueta ou campo não entrou no contato");
  return r.motivo;
};

/**
 * IG.7b/2 (rev2): o contato recusou o dado da pessoa na escrita. Desfaz a transação do passo; o executor roda o passo
 * de novo na hora (uma vez), com o contato relido. A mensagem não leva o valor.
 */
export class DadoNaoGravado extends Error {
  constructor(readonly recusa: string) {
    super(`dado não gravado no contato (${recusa})`);
    this.name = "DadoNaoGravado";
  }
}

/** Uma instrução por efeito, só no contato da execução. Log sem etiqueta, chave ou valor. Devolve o motivo da recusa, ou null. */
async function escreverNoContato(tx: Sql, run: RunEfeito, e: Extract<Efeito, { tipo: "etiqueta" | "campo" }>, agora: Date): Promise<string | null> {
  const base = { runId: run.id, nodeId: e.nodeId };
  if (e.tipo === "etiqueta") {
    if (!etiquetaValida(e.etiqueta)) return recusar({ ...base, motivo: "etiqueta fora do formato" });
    if (e.acao === "remover") {
      await tx.$executeRaw`
        UPDATE channel_contacts SET tags = array_remove(tags, ${e.etiqueta}), updated_at = ${agora}
        WHERE id = ${run.channelContactId} AND client_id = ${run.clientId} AND ${e.etiqueta} = ANY(tags)`;
      return null;
    }
    // `total` lê o contato antes do UPDATE (mesmo snapshot da instrução).
    const [r] = await tx.$queryRaw<Array<{ aplicado: boolean; total: number | null }>>`
      WITH u AS (
        UPDATE channel_contacts SET tags = array_append(coalesce(tags, '{}'), ${e.etiqueta}), updated_at = ${agora}
        WHERE id = ${run.channelContactId} AND client_id = ${run.clientId}
          AND NOT (${e.etiqueta} = ANY(coalesce(tags, '{}'))) AND cardinality(coalesce(tags, '{}')) < ${ETIQUETAS_MAX}
        RETURNING 1)
      SELECT EXISTS (SELECT 1 FROM u) AS aplicado,
        (SELECT cardinality(coalesce(tags, '{}'))::int FROM channel_contacts WHERE id = ${run.channelContactId} AND client_id = ${run.clientId}) AS total`;
    if (r && !r.aplicado && (r.total ?? 0) >= ETIQUETAS_MAX) return recusar({ ...base, motivo: "limite de etiquetas", etiquetas: r.total });
    return null;
  }
  if (!campoValido(e.campo, e.valor)) return recusar({ ...base, motivo: "campo fora do formato" });
  const [r] = await tx.$queryRaw<Array<{ aplicado: boolean; total: number | null }>>`
    WITH u AS (
      UPDATE channel_contacts SET custom_fields = custom_fields || jsonb_build_object(${e.campo}::text, ${e.valor}::text), updated_at = ${agora}
      WHERE id = ${run.channelContactId} AND client_id = ${run.clientId}
        AND (jsonb_exists(custom_fields, ${e.campo}) OR (SELECT count(*) FROM jsonb_object_keys(custom_fields)) < ${CAMPOS_MAX})
      RETURNING 1)
    SELECT EXISTS (SELECT 1 FROM u) AS aplicado,
      (SELECT count(*)::int FROM channel_contacts c, jsonb_object_keys(c.custom_fields) WHERE c.id = ${run.channelContactId} AND c.client_id = ${run.clientId}) AS total`;
  if (r && !r.aplicado && (r.total ?? 0) >= CAMPOS_MAX) return recusar({ ...base, motivo: "limite de campos", campos: r.total });
  if (r && !r.aplicado) return recusar({ ...base, motivo: "contato não encontrado" });
  return null;
}

/**
 * IG.7b/2: a linha do passo é auditoria e não guarda dado da pessoa. O valor respondido no pedir dado vai só para o
 * contato (a linha fica com o nome do campo); `iniciar_lead` leva os campos do contato e da execução (e-mail,
 * telefone) e fica só com os nomes. Vale em todos os modos (simulação e sem envio também gravam a linha).
 */
export function semDadoPessoal(e: Omit<Efeito, "chave">): Record<string, unknown> {
  const x = e as Record<string, unknown>;
  if (x.tipo === "campo" && x.dadoDaPessoa) return { ...x, valor: undefined };
  if (x.tipo === "iniciar_lead") {
    const { campos, ...resto } = x;
    return { ...resto, camposNomes: Object.keys(typeof campos === "object" && campos !== null ? campos : {}).sort() };
  }
  return x;
}

async function gravarPasso(tx: Sql, run: RunEfeito, e: Efeito, agora: Date, p: { estado: "feito" | "aguardando"; simulado: boolean; outcome?: string }): Promise<number> {
  const { chave, ...resto } = e;
  const efeito = semDadoPessoal(resto);
  return tx.$executeRaw`
    INSERT INTO automation_run_steps (run_id, client_id, organization_id, node_id, passagem, idempotency_key, state, effect, done_at, simulated, outcome, created_at, updated_at)
    VALUES (${run.id}, ${run.clientId}, ${run.organizationId}, ${e.nodeId}, ${e.passagem}, ${chave},
      ${p.estado}, ${JSON.stringify(efeito)}::jsonb, ${p.estado === "feito" ? agora : null}::timestamptz, ${p.simulado}, ${p.outcome ?? null}, ${agora}, ${agora})
    ON CONFLICT (idempotency_key) DO NOTHING`;
}

/**
 * Fila do WhatsApp (4.4): nunca envio direto. Portão (opt-out, teto, horário, chave) fica com o
 * executor da fila. A porta confere que conta e contato são do cliente e da organização da execução;
 * sem linha, lança (a transação do passo volta e nada fica aguardando à toa).
 */
async function enfileirarWhatsApp(tx: Sql, run: RunEfeito, e: Extract<Efeito, { tipo: "enviar" }>, ctx: ContextoEfeito): Promise<void> {
  const ok = await porta("enfileirarWhatsApp")(tx, {
    clientId: run.clientId,
    organizationId: run.organizationId,
    channelAccountId: run.channelAccountId,
    channelContactId: run.channelContactId,
    sourceId: e.chave,
    texto: e.texto,
    agora: ctx.agora,
    expiresAt: validadeWhatsApp(ctx.agora, ctx.ultimaEntrada ?? null),
  });
  if (!ok) throw new Error("fila do WhatsApp recusou a linha: conta ou contato fora do cliente");
}

/** 4.10: o modelo não tem janela de 24 h; a linha vence só pelas 6 h da fila. */
export function validadeModeloWhatsApp(agora: Date): Date {
  return new Date(agora.getTime() + VALIDADE_WHATSAPP_MS);
}

/**
 * 4.10: modelo aprovado pela fila de modelo (mesma da 3.1c: whatsapp_outbox com mediaType TEMPLATE, portão,
 * descadastro, pausa e teto), source_type AUTOMATION e source_id = stepKey (a volta e a varredura acham o passo).
 * A porta confere conta oficial, cliente, modelo aprovado e variáveis. Recusa: o passo fecha na hora com o
 * motivo, "pulado" (semModelo = seguir, a execução segue) ou "falhou" (parar; o executor para a execução).
 */
async function enfileirarModeloWhatsApp(tx: Sql, run: RunEfeito, e: Extract<Efeito, { tipo: "enviar" }>, m: NonNullable<Extract<Efeito, { tipo: "enviar" }>["modelo"]>, ctx: ContextoEfeito): Promise<void> {
  const r = await porta("enfileirarModeloWhatsApp")(tx, {
    clientId: run.clientId,
    organizationId: run.organizationId,
    channelAccountId: run.channelAccountId,
    channelContactId: run.channelContactId,
    sourceId: e.chave,
    nome: m.nome,
    idioma: m.idioma,
    valores: m.valores,
    agora: ctx.agora,
    expiresAt: validadeModeloWhatsApp(ctx.agora),
  });
  if (r.ok) return;
  const motivo = `modelo não saiu: ${r.motivo}`.slice(0, 200);
  const seguir = m.semModelo === "seguir";
  await tx.$executeRaw`
    UPDATE automation_run_steps SET state = ${seguir ? "feito" : "falhou"}, outcome = ${seguir ? pulado(motivo) : motivo},
      done_at = ${ctx.agora}, updated_at = ${ctx.agora}
    WHERE idempotency_key = ${e.chave} AND state = 'aguardando'`;
  logger.info({ runId: run.id, nodeId: e.nodeId, seguir }, "Motor: modelo do WhatsApp não entrou na fila");
}

/** Fila do Instagram (IG.6/a) com `e.chave` (stepKey) como `source_id`. */
async function enfileirar(tx: Sql, run: RunEfeito, e: Extract<Efeito, { tipo: "enviar" }>, ctx: ContextoEfeito): Promise<void> {
  const { agora, expiresAt } = ctx;
  // IG.7b/1: a resposta ao comentário só leva texto; imagem nunca usa o comentário (a publicação já recusa).
  const commentId = e.imagem !== undefined ? null : ctx.commentId;
  const nextAttemptAt = new Date(agora.getTime() + Math.max(0, ctx.atrasoMs()));
  const enfileirados = await tx.$executeRaw`
    INSERT INTO instagram_outbox (
      id, client_id, channel_account_id, channel_contact_id, source_type, source_id,
      comment_id, text, status, next_attempt_at, expires_at, created_at, updated_at
    ) VALUES (
      ${genId("igo")}, ${run.clientId}, ${run.channelAccountId}, ${run.channelContactId},
      'AUTOMATION', ${e.chave}, ${commentId}, ${e.texto},
      'PENDING', ${nextAttemptAt}, ${expiresAt}, ${agora}, ${agora}
    )
    ON CONFLICT DO NOTHING`;
  if (!enfileirados && commentId) {
    await tx.$executeRaw`INSERT INTO instagram_outbox (id, client_id, channel_account_id, channel_contact_id, source_type, source_id, comment_id, text, status, next_attempt_at, expires_at, created_at, updated_at)
      VALUES (${genId("igo")}, ${run.clientId}, ${run.channelAccountId}, ${run.channelContactId}, 'AUTOMATION', ${e.chave}, NULL, ${e.texto}, 'PENDING', ${nextAttemptAt}, ${expiresAt}, ${agora}, ${agora}) ON CONFLICT (source_id) DO NOTHING`;
  }
}

/**
 * IG.6/c: linha própria da resposta pública, `comment_id = pub:<id>`. O índice único
 * (conta, comment_id) deixa uma resposta pública por comentário; se já existe (outra execução,
 * outro fluxo ou nova passagem), o passo fecha como `cancelado` e a execução segue, sem repetir (D106).
 */
async function enfileirarPublica(tx: Sql, run: RunEfeito, e: Extract<Efeito, { tipo: "responder_publico" }>, ctx: ContextoEfeito): Promise<void> {
  const { agora, expiresAt } = ctx;
  const comentario = ctx.comentarioOrigemId ?? null;
  let motivo: string | null = null;
  if (!comentario) {
    motivo = MOTIVO_PUBLICA.semComentario;
  } else {
    const nextAttemptAt = new Date(agora.getTime() + Math.max(0, ctx.atrasoMs()) * FATOR_ATRASO_PUBLICA);
    const n = await tx.$executeRaw`
      INSERT INTO instagram_outbox (
        id, client_id, channel_account_id, channel_contact_id, source_type, source_id,
        comment_id, text, status, next_attempt_at, expires_at, created_at, updated_at
      ) VALUES (
        ${genId("igo")}, ${run.clientId}, ${run.channelAccountId}, ${run.channelContactId},
        'AUTOMATION', ${e.chave}, ${chavePublica(comentario)}, ${e.texto},
        'PENDING', ${nextAttemptAt}, ${expiresAt}, ${agora}, ${agora}
      )
      ON CONFLICT (channel_account_id, comment_id) WHERE comment_id IS NOT NULL DO NOTHING`;
    if (!n) motivo = MOTIVO_PUBLICA.jaRespondido;
  }
  if (motivo) {
    await tx.$executeRaw`
      UPDATE automation_run_steps SET state = 'cancelado', outcome = ${motivo}, done_at = ${agora}, updated_at = ${agora}
      WHERE idempotency_key = ${e.chave} AND state = 'aguardando'`;
    logger.info({ runId: run.id, nodeId: e.nodeId, motivo }, "Motor: resposta pública não entrou na fila");
  }
}
