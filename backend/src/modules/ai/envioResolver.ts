/**
 * FIX-sending-incerto: resolver o envio sem confirmação das respostas aprovadas. Regra de ouro: nunca publicar duas vezes.
 *
 * Instagram (resposta presa em SENDING): "tentar de novo" primeiro procura a resposta (base local e Graph).
 *  - achou: SENT com o id, sem publicar nada;
 *  - com certeza não existe: publica UMA vez; a trava é a linha da sugestão (FOR UPDATE) e o registro `reenvio` na
 *    trilha, gravado na mesma transação antes do POST (dois cliques ou duas réplicas: só um publica; queda no meio:
 *    nunca há segundo reenvio). O envio original atrasado não publica depois disso (envioPosse.ts);
 *  - o comentário pai marcado como respondido pela Meta depois da aprovação conta como dúvida;
 *  - não dá para saber: anota "incerto: conferir manualmente" e não publica.
 * Nada é decidido antes de ESPERA_MS desde a aprovação ou o reenvio: o POST original ainda pode estar a caminho
 * (fila do limite de chamadas + tempo limite) ou a Meta ainda não listar a resposta.
 *
 * WhatsApp ("envio incerto" da fila AI_REPLY): não há como consultar. Só a marcação da pessoa; nada é reenviado.
 *
 * Toda ação grava governance_events (kind 'aprovacao', target 'ia_envio:<sugestão>'), só ids, sem texto.
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { TIPO_COMENTARIO, commentReplyEnabled, motivoInelegivel, validarResposta } from "./commentReply.js";
import {
  comentariosDasSugestoes, enviarRespostaAprovada, regrasDoComentario, type ComentarioDaSugestao, type Enviar, type Log,
} from "./commentReply.store.js";
import { metaRespondeuDepois, procurarResposta, type Busca, type RespostaListada } from "./envioBusca.js";
import { envioResolverEnabled, marcasDoEnvio, trilha } from "./envioPosse.js";
import { TIPO_WHATSAPP } from "./whatsappPortao.js";
import { PREFIXO_INCERTO, SOURCE_IA, sourceIdDaSugestao, sugestaoDoSourceId } from "./whatsappReply.js";
import type { EscopoCliente, Pode } from "./review.js";
import { chatCursorEnabled, tocarMensagens, travarEscrita } from "../inbox/chatCursor.js";

export { envioResolverEnabled, metaRespondeuDepois, procurarResposta, type Busca, type RespostaListada };

export const ESPERA_MS = 15 * 60_000;
export const NOTA_INCERTO = "incerto: conferir manualmente";
/** sent_reply_id é obrigatório em SENT (CHECK): marcação da pessoa não tem o id da Graph. */
export const ID_CONFERIDO = "conferido-manualmente";

export type ListarRespostas = (clientId: string, commentId: string) => Promise<RespostaListada[]>;

export const listarPelaGraph: ListarRespostas = async (clientId, commentId) => {
  const { listCommentReplies } = await import("../organic/organic.graph.js");
  return listCommentReplies(clientId, commentId);
};

export type Falha = { ok: false; status: number; code: string; error: string };
export type Resolucao = { resultado: "enviada" | "reenviada" | "incerto" | "naoReenviada" | "recusada" | "naoEnviada"; mensagem: string };
export type Saida = { ok: true; valor: Resolucao } | Falha;

const falha = (status: number, code: string, error: string): Falha => ({ ok: false, status, code, error });
const feito = (resultado: Resolucao["resultado"], mensagem: string): Saida => ({ ok: true, valor: { resultado, mensagem } });
const NAO_ENCONTRADA = falha(404, "NOT_FOUND", "Sugestão não encontrada");
const SEM_ACESSO = falha(403, "MODULE_DENIED", "Seu acesso a este cliente não inclui esta sugestão.");
const JA_RESOLVIDO = falha(409, "JA_RESOLVIDO", "Este envio já foi resolvido. Atualize a lista.");
const aguarde = (libera: Date): Falha =>
  falha(409, "AGUARDE", `O envio é recente e ainda pode ser confirmado. Tente depois das ${libera.toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" })}.`);

type Db = PrismaClient;

const liberaEm = (aprovada: Date, ultimoPost: Date | null): Date =>
  new Date(Math.max(aprovada.getTime(), ultimoPost?.getTime() ?? 0) + ESPERA_MS);

const RESPOSTA_DA_META = "a Meta registrou resposta depois da aprovação";

const SELECT_PRESA = {
  id: true, type: true, clientId: true, organizationId: true, igUserId: true, commentId: true, conversationId: true,
  output: true, editedOutput: true, status: true, sendStatus: true, sendError: true, reviewedAt: true, createdAt: true,
} as const;

export type EnvioPendente = {
  id: string;
  tipo: string;
  texto: string;
  aprovadaEm: string;
  /** Antes disso, nenhuma ação (o envio original ainda pode chegar). */
  liberadoEm: string;
  liberado: boolean;
  nota: string | null;
  jaReenviada: boolean;
  /** Só a resposta a comentário pode ser publicada de novo, e só uma vez. */
  podeTentar: boolean;
  comentario?: ComentarioDaSugestao | null;
  conversa?: { id: string; nome: string } | null;
};

export async function listarSemConfirmacao(db: Db, escopo: EscopoCliente, clientId: string, pode: Pode, agora: Date): Promise<EnvioPendente[]> {
  const out: EnvioPendente[] = [];
  if (pode(clientId, TIPO_COMENTARIO)) {
    const rows = await db.aiSuggestion.findMany({
      where: { clientId, client: escopo, type: TIPO_COMENTARIO, sendStatus: "SENDING" },
      orderBy: [{ reviewedAt: "asc" }, { id: "asc" }], take: 100, select: SELECT_PRESA,
    });
    const comentarios = await comentariosDasSugestoes(db, clientId, rows.filter((r) => r.igUserId && r.commentId).map((r) => ({ igUserId: r.igUserId!, commentId: r.commentId! })));
    for (const r of rows) {
      const aprovada = r.reviewedAt ?? r.createdAt;
      const marcas = await marcasDoEnvio(db, r.id);
      const libera = liberaEm(aprovada, marcas.ultimo);
      out.push({
        id: r.id, tipo: r.type, texto: r.editedOutput ?? r.output, aprovadaEm: aprovada.toISOString(), liberadoEm: libera.toISOString(),
        liberado: agora >= libera, nota: r.sendError, jaReenviada: !!marcas.reenvio, podeTentar: commentReplyEnabled(),
        comentario: comentarios.get(`${r.igUserId}:${r.commentId}`) ?? null,
      });
    }
  }
  if (pode(clientId, TIPO_WHATSAPP)) {
    const filas = await db.whatsAppOutbox.findMany({
      where: { clientId, sourceType: SOURCE_IA, status: "FAILED", statusReason: { startsWith: PREFIXO_INCERTO } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 100, select: { sourceId: true, statusReason: true },
    });
    const motivoDe = new Map(filas.map((f) => [sugestaoDoSourceId(f.sourceId) ?? "", f.statusReason]));
    const rows = motivoDe.size
      ? await db.aiSuggestion.findMany({
          where: { id: { in: [...motivoDe.keys()] }, clientId, client: escopo, type: TIPO_WHATSAPP },
          orderBy: [{ reviewedAt: "asc" }, { id: "asc" }], select: SELECT_PRESA,
        })
      : [];
    const convIds = rows.map((r) => r.conversationId).filter((x): x is string => !!x);
    const conversas = convIds.length
      ? new Map((await db.chatConversation.findMany({ where: { clientId, id: { in: convIds } }, select: { id: true, contactName: true } })).map((c) => [c.id, { id: c.id, nome: c.contactName }]))
      : new Map<string, { id: string; nome: string }>();
    for (const r of rows) {
      const aprovada = (r.reviewedAt ?? r.createdAt).toISOString();
      out.push({
        id: r.id, tipo: r.type, texto: r.editedOutput ?? r.output, aprovadaEm: aprovada, liberadoEm: aprovada, liberado: true,
        nota: motivoDe.get(r.id) ?? null, jaReenviada: false, podeTentar: false, conversa: (r.conversationId && conversas.get(r.conversationId)) || null,
      });
    }
  }
  return out;
}

export type DepsResolver = { listar?: ListarRespostas; enviar?: Enviar; agora?: () => Date; log?: Log };

type Presa = Prisma.AiSuggestionGetPayload<{ select: typeof SELECT_PRESA }>;

async function carregar(db: Db, escopo: EscopoCliente, id: string, pode: Pode): Promise<Presa | Falha> {
  const s = await db.aiSuggestion.findFirst({ where: { id, client: escopo }, select: SELECT_PRESA });
  if (!s) return NAO_ENCONTRADA;
  if (!pode(s.clientId, s.type)) return SEM_ACESSO;
  return s;
}

/** SENT + comentário respondido + trilha; só muda se ainda está SENDING. */
async function marcarEnviada(db: Db, s: Presa, p: { userId: string; agora: Date; respostaId: string; enviadaEm: Date; acao: string; motivo: string }): Promise<boolean> {
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM clients WHERE id = ${s.clientId} FOR KEY SHARE`;
    const u = await tx.aiSuggestion.updateMany({
      where: { id: s.id, clientId: s.clientId, sendStatus: "SENDING" },
      data: { sendStatus: "SENT", sentAt: p.enviadaEm, sentReplyId: p.respostaId, sendError: null },
    });
    if (!u.count) return false;
    await tx.organicComment.updateMany({
      where: { clientId: s.clientId, igUserId: s.igUserId!, id: s.commentId!, OR: [{ replyStatus: { not: "ANSWERED" } }, { answeredSource: null }, { answeredSource: { not: "meta" } }] },
      data: { replyStatus: "ANSWERED", answeredAt: p.enviadaEm, answeredSource: "painel", answeredBy: p.userId, updatedAt: p.agora },
    });
    await trilha(tx, { organizationId: s.organizationId, clientId: s.clientId, userId: p.userId, sugestaoId: s.id, acao: p.acao, motivo: p.motivo, agora: p.agora, extra: { respostaId: p.respostaId } });
    return true;
  });
}

async function anotarIncerto(db: Db, s: Presa, userId: string, agora: Date, porque: string): Promise<Saida> {
  const nota = `${NOTA_INCERTO} (${porque})`.slice(0, 500);
  const ok = await db.$transaction(async (tx) => {
    const u = await tx.aiSuggestion.updateMany({ where: { id: s.id, clientId: s.clientId, sendStatus: "SENDING" }, data: { sendError: nota } });
    if (!u.count) return false;
    await trilha(tx, { organizationId: s.organizationId, clientId: s.clientId, userId, sugestaoId: s.id, acao: "incerto", motivo: nota, agora });
    return true;
  });
  return ok ? feito("incerto", `Não foi possível confirmar: ${porque}. Confira no Instagram. Nada foi publicado de novo.`) : JA_RESOLVIDO;
}

export async function tentarDeNovo(db: Db, escopo: EscopoCliente, id: string, userId: string, pode: Pode, d: DepsResolver = {}): Promise<Saida> {
  const agora = (d.agora ?? (() => new Date()))();
  const log: Log = d.log ?? (() => undefined);
  const s = await carregar(db, escopo, id, pode);
  if ("ok" in s) return s;
  if (s.type !== TIPO_COMENTARIO) return falha(409, "SEM_REENVIO", "Esta resposta não pode ser reenviada. Confira no celular e marque o que aconteceu.");
  if (s.sendStatus !== "SENDING" || !s.igUserId || !s.commentId) return JA_RESOLVIDO;
  const aprovada = s.reviewedAt ?? s.createdAt;
  const marcas = await marcasDoEnvio(db, s.id);
  const libera = liberaEm(aprovada, marcas.ultimo);
  if (agora < libera) return aguarde(libera);

  const bruto = s.editedOutput ?? s.output;
  const regras = await regrasDoComentario(db, { organizationId: s.organizationId, clientId: s.clientId, igUserId: s.igUserId, commentId: s.commentId });
  if (!regras) return anotarIncerto(db, s, userId, agora, "o comentário não está mais na base");
  const v = validarResposta(bruto, { origem: "edicao", ...regras });
  const textos = v.ok ? [bruto, v.texto] : [bruto];

  const [cli, loja, locais, usadas, pai] = await Promise.all([
    db.client.findUnique({ where: { id: s.clientId }, select: { status: true, selectedInstagramAccounts: true } }),
    db.organicStore.findUnique({ where: { clientId_igUserId: { clientId: s.clientId, igUserId: s.igUserId } }, select: { data: true } }),
    db.organicComment.findMany({
      where: { clientId: s.clientId, igUserId: s.igUserId, parentId: s.commentId },
      select: { id: true, text: true, userId: true, username: true, postedAt: true },
    }),
    db.aiSuggestion.findMany({
      where: { clientId: s.clientId, commentId: s.commentId, id: { not: s.id }, sentReplyId: { not: null } },
      select: { sentReplyId: true },
    }),
    db.organicComment.findUnique({
      where: { clientId_igUserId_id: { clientId: s.clientId, igUserId: s.igUserId, id: s.commentId } },
      select: { replyStatus: true, answeredSource: true, answeredAt: true },
    }),
  ]);
  const contas = Array.isArray(cli?.selectedInstagramAccounts) ? (cli!.selectedInstagramAccounts as Array<{ id?: unknown; username?: unknown }>) : [];
  const conta = contas.find((c) => c && String(c.id) === s.igUserId);
  if (!conta) return anotarIncerto(db, s, userId, agora, "a conta do Instagram não está mais vinculada ao cliente");
  const nomeLoja = (loja?.data as { username?: unknown } | null)?.username;
  const usuario = (typeof conta.username === "string" && conta.username) || (typeof nomeLoja === "string" && nomeLoja) || null;
  const criterio = { textos, igUserId: s.igUserId, usuario, aprovadaEm: aprovada, usados: new Set(usadas.map((x) => x.sentReplyId!)) };

  // A base local guarda também a resposta publicada e depois apagada, que a Graph já não lista.
  const local = procurarResposta(locais.map((r) => ({ id: r.id, texto: r.text, autorId: r.userId, autorNome: r.username, em: r.postedAt })), criterio);
  let busca: Busca = local;
  if (!("achou" in local)) {
    let remotas: RespostaListada[];
    try {
      remotas = await (d.listar ?? listarPelaGraph)(s.clientId, s.commentId);
    } catch (e) {
      const kind = (e as { kind?: string }).kind ?? "interno";
      log("warn", { ai: "envio_resolver_consulta_falhou", suggestionId: s.id, clientId: s.clientId, kind }, "IA: não foi possível consultar as respostas do comentário");
      const porque = kind === "permission" ? "a Meta não deu permissão para consultar"
        : kind === "rate_limit" ? "limite de chamadas da Meta"
        : kind === "token" ? "o acesso ao Instagram expirou" : "a consulta ao Instagram falhou";
      return anotarIncerto(db, s, userId, agora, porque);
    }
    const remoto = procurarResposta(remotas, criterio);
    busca = "achou" in remoto ? remoto : "incerto" in local ? local : remoto;
  }

  if ("achou" in busca) {
    const ok = await marcarEnviada(db, s, { userId, agora, respostaId: busca.achou.id, enviadaEm: busca.achou.em ?? agora, acao: "achada", motivo: "Resposta já publicada no Instagram: marcada como enviada" });
    return ok ? feito("enviada", "A resposta já estava publicada no Instagram. Marcada como enviada; nada foi publicado de novo.") : JA_RESOLVIDO;
  }
  if ("incerto" in busca) return anotarIncerto(db, s, userId, agora, busca.incerto);
  if (!pai || metaRespondeuDepois(pai, aprovada)) return anotarIncerto(db, s, userId, agora, RESPOSTA_DA_META);
  if (marcas.reenvio) return anotarIncerto(db, s, userId, agora, "já foi reenviada uma vez e não apareceu");
  if (!commentReplyEnabled()) return feito("naoReenviada", "A resposta não está no Instagram, mas a publicação por IA está desligada. Nada foi publicado.");
  if (cli!.status === "CANCELADO") return feito("naoReenviada", "O cliente está cancelado. Nada foi publicado.");
  if (!v.ok) return feito("naoReenviada", `A resposta não está no Instagram, mas o texto não passa mais nas regras: ${v.error} Nada foi publicado.`);

  // Trava do reenvio: linha da sugestão FOR UPDATE e o registro `reenvio` na mesma transação, antes do POST.
  const passo = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM clients WHERE id = ${s.clientId} FOR KEY SHARE`;
    await tx.$queryRaw`SELECT id FROM ai_suggestions WHERE id = ${s.id} FOR UPDATE`;
    const atual = await tx.aiSuggestion.findFirst({ where: { id: s.id, clientId: s.clientId, sendStatus: "SENDING" }, select: { id: true } });
    if (!atual) return "resolvido" as const;
    const atuais = await marcasDoEnvio(tx, s.id);
    // Reenvio já assumido, ou POST iniciado enquanto a consulta acontecia.
    if (atuais.reenvio || agora < liberaEm(aprovada, atuais.ultimo)) return "reenviada" as const;
    const [com] = await tx.$queryRaw<Array<{ parent_id: string | null; from_profile: boolean; hidden: boolean; deleted_at: Date | null; reply_status: string; answered_source: string | null; answered_at: Date | null }>>`
      SELECT parent_id, from_profile, hidden, deleted_at, reply_status, answered_source, answered_at FROM organic_comments
       WHERE client_id = ${s.clientId} AND ig_user_id = ${s.igUserId} AND id = ${s.commentId} FOR SHARE`;
    if (!com || motivoInelegivel({ parentId: com.parent_id, fromProfile: com.from_profile, hidden: com.hidden, deletedAt: com.deleted_at })) return "comentario" as const;
    if (metaRespondeuDepois({ replyStatus: com.reply_status, answeredSource: com.answered_source, answeredAt: com.answered_at }, aprovada)) return "meta" as const;
    await trilha(tx, { organizationId: s.organizationId, clientId: s.clientId, userId, sugestaoId: s.id, acao: "reenvio", motivo: "Resposta não encontrada no Instagram: publicada de novo, uma vez", agora });
    return "enviar" as const;
  });
  if (passo === "resolvido") return JA_RESOLVIDO;
  if (passo === "reenviada") return falha(409, "AGUARDE", "Há uma publicação em andamento para esta resposta. Atualize a lista em alguns minutos.");
  if (passo === "meta") return anotarIncerto(db, s, userId, agora, RESPOSTA_DA_META);
  if (passo === "comentario") return feito("naoReenviada", "O comentário foi apagado ou ocultado. Nada foi publicado.");

  const e = await enviarRespostaAprovada(db, { id: s.id, clientId: s.clientId, igUserId: s.igUserId, commentId: s.commentId, texto: v.texto, usuarioId: userId },
    { enviar: d.enviar, agora: d.agora, log, origem: "reenvio" });
  if (e.ok) return feito("reenviada", "A resposta não estava no Instagram e foi publicada agora.");
  if (e.code === "ENVIO_INCERTO") return anotarIncerto(db, s, userId, agora, "o Instagram não confirmou o reenvio");
  return feito("recusada", e.error);
}

/** A pessoa conferiu fora do sistema e diz o que aconteceu. Nada é enviado. */
export async function marcarConferido(db: Db, escopo: EscopoCliente, id: string, userId: string, pode: Pode, enviado: boolean, d: DepsResolver = {}): Promise<Saida> {
  const agora = (d.agora ?? (() => new Date()))();
  const s = await carregar(db, escopo, id, pode);
  if ("ok" in s) return s;
  const acao = enviado ? "conferido_enviado" : "conferido_nao_enviado";
  const motivo = enviado ? "Conferido manualmente: enviado" : "Conferido manualmente: não enviado";
  const ok = feito(enviado ? "enviada" : "naoEnviada", enviado ? "Marcada como enviada. Nada foi enviado de novo." : "Marcada como não enviada. Nada foi enviado de novo.");

  if (s.type === TIPO_WHATSAPP) return (await marcarWhatsapp(db, s, { userId, agora, enviado, acao, motivo })) ? ok : JA_RESOLVIDO;
  if (s.type !== TIPO_COMENTARIO || s.sendStatus !== "SENDING") return JA_RESOLVIDO;
  const libera = liberaEm(s.reviewedAt ?? s.createdAt, (await marcasDoEnvio(db, s.id)).ultimo);
  if (agora < libera) return aguarde(libera);
  if (enviado) {
    return (await marcarEnviada(db, s, { userId, agora, respostaId: ID_CONFERIDO, enviadaEm: agora, acao, motivo })) ? ok : JA_RESOLVIDO;
  }
  const r = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM ai_suggestions WHERE id = ${s.id} FOR UPDATE`;
    // Reenvio pedido neste meio tempo: o resultado dele ainda pode chegar.
    const agoraLibera = liberaEm(s.reviewedAt ?? s.createdAt, (await marcasDoEnvio(tx, s.id)).ultimo);
    if (agora < agoraLibera) return aguarde(agoraLibera);
    const u = await tx.aiSuggestion.updateMany({ where: { id: s.id, clientId: s.clientId, sendStatus: "SENDING" }, data: { sendStatus: "FAILED", sendError: motivo } });
    if (!u.count) return JA_RESOLVIDO;
    await trilha(tx, { organizationId: s.organizationId, clientId: s.clientId, userId, sugestaoId: s.id, acao, motivo, agora });
    return ok;
  });
  return r;
}

/** Só sai do "envio incerto" (FAILED com o prefixo); a condição vai no UPDATE, então a segunda marcação não faz nada. */
async function marcarWhatsapp(db: Db, s: Presa, p: { userId: string; agora: Date; enviado: boolean; acao: string; motivo: string }): Promise<boolean> {
  return db.$transaction(async (tx) => {
    if (chatCursorEnabled()) await travarEscrita(tx, s.clientId);
    const where = { clientId: s.clientId, sourceType: SOURCE_IA, sourceId: sourceIdDaSugestao(s.id), status: "FAILED", statusReason: { startsWith: PREFIXO_INCERTO } };
    const [fila] = await tx.whatsAppOutbox.findMany({ where, select: { id: true, createdAt: true } });
    if (!fila) return false;
    const status = p.enviado ? "SENT" : "FAILED";
    const statusReason = p.enviado ? null : p.motivo;
    // sentAt = criação da linha (hora aproximada do envio), não a da conferência.
    const u = await tx.whatsAppOutbox.updateMany({ where: { ...where, id: fila.id }, data: { status, statusReason, ...(p.enviado ? { sentAt: fila.createdAt } : {}) } });
    if (!u.count) return false;
    const msgs = await tx.chatMessage.findMany({ where: { outboxId: fila.id }, select: { id: true } });
    await tx.chatMessage.updateMany({ where: { outboxId: fila.id }, data: { status, statusReason } });
    if (chatCursorEnabled()) await tocarMensagens(tx, { ids: msgs.map((m) => m.id) });
    await trilha(tx, { organizationId: s.organizationId, clientId: s.clientId, userId: p.userId, sugestaoId: s.id, acao: p.acao, motivo: p.motivo, agora: p.agora });
    return true;
  });
}
