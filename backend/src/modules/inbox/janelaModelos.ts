/**
 * 3.1c: janela de 24 h e escolha de modelo na conversa do número oficial (Cloud API).
 * Tudo atrás de INBOX_WINDOW_TEMPLATE_ENABLED=1; desligada, as rotas respondem 404 e nada grava.
 *
 * GET  /api/whatsapp/chats/:id/janela  { official, lastInboundAt, now, templates }
 *   - official só quando a conversa pertence (numberId) a uma conta oficial ativa do mesmo cliente.
 *     Chip EvoGo/Evolution: { official: false } (sem janela). lastInboundAt é a última mensagem RECEBIDA.
 *   - templates: modelos UTILITY aprovados e presentes da conta, que a tela sabe preencher.
 * POST /api/whatsapp/chats/:id/modelo { templateName, languageCode, valores[], clientRequestId? }
 *   - usa a fila existente de modelo (enqueueUtilityTemplate: portão, descadastro, pausa e teto valem).
 *     Também exige WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED=1; sem ela responde 422 e nada grava.
 *   - grava a mensagem do atendente (QUEUED) com o corpo do modelo já preenchido, na mesma transação da fila.
 * O valor das variáveis nunca vai para log.
 */
import type { Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { enqueueUtilityTemplate, type UtilityTemplateDb } from "../whatsapp/utilityTemplateOutbox.js";
import { chatMessageView } from "../whatsapp/whatsapp.controller.js";
import { acharContaOficial } from "./janelaModelosConta.js";
import { colunasMensagem, chatIdentityEnabled, marcarSaida } from "../whatsapp/chatIdentity.js";
import { chatCursorEnabled, tocarConversas, tocarMensagens, travarEscrita } from "./chatCursor.js";
import { conferirEnvio, conversaVisivel, EnvioBloqueado, responderEnvioBloqueado } from "./responsavel.js";
import { marcarRespostaHumana } from "./marcosResposta.js";
import { janelaModelosEnabled, modeloParaEscolha, montarComponentes, renderizarCorpo } from "./janelaModelosRegras.js";

export { janelaModelosEnabled };

const TEXTO_NAO_ENCONTRADA = "Conversa não encontrada";

function naoEncontrada(res: Response): void {
  res.status(404).json({ error: TEXTO_NAO_ENCONTRADA, code: "NOT_FOUND" });
}

export async function lerJanela(req: Request, res: Response): Promise<void> {
  if (!janelaModelosEnabled()) { naoEncontrada(res); return; }
  const vis = await conversaVisivel(req);
  if (!vis) { naoEncontrada(res); return; }
  const conv = await prisma.chatConversation.findUnique({ where: { id: vis.id }, select: { clientId: true, numberId: true, lastInboundAt: true } });
  if (!conv) { naoEncontrada(res); return; }
  const conta = await acharContaOficial(prisma, conv.clientId, conv.numberId, vis.organizationId);
  if (!conta) { res.json({ official: false }); return; }
  const rows = await prisma.whatsAppTemplate.findMany({
    where: { whatsappCloudAccountId: conta.cloudAccountId, status: "APPROVED", missingSince: null, category: "UTILITY" },
    orderBy: [{ name: "asc" }, { language: "asc" }],
    select: { name: true, language: true, category: true, status: true, missingSince: true, components: true, parameterSpec: true },
  });
  res.json({
    official: true,
    lastInboundAt: conv.lastInboundAt ? conv.lastInboundAt.toISOString() : null,
    now: new Date().toISOString(),
    templates: rows.map(modeloParaEscolha).filter((m): m is NonNullable<typeof m> => m !== null),
  });
}

export async function enviarModelo(req: Request, res: Response): Promise<void> {
  if (!janelaModelosEnabled()) { naoEncontrada(res); return; }
  const vis = await conversaVisivel(req);
  if (!vis) { naoEncontrada(res); return; }
  const conv = await prisma.chatConversation.findUnique({
    where: { id: vis.id },
    select: { id: true, clientId: true, numberId: true, phone: true, contactPhone: true },
  });
  if (!conv) { naoEncontrada(res); return; }
  const conta = await acharContaOficial(prisma, conv.clientId, conv.numberId, vis.organizationId);
  if (!conta) { res.status(409).json({ error: "Esta conversa não é de um número oficial.", code: "NAO_OFICIAL" }); return; }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const templateName = typeof body.templateName === "string" ? body.templateName.trim() : "";
  const languageCode = typeof body.languageCode === "string" ? body.languageCode.trim() : "";
  const rawRequestId = body.clientRequestId;
  if (rawRequestId != null && (typeof rawRequestId !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(rawRequestId))) {
    res.status(400).json({ error: "Pedido inválido: clientRequestId", code: "PEDIDO_INVALIDO" });
    return;
  }
  const phone = (conv.phone || conv.contactPhone || "").replace(/\D/g, "");
  if (phone.length < 10) { res.status(400).json({ error: "Conversa sem telefone válido", code: "PEDIDO_INVALIDO" }); return; }

  const modelo = templateName && languageCode
    ? await prisma.whatsAppTemplate.findUnique({
        where: { whatsappCloudAccountId_name_language: { whatsappCloudAccountId: conta.cloudAccountId, name: templateName, language: languageCode } },
        select: { name: true, language: true, category: true, status: true, missingSince: true, components: true, parameterSpec: true },
      })
    : null;
  if (!modelo || !modeloParaEscolha(modelo)) {
    res.status(422).json({ error: "Escolha um modelo aprovado da lista.", code: "MODELO_INVALIDO" });
    return;
  }
  const montagem = montarComponentes(modelo.parameterSpec, body.valores);
  if (!montagem.ok) { res.status(422).json({ error: montagem.motivo, code: "VARIAVEIS_INVALIDAS" }); return; }
  const texto = renderizarCorpo(modelo.components, modelo.parameterSpec, montagem.valores).slice(0, 4096) || `Modelo ${modelo.name}`;
  // Presa à conversa (id único): a fila é única por (tipo, origem, telefone), então o mesmo pedido nunca vira dois envios
  // e o mesmo id em outra conversa, outro número ou outro usuário não colide.
  const sourceId = `tpl:${conv.id}:${rawRequestId ?? `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`}`;

  try {
    const r = await prisma.$transaction(async (tx) => {
      const cursor = chatCursorEnabled();
      if (cursor) await travarEscrita(tx, conv.clientId);
      await conferirEnvio(tx, conv.id, conv.clientId, req.user?.id);
      const fila = await enqueueUtilityTemplate(
        {
          clientId: conv.clientId,
          channelAccountId: conta.channelAccountId,
          sourceType: "CHAT",
          sourceId,
          recipient: phone,
          templateName: modelo.name,
          languageCode: modelo.language,
          components: montagem.components,
          createdByUserId: req.user?.id ?? null,
        },
        { db: tx as unknown as UtilityTemplateDb },
      );
      if (!fila.ok) return { tipo: "recusado" as const, motivo: fila.motivo };
      if (fila.duplicada) {
        const existente = await tx.chatMessage.findFirst({ where: { outboxId: fila.outboxId } });
        if (!existente) return { tipo: "recusado" as const, motivo: "pedido repetido sem mensagem gravada" };
        if (existente.conversationId !== conv.id || existente.text !== texto) return { tipo: "conflito" as const };
        return { tipo: "duplicada" as const, msg: existente };
      }
      const m = await tx.chatMessage.create({
        data: {
          id: `cmsg_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
          conversationId: conv.id,
          sender: "AGENT",
          text: texto,
          status: "QUEUED",
          outboxId: fila.outboxId,
          createdByUserId: req.user?.id ?? null,
          ...(chatIdentityEnabled() ? colunasMensagem({ direction: "OUT", origin: "PANEL", clientId: conv.clientId, numberId: conv.numberId, kind: "template" }) : {}),
        },
      });
      await tx.chatConversation.update({ where: { id: conv.id }, data: { lastMessage: texto.slice(0, 200), lastMessageTime: chatMessageView(m).time } });
      if (chatIdentityEnabled()) await marcarSaida(tx, conv.id, m.createdAt);
      await marcarRespostaHumana(tx, conv.id, "PANEL", m.createdAt);
      if (cursor) {
        await tocarMensagens(tx, { ids: [m.id] });
        await tocarConversas(tx, conv.clientId, [conv.id]);
      }
      return { tipo: "criada" as const, msg: m };
    });
    if (r.tipo === "conflito") {
      res.status(409).json({ error: "Este pedido já foi usado com outro conteúdo. Envie de novo.", code: "PEDIDO_REPETIDO_DIFERENTE" });
      return;
    }
    if (r.tipo === "recusado") {
      logger.info({ evento: "conversa.modelo.recusado", conversationId: conv.id, clientId: conv.clientId, modelo: modelo.name }, "modelo recusado na conversa");
      res.status(422).json({ error: `Não deu para enviar o modelo: ${r.motivo}.`, code: "MODELO_RECUSADO" });
      return;
    }
    res.status(r.tipo === "criada" ? 202 : 200).json({ success: true, message: chatMessageView(r.msg) });
  } catch (err) {
    if (err instanceof EnvioBloqueado) { await responderEnvioBloqueado(res, err); return; }
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      res.status(409).json({ error: "Pedido repetido em andamento. Tente de novo.", code: "REPETIDO" });
      return;
    }
    throw err;
  }
}
