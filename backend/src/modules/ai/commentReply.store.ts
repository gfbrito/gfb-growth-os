/**
 * 6.7: banco e envio da sugestão de resposta a comentário do Instagram.
 *
 * Gerar: cliente da organização, conta do Instagram vinculada, comentário principal visível e não apagado, nenhuma
 * sugestão pendente nem envio sem desfecho para ele, teto por comentário por dia, base do cliente com item ativo. A
 * chamada passa pelo cliente da 6.2 (custo e teto da 6.3); a saída é validada antes de virar linha PENDING.
 * Aprovar e enviar: review.ts trava cliente, sugestão e comentário (nessa ordem) e marca `send_status = SENDING` na
 * mesma transação da decisão; só uma aprovação passa. O envio usa replyToComment (organic.graph.ts) com uma tentativa;
 * `SENT` só com o id devolvido pela Graph; recusa da Graph vira `FAILED` com o motivo, sem reenvio automático.
 * Isolamento: organização e cliente em toda consulta; o comentário é lido pela chave (cliente, conta, id).
 */
import { Prisma, type PrismaClient } from "@prisma/client";
import { AiError } from "./client.js";
import { AiContextError, buildCommentAiContext, toAiRequest } from "./context.js";
import {
  COMENTARIO_MAX, LEGENDA_MAX, MAX_TOKENS_SAIDA, SYSTEM_COMENTARIO, TIPO_COMENTARIO,
  mencoesDe, motivoInelegivel, resumoEntradaComentario, validarResposta, type CommentReplyConfig,
} from "./commentReply.js";
import { EnvioAssumido, envioResolverEnabled, tomarPosse } from "./envioPosse.js";
import { readKnowledgeMaxChars } from "./knowledge.js";
import { carregarBaseParaContexto } from "./knowledge.store.js";
import type { AiRun } from "./qualify.fila.js";

type Tx = Prisma.TransactionClient;
type Db = PrismaClient;

export type FalhaComentario = { ok: false; status: number; code: string; error: string; extra?: Record<string, unknown> };
export type Alvo = { organizationId: string; clientId: string; igUserId: string; commentId: string };
export type EnvioEstado = "SENDING" | "SENT" | "FAILED";
export type Log = (level: "info" | "warn" | "error", fields: Record<string, unknown>, msg: string) => void;

const ID_RE = /^\d{5,30}$/;
const IG_RE = /^\d{5,20}$/;

/** Formato dos ids vindos da tela: só dígitos, como a Graph e a rota do Orgânico. */
export function alvoValido(igUserId: unknown, commentId: unknown): boolean {
  return typeof igUserId === "string" && IG_RE.test(igUserId) && typeof commentId === "string" && ID_RE.test(commentId);
}

const falha = (status: number, code: string, error: string, extra?: Record<string, unknown>): FalhaComentario =>
  ({ ok: false, status, code, error, ...(extra ? { extra } : {}) });

/** Base crua (título e conteúdo dos itens ativos) e perfis que a resposta pode marcar (autor e os citados no comentário). */
export async function regrasDoComentario(db: Pick<PrismaClient, "$queryRaw" | "organicComment">, a: Alvo): Promise<{ base: string[]; mencoesPermitidas: string[] } | null> {
  const c = await db.organicComment.findUnique({
    where: { clientId_igUserId_id: { clientId: a.clientId, igUserId: a.igUserId, id: a.commentId } },
    select: { text: true, username: true },
  });
  if (!c) return null;
  const itens = await carregarBaseParaContexto(db, { organizationId: a.organizationId, clientId: a.clientId });
  return { base: itens.flatMap((i) => [i.title, i.content]), mencoesPermitidas: [c.username.replace(/^@/, "").toLowerCase(), ...mencoesDe(c.text)] };
}

/** Lida em processo: o mesmo comentário não é gerado duas vezes ao mesmo tempo (o índice único segura entre processos). */
const gerando = new Set<string>();

export type DepsGerar = {
  run: AiRun;
  key: Buffer;
  config: CommentReplyConfig;
  agora?: () => Date;
  knowledgeMaxChars?: number;
  /** Legenda da publicação (Orgânico); ausente = sem legenda. */
  legenda?: (clientId: string, igUserId: string, mediaId: string) => Promise<string | null>;
  log?: Log;
};

export type SugestaoGerada = { id: string; texto: string; criadaEm: string };

export async function gerarSugestaoComentario(db: Db, d: DepsGerar, a: Alvo): Promise<{ ok: true; sugestao: SugestaoGerada } | FalhaComentario> {
  const agora = (d.agora ?? (() => new Date()))();
  const log: Log = d.log ?? (() => undefined);
  const cli = await db.client.findFirst({ where: { id: a.clientId, organizationId: a.organizationId }, select: { status: true, selectedInstagramAccounts: true } });
  if (!cli) return falha(404, "NOT_FOUND", "Cliente não encontrado");
  if (cli.status === "CANCELADO") return falha(409, "CANCELADO", "Cliente cancelado: a IA não sugere respostas para ele.");
  const contas = Array.isArray(cli.selectedInstagramAccounts) ? (cli.selectedInstagramAccounts as Array<{ id?: unknown }>) : [];
  if (!contas.some((c) => c && String(c.id) === a.igUserId)) return falha(404, "IG_NAO_VINCULADA", "Conta do Instagram não vinculada a este cliente.");

  const com = await db.organicComment.findUnique({ where: { clientId_igUserId_id: { clientId: a.clientId, igUserId: a.igUserId, id: a.commentId } } });
  if (!com) return falha(404, "NOT_FOUND", "Comentário não encontrado.");
  const ineleg = motivoInelegivel(com);
  if (ineleg) return falha(409, ineleg.code, ineleg.error);
  const doComentario = { clientId: a.clientId, igUserId: a.igUserId, commentId: a.commentId };
  const aberta = await db.aiSuggestion.findFirst({
    where: { ...doComentario, organizationId: a.organizationId, OR: [{ status: "PENDING" }, { sendStatus: "SENDING" }] },
    select: { id: true, status: true },
  });
  if (aberta) {
    return aberta.status === "PENDING"
      ? falha(409, "PENDING_EXISTS", "Este comentário já tem uma sugestão esperando aprovação.", { sugestaoId: aberta.id })
      : falha(409, "SENDING", "Uma resposta aprovada para este comentário ainda não teve confirmação do Instagram. Confira no Instagram antes de pedir outra.", { sugestaoId: aberta.id });
  }
  const recentes = await db.aiSuggestion.count({ where: { ...doComentario, organizationId: a.organizationId, createdAt: { gt: new Date(agora.getTime() - 24 * 3_600_000) } } });
  if (recentes >= d.config.maxPorComentarioDia) {
    return falha(429, "LIMITE", `Este comentário já teve ${recentes} sugestões nas últimas 24 horas. Responda pelo Orgânico ou espere.`);
  }

  const chave = `${a.clientId}:${a.igUserId}:${a.commentId}`;
  if (gerando.has(chave)) return falha(409, "EM_ANDAMENTO", "A sugestão deste comentário já está sendo gerada.");
  gerando.add(chave);
  try {
    const itens = await carregarBaseParaContexto(db, { organizationId: a.organizationId, clientId: a.clientId });
    if (!itens.length) return semBase();
    const legenda = d.legenda ? await d.legenda(a.clientId, a.igUserId, com.mediaId) : null;
    let cc;
    try {
      cc = buildCommentAiContext({
        clientId: a.clientId, comment: { id: com.id, text: com.text, username: com.username }, caption: legenda,
        knowledge: { items: itens, maxChars: d.knowledgeMaxChars ?? readKnowledgeMaxChars() },
        maxCommentChars: COMENTARIO_MAX, maxCaptionChars: LEGENDA_MAX,
      }, { key: d.key });
    } catch (e) {
      if (e instanceof AiContextError && e.code === "NO_KNOWLEDGE") return semBase();
      if (e instanceof AiContextError) return falha(409, "NOT_READY", "A IA não está pronta para este pedido (configuração do contexto).");
      throw e;
    }
    const req = toAiRequest(cc.ctx, {
      organizationId: a.organizationId, clientId: a.clientId, system: SYSTEM_COMENTARIO, maxTokens: MAX_TOKENS_SAIDA,
      ...(d.config.model ? { model: d.config.model } : {}),
      // Uma tentativa HTTP: tempo limite pode ter sido cobrado; a agência pede de novo se quiser.
      maxRetries: 0,
    });
    const ids = { clientId: a.clientId, igUserId: a.igUserId, commentId: a.commentId };
    let res: Awaited<ReturnType<AiRun>>;
    try {
      res = await d.run(req);
    } catch (e) {
      log("warn", { ai: "comment_reply_erro", code: e instanceof AiError ? e.code : "UNKNOWN", ...ids }, "IA: sugestão de resposta a comentário sem resposta");
      return erroDaIa(e);
    }
    const regras = { base: itens.flatMap((i) => [i.title, i.content]), mencoesPermitidas: [com.username.replace(/^@/, "").toLowerCase(), ...mencoesDe(com.text)] };
    const v = validarResposta(res.text, { origem: "ia", ...regras });
    if (!v.ok) {
      // Resposta paga e fora das regras: nada é gravado em ai_suggestions; o custo já está em ai_usage (6.3).
      log("warn", { ai: "comment_reply_saida_invalida", motivo: v.code, ...ids, outputTokens: res.usage.outputTokens }, "IA: sugestão de resposta a comentário recusada pela validação");
      return v.code === "SEM_SUGESTAO"
        ? falha(422, "NO_SUGGESTION", v.error)
        : falha(422, "INVALID_OUTPUT", `A sugestão da IA saiu fora das regras e não foi guardada: ${v.error}`, { motivo: v.code });
    }
    const inputTokens = res.usage.inputTokens + res.usage.cacheReadTokens + res.usage.cacheWriteTokens;
    try {
      const criada = await db.$transaction(async (tx) => {
        // Ordem das travas: cliente (barreira do offboarding), depois o comentário.
        const c = await tx.$queryRaw<Array<{ status: string }>>`SELECT status FROM clients WHERE id = ${a.clientId} AND organization_id = ${a.organizationId} FOR KEY SHARE`;
        if (!c.length || c[0].status === "CANCELADO") return falha(409, "CANCELADO", "Cliente cancelado: a sugestão não foi guardada.");
        const vivo = await tx.$queryRaw<Array<{ parent_id: string | null; from_profile: boolean; hidden: boolean; deleted_at: Date | null }>>`
          SELECT parent_id, from_profile, hidden, deleted_at FROM organic_comments
           WHERE client_id = ${a.clientId} AND ig_user_id = ${a.igUserId} AND id = ${a.commentId} FOR KEY SHARE`;
        if (!vivo.length) return falha(404, "NOT_FOUND", "Comentário não encontrado.");
        const ag = motivoInelegivel({ parentId: vivo[0].parent_id, fromProfile: vivo[0].from_profile, hidden: vivo[0].hidden, deletedAt: vivo[0].deleted_at });
        if (ag) return falha(409, ag.code, ag.error);
        const s = await tx.aiSuggestion.create({
          data: {
            organizationId: a.organizationId, clientId: a.clientId, igUserId: a.igUserId, commentId: a.commentId, type: TIPO_COMENTARIO,
            inputSummary: resumoEntradaComentario(cc.ctx, { igUserId: a.igUserId, commentId: a.commentId, mediaId: com.mediaId, perfis: cc.perfis }),
            output: v.texto, model: res.model, inputTokens, outputTokens: res.usage.outputTokens, costUsd: res.costUsd, status: "PENDING",
          },
          select: { id: true, createdAt: true },
        });
        return { ok: true as const, sugestao: { id: s.id, texto: v.texto, criadaEm: s.createdAt.toISOString() } };
      }, { timeout: 15_000, maxWait: 15_000 });
      if (criada.ok) log("info", { ai: "comment_reply_feito", ...ids, suggestionId: criada.sugestao.id }, "IA: sugestão de resposta a comentário gravada");
      return criada;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        return falha(409, "PENDING_EXISTS", "Este comentário já tem uma sugestão esperando aprovação.");
      }
      throw e;
    }
  } finally {
    gerando.delete(chave);
  }
}

const semBase = (): FalhaComentario => falha(409, "NO_KNOWLEDGE", "Este cliente não tem base de conhecimento ativa. Sem base, a IA não sugere resposta: cadastre a base antes.");

function erroDaIa(e: unknown): FalhaComentario {
  if (e instanceof AiError) {
    if (e.code === "BUDGET") return falha(409, "BUDGET", e.motivo ? `IA recusada pelo teto de gasto: ${e.motivo}` : "IA recusada pelo teto de gasto.");
    if (e.code === "PAUSED") return falha(409, "PAUSED", "A IA está pausada pela agência.");
    if (e.code === "DISABLED") return falha(409, "NOT_READY", "A IA está desligada.");
  }
  return falha(502, "AI_ERROR", "A IA não respondeu. Tente de novo em alguns minutos.");
}

/**
 * Dentro da transação da aprovação, depois das travas do cliente e da sugestão: trava o comentário e confere se ainda
 * pode responder. Apagado ou oculto: recusa. Já respondido pela página (no Instagram ou pelo painel): recusa com aviso,
 * a não ser que a pessoa tenha confirmado. Outra resposta aprovada sem desfecho para o mesmo comentário: recusa.
 */
export async function conferirComentarioParaAprovar(tx: Tx, s: { id: string; clientId: string; igUserId: string; commentId: string }, confirmarJaRespondido: boolean): Promise<FalhaComentario | null> {
  const rows = await tx.$queryRaw<Array<{ parent_id: string | null; from_profile: boolean; hidden: boolean; deleted_at: Date | null; reply_status: string; answered_source: string | null; answered_at: Date | null }>>`
    SELECT parent_id, from_profile, hidden, deleted_at, reply_status, answered_source, answered_at FROM organic_comments
     WHERE client_id = ${s.clientId} AND ig_user_id = ${s.igUserId} AND id = ${s.commentId} FOR SHARE`;
  if (!rows.length) return falha(409, "COMMENT_GONE", "O comentário não existe mais. Rejeite esta sugestão.");
  const c = rows[0];
  const ineleg = motivoInelegivel({ parentId: c.parent_id, fromProfile: c.from_profile, hidden: c.hidden, deletedAt: c.deleted_at });
  if (ineleg) return falha(409, ineleg.code, `${ineleg.error} Rejeite esta sugestão.`);
  const outro = await tx.aiSuggestion.findFirst({
    where: { clientId: s.clientId, igUserId: s.igUserId, commentId: s.commentId, id: { not: s.id }, sendStatus: "SENDING" },
    select: { id: true },
  });
  if (outro) return falha(409, "SENDING", "Outra resposta aprovada para este comentário ainda não teve confirmação do Instagram. Confira no Instagram antes.");
  if (c.reply_status === "ANSWERED" && !confirmarJaRespondido) {
    const onde = c.answered_source === "meta" ? "no Instagram" : c.answered_source === "painel" ? "pelo painel" : "(marcado como respondido)";
    return falha(409, "ALREADY_ANSWERED", `Este comentário já foi respondido pela página ${onde}. Confirme se quer publicar mais uma resposta.`, {
      respondidoPor: c.answered_source, respondidoEm: c.answered_at?.toISOString() ?? null,
    });
  }
  return null;
}

/** `antesDoPost` (FIX-sending-incerto) só vem com AI_SEND_RESOLVE_ENABLED=1 e precisa rodar colado no POST. */
export type Enviar = (clientId: string, commentId: string, texto: string, antesDoPost?: () => Promise<void>) => Promise<{ id: string }>;

/** Envio padrão: a rota que já existe (organic.graph.ts), uma tentativa. */
export const enviarPelaGraph: Enviar = async (clientId, commentId, texto, antesDoPost) => {
  const { replyToComment } = await import("../organic/organic.graph.js");
  return replyToComment(clientId, commentId, texto, { singleAttempt: true, ...(antesDoPost ? { antesDoEnvio: antesDoPost } : {}) });
};

export type ResultadoEnvio =
  | { ok: true; estado: "SENT"; respostaId: string; registrado: boolean }
  | FalhaComentario;

/**
 * R3 da revisão: só conta como recusa (FAILED) o que prova que nada foi publicado. Recusa explícita da Meta
 * (HTTP 4xx com erro) ou erro antes do POST (sem token cadastrado, id de comentário inválido: sem status HTTP).
 * Todo o resto é incerto e fica SENDING.
 */
export function envioRecusado(e: { kind: string; httpStatus?: number; timedOut?: boolean; networkError?: boolean }): boolean {
  if (e.timedOut || e.networkError || e.kind === "transient") return false;
  if (typeof e.httpStatus === "number") return e.httpStatus >= 400 && e.httpStatus < 500;
  return e.kind === "token" || e.kind === "not_found";
}

/**
 * Depois do COMMIT da aprovação (send_status = SENDING). Graph confirmou: SENT com o id e o comentário vira respondido
 * pelo painel. Graph recusou: FAILED com o motivo. Tempo esgotado, rede ou 5xx: fica SENDING (resultado incerto, a
 * resposta pode ter saído), nunca reenviado; a tela pede para conferir no Instagram.
 */
export async function enviarRespostaAprovada(
  db: Db, s: { id: string; clientId: string; igUserId: string; commentId: string; texto: string; usuarioId: string },
  deps: { enviar?: Enviar; agora?: () => Date; log?: Log; origem?: "original" | "reenvio" } = {},
): Promise<ResultadoEnvio> {
  const log: Log = deps.log ?? (() => undefined);
  const agora = () => (deps.agora ?? (() => new Date()))();
  const ids = { suggestionId: s.id, clientId: s.clientId, commentId: s.commentId };
  // R4 da revisão: cancelado entre a aprovação e o envio (PUT do cliente mantém o token) não publica.
  const cli = await db.client.findUnique({ where: { id: s.clientId }, select: { status: true } });
  if (cli?.status === "CANCELADO") {
    const erro = "Cliente cancelado antes da publicação.";
    await db.aiSuggestion.updateMany({ where: { id: s.id, clientId: s.clientId, sendStatus: "SENDING" }, data: { sendStatus: "FAILED", sendError: erro } });
    log("warn", { ai: "comment_reply_envio_falhou", ...ids, kind: "cancelado" }, "IA: resposta a comentário não publicada (cliente cancelado)");
    return falha(409, "CANCELADO", "O cliente foi cancelado: nada saiu para o Instagram.", { envio: { estado: "FAILED", erro } });
  }
  let respostaId: string;
  const posse = envioResolverEnabled()
    ? () => tomarPosse(db, { sugestaoId: s.id, clientId: s.clientId, userId: s.usuarioId, origem: deps.origem ?? "original", agora })
    : undefined;
  try {
    const enviar = deps.enviar ?? enviarPelaGraph;
    respostaId = (await (posse ? enviar(s.clientId, s.commentId, s.texto, posse) : enviar(s.clientId, s.commentId, s.texto))).id;
  } catch (e) {
    if (e instanceof EnvioAssumido) {
      log("warn", { ai: "comment_reply_envio_assumido", ...ids }, "IA: envio abandonado antes do POST (já resolvido ou assumido)");
      return falha(409, "ENVIO_INCERTO", "Este envio passou para a conferência de envios; esta tentativa não publicou nada. Veja o estado na lista.", { envio: { estado: "SENDING" } });
    }
    const { GraphError } = await import("../organic/organic.graph.js");
    const ge = e instanceof GraphError ? e : null;
    if (!ge || !envioRecusado(ge)) {
      // R3 da revisão: sem recusa explícita da Meta não há como saber se a resposta saiu (tempo esgotado, rede, 5xx,
      // HTTP 200 sem id ou com corpo ilegível, erro fora da Graph). Fica SENDING: bloqueia nova sugestão e nunca é reenviada.
      log("warn", { ai: "comment_reply_envio_incerto", ...ids, kind: ge?.kind ?? "interno", httpStatus: ge?.httpStatus ?? null, err: ge ? ge.message : (e as Error)?.name ?? "erro" }, "IA: envio da resposta a comentário sem confirmação");
      return falha(504, "ENVIO_INCERTO", "O Instagram não confirmou a publicação. A resposta pode ter saído: confira no Instagram antes de responder de novo. Nada será reenviado.", { envio: { estado: "SENDING" } });
    }
    const motivo = ge.message.slice(0, 500);
    await db.aiSuggestion.updateMany({ where: { id: s.id, clientId: s.clientId, sendStatus: "SENDING" }, data: { sendStatus: "FAILED", sendError: motivo } });
    log("warn", { ai: "comment_reply_envio_falhou", ...ids, kind: ge.kind }, "IA: resposta a comentário recusada");
    const envio = { estado: "FAILED" as const, erro: motivo };
    if (ge.kind === "token") return falha(409, "TOKEN_INVALIDO", "O acesso ao Instagram expirou ou foi revogado. Reconecte a autorização no cadastro do cliente.", { envio });
    if (ge.kind === "permission") return falha(409, "SEM_PERMISSAO_RESPOSTA", "A Meta recusou a resposta por falta de permissão: responda pelo Instagram.", { envio });
    if (ge.kind === "not_found") return falha(409, "COMMENT_GONE", "A Meta não achou o comentário: ele pode ter sido apagado.", { envio });
    return falha(502, "META_ERRO", `A Meta recusou a resposta: ${ge.message}`, { envio });
  }
  try {
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM clients WHERE id = ${s.clientId} FOR KEY SHARE`;
      const quando = agora();
      await tx.aiSuggestion.updateMany({ where: { id: s.id, clientId: s.clientId, sendStatus: "SENDING" }, data: { sendStatus: "SENT", sentAt: quando, sentReplyId: respostaId, sendError: null } });
      // Mesmo efeito de setCommentStatus(ANSWERED, painel): resposta do Instagram ("meta") não é sobrescrita.
      await tx.organicComment.updateMany({
        where: { clientId: s.clientId, igUserId: s.igUserId, id: s.commentId, OR: [{ replyStatus: { not: "ANSWERED" } }, { answeredSource: null }, { answeredSource: { not: "meta" } }] },
        data: { replyStatus: "ANSWERED", answeredAt: quando, answeredSource: "painel", answeredBy: s.usuarioId, updatedAt: quando },
      });
    });
    log("info", { ai: "comment_reply_enviada", ...ids }, "IA: resposta a comentário publicada");
    return { ok: true, estado: "SENT", respostaId, registrado: true };
  } catch (e) {
    // A Graph confirmou; só o registro falhou. A linha fica SENDING (nunca reenviada) e o log guarda o id da resposta.
    log("error", { ai: "comment_reply_registro_falhou", ...ids, respostaId, err: (e as Error)?.name ?? "erro" }, "IA: resposta publicada, mas o registro falhou");
    return { ok: true, estado: "SENT", respostaId, registrado: false };
  }
}

export type ComentarioDaSugestao = {
  id: string;
  igUserId: string;
  texto: string;
  autor: string;
  apagado: boolean;
  oculto: boolean;
  jaRespondido: boolean;
  respondidoPor: string | null;
};

/** Para a tela da 6.11: o comentário de cada sugestão (texto só para exibir; não é gravado na sugestão). */
export async function comentariosDasSugestoes(db: Pick<PrismaClient, "organicComment">, clientId: string, alvos: Array<{ igUserId: string; commentId: string }>): Promise<Map<string, ComentarioDaSugestao>> {
  const out = new Map<string, ComentarioDaSugestao>();
  if (!alvos.length) return out;
  const rows = await db.organicComment.findMany({
    where: { clientId, OR: alvos.map((x) => ({ igUserId: x.igUserId, id: x.commentId })) },
    select: { id: true, igUserId: true, text: true, username: true, deletedAt: true, hidden: true, replyStatus: true, answeredSource: true },
  });
  for (const r of rows) {
    out.set(`${r.igUserId}:${r.id}`, {
      id: r.id, igUserId: r.igUserId, texto: r.text, autor: r.username, apagado: !!r.deletedAt, oculto: r.hidden,
      jaRespondido: r.replyStatus === "ANSWERED", respondidoPor: r.replyStatus === "ANSWERED" ? r.answeredSource : null,
    });
  }
  return out;
}

/** Estado do comentário para a tela do Orgânico: base, chaves e as sugestões dele (mais novas primeiro). */
export async function estadoDoComentario(db: Db, a: Alvo) {
  const [base, sugestoes] = await Promise.all([
    db.knowledgeItem.count({ where: { organizationId: a.organizationId, clientId: a.clientId, isActive: true } }),
    db.aiSuggestion.findMany({
      where: { organizationId: a.organizationId, clientId: a.clientId, igUserId: a.igUserId, commentId: a.commentId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 10,
      select: { id: true, status: true, output: true, editedOutput: true, sendStatus: true, sendError: true, sentAt: true, createdAt: true, reviewedAt: true },
    }),
  ]);
  return {
    semBase: base === 0,
    sugestoes: sugestoes.map((s) => ({
      id: s.id, estado: s.status, texto: s.editedOutput ?? s.output, envio: s.sendStatus as EnvioEstado | null, erroEnvio: s.sendError,
      enviadaEm: s.sentAt?.toISOString() ?? null, criadaEm: s.createdAt.toISOString(), revisadaEm: s.reviewedAt?.toISOString() ?? null,
    })),
  };
}
