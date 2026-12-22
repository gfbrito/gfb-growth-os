/**
 * 6.8/2: banco e fila da sugestão de resposta da IA no WhatsApp (parte pura em whatsappReply.ts).
 *
 * Gerar (`gerarSugestaoWhatsapp`): o portão da 6.8/1 (`conferirParaSugerir`) decide antes de qualquer chamada e devolve
 * os motivos em texto; depois, uma sugestão pendente por conversa (consulta e índice único), nenhum envio da IA em
 * curso na conversa, teto por conversa por dia e base do cliente com item ativo. As últimas mensagens vão à IA como
 * dado (buildWhatsappAiContext: máscara da 6.4, delimitadas e escapadas), pelo cliente da 6.2 (custo e teto da 6.3).
 * A saída passa pelo validador da 6.7 (canal whatsapp) antes de virar linha PENDING.
 *
 * Aprovar (review.ts chama `enviarAprovadaSobTrava` dentro da transação da decisão): `conferirEnvioSobTrava` de novo
 * (travas na ordem da 6.8/1), a regra do responsável da conversa (2.1b), a mensagem da IA (sender AI) gravada por
 * `gravarMensagemIa` com o texto lido da sugestão travada, e a linha da fila (AI_REPLY, CONTACT, validade curta) com
 * esse mesmo texto. Tudo na mesma transação: se o portão recusa, nada é aprovado nem gravado.
 *
 * Despacho (`reconferirRespostaIa`, chamado pelo executor da fila antes de alugar a linha): relê o portão inteiro
 * (supressão direta, sem depender de WHATSAPP_SUPPRESSIONS_ENABLED; SAIR pendente; número protegido;
 * janela; freio; chave), e o telefone da linha tem de ser o da conversa.
 */
import { Prisma, type PrismaClient } from "@prisma/client";
import { genId } from "../../services/db.js";
import { contactKey } from "../../utils/phone.js";
import { AiError } from "./client.js";
import { AiContextError, buildWhatsappAiContext, toAiRequest, type WhatsappContextMessage } from "./context.js";
import { validarResposta } from "./commentReply.js";
import { readKnowledgeMaxChars } from "./knowledge.js";
import { carregarBaseParaContexto } from "./knowledge.store.js";
import type { AiRun } from "./qualify.fila.js";
import { conferirEnvioSobTrava, conferirParaSugerir, gravarMensagemIa, type AlvoConversa } from "./whatsappPortao.store.js";
import { numeroProtegido, whatsappSuggestPrereqsFaltando, type Recusa } from "./whatsappPortao.js";
import { MOTIVO_EMISSOR_NAO_VERIFICADO, emissorEmCache, verificarEmissor } from "./whatsappEmissor.js";
import {
  MOTIVO_PRECISA_MODELO, TEXTO_SEM_MODELO, decidirSaida, modeloConfigurado, modeloForaJanelaEnabled, montarModeloIa,
  type ModeloLinhaIa, type ModeloMontado,
} from "./whatsappModelo.js";
import {
  UTILITY_TEMPLATE_MEDIA_TYPE, parseUtilityTemplatePayload, serializeUtilityTemplatePayload, utilityTemplateSendEnabled,
} from "../whatsapp/utilityTemplateOutbox.js";
import {
  CONVERSA_MAX, MARCA_DESPACHO_IA, MAX_TOKENS_SAIDA_WA, MENSAGEM_MAX, MENSAGENS_LIDAS, SOURCE_IA, SYSTEM_WHATSAPP, TIPO_WHATSAPP, VALIDADE_FILA_IA_MS,
  estadoEnvio, resumoEntradaWhatsapp, sourceIdDaSugestao, sugestaoDoSourceId, type WhatsappReplyConfig,
} from "./whatsappReply.js";
import { outboxPriorityData } from "../whatsapp/outboxPriority.js";
import { chatIdentityEnabled, colunasMensagem, marcarSaida } from "../whatsapp/chatIdentity.js";
import { chatCursorEnabled, tocarConversas, tocarMensagens } from "../inbox/chatCursor.js";
import { conferirEnvio } from "../inbox/responsavel.js";
import { contactHash } from "../channels/suppressions.js";
import { travar } from "../whatsapp/descadastroConfirmacao.js";
import { travarClienteEContato } from "../whatsapp/travaContato.js";
import { conflitoDeExclusao } from "../crm/privacy.service.js";

type Db = PrismaClient;
type Tx = Prisma.TransactionClient;
type Sql = Pick<PrismaClient, "$queryRaw" | "$executeRaw">;

export type FalhaWhatsapp = { ok: false; status: number; code: string; error: string; extra?: Record<string, unknown> };
export type Log = (level: "info" | "warn" | "error", fields: Record<string, unknown>, msg: string) => void;

const falha = (status: number, code: string, error: string, extra?: Record<string, unknown>): FalhaWhatsapp =>
  ({ ok: false, status, code, error, ...(extra ? { extra } : {}) });

/** Base crua (título e conteúdo dos itens ativos) para o validador: os links da resposta só podem ser os da base. */
export async function baseDaConversa(db: Pick<PrismaClient, "$queryRaw">, a: { organizationId: string; clientId: string }): Promise<string[]> {
  const itens = await carregarBaseParaContexto(db, a);
  return itens.flatMap((i) => [i.title, i.content]);
}

/** Valida o texto da resposta no WhatsApp (geração, edição e aprovação): o mesmo validador da 6.7, canal whatsapp. */
export function validarRespostaWhatsapp(texto: string, origem: "ia" | "edicao", base: readonly string[]) {
  return validarResposta(texto, { origem, base, mencoesPermitidas: [], canal: "whatsapp" });
}

/** Envio da IA desta conversa ainda na fila (PENDING, RETRY ou SENDING)? */
async function envioEmCurso(db: Pick<PrismaClient, "$queryRaw">, a: AlvoConversa): Promise<boolean> {
  const [r] = await db.$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM whatsapp_outbox o
    WHERE o.client_id = ${a.clientId} AND o.source_type = ${SOURCE_IA} AND o.status IN ('PENDING', 'RETRY', 'SENDING')
      AND o.source_id IN (
        SELECT 'ia:' || s.id FROM ai_suggestions s
        WHERE s.client_id = ${a.clientId} AND s.organization_id = ${a.organizationId} AND s.conversation_id = ${a.conversationId})`;
  return (r?.n ?? 0) > 0;
}

export type ModeloDaConversa =
  | { ok: true; channelAccountId: string; nome: string; idioma: string; linha: ModeloLinhaIa; montado: Extract<ModeloMontado, { ok: true }> }
  | { ok: false; motivo: string };

/**
 * 6.8/3: o modelo para a resposta fora da janela. Só na conta oficial (Cloud API) da própria conversa, ativa, do mesmo
 * cliente e organização e conectada; só o modelo configurado (AI_WHATSAPP_OUTSIDE_WINDOW_TEMPLATE), e só com a fila de
 * modelo ligada (WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED). Leitura simples, sem trava. Sem texto (geração), confere só o
 * modelo; com texto (aprovação), monta e confere as variáveis.
 */
export async function modeloDaConversa(db: Pick<PrismaClient, "$queryRaw">, a: AlvoConversa, texto: string | null): Promise<ModeloDaConversa> {
  if (!utilityTemplateSendEnabled()) return { ok: false, motivo: "envio por modelo desligado (WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED)" };
  const cfg = modeloConfigurado();
  if (!cfg) return { ok: false, motivo: "nenhum modelo configurado para a resposta da IA fora da janela" };
  const [conta] = await db.$queryRaw<Array<{ channel_account_id: string; cloud_id: string; external_id: string }>>`
    SELECT ca.id AS channel_account_id, wa.id AS cloud_id, ca.external_id
    FROM chat_conversations c
    JOIN channel_accounts ca ON ca.id = c.number_id
    JOIN whatsapp_cloud_accounts wa ON wa.channel_account_id = ca.id
    WHERE c.id = ${a.conversationId} AND c.client_id = ${a.clientId}
      AND ca.channel = 'whatsapp' AND ca.status = 'active' AND ca.scope = 'CLIENT'
      AND ca.client_id = ${a.clientId} AND ca.organization_id = ${a.organizationId} AND wa.status = 'CONNECTED'`;
  if (!conta) return { ok: false, motivo: "a conversa não é de um número oficial conectado" };
  const emissor = emissorOficial(conta.channel_account_id, conta.external_id);
  if (emissor) return { ok: false, motivo: emissor };
  const [t] = await db.$queryRaw<Array<{ name: string; language: string; category: string; status: string; missing_since: Date | null; components: unknown; parameter_spec: unknown }>>`
    SELECT name, language, category, status, missing_since, components, parameter_spec FROM whatsapp_templates
    WHERE whatsapp_cloud_account_id = ${conta.cloud_id} AND name = ${cfg.nome} AND language = ${cfg.idioma}
      AND organization_id = ${a.organizationId} AND client_id = ${a.clientId}`;
  const linha: ModeloLinhaIa | null = t
    ? { name: t.name, language: t.language, category: t.category, status: t.status, missingSince: t.missing_since, components: t.components, parameterSpec: t.parameter_spec }
    : null;
  const montado = montarModeloIa(linha, texto);
  if (!montado.ok || !linha) return { ok: false, motivo: montado.ok ? "modelo não sincronizado" : montado.motivo };
  return { ok: true, channelAccountId: conta.channel_account_id, nome: cfg.nome, idioma: cfg.idioma, linha, montado };
}

/**
 * B2 das revisões da 6.8/3: o número oficial só manda por modelo com o telefone verificado na Meta (cache de
 * whatsappEmissor.ts, nunca rede aqui) e não protegido. Sem verificação válida: recusa (falha fechada).
 */
export { MOTIVO_EMISSOR_NAO_VERIFICADO };
export const MOTIVO_EMISSOR_PROTEGIDO = "número protegido: o Growth OS nunca manda mensagem por ele";
function emissorOficial(channelAccountId: string, phoneNumberId: string): string | null {
  const fone = emissorEmCache(channelAccountId, phoneNumberId);
  if (!fone) return MOTIVO_EMISSOR_NAO_VERIFICADO;
  return numeroProtegido(fone) ? MOTIVO_EMISSOR_PROTEGIDO : null;
}

/**
 * Fora das travas: verifica na Meta (com cache) o telefone da conta oficial da conversa, para a preparação e a fronteira
 * acharem o cache. Não decide nada; erro vira "não verificado" lá na frente.
 */
export async function verificarEmissorDaConversa(db: Db, a: AlvoConversa): Promise<void> {
  if (!modeloForaJanelaEnabled()) return;
  const [c] = await db.$queryRaw<Array<{ number_id: string | null }>>`
    SELECT c.number_id FROM chat_conversations c
    JOIN whatsapp_cloud_accounts wa ON wa.channel_account_id = c.number_id
    WHERE c.id = ${a.conversationId} AND c.client_id = ${a.clientId}`;
  if (c?.number_id) await verificarEmissor(db, c.number_id).catch(() => null);
}

/** Lida em processo: a mesma conversa não é gerada duas vezes ao mesmo tempo (o índice único segura entre processos). */
const gerando = new Set<string>();

export type DepsGerar = {
  run: AiRun;
  key: Buffer;
  config: WhatsappReplyConfig;
  agora?: () => Date;
  knowledgeMaxChars?: number;
  log?: Log;
  /** Só para teste (B2 da revisão): roda dentro da transação de gravação, depois das travas cliente, lead e conversa. */
  aposTravas?: (tx: Prisma.TransactionClient) => Promise<void>;
};

/** Tentativas da gravação da sugestão já paga (deadlock, serialização ou vínculo da conversa mudado no meio). */
export const GRAVAR_TENTATIVAS = 3;

export type SugestaoGerada = { id: string; texto: string; criadaEm: string };

export async function gerarSugestaoWhatsapp(db: Db, d: DepsGerar, a: AlvoConversa): Promise<{ ok: true; sugestao: SugestaoGerada } | FalhaWhatsapp> {
  const agora = (d.agora ?? (() => new Date()))();
  const log: Log = d.log ?? (() => undefined);
  // 1. Portão da 6.8/1, antes de qualquer chamada.
  await verificarEmissorDaConversa(db, a);
  const conf = await conferirParaSugerir(db, a, agora);
  if (!conf.conversa) return falha(404, "NOT_FOUND", "Conversa não encontrada.");
  if (!conf.veredito.ok) {
    const v = conf.veredito;
    // 6.8/3: fora da janela, com a chave ligada e a janela como único motivo, a IA só sugere se há modelo adequado
    // (a resposta vai sair dentro dele). Sem modelo, recusa antes de gastar a chamada.
    const ligada = v.soModelo && modeloForaJanelaEnabled();
    const modelo = ligada ? await modeloDaConversa(db, a, null) : null;
    if (!modelo?.ok) {
      return falha(v.code === "NOT_FOUND" ? 404 : 409, v.code, ligada ? TEXTO_SEM_MODELO : v.motivo, { recusas: v.recusas, soModelo: v.soModelo });
    }
  }
  // 2. Uma pendente por conversa; nada da IA em curso na fila; teto por dia.
  const doAlvo = { organizationId: a.organizationId, clientId: a.clientId, conversationId: a.conversationId };
  const aberta = await db.aiSuggestion.findFirst({ where: { ...doAlvo, status: "PENDING" }, select: { id: true } });
  if (aberta) return falha(409, "PENDING_EXISTS", "Esta conversa já tem uma sugestão esperando aprovação.", { sugestaoId: aberta.id });
  if (await envioEmCurso(db, a)) {
    return falha(409, "SENDING", "A resposta aprovada desta conversa ainda está sendo enviada. Espere o resultado antes de pedir outra.");
  }
  const recentes = await db.aiSuggestion.count({ where: { ...doAlvo, createdAt: { gt: new Date(agora.getTime() - 24 * 3_600_000) } } });
  if (recentes >= d.config.maxPorConversaDia) {
    return falha(429, "LIMITE", `Esta conversa já teve ${recentes} sugestões nas últimas 24 horas. Responda pela caixa ou espere.`);
  }

  const chave = `${a.clientId}:${a.conversationId}`;
  if (gerando.has(chave)) return falha(409, "EM_ANDAMENTO", "A sugestão desta conversa já está sendo gerada.");
  gerando.add(chave);
  try {
    const itens = await carregarBaseParaContexto(db, a);
    if (!itens.length) return semBase();
    const [conv] = await db.$queryRaw<Array<{ lead_id: string | null; contact_name: string }>>`
      SELECT lead_id, contact_name FROM chat_conversations WHERE id = ${a.conversationId} AND client_id = ${a.clientId}`;
    if (!conv) return falha(404, "NOT_FOUND", "Conversa não encontrada.");
    const linhas = await db.$queryRaw<Array<{ sender: string; text: string }>>`
      SELECT sender, text FROM chat_messages WHERE conversation_id = ${a.conversationId}
      ORDER BY created_at DESC, id DESC LIMIT ${MENSAGENS_LIDAS}`;
    const mensagens: WhatsappContextMessage[] = linhas.reverse()
      .filter((m) => typeof m.text === "string" && m.text.trim())
      .map((m) => ({ from: m.sender === "CONTACT" ? "contato" : "empresa", text: m.text }));
    if (!mensagens.some((m) => m.from === "contato")) return falha(409, "SEM_MENSAGEM", "Não há mensagem do contato para responder nesta conversa.");
    let ctx;
    try {
      ctx = buildWhatsappAiContext({
        clientId: a.clientId, conversationId: a.conversationId, leadId: conv.lead_id, contactName: conv.contact_name, messages: mensagens,
        knowledge: { items: itens, maxChars: d.knowledgeMaxChars ?? readKnowledgeMaxChars() },
        maxMessageChars: MENSAGEM_MAX, maxConversationChars: CONVERSA_MAX,
      }, { key: d.key }).ctx;
    } catch (e) {
      if (e instanceof AiContextError && e.code === "NO_KNOWLEDGE") return semBase();
      if (e instanceof AiContextError) return falha(409, "NOT_READY", "A IA não está pronta para este pedido (configuração do contexto).");
      throw e;
    }
    const req = toAiRequest(ctx, {
      organizationId: a.organizationId, clientId: a.clientId, system: SYSTEM_WHATSAPP, maxTokens: MAX_TOKENS_SAIDA_WA,
      ...(d.config.model ? { model: d.config.model } : {}),
      // Uma tentativa HTTP: tempo limite pode ter sido cobrado; a agência pede de novo se quiser.
      maxRetries: 0,
    });
    const ids = { clientId: a.clientId, conversationId: a.conversationId };
    let res: Awaited<ReturnType<AiRun>>;
    try {
      res = await d.run(req);
    } catch (e) {
      log("warn", { ai: "whatsapp_reply_erro", code: e instanceof AiError ? e.code : "UNKNOWN", ...ids }, "IA: sugestão de resposta no WhatsApp sem resposta");
      return erroDaIa(e);
    }
    const v = validarRespostaWhatsapp(res.text, "ia", itens.flatMap((i) => [i.title, i.content]));
    if (!v.ok) {
      // Resposta paga e fora das regras: nada é gravado em ai_suggestions; o custo já está em ai_usage (6.3).
      log("warn", { ai: "whatsapp_reply_saida_invalida", motivo: v.code, ...ids, outputTokens: res.usage.outputTokens }, "IA: sugestão de resposta no WhatsApp recusada pela validação");
      return v.code === "SEM_SUGESTAO"
        ? falha(422, "NO_SUGGESTION", v.error)
        : falha(422, "INVALID_OUTPUT", `A sugestão da IA saiu fora das regras e não foi guardada: ${v.error}`, { motivo: v.code });
    }
    const inputTokens = res.usage.inputTokens + res.usage.cacheReadTokens + res.usage.cacheWriteTokens;
    // B2 da revisão: ordem canônica cliente, lead, resto (a mesma da exclusão do titular, privacy.service.ts). O lead é
    // lido sem trava, travado, e a conversa só é travada e relida depois; vínculo mudado no meio refaz a gravação.
    // Deadlock ou serialização também refazem (a resposta paga fica em memória); esgotadas as tentativas, a sugestão
    // se perde (o custo já está em ai_usage) e o log diz por quê.
    const MUDOU = Symbol("mudou");
    const gravar = () => db.$transaction(async (tx) => {
      const c = await tx.$queryRaw<Array<{ status: string }>>`SELECT status FROM clients WHERE id = ${a.clientId} AND organization_id = ${a.organizationId} FOR KEY SHARE`;
      if (!c.length || c[0].status === "CANCELADO") return falha(409, "CANCELADO", "Cliente cancelado: a sugestão não foi guardada.");
      const [antes] = await tx.$queryRaw<Array<{ lead_id: string | null }>>`
        SELECT lead_id FROM chat_conversations WHERE id = ${a.conversationId} AND client_id = ${a.clientId}`;
      if (!antes) return falha(404, "NOT_FOUND", "Conversa não encontrada.");
      if (antes.lead_id) {
        const l = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM leads WHERE id = ${antes.lead_id} AND client_id = ${a.clientId} FOR KEY SHARE`;
        if (!l.length) return MUDOU;
      }
      const [viva] = await tx.$queryRaw<Array<{ lead_id: string | null }>>`
        SELECT lead_id FROM chat_conversations WHERE id = ${a.conversationId} AND client_id = ${a.clientId} FOR KEY SHARE`;
      if (!viva) return falha(404, "NOT_FOUND", "Conversa não encontrada.");
      if (viva.lead_id !== antes.lead_id) return MUDOU;
      if (d.aposTravas) await d.aposTravas(tx);
      const s = await tx.aiSuggestion.create({
        data: {
          organizationId: a.organizationId, clientId: a.clientId, conversationId: a.conversationId, leadId: viva.lead_id, type: TIPO_WHATSAPP,
          inputSummary: resumoEntradaWhatsapp(ctx, { conversationId: a.conversationId, mensagens: mensagens.length }),
          output: v.texto, model: res.model, inputTokens, outputTokens: res.usage.outputTokens, costUsd: res.costUsd, status: "PENDING",
        },
        select: { id: true, createdAt: true },
      });
      return { ok: true as const, sugestao: { id: s.id, texto: v.texto, criadaEm: s.createdAt.toISOString() } };
    }, { timeout: 15_000, maxWait: 15_000 });
    for (let tentativa = 1; ; tentativa++) {
      let r: Awaited<ReturnType<typeof gravar>>;
      try {
        r = await gravar();
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
          return falha(409, "PENDING_EXISTS", "Esta conversa já tem uma sugestão esperando aprovação.");
        }
        const conflito = conflitoDeExclusao(e);
        if (!conflito) throw e;
        log("warn", { ai: "whatsapp_reply_conflito", codigo: conflito, tentativa, ...ids }, "IA: conflito ao gravar a sugestão de resposta no WhatsApp");
        if (tentativa >= GRAVAR_TENTATIVAS) return falha(409, "CONFLITO", "A conversa mudou enquanto a IA escrevia e a sugestão não foi guardada. Peça de novo.");
        continue;
      }
      if (r === MUDOU) {
        if (tentativa >= GRAVAR_TENTATIVAS) return falha(409, "CONFLITO", "A conversa mudou enquanto a IA escrevia e a sugestão não foi guardada. Peça de novo.");
        continue;
      }
      if (r.ok) log("info", { ai: "whatsapp_reply_feito", ...ids, suggestionId: r.sugestao.id }, "IA: sugestão de resposta no WhatsApp gravada");
      return r;
    }
  } finally {
    gerando.delete(chave);
  }
}

const semBase = (): FalhaWhatsapp => falha(409, "NO_KNOWLEDGE", "Este cliente não tem base de conhecimento ativa. Sem base, a IA não sugere resposta: cadastre a base antes.");

function erroDaIa(e: unknown): FalhaWhatsapp {
  if (e instanceof AiError) {
    if (e.code === "BUDGET") return falha(409, "BUDGET", e.motivo ? `IA recusada pelo teto de gasto: ${e.motivo}` : "IA recusada pelo teto de gasto.");
    if (e.code === "PAUSED") return falha(409, "PAUSED", "A IA está pausada pela agência.");
    if (e.code === "DISABLED") return falha(409, "NOT_READY", "A IA está desligada.");
  }
  return falha(502, "AI_ERROR", "A IA não respondeu. Tente de novo em alguns minutos.");
}

/** O portão recusou o envio sob trava: a transação da aprovação desfaz tudo (a sugestão continua pendente). */
export class RecusaEnvioIa extends Error {
  constructor(readonly code: string, readonly motivo: string, readonly recusas: Recusa[]) {
    super(motivo);
    this.name = "RecusaEnvioIa";
  }
}

const horaBr = (d: Date): string => d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });

/** Como a resposta aprovada saiu da aprovação: na fila como texto, na fila dentro do modelo, ou marcada sem envio. */
export type EnvioAprovada =
  | { via: "texto"; mensagemId: string; outboxId: string }
  | { via: "modelo"; mensagemId: string; outboxId: string; modelo: string };

/**
 * Dentro da transação da aprovação, depois de gravar APPROVED ou EDITED: confere o portão sob trava, grava a mensagem
 * da IA (texto da sugestão travada) e a linha da fila com o mesmo texto. Lança RecusaEnvioIa ou EnvioBloqueado (2.1b)
 * para desfazer a aprovação.
 *
 * 6.8/3 (chave AI_WHATSAPP_OUTSIDE_WINDOW_ENABLED): fora da janela, com a janela como único motivo, a resposta nunca vai
 * como texto livre. Com modelo adequado, a linha da fila é de modelo (TEMPLATE, conta oficial da conversa) com o texto
 * aprovado na variável; a conversa mostra o corpo do modelo preenchido. Sem modelo adequado, recusa com a marca "fora da
 * janela: precisa de modelo" (RecusaEnvioIa): a aprovação é desfeita, nada vai para a fila e a sugestão continua
 * pendente, para ser aprovada depois sem gerar outra (B3 da revisão).
 */
export async function enviarAprovadaSobTrava(
  tx: Tx, a: AlvoConversa & { sugestaoId: string; aprovadoPor: string; agora: Date },
): Promise<EnvioAprovada> {
  const conf = await conferirEnvioSobTrava(tx, a, a.agora);
  if (!conf.conversa) throw new RecusaEnvioIa("NOT_FOUND", "A conversa não existe mais. Rejeite esta sugestão.", []);
  const ligada = modeloForaJanelaEnabled();
  // O modelo só é procurado quando a janela é o único motivo; o texto vem da sugestão já travada pelo portão.
  let modelo: ModeloDaConversa | null = null;
  if (!conf.veredito.ok && conf.veredito.soModelo && ligada) {
    const [s] = await tx.$queryRaw<Array<{ texto: string }>>`
      SELECT COALESCE(edited_output, output) AS texto FROM ai_suggestions WHERE id = ${a.sugestaoId} AND client_id = ${a.clientId}`;
    modelo = await modeloDaConversa(tx, a, s?.texto ?? "");
  }
  const saida = decidirSaida(conf.veredito, ligada, !!modelo?.ok);
  if (saida.via === "recusa") throw new RecusaEnvioIa(saida.code, saida.motivo, saida.recusas);
  // B3 da revisão da 6.8/3: sem modelo adequado agora (pausado, fora de sincronia, texto que não cabe...), a aprovação é
  // desfeita e a sugestão continua pendente: dá para aprovar depois (modelo de volta, texto encurtado) sem gerar outra.
  if (saida.via === "precisaModelo") {
    const detalhe = modelo && !modelo.ok ? ` (${modelo.motivo})` : "";
    throw new RecusaEnvioIa("FORA_DA_JANELA", `Fora da janela de 24 horas: precisa de modelo aprovado${detalhe}.`, conf.veredito.ok ? [] : conf.veredito.recusas);
  }
  // 2.1b: conversa assumida por outra pessoa não recebe mensagem de quem aprova (chave desligada: não confere).
  await conferirEnvio(tx, a.conversationId, a.clientId, a.aprovadoPor);
  const conv = await tx.chatConversation.findUnique({
    where: { id: a.conversationId },
    select: { phone: true, contactPhone: true, chipKey: true, contactName: true, numberId: true },
  });
  const fone = (conv?.phone || conv?.contactPhone || "").replace(/\D/g, "");
  if (!conv || fone.length < 10) throw new RecusaEnvioIa("SEM_CONTATO", "Conversa sem telefone válido.", []);
  const colunas = chatIdentityEnabled() ? colunasMensagem({ direction: "OUT", origin: "PANEL", clientId: a.clientId, numberId: conv.numberId }) : {};
  const base = { id: genId("cmsg"), conversationId: a.conversationId, clientId: a.clientId, sugestaoId: a.sugestaoId, aprovadoPor: a.aprovadoPor, colunas };

  const outboxId = genId("wob");
  let fila: { texto: string; modelo: Extract<ModeloDaConversa, { ok: true }> | null };
  let msg;
  if (saida.via === "modelo") {
    const m = modelo as Extract<ModeloDaConversa, { ok: true }>;
    // A mensagem é o corpo do modelo preenchido com o texto da sugestão travada (montado de novo aqui, pelo mesmo texto).
    let montado: Extract<ModeloMontado, { ok: true }> | null = null;
    msg = await gravarMensagemIa(tx, {
      ...base, status: "QUEUED", outboxId,
      montar: (texto) => {
        const r = montarModeloIa(m.linha, texto);
        if (!r.ok) throw new RecusaEnvioIa("FORA_DA_JANELA", `${MOTIVO_PRECISA_MODELO}: ${r.motivo}`, []);
        montado = r;
        return r.corpo;
      },
    });
    const pronto = montado as Extract<ModeloMontado, { ok: true }> | null;
    if (!pronto) throw new RecusaEnvioIa("FORA_DA_JANELA", MOTIVO_PRECISA_MODELO, []);
    fila = {
      texto: serializeUtilityTemplatePayload({ templateName: m.nome, languageCode: m.idioma, components: pronto.components }),
      modelo: m,
    };
  } else {
    msg = await gravarMensagemIa(tx, { ...base, status: "QUEUED", outboxId });
    fila = { texto: msg.text, modelo: null };
  }
  await tx.whatsAppOutbox.create({
    data: {
      id: outboxId,
      clientId: a.clientId,
      // Modelo: sai pela conta oficial da conversa (Cloud API), sem chip. Texto: pelo chip da conversa, como na 6.8/2.
      instanceKey: fila.modelo ? null : conv.chipKey || null,
      ...(fila.modelo ? { channelAccountId: fila.modelo.channelAccountId, mediaType: UTILITY_TEMPLATE_MEDIA_TYPE } : {}),
      sourceType: SOURCE_IA,
      ...outboxPriorityData(SOURCE_IA),
      // Única por sugestão (chave única da fila): a mesma sugestão nunca vira duas linhas.
      sourceId: sourceIdDaSugestao(a.sugestaoId),
      recipient: fone,
      recipientKind: "CONTACT",
      recipientName: conv.contactName,
      text: fila.texto,
      expiresAt: new Date(a.agora.getTime() + VALIDADE_FILA_IA_MS),
      createdByUserId: a.aprovadoPor,
    },
  });
  await tx.chatConversation.update({ where: { id: a.conversationId }, data: { lastMessage: msg.text.slice(0, 200), lastMessageTime: horaBr(msg.createdAt) } });
  if (chatIdentityEnabled()) await marcarSaida(tx, a.conversationId, msg.createdAt);
  if (chatCursorEnabled()) {
    await tocarMensagens(tx, { ids: [msg.id] });
    await tocarConversas(tx, a.clientId, [a.conversationId]);
  }
  return fila.modelo
    ? { via: "modelo", mensagemId: msg.id, outboxId, modelo: fila.modelo.nome }
    : { via: "texto", mensagemId: msg.id, outboxId };
}

/** Linha da fila que a reconferência lê: a de modelo (6.8/3) tem mediaType TEMPLATE e a conta oficial. */
export type LinhaIa = { clientId: string; sourceId: string; recipient: string; text?: string; mediaType?: string | null; channelAccountId?: string | null };

/**
 * Despacho (condição 2 da revisão da 6.8/1): antes de alugar a linha AI_REPLY, relê o portão inteiro sem trava (o
 * mesmo `conferirParaSugerir`) e confere que a sugestão de origem segue aprovada e que o telefone da linha é o da
 * conversa. Devolve o motivo da recusa em texto, ou null se pode enviar.
 *
 * 6.8/3: linha de texto com a janela fechada não sai (com a chave ligada, o motivo é a marca "fora da janela: precisa de
 * modelo"). Linha de modelo: a janela fechada não recusa, mas qualquer outro motivo sim; a chave tem de estar ligada, a
 * conta da linha tem de ser a conta oficial da conversa e o modelo da linha tem de continuar aprovado e adequado.
 */
export async function reconferirRespostaIa(row: LinhaIa, now: Date, db: Sql): Promise<string | null> {
  const id = sugestaoDoSourceId(row.sourceId);
  if (!id) return "a sugestão de origem não foi achada";
  const [s] = await db.$queryRaw<Array<{ organization_id: string; conversation_id: string | null; status: string; reviewed_by_id: string | null; type: string }>>`
    SELECT organization_id, conversation_id, status, reviewed_by_id, type FROM ai_suggestions WHERE id = ${id} AND client_id = ${row.clientId}`;
  if (!s || !s.conversation_id || s.type !== TIPO_WHATSAPP || (s.status !== "APPROVED" && s.status !== "EDITED") || !s.reviewed_by_id) {
    return "a sugestão de origem não está aprovada";
  }
  const alvo = { organizationId: s.organization_id, clientId: row.clientId, conversationId: s.conversation_id };
  const r = await conferirParaSugerir(db, alvo, now);
  if (!r.conversa) return "a conversa não existe mais";
  const porModelo = row.mediaType === UTILITY_TEMPLATE_MEDIA_TYPE;
  const ligada = modeloForaJanelaEnabled();
  if (!r.veredito.ok) {
    if (!r.veredito.soModelo) return r.veredito.motivo;
    // Só a janela fechada: texto livre nunca; modelo segue para as conferências dele.
    if (!porModelo) return ligada ? MOTIVO_PRECISA_MODELO : r.veredito.motivo;
  }
  if (porModelo) {
    if (!ligada) return "resposta da IA por modelo desligada (AI_WHATSAPP_OUTSIDE_WINDOW_ENABLED)";
    const motivo = await modeloDaLinha(db, alvo, row, r.numeroConversa ?? null);
    if (motivo) return motivo;
  }
  const k = contactKey(row.recipient);
  if (!k || k !== contactKey(r.fatos.telefoneContato ?? "")) return "o telefone da conversa mudou";
  return null;
}

/**
 * Antes do claim (sem trava): verifica na Meta, com cache, o telefone da conta oficial da linha de modelo e reconfere.
 * É a reconferência padrão do executor; a fronteira (`marcarDespachoIa`) só lê o cache.
 */
export async function reconferirRespostaIaAntesDoClaim(row: LinhaIa, now: Date, db: Db): Promise<string | null> {
  if (row.mediaType === UTILITY_TEMPLATE_MEDIA_TYPE && row.channelAccountId && modeloForaJanelaEnabled()) {
    await verificarEmissor(db, row.channelAccountId).catch(() => null);
  }
  return reconferirRespostaIa(row, now, db);
}

/** 6.8/3: a linha de modelo ainda pode sair? Conta oficial da conversa e o modelo da linha aprovado e adequado. */
async function modeloDaLinha(db: Sql, a: AlvoConversa, row: LinhaIa, numeroConversa: string | null): Promise<string | null> {
  if (!row.channelAccountId || row.channelAccountId !== numeroConversa) return "a conta oficial da conversa mudou";
  const p = parseUtilityTemplatePayload(row.text ?? "");
  if (!p) return "dados do modelo na fila inválidos";
  const [t] = await db.$queryRaw<Array<{ name: string; language: string; category: string; status: string; missing_since: Date | null; components: unknown; parameter_spec: unknown; external_id: string }>>`
    SELECT t.name, t.language, t.category, t.status, t.missing_since, t.components, t.parameter_spec, ca.external_id
    FROM whatsapp_templates t
    JOIN whatsapp_cloud_accounts wa ON wa.id = t.whatsapp_cloud_account_id
    JOIN channel_accounts ca ON ca.id = wa.channel_account_id
    WHERE wa.channel_account_id = ${row.channelAccountId} AND t.name = ${p.templateName} AND t.language = ${p.languageCode}
      AND t.organization_id = ${a.organizationId} AND t.client_id = ${a.clientId}
      AND ca.status = 'active' AND ca.scope = 'CLIENT' AND ca.client_id = ${a.clientId} AND wa.status = 'CONNECTED'`;
  const emissor = t ? emissorOficial(row.channelAccountId, t.external_id) : null;
  if (emissor) return emissor;
  const m = montarModeloIa(t ? { name: t.name, language: t.language, category: t.category, status: t.status, missingSince: t.missing_since, components: t.components, parameterSpec: t.parameter_spec } : null, null);
  return m.ok ? null : m.motivo;
}

/** B1 da revisão da 6.8/3: o despacho demorou além do aluguel; a linha é cancelada sem envio. */
export const ALUGUEL_VENCIDO = "o despacho demorou além do aluguel da fila";

export type Despacho = { acao: "enviar" } | { acao: "cancelada"; motivo: string } | { acao: "sumiu" };

/**
 * N1 da revisão: fronteira do despacho, depois da vaga do chip e do claim, imediatamente antes do gateway. Numa transação,
 * com as mesmas travas consultivas do descadastro (cliente e organização), relê o portão inteiro (supressão, SAIR
 * pendente, opt-out do lead, janela, freio) e: recusado, marca a linha CANCELED; liberado, grava a marca de despacho
 * (MARCA_DESPACHO_IA). As duas gravações exigem a linha ainda em SENDING com esta tentativa: se o descadastro cancelou
 * antes (cancelarFilaDoContato também pega AI_REPLY em SENDING sem a marca), devolve "sumiu" e nada sai.
 *
 * B1 da revisão da 6.8/3: a hora da reconferência é a do relógio do banco lida já sob as travas (clock_timestamp), nunca
 * o `now` do começo da linha; entre ele e aqui pode ter passado a espera da vaga, do claim ou das travas, e a janela de
 * 24 h fecha com o tempo, sem nenhuma coluna mudar. A marca também exige o aluguel ainda valendo (next_attempt_at no
 * futuro, pelo mesmo relógio): aluguel vencido cancela a linha (nada foi enviado: a marca não existe e a tentativa é
 * esta) e nada sai. `now` fica na assinatura só por compatibilidade com quem chama.
 */
export async function marcarDespachoIa(
  row: LinhaIa & { id: string }, attempt: number, _now: Date, db: Pick<PrismaClient, "$transaction">,
): Promise<Despacho> {
  return db.$transaction(async (tx) => {
    const k = contactKey(row.recipient);
    const [cli] = await tx.$queryRaw<Array<{ organization_id: string }>>`SELECT organization_id FROM clients WHERE id = ${row.clientId}`;
    if (k && cli) {
      const hash = contactHash("whatsapp", k);
      // FIX-travas-descadastro: barreira do cliente antes da trava do contato (a mesma ordem do SAIR e do portão).
      await travarClienteEContato(tx, row.clientId, hash);
      await travar(tx, `org:${cli.organization_id}`, hash);
    }
    // Hora atual, lida depois das travas: é com ela que a janela é conferida e o aluguel validado.
    const [{ agora, aluguel }] = await tx.$queryRaw<Array<{ agora: Date; aluguel: boolean | null }>>`
      SELECT clock_timestamp() AS agora,
        (SELECT next_attempt_at > clock_timestamp() FROM whatsapp_outbox
          WHERE id = ${row.id} AND client_id = ${row.clientId} AND status = 'SENDING' AND attempts = ${attempt}) AS aluguel`;
    // Linha que não é mais desta tentativa (cancelada pelo descadastro, ou de outro): nada a gravar, nada sai.
    if (aluguel === null) return { acao: "sumiu" as const };
    const motivo = !aluguel ? ALUGUEL_VENCIDO
      : !k || !cli ? "o contato da linha não é válido" : await reconferirRespostaIa(row, agora, tx);
    if (motivo) {
      const n = await tx.$executeRaw`
        UPDATE whatsapp_outbox SET status = 'CANCELED', status_reason = ${`não enviado: ${motivo}`}
        WHERE id = ${row.id} AND client_id = ${row.clientId} AND status = 'SENDING' AND attempts = ${attempt}`;
      return n ? { acao: "cancelada" as const, motivo: `não enviado: ${motivo}` } : { acao: "sumiu" as const };
    }
    const n = await tx.$executeRaw`
      UPDATE whatsapp_outbox SET status_reason = ${MARCA_DESPACHO_IA}
      WHERE id = ${row.id} AND client_id = ${row.clientId} AND status = 'SENDING' AND attempts = ${attempt}
        AND next_attempt_at > clock_timestamp()`;
    if (n) return { acao: "enviar" as const };
    // Aluguel que venceu durante a reconferência (ainda é esta tentativa, sem a marca): nada saiu; cancela já, com o
    // motivo certo, em vez de deixar SENDING para o próximo ciclo encerrar como "envio incerto".
    const c = await tx.$executeRaw`
      UPDATE whatsapp_outbox SET status = 'CANCELED', status_reason = ${`não enviado: ${ALUGUEL_VENCIDO}`}
      WHERE id = ${row.id} AND client_id = ${row.clientId} AND status = 'SENDING' AND attempts = ${attempt}`;
    return c ? { acao: "cancelada" as const, motivo: `não enviado: ${ALUGUEL_VENCIDO}` } : { acao: "sumiu" as const };
  }, { timeout: 15_000, maxWait: 15_000 });
}

/** Estado da conversa para o painel: pode sugerir (com os motivos) e as últimas sugestões, com o estado do envio. */
export async function estadoDaConversa(db: Db, a: AlvoConversa) {
  await verificarEmissorDaConversa(db, a);
  const conf = await conferirParaSugerir(db, a);
  if (!conf.conversa) return null;
  const sugestoes = await db.aiSuggestion.findMany({
    where: { organizationId: a.organizationId, clientId: a.clientId, conversationId: a.conversationId, type: TIPO_WHATSAPP },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 5,
    select: { id: true, status: true, output: true, editedOutput: true, createdAt: true, reviewedAt: true },
  });
  const filas = sugestoes.length
    ? await db.whatsAppOutbox.findMany({
        where: { clientId: a.clientId, sourceType: SOURCE_IA, sourceId: { in: sugestoes.map((s) => sourceIdDaSugestao(s.id)) } },
        select: { sourceId: true, status: true, statusReason: true },
      })
    : [];
  const filaDe = new Map(filas.map((f) => [f.sourceId, f]));
  let v = conf.veredito;
  let viaModelo: { nome: string; idioma: string } | null = null;
  if (!v.ok && v.soModelo && modeloForaJanelaEnabled()) {
    const m = await modeloDaConversa(db, a, null);
    if (m.ok) {
      viaModelo = { nome: m.nome, idioma: m.idioma };
      v = { ok: true };
    } else {
      v = { ...v, motivo: TEXTO_SEM_MODELO };
    }
  }
  return {
    podeSugerir: v.ok,
    ...(v.ok ? {} : { code: v.code, motivo: v.motivo, recusas: v.recusas, soModelo: v.soModelo }),
    ...(viaModelo ? { viaModelo } : {}),
    faltando: whatsappSuggestPrereqsFaltando(),
    sugestoes: sugestoes.map((s) => ({
      id: s.id, estado: s.status, texto: s.output, textoEditado: s.editedOutput, criadaEm: s.createdAt.toISOString(),
      revisadaEm: s.reviewedAt?.toISOString() ?? null,
      envio: estadoEnvio(filaDe.get(sourceIdDaSugestao(s.id)) ?? null),
    })),
  };
}
