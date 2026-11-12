import { Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { MockChatMessage } from "../../services/domainTypes.js";
import { prisma, toJson, fromJson } from "../../services/db.js";
import { evolutionClient } from "./evolutionClient.js";
import { sendGateService } from "../../services/sendGateService.js";
import { leadRadarService } from "../../services/leadRadarService.js";
import { eventBus } from "../../services/eventBus.js";
import { ensureSystemTask, resolveSystemTask } from "../tasks/systemTasks.service.js";
import { isScopedUser } from "../../middlewares/access.js";

/**
 * Chips visíveis ao usuário: irrestrito vê todos; restrito (cliente ou GESTOR) vê
 * os chips do cliente-alvo e os compartilhados da agência (sem cliente).
 */
function instanceScope(req: Request): Prisma.WhatsAppInstanceWhereInput {
  if (!isScopedUser(req.user)) return {};
  return { OR: [{ clientId: req.user?.clientId || "__none__" }, { clientId: null }] };
}

/** Chip que o usuário restrito pode alterar/conectar: só os do próprio cliente-alvo. */
function canManageInstance(req: Request, inst: { clientId: string | null }): boolean {
  return !isScopedUser(req.user) || (inst.clientId !== null && inst.clientId === req.user?.clientId);
}

/** Cliente das conversas/escritas: restrito fica preso ao cliente-alvo. */
function scopedClientId(req: Request, requested: unknown): string | undefined {
  if (isScopedUser(req.user)) return req.user?.clientId || "__none__";
  return typeof requested === "string" && requested ? requested : undefined;
}

export async function listInstances(req: Request, res: Response): Promise<void> {
  const instances = await prisma.whatsAppInstance.findMany({ where: instanceScope(req), orderBy: { id: "asc" } });
  const disconnectedCount = instances.filter((i) => i.status === "DISCONNECTED").length;

  res.json({
    instances,
    hasDisconnected: disconnectedCount > 0,
    disconnectedCount,
    safetyLockActive: disconnectedCount > 0,
  });
}

export async function createInstance(req: Request, res: Response): Promise<void> {
  const { name, phone, instanceKey } = req.body;

  const key = instanceKey || `aqc_inst_${Date.now().toString().slice(-4)}`;
  const instanceData = {
    id: `inst_${Date.now()}`,
    name: name || `Chip Atendimento ${key}`,
    instanceKey: key,
    phone: phone || "+5511999990000",
    status: "QR_READY",
    warmingScore: 10,
    banRiskScore: 15,
    dailySendCap: 30,
    sentTodayCount: 0,
    lastActive: "Agora mesmo",
    proxy: "Proxy Residencial SP-01",
    // Chip criado por usuário restrito pertence ao cliente-alvo (não vira chip compartilhado)
    ...(isScopedUser(req.user) ? { clientId: req.user?.clientId ?? null } : {}),
  };

  let newInst;
  try {
    newInst = await prisma.whatsAppInstance.create({ data: instanceData });
  } catch (err) {
    // instanceKey é única no banco (o mock aceitava duplicatas silenciosamente)
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      res.status(409).json({ error: "Já existe uma instância com esta instanceKey" });
      return;
    }
    throw err;
  }

  eventBus.broadcast({
    type: "INSTANCE_STATUS_CHANGED",
    payload: { action: "CREATED", instance: newInst },
  });

  res.status(201).json({ success: true, instance: newInst });
}

export async function toggleInstanceStatus(req: Request, res: Response): Promise<void> {
  const instanceKey = String(req.params.instanceKey);
  const { status } = req.body;

  const current = await prisma.whatsAppInstance.findUnique({ where: { instanceKey } });
  // Restrito só altera chips do próprio cliente (chip compartilhado é só leitura)
  if (!current || !canManageInstance(req, current)) {
    res.status(404).json({ error: "Instância não encontrada" });
    return;
  }

  const nextStatus = status ? status : current.status === "CONNECTED" ? "DISCONNECTED" : "CONNECTED";
  const inst = await prisma.whatsAppInstance.update({
    where: { instanceKey },
    data: { status: nextStatus },
  });

  // Prevenção automática e tarefas de sistema (spec 10.1 & A5.1)
  if (inst.status === "DISCONNECTED") {
    // await defensivo: o serviço de tarefas pode ter virado assíncrono na migração
    await ensureSystemTask({
      // Chip compartilhado (sem cliente) gera tarefa interna da agência
      clientId: inst.clientId ?? null,
      sourceRef: `instance-down:${instanceKey}`,
      title: `Reconectar chip ${inst.name || instanceKey}`,
      area: "WHATSAPP",
      priority: "URGENT",
      link: "/whatsapp/chips",
    });
  } else if (inst.status === "CONNECTED") {
    await resolveSystemTask(`instance-down:${instanceKey}`);
  }

  eventBus.broadcast({
    type: "INSTANCE_STATUS_CHANGED",
    payload: { action: "STATUS_UPDATED", instanceKey, status: inst.status },
  });

  res.json({ success: true, instance: inst });
}

export async function connectInstance(req: Request, res: Response): Promise<void> {
  if (isScopedUser(req.user)) {
    // Restrito precisa informar o chip, e ele tem que ser do próprio cliente-alvo
    const inst = req.params.instanceKey
      ? await prisma.whatsAppInstance.findUnique({
          where: { instanceKey: String(req.params.instanceKey) },
          select: { clientId: true },
        })
      : null;
    if (!inst || !canManageInstance(req, inst)) {
      res.status(404).json({ error: "Instância não encontrada" });
      return;
    }
  }
  const instanceKey = String(req.params.instanceKey || "aqc_demo_01");

  // Try Evolution API if configured, otherwise provide dynamic QR
  const realQr = await evolutionClient.connectInstance(instanceKey);

  if (realQr && realQr.base64) {
    res.json({
      status: "QR_READY",
      qrCodeBase64: realQr.base64,
    });
    return;
  }

  // Fallback mock QR code com payload dinâmico
  const qrSvg = `data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="220" height="220" viewBox="0 0 220 220"><rect width="220" height="220" fill="%23ffffff"/><rect x="20" y="20" width="60" height="60" fill="%230f172a"/><rect x="30" y="30" width="40" height="40" fill="%23ffffff"/><rect x="40" y="40" width="20" height="20" fill="%230f172a"/><rect x="140" y="20" width="60" height="60" fill="%230f172a"/><rect x="150" y="30" width="40" height="40" fill="%23ffffff"/><rect x="160" y="40" width="20" height="20" fill="%230f172a"/><rect x="20" y="140" width="60" height="60" fill="%230f172a"/><rect x="30" y="150" width="40" height="40" fill="%23ffffff"/><rect x="40" y="160" width="20" height="20" fill="%230f172a"/><circle cx="110" cy="110" r="18" fill="%2322c55e"/><text x="110" y="115" font-size="12" text-anchor="middle" fill="white" font-weight="bold">WA</text></svg>`;

  res.json({
    status: "QR_READY",
    instanceKey,
    qrCodeBase64: qrSvg,
    instructions: "Escaneie o código com seu WhatsApp para conectar a esteira anti-ban.",
  });
}

export async function listChats(req: Request, res: Response): Promise<void> {
  const clientId = scopedClientId(req, req.query.clientId);
  const [disconnected, conversations] = await Promise.all([
    prisma.whatsAppInstance.findFirst({ where: { status: "DISCONNECTED", ...instanceScope(req) }, orderBy: { id: "asc" } }),
    prisma.chatConversation.findMany({
      where: clientId ? { clientId: String(clientId) } : {},
      // ids "chat_<timestamp>": desc = mais recentes primeiro (o mock fazia unshift)
      orderBy: { id: "desc" },
    }),
  ]);

  const enriched = conversations.map((c) => ({
    ...c,
    phone: c.phone || (c.contactPhone ? '+' + c.contactPhone.replace(/\D/g, '') : ''),
    leadId: c.leadId || null,
  }));

  res.json({
    conversations: enriched,
    disconnectedAlert: disconnected
      ? {
          hasDisconnected: true,
          phone: disconnected.phone,
          message: `1 chip desconectado — resolver (${disconnected.phone})`,
        }
      : { hasDisconnected: false },
  });
}

export async function openChat(req: Request, res: Response): Promise<void> {
  const { leadId, phone, contactName, instanceKey } = req.body;
  const clientId = scopedClientId(req, req.body.clientId);
  if (!clientId) {
    res.status(400).json({ error: "clientId é obrigatório" });
    return;
  }

  if (!phone || typeof phone !== "string") {
    res.status(400).json({ error: "Telefone é obrigatório para abrir uma conversa" });
    return;
  }

  const digitsOnly = phone.replace(/\D/g, "");
  if (!digitsOnly) {
    res.status(400).json({ error: "Telefone inválido" });
    return;
  }

  const normalizedPhone = '+' + digitsOnly;

  // Restrito não vincula a conversa a lead de outro cliente
  if (leadId && isScopedUser(req.user)) {
    const lead = await prisma.lead.findUnique({ where: { id: String(leadId) }, select: { clientId: true } });
    if (!lead || lead.clientId !== clientId) {
      res.status(404).json({ error: "Lead não encontrado" });
      return;
    }
  }

  // Busca conversa existente do mesmo cliente com o mesmo telefone normalizado
  // (carrega só id/telefones do cliente; a comparação por dígitos é feita em memória)
  const candidates = await prisma.chatConversation.findMany({
    where: { clientId },
    select: { id: true, phone: true, contactPhone: true, leadId: true },
    orderBy: { id: "desc" },
  });
  const existingRef = candidates.find((c) => {
    const cPhoneDigits = (c.phone || c.contactPhone || "").replace(/\D/g, "");
    return cPhoneDigits === digitsOnly;
  });

  if (existingRef) {
    const patch: { leadId?: string; phone?: string } = {};
    if (leadId && !existingRef.leadId) {
      patch.leadId = leadId;
    }
    if (!existingRef.phone) {
      patch.phone = normalizedPhone;
    }
    const existing =
      Object.keys(patch).length > 0
        ? await prisma.chatConversation.update({ where: { id: existingRef.id }, data: patch })
        : await prisma.chatConversation.findUnique({ where: { id: existingRef.id } });
    res.json({ conversation: existing });
    return;
  }

  // Verifica se o cliente possui alguma instância conectada
  const activeInstance = await prisma.whatsAppInstance.findFirst({
    where: { status: "CONNECTED", ...(instanceKey ? { instanceKey } : {}), ...instanceScope(req) },
    orderBy: { id: "asc" },
  });

  if (!activeInstance) {
    res.status(409).json({
      error: "NO_CONNECTED_INSTANCE",
      message: "Nenhuma instância do WhatsApp conectada para este cliente. Conecte um chip no menu WhatsApp antes de iniciar conversas.",
    });
    return;
  }

  const newConv = {
    id: `chat_${Date.now()}`,
    clientId,
    leadId: leadId || null,
    phone: normalizedPhone,
    contactName: contactName || "Contato",
    contactPhone: phone.startsWith("+") ? phone : normalizedPhone,
    chipKey: activeInstance.instanceKey,
    temperature: "WARM" as const,
    stage: "Atendimento",
    potentialCents: BigInt(0),
    unreadCount: 0,
    lastMessage: "Conversa iniciada",
    lastMessageTime: new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }),
    tags: ["Lead"],
    notes: "",
    messages: [] as MockChatMessage[],
  };

  const created = await prisma.chatConversation.create({
    data: { ...newConv, messages: toJson(newConv.messages) },
  });
  res.status(201).json({ conversation: created });
}

export async function sendChatMessage(req: Request, res: Response): Promise<void> {
  const { conversationId, text } = req.body;
  const conv = conversationId
    ? await prisma.chatConversation.findUnique({
        where: { id: String(conversationId) },
        select: { id: true, chipKey: true, contactName: true, clientId: true },
      })
    : null;
  // Restrito só envia em conversas do cliente-alvo
  if (!conv || (isScopedUser(req.user) && conv.clientId !== req.user?.clientId)) {
    res.status(404).json({ error: "Conversa não encontrada" });
    return;
  }

  // Passar pelo crivo do SendGate Anti-Ban
  const instanceKey = conv.chipKey || "";
  const dispatchPlan = await sendGateService.planDispatch({
    instanceKey,
    rawText: text,
    leadName: conv.contactName,
  });

  if (!dispatchPlan.canSendNow) {
    res.status(403).json({
      success: false,
      error: dispatchPlan.reason,
      scheduledFor: dispatchPlan.scheduledFor,
    });
    return;
  }

  const finalMsgText = dispatchPlan.messageText;

  const newMsg = {
    id: `msg_${Date.now()}`,
    sender: "AGENT" as const,
    text: finalMsgText,
    time: new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }),
    status: "DELIVERED" as const,
  };

  // Append em messages (Json) por read-modify-write dentro de transação, com lock da
  // linha (FOR UPDATE) para não perder mensagens enviadas em paralelo.
  const appended = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM chat_conversations WHERE id = ${conv.id} FOR UPDATE`;
    const fresh = await tx.chatConversation.findUnique({ where: { id: conv.id }, select: { messages: true } });
    if (!fresh) return false;
    const messages = fromJson<MockChatMessage[]>(fresh.messages, []);
    messages.push(newMsg);
    await tx.chatConversation.update({
      where: { id: conv.id },
      data: {
        messages: toJson(messages),
        lastMessage: finalMsgText,
        lastMessageTime: newMsg.time,
      },
    });
    return true;
  });

  if (!appended) {
    res.status(404).json({ error: "Conversa não encontrada" });
    return;
  }

  res.json({
    success: true,
    message: newMsg,
    sendGate: {
      delaySeconds: dispatchPlan.delaySeconds,
      isCoffeeBreak: dispatchPlan.isCoffeeBreak,
      diagnostic: dispatchPlan.reason,
    },
  });
}

/**
 * Preview do motor SendGate (Spintax + Jitter Gaussiano)
 */
export async function previewSendGate(req: Request, res: Response): Promise<void> {
  const { text, instanceKey = "", leadName = "Contato" } = req.body;

  if (instanceKey && isScopedUser(req.user)) {
    const inst = await prisma.whatsAppInstance.findFirst({
      where: { instanceKey: String(instanceKey), ...instanceScope(req) },
      select: { id: true },
    });
    if (!inst) {
      res.status(404).json({ error: "Instância não encontrada" });
      return;
    }
  }

  const plan = await sendGateService.planDispatch({
    instanceKey,
    rawText: text || "{Olá|Oi|Tudo bem}, {nome}! Segue seu {acesso|link exclusivo}.",
    leadName,
  });

  res.json({
    success: true,
    originalText: text,
    parsedMessage: plan.messageText,
    gaussianDelaySeconds: plan.delaySeconds,
    isCoffeeBreak: plan.isCoffeeBreak,
    canSendNow: plan.canSendNow,
    diagnostic: plan.reason,
  });
}

// ==================== LEADRADAR B2B SEARCH ====================

export async function searchLeadRadar(req: Request, res: Response): Promise<void> {
  const { niche, location, onlyWithWhatsApp } = req.query;

  const result = await leadRadarService.search({
    niche: niche as string,
    location: location as string,
    onlyWithWhatsApp: onlyWithWhatsApp === "true",
  });

  res.json(result);
}

export async function importLeadRadar(req: Request, res: Response): Promise<void> {
  const { items } = req.body;
  const clientId = scopedClientId(req, req.body.clientId);
  if (!Array.isArray(items) || items.length === 0) {
    res.status(400).json({ error: "Nenhum lead selecionado para importação" });
    return;
  }

  if (!clientId) {
    res.status(400).json({ error: "clientId é obrigatório" });
    return;
  }
  const result = await leadRadarService.importToCrm(items, clientId as string);
  res.json({ success: true, ...result });
}
