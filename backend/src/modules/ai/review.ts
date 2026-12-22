/**
 * 6.11: revisão humana das sugestões de IA (listar pendentes, editar o texto, aprovar, rejeitar).
 * Aprovar ou rejeitar só grava a decisão (quem e quando); nada é enviado daqui. O envio é tarefa própria (6.8).
 * Transição única e atômica: só PENDING muda, e a condição vai no próprio UPDATE (duas decisões ao mesmo tempo: só uma vale).
 * 6.7: a resposta a comentário do Instagram (INSTAGRAM_COMMENT_REPLY, atrás de AI_COMMENT_REPLY_ENABLED) é a exceção:
 * aprovar grava a decisão com `send_status = SENDING` na mesma transação e, depois do COMMIT, publica pela rota do
 * Orgânico (commentReply.store.ts). Ordem das travas em toda decisão: cliente, depois a sugestão, depois o comentário.
 * 6.8/2: a resposta no WhatsApp (WHATSAPP_REPLY, atrás de AI_WHATSAPP_SUGGEST_ENABLED) também envia ao aprovar: a
 * decisão, o portão sob trava, a mensagem da IA e a linha da fila numa transação só (aprovarWhatsapp, abaixo).
 */
import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { TIPO_SUGESTAO, parseQualificacao, qualifyUiEnabled, validarQualificacaoEditada } from "./qualify.js";
import { TIPO_COMENTARIO, commentReplyEnabled, validarResposta } from "./commentReply.js";
import {
  comentariosDasSugestoes, conferirComentarioParaAprovar, enviarRespostaAprovada, regrasDoComentario,
  type ComentarioDaSugestao, type Enviar, type Log,
} from "./commentReply.store.js";
import { TIPO_WHATSAPP, whatsappSuggestEnabled } from "./whatsappPortao.js";
import { RecusaEnvioIa, baseDaConversa, enviarAprovadaSobTrava, validarRespostaWhatsapp, verificarEmissorDaConversa } from "./whatsappReply.store.js";
import { chatCursorEnabled, travarEscrita } from "../inbox/chatCursor.js";
import { EnvioBloqueado, TEXTO_21B } from "../inbox/responsavel.js";

export const TEXTO_MAX = 4000;
export const LISTA_MAX = 100;

export interface SugestaoPendente {
  id: string;
  tipo: string;
  contexto: string;
  texto: string;
  textoEditado: string | null;
  modelo: string;
  criadaEm: string;
  /** Versão do texto que a tela viu: sha256 do estado e do texto efetivo; vai de volta na edição e na aprovação. */
  versao: string;
  /** 6.7: só na resposta a comentário; o comentário de agora (apagado, oculto, já respondido). */
  comentario?: ComentarioDaSugestao | null;
  /** 6.8/2: só na resposta no WhatsApp; a conversa (id e nome do contato, para exibir). */
  conversa?: { id: string; nome: string } | null;
}

export type Falha = { ok: false; status: number; code: string; error: string; atual?: SugestaoPendente; extra?: Record<string, unknown> };
export type Resultado<T> = { ok: true; valor: T } | Falha;

const NAO_ENCONTRADA: Falha = { ok: false, status: 404, code: "NOT_FOUND", error: "Sugestão não encontrada" };

/** Filtro de cliente já resolvido pelo escopo do usuário (organização e clientes liberados). */
export type EscopoCliente = Prisma.ClientWhereInput;

/**
 * R2 da revisão: permissão no cliente da própria sugestão (não no cliente ativo do pedido). O escopo acima só diz quais
 * clientes a pessoa vê; os módulos de cada um são conferidos aqui, por tipo (a rota monta: Automações em todos e, na
 * resposta a comentário, também a aba Comentários do Orgânico). Sem `pode`, sem restrição (agência irrestrita e testes).
 */
export type Pode = (clientId: string, tipo: string) => boolean;
const SEM_ACESSO: Falha = { ok: false, status: 403, code: "MODULE_DENIED", error: "Seu acesso a este cliente não inclui esta sugestão." };
const CANCELADO: Falha = { ok: false, status: 409, code: "CANCELADO", error: "Cliente cancelado: nada foi aprovado nem publicado." };

type Db = Pick<PrismaClient, "aiSuggestion" | "$transaction" | "organicComment" | "$queryRaw">;

type Linha = { id: string; type: string; inputSummary: string; output: string; editedOutput: string | null; model: string; createdAt: Date; status?: string; igUserId?: string | null; commentId?: string | null; conversationId?: string | null };
const SELECT = { id: true, type: true, inputSummary: true, output: true, editedOutput: true, model: true, createdAt: true, igUserId: true, commentId: true, conversationId: true } as const;

/** Versão = conteúdo, não relógio: duas alterações no mesmo milissegundo continuam diferentes. */
export const versaoDe = (status: string, output: string, editedOutput: string | null): string =>
  createHash("sha256").update(`${status}\0${editedOutput ?? output}`, "utf8").digest("hex");

const linha = (s: Linha): SugestaoPendente => ({
  id: s.id,
  tipo: s.type,
  contexto: s.inputSummary,
  texto: s.output,
  textoEditado: s.editedOutput,
  modelo: s.model,
  criadaEm: s.createdAt.toISOString(),
  versao: versaoDe(s.status ?? "PENDING", s.output, s.editedOutput),
});

export async function listarPendentes(db: Db, escopo: EscopoCliente, clientId: string, pode?: Pode): Promise<SugestaoPendente[]> {
  const ocultos = [
    ...(qualifyUiEnabled() ? [] : [TIPO_SUGESTAO]),
    ...(commentReplyEnabled() && (!pode || pode(clientId, TIPO_COMENTARIO)) ? [] : [TIPO_COMENTARIO]),
    // 6.8/2: resposta no WhatsApp só com a chave ligada e para quem tem o WhatsApp do cliente.
    ...(whatsappSuggestEnabled() && (!pode || pode(clientId, TIPO_WHATSAPP)) ? [] : [TIPO_WHATSAPP]),
  ];
  const rows = await db.aiSuggestion.findMany({
    where: { clientId, status: "PENDING", client: escopo, ...(ocultos.length ? { type: { notIn: ocultos } } : {}) },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: LISTA_MAX,
    select: SELECT,
  });
  if (pode) rows.splice(0, rows.length, ...rows.filter((r) => pode(clientId, r.type)));
  const alvos = rows.filter((r) => r.type === TIPO_COMENTARIO && r.igUserId && r.commentId).map((r) => ({ igUserId: r.igUserId!, commentId: r.commentId! }));
  const comentarios = await comentariosDasSugestoes(db, clientId, alvos);
  const convIds = [...new Set(rows.filter((r) => r.type === TIPO_WHATSAPP && r.conversationId).map((r) => r.conversationId!))];
  const conversas = convIds.length
    ? new Map((await db.$queryRaw<Array<{ id: string; contact_name: string }>>`
        SELECT id, contact_name FROM chat_conversations WHERE client_id = ${clientId} AND id = ANY(${convIds}::text[])`).map((c) => [c.id, { id: c.id, nome: c.contact_name }]))
    : new Map<string, { id: string; nome: string }>();
  return rows.map((r) => {
    if (r.type === TIPO_COMENTARIO) return { ...linha(r), comentario: comentarios.get(`${r.igUserId}:${r.commentId}`) ?? null };
    if (r.type === TIPO_WHATSAPP) return { ...linha(r), conversa: (r.conversationId && conversas.get(r.conversationId)) || null };
    return linha(r);
  });
}

export function validarTexto(v: unknown): Resultado<string> {
  if (typeof v !== "string" || !v.trim()) return { ok: false, status: 400, code: "INVALID_TEXT", error: "Escreva o texto da resposta." };
  const t = v.trim();
  if (t.length > TEXTO_MAX) return { ok: false, status: 400, code: "INVALID_TEXT", error: `O texto passa de ${TEXTO_MAX} caracteres.` };
  return { ok: true, valor: t };
}

export function lerVersao(v: unknown): Resultado<string> {
  if (typeof v !== "string" || !/^[0-9a-f]{64}$/.test(v)) return { ok: false, status: 400, code: "MISSING_VERSION", error: "Recarregue a lista: falta a versão do texto que você viu." };
  return { ok: true, valor: v };
}

const dataBr = (d: Date): string => d.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });
const ROTULO: Record<string, string> = { APPROVED: "aprovada", EDITED: "aprovada com edição", REJECTED: "rejeitada" };

/**
 * Por que o UPDATE condicional não pegou nenhuma linha: não existe no escopo (404), já foi decidida (409 NOT_PENDING,
 * com quem e quando) ou o texto mudou depois que a pessoa abriu (409 CHANGED, com o texto atual para a tela mostrar).
 */
async function semEfeito(db: Pick<PrismaClient, "aiSuggestion">, escopo: EscopoCliente, id: string): Promise<Falha> {
  const s = await db.aiSuggestion.findFirst({
    where: { id, client: escopo },
    select: { ...SELECT, status: true, reviewedAt: true, reviewedBy: { select: { name: true } } },
  });
  if (!s) return NAO_ENCONTRADA;
  if (s.status !== "PENDING") {
    const quem = s.reviewedBy?.name ? ` por ${s.reviewedBy.name}` : "";
    const quando = s.reviewedAt ? ` em ${dataBr(s.reviewedAt)}` : "";
    return { ok: false, status: 409, code: "NOT_PENDING", error: `Esta sugestão já foi ${ROTULO[s.status] ?? "decidida"}${quem}${quando}.` };
  }
  return {
    ok: false, status: 409, code: "CHANGED", atual: linha(s),
    error: "O texto desta sugestão mudou depois que você abriu a lista. Confira o texto novo e decida de novo.",
  };
}

/**
 * Trava a linha (FOR UPDATE), confere se o texto atual ainda é o que a pessoa viu e só então grava, tudo numa transação.
 * A versão devolvida é calculada do que foi gravado, sem leitura separada depois.
 */
type Atual = {
  type: string; output: string; editedOutput: string | null; organizationId: string; clientId: string; igUserId: string | null; commentId: string | null;
  /** R4: status do cliente lido sob a trava do cliente. */
  clienteCancelado: boolean;
};

async function travadaNaVersao<T>(
  db: Db, escopo: EscopoCliente, id: string, versao: string,
  gravar: (tx: Prisma.TransactionClient, atual: Atual) => Promise<Resultado<T>>,
  pode?: Pode,
): Promise<Resultado<T>> {
  return db.$transaction(async (tx) => {
    const visivel = await tx.aiSuggestion.findFirst({ where: { id, client: escopo }, select: { id: true, clientId: true, type: true } });
    if (!visivel) return NAO_ENCONTRADA;
    if (pode && !pode(visivel.clientId, visivel.type)) return SEM_ACESSO;
    // 6.7: cliente antes da sugestão (mesma ordem do offboarding e da geração); o status vem na mesma leitura (R4).
    const cli = await tx.$queryRaw<Array<{ status: string }>>`SELECT status::text AS status FROM clients WHERE id = ${visivel.clientId} FOR KEY SHARE`;
    await tx.$queryRaw`SELECT id FROM ai_suggestions WHERE id = ${id} FOR UPDATE`;
    const atual = await tx.aiSuggestion.findFirst({
      where: { id, status: "PENDING", client: escopo },
      select: { type: true, output: true, editedOutput: true, organizationId: true, clientId: true, igUserId: true, commentId: true },
    });
    if (!atual || versaoDe("PENDING", atual.output, atual.editedOutput) !== versao) return semEfeito(tx, escopo, id);
    return gravar(tx, { ...atual, clienteCancelado: !cli.length || cli[0].status === "CANCELADO" });
  });
}

/** Edita só se o texto atual é o que a pessoa viu; a versão devolvida é a do texto gravado. */
export async function editarTexto(db: Db, escopo: EscopoCliente, id: string, texto: string, versao: string, pode?: Pode): Promise<Resultado<{ id: string; textoEditado: string; versao: string }>> {
  return travadaNaVersao(db, escopo, id, versao, async (tx, atual) => {
    // 6.5/2: nota de lead só aceita o formato nota/motivo/próxima ação; grava o JSON normalizado.
    let gravado = texto;
    if (atual.type === TIPO_SUGESTAO) {
      const v = validarQualificacaoEditada(texto);
      if (!v.ok) return { ok: false, status: 400, code: "INVALID_FORMAT", error: v.error };
      gravado = v.json;
    }
    if (atual.type === TIPO_COMENTARIO) {
      if (!commentReplyEnabled()) return DESLIGADA;
      const v = await validarComentario(tx, atual, texto);
      if (!v.ok) return v;
      gravado = v.valor;
    }
    if (atual.type === TIPO_WHATSAPP) {
      // 6.8/2: mesmas regras da saída da IA (validador da 6.7, canal whatsapp); a edição nunca é mudada em silêncio.
      if (!whatsappSuggestEnabled()) return DESLIGADA_WA;
      const v = validarRespostaWhatsapp(texto, "edicao", await baseDaConversa(tx, atual));
      if (!v.ok) return { ok: false, status: 400, code: "INVALID_FORMAT", error: v.error };
      gravado = v.texto;
    }
    const r = await tx.aiSuggestion.updateMany({ where: { id, status: "PENDING", client: escopo }, data: { editedOutput: gravado } });
    if (r.count === 0) return semEfeito(tx, escopo, id);
    return { ok: true, valor: { id, textoEditado: gravado, versao: versaoDe("PENDING", atual.output, gravado) } };
  }, pode);
}

const DESLIGADA: Falha = { ok: false, status: 409, code: "DISABLED", error: "Resposta a comentário por IA está desligada. Nada foi decidido." };
const DESLIGADA_WA: Falha = { ok: false, status: 409, code: "DISABLED", error: "A sugestão da IA no WhatsApp está desligada. Nada foi decidido." };
const CONVERSA_SUMIU: Falha = { ok: false, status: 409, code: "CONVERSA_SUMIU", error: "A conversa desta sugestão não existe mais. Rejeite esta sugestão." };

/** Regras da resposta a comentário (6.7) sobre o texto de uma pessoa: tamanho, link só da base, sem @ novo. */
async function validarComentario(tx: Prisma.TransactionClient, atual: Atual, texto: string): Promise<Resultado<string>> {
  if (!atual.igUserId || !atual.commentId) return { ok: false, status: 409, code: "COMMENT_GONE", error: "O comentário não existe mais. Rejeite esta sugestão." };
  const regras = await regrasDoComentario(tx, { organizationId: atual.organizationId, clientId: atual.clientId, igUserId: atual.igUserId, commentId: atual.commentId });
  if (!regras) return { ok: false, status: 409, code: "COMMENT_GONE", error: "O comentário não existe mais. Rejeite esta sugestão." };
  const v = validarResposta(texto, { origem: "edicao", ...regras });
  if (!v.ok) return { ok: false, status: 400, code: "INVALID_FORMAT", error: v.error };
  return { ok: true, valor: v.texto };
}

export type OpcoesAprovar = {
  /** 6.7: a pessoa viu o aviso de que o comentário já foi respondido pela página e confirmou. */
  confirmarJaRespondido?: boolean;
  enviarComentario?: Enviar;
  log?: Log;
  /** R2: permissão no cliente da sugestão (ver Pode). */
  pode?: Pode;
};
type Aprovada = {
  id: string; status: "APPROVED" | "EDITED"; envio?: { estado: "SENT"; respostaId: string; registrado: boolean };
  /** 6.8/2: resposta no WhatsApp aprovada e já na fila (o envio acontece pelo executor). */
  /** 6.8/3: `modelo` quando, fora da janela, a resposta vai dentro do modelo aprovado. Sem modelo: 409, continua pendente. */
  fila?: { estado: "enviando"; mensagemId: string; modelo?: string };
};

/** Aprova exatamente a versão que a pessoa viu e confirmou; se o texto mudou, 409 CHANGED. */
export async function aprovar(db: Db, escopo: EscopoCliente, id: string, usuarioId: string, agora: Date, versao: string, opts: OpcoesAprovar = {}): Promise<Resultado<Aprovada>> {
  const tipo = await db.aiSuggestion.findFirst({ where: { id, client: escopo }, select: { type: true, clientId: true, conversationId: true } });
  if (tipo?.type === TIPO_WHATSAPP) return aprovarWhatsapp(db, escopo, id, usuarioId, agora, versao, tipo, opts.pode);
  let envio: { clientId: string; igUserId: string; commentId: string; texto: string } | null = null;
  const r = await travadaNaVersao<Aprovada>(db, escopo, id, versao, async (tx, atual) => {
    // R4: cliente cancelado não tem sugestão aprovada (nem publicada), qualquer que seja o tipo.
    if (atual.clienteCancelado) return CANCELADO;
    if (atual.type === TIPO_SUGESTAO && !parseQualificacao(atual.editedOutput ?? atual.output)) {
      return { ok: false, status: 400, code: "INVALID_FORMAT", error: "O texto desta nota não está no formato nota, motivo e próxima ação. Edite antes de aprovar." };
    }
    const comentario = atual.type === TIPO_COMENTARIO;
    if (comentario) {
      if (!commentReplyEnabled()) return DESLIGADA;
      if (!atual.igUserId || !atual.commentId) return { ok: false, status: 409, code: "COMMENT_GONE", error: "O comentário não existe mais. Rejeite esta sugestão." };
      const alvo = { id, clientId: atual.clientId, igUserId: atual.igUserId, commentId: atual.commentId };
      const barrado = await conferirComentarioParaAprovar(tx, alvo, opts.confirmarJaRespondido === true);
      if (barrado) return barrado;
      const v = await validarComentario(tx, atual, atual.editedOutput ?? atual.output);
      if (!v.ok) return { ...v, error: `${v.error} Edite antes de aprovar.` };
      envio = { clientId: atual.clientId, igUserId: atual.igUserId, commentId: atual.commentId, texto: v.valor };
    }
    const status = atual.editedOutput !== null && atual.editedOutput !== atual.output ? "EDITED" : "APPROVED";
    const u = await tx.aiSuggestion.updateMany({
      where: { id, status: "PENDING", client: escopo },
      data: { status, reviewedById: usuarioId, reviewedAt: agora, ...(comentario ? { sendStatus: "SENDING", sendError: null } : {}) },
    });
    if (u.count === 0) return semEfeito(tx, escopo, id);
    return { ok: true, valor: { id, status } };
  }, opts.pode);
  if (!r.ok || !envio) return r;
  // Fora da transação: a decisão (com SENDING) já está gravada; um segundo clique encontra NOT_PENDING e não envia.
  const e = await enviarRespostaAprovada(db as PrismaClient, { id, usuarioId, ...(envio as { clientId: string; igUserId: string; commentId: string; texto: string }) },
    { enviar: opts.enviarComentario, log: opts.log });
  if (!e.ok) {
    // R3: envio incerto não afirma "não publicada".
    const prefixo = e.code === "ENVIO_INCERTO" ? "Aprovada, mas a publicação não foi confirmada." : "Aprovada, mas não publicada.";
    return { ok: false, status: e.status, code: e.code, error: `${prefixo} ${e.error}`, extra: { ...e.extra, aprovada: r.valor } };
  }
  return { ok: true, valor: { ...r.valor, envio: { estado: e.estado, respostaId: e.respostaId, registrado: e.registrado } } };
}

/**
 * 6.8/2: aprovar a resposta no WhatsApp grava a decisão, confere o portão de novo sob trava, grava a mensagem da IA e
 * põe na fila, tudo numa transação. Ordem das travas (6.8/1): cursor da caixa (trava compartilhada, antes de qualquer
 * trava de linha, como no envio da caixa), cliente FOR KEY SHARE, lead da conversa FOR KEY SHARE, a sugestão FOR UPDATE,
 * depois o resto (conferirEnvioSobTrava: conversa e a trava do descadastro do contato). O segundo clique ou o segundo
 * aprovador espera a trava da sugestão e recebe NOT_PENDING. Se o portão recusa, nada fica aprovado nem gravado.
 */
async function aprovarWhatsapp(
  db: Db, escopo: EscopoCliente, id: string, usuarioId: string, agora: Date, versao: string,
  vis: { clientId: string; conversationId: string | null }, pode?: Pode,
): Promise<Resultado<Aprovada>> {
  if (pode && !pode(vis.clientId, TIPO_WHATSAPP)) return SEM_ACESSO;
  if (!whatsappSuggestEnabled()) return DESLIGADA_WA;
  if (!vis.conversationId) return CONVERSA_SUMIU;
  const conversationId = vis.conversationId;
  // 6.8/3 (B2): o telefone da conta oficial é verificado na Meta aqui, fora das travas; dentro, só o cache é lido.
  await verificarEmissorDaConversa(db as PrismaClient, { organizationId: "", clientId: vis.clientId, conversationId });
  try {
    return await db.$transaction(async (tx) => {
      if (chatCursorEnabled()) await travarEscrita(tx, vis.clientId);
      const cli = await tx.$queryRaw<Array<{ status: string; organization_id: string }>>`
        SELECT status::text AS status, organization_id FROM clients WHERE id = ${vis.clientId} FOR KEY SHARE`;
      if (!cli.length) return NAO_ENCONTRADA;
      if (cli[0].status === "CANCELADO") return CANCELADO;
      const [conv] = await tx.$queryRaw<Array<{ lead_id: string | null }>>`
        SELECT lead_id FROM chat_conversations WHERE id = ${conversationId} AND client_id = ${vis.clientId}`;
      if (!conv) return CONVERSA_SUMIU;
      if (conv.lead_id) await tx.$queryRaw`SELECT 1 FROM leads WHERE id = ${conv.lead_id} AND client_id = ${vis.clientId} FOR KEY SHARE`;
      await tx.$queryRaw`SELECT id FROM ai_suggestions WHERE id = ${id} FOR UPDATE`;
      const atual = await tx.aiSuggestion.findFirst({
        where: { id, status: "PENDING", client: escopo, type: TIPO_WHATSAPP, conversationId },
        select: { output: true, editedOutput: true, organizationId: true, clientId: true },
      });
      if (!atual || versaoDe("PENDING", atual.output, atual.editedOutput) !== versao) return semEfeito(tx, escopo, id);
      const v = validarRespostaWhatsapp(atual.editedOutput ?? atual.output, "edicao", await baseDaConversa(tx, atual));
      if (!v.ok) return { ok: false, status: 400, code: "INVALID_FORMAT", error: `${v.error} Edite antes de aprovar.` } as Falha;
      const status = atual.editedOutput !== null && atual.editedOutput !== atual.output ? "EDITED" : "APPROVED";
      const u = await tx.aiSuggestion.updateMany({ where: { id, status: "PENDING", client: escopo }, data: { status, reviewedById: usuarioId, reviewedAt: agora } });
      if (u.count === 0) return semEfeito(tx, escopo, id);
      const e = await enviarAprovadaSobTrava(tx, {
        organizationId: atual.organizationId, clientId: atual.clientId, conversationId, sugestaoId: id, aprovadoPor: usuarioId, agora,
      });
      const fila = { estado: "enviando" as const, mensagemId: e.mensagemId, ...(e.via === "modelo" ? { modelo: e.modelo } : {}) };
      return { ok: true as const, valor: { id, status, fila } };
    }, { timeout: 20_000, maxWait: 20_000 });
  } catch (e) {
    if (e instanceof RecusaEnvioIa) {
      return { ok: false, status: 409, code: e.code, error: `${e.motivo} Nada foi enviado e a sugestão continua pendente.`, extra: { recusas: e.recusas } };
    }
    if (e instanceof EnvioBloqueado) return { ok: false, status: 403, code: "ENVIO_BLOQUEADO_RESPONSAVEL", error: TEXTO_21B.envioBloqueado };
    throw e;
  }
}

export async function rejeitar(db: Db, escopo: EscopoCliente, id: string, usuarioId: string, agora: Date, pode?: Pode): Promise<Resultado<{ id: string; status: "REJECTED" }>> {
  if (pode) {
    const v = await db.aiSuggestion.findFirst({ where: { id, client: escopo }, select: { clientId: true, type: true } });
    if (!v) return NAO_ENCONTRADA;
    if (!pode(v.clientId, v.type)) return SEM_ACESSO;
  }
  const r = await db.aiSuggestion.updateMany({
    where: { id, status: "PENDING", client: escopo },
    data: { status: "REJECTED", reviewedById: usuarioId, reviewedAt: agora },
  });
  if (r.count === 0) return semEfeito(db, escopo, id);
  return { ok: true, valor: { id, status: "REJECTED" } };
}
