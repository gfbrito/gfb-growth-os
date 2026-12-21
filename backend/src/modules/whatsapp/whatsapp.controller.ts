import { outboxPriorityData } from "./outboxPriority.js";
import { Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { prisma, toJson, genId } from "../../services/db.js";
import { evolutionClient } from "./evolutionClient.js";
import { gatewayReportsStatusFor, loadGatewayConfig } from "./gateway.js";
import { refreshChipStatuses, type ChipResult } from "./chipStatus.job.js";
import { MAX_HOLD_MS, NOT_CONFIGURED, previewText, sendsGloballyDisabled } from "./sendGate.js";
import { ensureSystemTask, resolveSystemTask } from "../tasks/systemTasks.service.js";
import { denyAttendant, isScopedUser } from "../../middlewares/access.js";
import { planToggle } from "./instanceToggle.js";
import { chipDaOrganizacao } from "./chipToken.js";
import { chaveDaOrg, gerarChaveChip } from "./instanceKey.js";
import { instanceScope } from "./instanceScope.js";
import { chatCursorEnabled, tocarConversas, tocarMensagens, travarEscrita } from "../inbox/chatCursor.js";
import { acharOuCriarConversa, chatIdentityEnabled, colunasMensagem, marcarSaida, novoIdConversa } from "./chatIdentity.js";
import { contactKey } from "../../utils/phone.js";
import { atualizarConversaComVinculo, criarConversaComVinculo } from "./vinculoLead.js";
import { capRulesOn, decidirMudancaTeto, decidirTetoCadastro, tetoInicial } from "./chipCap.js";
import { conferirEnvio, EnvioBloqueado, responderEnvioBloqueado } from "../inbox/responsavel.js"; import { marcarRespostaHumana } from "../inbox/marcosResposta.js"; // 2.1c na mesma linha: docs citam linhas deste arquivo


async function clientAllowed(req: Request, clientId: string): Promise<boolean> {
  const org = orgDoUsuario(req);
  return Boolean(org && (!isScopedUser(req.user) || clientId === req.user?.clientId) &&
    await prisma.client.findFirst({ where: { id: clientId, organizationId: org }, select: { id: true } }));
}

async function canManageInstance(req: Request, inst: { instanceKey: string; clientId: string | null }): Promise<boolean> {
  const org = orgDoUsuario(req);
  return Boolean(org && (!isScopedUser(req.user) || (inst.clientId && inst.clientId === req.user?.clientId)) &&
    await chipDaOrganizacao(prisma, org, inst.instanceKey));
}

/** Cliente das conversas/escritas: restrito fica preso ao cliente-alvo. */
function scopedClientId(req: Request, requested: unknown): string | undefined {
  if (isScopedUser(req.user)) return req.user?.clientId || "__none__";
  return typeof requested === "string" && requested ? requested : undefined;
}

/** Proxy sem credenciais (user:senha@ vira ***@); usuário restrito não vê proxy nenhum. */
export function maskProxy(proxy: string | null, scoped: boolean): string | null {
  if (!proxy || scoped) return null;
  return proxy.replace(/\/\/[^/@\s]*@/, "//***@").replace(/^[^/@\s:]+:[^/@\s]+@/, "***@");
}

/** Organização do usuário logado, ou null se não houver. */
export function orgDoUsuario(req: Request): string | null {
  const org = req.user?.organizationId;
  return typeof org === "string" && org.trim() ? org : null;
}

export async function listInstances(req: Request, res: Response): Promise<void> {
  const scoped = isScopedUser(req.user);
  // ?clientId= filtra pelos chips do cliente + os compartilhados da agência (restrito já é preso ao próprio cliente)
  const wantedClientId = scopedClientId(req, req.query.clientId);
  if (wantedClientId && !(await clientAllowed(req, wantedClientId))) { res.status(404).json({ error: "Cliente não encontrado" }); return; }
  const scope = await instanceScope(req);
  const where: Prisma.WhatsAppInstanceWhereInput = wantedClientId
    ? { AND: [scope, { OR: [{ clientId: wantedClientId }, { clientId: null }] }] }
    : scope;
  const rows = await prisma.whatsAppInstance.findMany({ where, orderBy: { id: "asc" } });
  const orgId = orgDoUsuario(req);
  const gwCfg = orgId ? await loadGatewayConfig(orgId).catch(() => null) : null;
  // statusSource: "gateway" = o status vem da EvoGo/Evolution (atualiza sozinho); "manual" = só pelo botão
  const instances = rows.map((i) => ({
    ...i,
    proxy: maskProxy(i.proxy, scoped),
    statusSource: gatewayReportsStatusFor(gwCfg, i.instanceKey) ? "gateway" : "manual",
  }));
  const disconnectedCount = instances.filter((i) => i.status === "DISCONNECTED").length;

  res.json({
    instances,
    hasDisconnected: disconnectedCount > 0,
    disconnectedCount,
    safetyLockActive: disconnectedCount > 0,
  });
}

export async function createInstance(req: Request, res: Response): Promise<void> {
  if (denyAttendant(req, res, "cadastrar chips")) return;
  const { name, phone, instanceKey } = req.body;

  // Chip novo: a chave nasce com o prefixo da organização. Restrito não escolhe chave.
  const orgId = orgDoUsuario(req);
  const escolhida = String(instanceKey || "").trim();
  const MSG_CHAVE = "A chave do chip é criada pelo sistema. Deixe o campo vazio.";
  if (!orgId || (escolhida && (isScopedUser(req.user) || !chaveDaOrg(orgId, escolhida)))) {
    res.status(400).json({ error: MSG_CHAVE });
    return;
  }
  if (isScopedUser(req.user) && !(await clientAllowed(req, req.user?.clientId || "__none__"))) {
    res.status(404).json({ error: "Cliente não encontrado" });
    return;
  }
  const key = escolhida || gerarChaveChip(orgId);
  if (!/^[A-Za-z0-9_-]{3,64}$/.test(key)) {
    res.status(400).json({ error: "Chave do chip: use 3 a 64 letras, números, _ ou -" });
    return;
  }
  const digits = String(phone || "").replace(/\D/g, "");
  if (phone && (digits.length < 10 || digits.length > 15)) {
    res.status(400).json({ error: "Telefone inválido" });
    return;
  }
  let capData: { dailySendCap?: number } =
    Number.isInteger(Number(req.body.dailySendCap)) && Number(req.body.dailySendCap) > 0
      ? { dailySendCap: Math.min(1000, Number(req.body.dailySendCap)) }
      : {};
  if (capRulesOn()) {
    const scoped = isScopedUser(req.user);
    const inicial = await tetoInicial(prisma, { organizationId: orgId, clientId: scoped ? req.user?.clientId ?? null : null });
    const d = decidirTetoCadastro({ pedido: req.body.dailySendCap, irrestrito: !scoped, tetoInicial: inicial });
    if ("erro" in d) {
      res.status(d.erro).json({ error: d.mensagem, code: d.code });
      return;
    }
    capData = { dailySendCap: d.teto };
  }
  // Nada inventado: sem telefone, proxy, aquecimento ou risco fictícios. Nasce desconectado até parear.
  const instanceData = {
    id: genId("inst"),
    organizationId: orgId,
    name: String(name || "").trim().slice(0, 100) || `Chip ${key}`,
    instanceKey: key,
    phone: digits ? `+${digits}` : "",
    status: "DISCONNECTED",
    warmingScore: 0,
    banRiskScore: 0,
    ...capData,
    sentTodayCount: 0,
    lastActive: null,
    proxy: null,
    // Chip criado por usuário restrito pertence ao cliente-alvo (não vira chip compartilhado)
    ...(isScopedUser(req.user) ? { clientId: req.user?.clientId ?? null } : {}),
  };

  let newInst;
  try {
    newInst = await prisma.whatsAppInstance.create({ data: instanceData });
    newInst = { ...newInst, proxy: maskProxy(newInst.proxy, isScopedUser(req.user)) };
  } catch (err) {
    // instanceKey é única no banco (o mock aceitava duplicatas silenciosamente)
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      res.status(409).json({ error: "Já existe uma instância com esta instanceKey" });
      return;
    }
    throw err;
  }

  res.status(201).json({ success: true, instance: newInst });
}

export async function toggleInstanceStatus(req: Request, res: Response): Promise<void> {
  if (denyAttendant(req, res, "alterar chips")) return;
  const instanceKey = String(req.params.instanceKey);
  const { status } = req.body ?? {};

  const current = await prisma.whatsAppInstance.findUnique({ where: { instanceKey } });
  // Restrito só altera chips do próprio cliente (chip compartilhado é só leitura)
  if (!current || !(await canManageInstance(req, current))) {
    res.status(404).json({ error: "Instância não encontrada" });
    return;
  }

  const plan = planToggle(current.status, status);
  if ("erro" in plan) {
    res.status(400).json({ error: "Status inválido", code: plan.erro });
    return;
  }

  const orgId = orgDoUsuario(req);
  const gwCfg = orgId ? await loadGatewayConfig(orgId).catch(() => null) : null;
  if (gatewayReportsStatusFor(gwCfg, instanceKey)) {
    res.status(409).json({ error: "O status deste chip vem do gateway do WhatsApp. Use \"Atualizar status\".", code: "STATUS_FROM_GATEWAY" });
    return;
  }

  const inst = await prisma.whatsAppInstance.update({
    where: { instanceKey },
    data: { status: plan.status, ...(plan.zerarFalhas ? { consecutiveFailures: 0 } : {}) },
  });

  // Liberou o chip da quarentena: fecha a tarefa aberta pelo executor
  if (plan.fecharTarefa) {
    await resolveSystemTask(`instance-quarantine:${instanceKey}`).catch(() => undefined);
  }

  // Prevenção automática e tarefas de sistema (spec 10.1 & A5.1)
  if (inst.status === "DISCONNECTED") {
    await ensureSystemTask({
      // Chip compartilhado (sem cliente) gera tarefa interna da agência
      clientId: inst.clientId ?? null,
      instanceKey,
      sourceRef: `instance-down:${instanceKey}`,
      title: `Reconectar chip ${inst.name || instanceKey}`,
      area: "WHATSAPP",
      priority: "URGENT",
      // "aba:subaba" — o frontend navega até a tela de aquecimento/chips
      link: "whatsapp:heater",
    });
  } else if (inst.status === "CONNECTED") {
    await resolveSystemTask(`instance-down:${instanceKey}`);
  }

  res.json({ success: true, instance: inst });
}

/** POST /api/whatsapp/instances/refresh-status — consulta o gateway agora (o mesmo trabalho do job de 5 min). */
export async function refreshInstancesStatus(req: Request, res: Response): Promise<void> {
  if (denyAttendant(req, res, "atualizar o status dos chips")) return;
  const visible = await prisma.whatsAppInstance.findMany({ where: await instanceScope(req), select: { instanceKey: true, status: true } });
  const orgId = orgDoUsuario(req);
  const results: ChipResult[] = orgId
    ? await refreshChipStatuses(orgId, { only: visible.map((v) => v.instanceKey) })
    : visible.map((c) => ({ instanceKey: c.instanceKey, status: c.status, source: "manual", changed: false, detail: "WhatsApp não configurado" }));
  res.json({
    success: true,
    results,
    gatewayReported: results.some((r) => r.source === "gateway"),
    failed: results.filter((r) => r.source === "erro").length,
  });
}

export async function connectInstance(req: Request, res: Response): Promise<void> {
  if (denyAttendant(req, res, "conectar chips")) return;
  // Parear é só da agência (D15): restrito recebe 404 para qualquer chip
  if (isScopedUser(req.user)) {
    res.status(404).json({ error: "Instância não encontrada" });
    return;
  }
  if (!req.params.instanceKey) {
    res.status(400).json({ error: "Informe o chip a conectar" });
    return;
  }
  const instanceKey = String(req.params.instanceKey);

  const inst = await prisma.whatsAppInstance.findUnique({ where: { instanceKey } });
  if (!inst || !(await canManageInstance(req, inst))) { res.status(404).json({ error: "Instância não encontrada" }); return; }

  // QR real só pela Evolution API do ambiente; sem ela não há QR (nada de imagem de mentira)
  const realQr = await evolutionClient.connectInstance(instanceKey);
  if (realQr && realQr.base64) {
    res.json({ status: "QR_READY", instanceKey, qrCodeBase64: realQr.base64 });
    return;
  }
  res.status(503).json({
    error: "Pareamento indisponível: a Evolution API não está configurada (ou não respondeu). Conecte o chip direto no gateway.",
    code: "WHATSAPP_NOT_CONFIGURED",
  });
}

/** Mensagem de chat no formato da tela. */
export function chatMessageView(m: { id: string; sender: string; text: string; status: string; statusReason: string | null; createdAt: Date }) {
  return {
    id: m.id,
    sender: m.sender,
    text: m.text,
    time: m.createdAt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" }),
    createdAt: m.createdAt.toISOString(),
    status: m.status,
    statusReason: m.statusReason,
  };
}

export const CHATS_POR_PAGINA = 200;

/**
 * 1.7-c (WHATSAPP_CHAT_IDENTITY_ENABLED=1): página da lista por keyset explícito na tupla
 * ((last_message_at IS NULL), last_message_at DESC, id DESC): mais recente primeiro, sem data no fim.
 * O cursor é opaco (base64url do id da última linha); a tupla sai da linha do cursor.
 * Conversa que recebe mensagem durante a paginação pode trocar de página.
 */
async function paginaDeConversas(clientIds: string[], rawCursor: unknown) {
  let filtro = Prisma.empty;
  if (rawCursor !== undefined && rawCursor !== "") {
    if (typeof rawCursor !== "string") return "CURSOR_INVALIDO" as const;
    const id = Buffer.from(rawCursor, "base64url").toString("utf8");
    const linha = id && clientIds.length
      ? await prisma.chatConversation.findFirst({ where: { id, clientId: { in: clientIds } }, select: { id: true, lastMessageAt: true } })
      : null;
    if (!linha) return "CURSOR_INVALIDO" as const;
    filtro = linha.lastMessageAt
      ? Prisma.sql`AND (last_message_at IS NULL OR last_message_at < ${linha.lastMessageAt} OR (last_message_at = ${linha.lastMessageAt} AND id < ${linha.id}))`
      : Prisma.sql`AND last_message_at IS NULL AND id < ${linha.id}`;
  }
  const ids = (await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM chat_conversations
    WHERE client_id = ANY(${clientIds}::text[]) ${filtro}
    ORDER BY (last_message_at IS NULL), last_message_at DESC, id DESC
    LIMIT ${CHATS_POR_PAGINA}`).map((r) => r.id);
  const porId = new Map((await prisma.chatConversation.findMany({ where: { id: { in: ids } }, omit: { messages: true } })).map((c) => [c.id, c]));
  const rows = ids.map((id) => porId.get(id)).filter((c): c is NonNullable<typeof c> => Boolean(c));
  const ultima = ids[ids.length - 1];
  return { rows, nextCursor: ids.length === CHATS_POR_PAGINA && ultima ? Buffer.from(ultima, "utf8").toString("base64url") : null };
}

export async function listChats(req: Request, res: Response): Promise<void> {
  const clientId = scopedClientId(req, req.query.clientId);
  if (clientId && !(await clientAllowed(req, clientId))) { res.status(404).json({ error: "Cliente não encontrado" }); return; }
  const org = orgDoUsuario(req);
  const clients = await prisma.client.findMany({ where: { organizationId: org ?? "__none__" }, select: { id: true } });
  const scope = await instanceScope(req);
  const identidade = chatIdentityEnabled();
  const allowedClients = clientId ? [clientId] : isScopedUser(req.user) ? [] : clients.map((c) => c.id);
  const lida = identidade ? await paginaDeConversas(allowedClients, req.query.cursor) : null;
  if (lida === "CURSOR_INVALIDO") { res.status(400).json({ error: "Cursor inválido" }); return; }
  const pagina = lida;
  const [disconnected, conversations] = await Promise.all([
    prisma.whatsAppInstance.findFirst({ where: { status: "DISCONNECTED", ...scope }, orderBy: { id: "asc" } }),
    pagina ? pagina.rows : prisma.chatConversation.findMany({
      where: { clientId: clientId || (isScopedUser(req.user) ? "__none__" : { in: clients.map((c) => c.id) }) },
      // ids "chat_<timestamp>": desc = mais recentes primeiro (o mock fazia unshift)
      orderBy: { id: "desc" },
      take: 200,
      // Sem o histórico (coluna JSON legada): as mensagens vêm de /api/whatsapp/chats/:id/messages
      omit: { messages: true },
    }),
  ]);

  const enriched = conversations.map((c) => ({
    ...c,
    potentialCents: Number(c.potentialCents),
    phone: c.phone || (c.contactPhone ? '+' + c.contactPhone.replace(/\D/g, '') : ''),
    leadId: c.leadId || null,
  }));

  res.json({
    conversations: enriched,
    ...(pagina ? { nextCursor: pagina.nextCursor } : {}),
    disconnectedAlert: disconnected
      ? {
          hasDisconnected: true,
          phone: disconnected.phone,
          message: `1 chip desconectado: resolver (${disconnected.phone})`,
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

  if (!(await clientAllowed(req, clientId))) { res.status(404).json({ error: "Cliente não encontrado" }); return; }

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
  if (leadId) {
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
    select: { id: true, phone: true, contactPhone: true, leadId: true, contactKey: true, numberId: true },
    orderBy: { id: "desc" },
  });
  const existingRef = candidates.find((c) => {
    const cPhoneDigits = (c.phone || c.contactPhone || "").replace(/\D/g, "");
    return cPhoneDigits === digitsOnly;
  });

  if (existingRef) {
    const patch: { leadId?: string; phone?: string; contactKey?: string } = {};
    // 1.7-c: conversa antiga ganha a chave do contato (só sem número: assim não bate no índice único)
    const chave = chatIdentityEnabled() && !existingRef.contactKey && !existingRef.numberId ? contactKey(normalizedPhone) : null;
    if (chave) patch.contactKey = chave;
    if (leadId && !existingRef.leadId) {
      patch.leadId = leadId;
    }
    if (!existingRef.phone) {
      patch.phone = normalizedPhone;
    }
    // FIX-travas-descadastro: vínculo ou telefone da conversa mudam os contatos do lead: com a trava dos leads (vinculoLead.ts)
    const existing =
      Object.keys(patch).length > 0
        ? await atualizarConversaComVinculo(prisma, { clientId, conversationId: existingRef.id, patch, soSeSemLead: true })
        : await prisma.chatConversation.findUnique({ where: { id: existingRef.id }, omit: { messages: true } });
    res.json({ conversation: existing });
    return;
  }

  // Chip conectado do próprio cliente; sem ele, o compartilhado (D111 b). Nunca de outro cliente.
  const conectados = await prisma.whatsAppInstance.findMany({
    where: { status: "CONNECTED", ...(instanceKey ? { instanceKey } : {}), AND: [await instanceScope(req), { OR: [{ clientId }, { clientId: null }] }] },
    orderBy: { id: "asc" },
  });
  const activeInstance = conectados.find((i) => i.clientId === clientId) ?? conectados[0];

  if (!activeInstance) {
    res.status(409).json({
      error: "NO_CONNECTED_INSTANCE",
      message: "Nenhuma instância do WhatsApp conectada para este cliente. Conecte um chip no menu WhatsApp antes de iniciar conversas.",
    });
    return;
  }

  const identidade = chatIdentityEnabled();
  const newConv = {
    id: identidade ? novoIdConversa() : `chat_${Date.now()}`,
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
  };

  if (identidade) {
    const agora = new Date();
    const chave = contactKey(normalizedPhone);
    const numberId = activeInstance.channelAccountId;
    if (chave && numberId) {
      // Duas aberturas ao mesmo tempo dão uma conversa só (INSERT ... ON CONFLICT na chave)
      // FIX-travas-descadastro: a criação fica fora de transação (releitura no 23505); o lead entra depois, com a trava dele
      const r = await acharOuCriarConversa(prisma, { clientId, numberId, contactKey: chave }, { ...newConv, leadId: null, at: agora });
      if (r.criada && newConv.leadId) {
        await atualizarConversaComVinculo(prisma, { clientId, conversationId: r.id, patch: { leadId: newConv.leadId }, soSeSemLead: true });
      }
      // 3.2: fora da transação da criação (a criação precisa reler no 23505); marca logo em seguida
      if (chatCursorEnabled() && (r.criada || r.adotada)) {
        await prisma.$transaction(async (tx) => { await travarEscrita(tx, clientId); await tocarConversas(tx, clientId, [r.id]); });
      }
      const conv = await prisma.chatConversation.findUniqueOrThrow({ where: { id: r.id }, omit: { messages: true } });
      res.status(r.criada ? 201 : 200).json({ conversation: conv });
      return;
    }
    // Chip sem conta de canal: sem chave única ainda; grava o que dá
    const created = await criarConversaComVinculo(prisma, clientId, newConv.leadId, (db) => db.chatConversation.create({
      data: { ...newConv, contactKey: chave, lastMessageAt: agora, messages: toJson([]) },
      omit: { messages: true },
    }));
    res.status(201).json({ conversation: created });
    return;
  }

  const created = await criarConversaComVinculo(prisma, clientId, newConv.leadId, (db) => db.chatConversation.create({
    data: { ...newConv, messages: toJson([]) },
    omit: { messages: true },
  }));
  res.status(201).json({ conversation: created });
}

/** Vincula a conversa a um lead do CRM (o lead precisa ser do mesmo cliente da conversa). */
export async function linkChatLead(req: Request, res: Response): Promise<void> {
  const leadId = typeof req.body?.leadId === "string" ? req.body.leadId : "";
  if (!leadId) {
    res.status(400).json({ error: "leadId é obrigatório" });
    return;
  }
  const conv = await prisma.chatConversation.findUnique({ where: { id: String(req.params.id) }, select: { id: true, clientId: true } });
  if (!conv || !(await clientAllowed(req, conv.clientId))) {
    res.status(404).json({ error: "Conversa não encontrada" });
    return;
  }
  const lead = await prisma.lead.findUnique({ where: { id: leadId }, select: { clientId: true } });
  if (!lead || lead.clientId !== conv.clientId) {
    res.status(404).json({ error: "Lead não encontrado" });
    return;
  }
  // FIX-travas-descadastro: cliente, leads (novo e antigo) FOR SHARE e só então a conversa (vinculoLead.ts)
  const updated = await atualizarConversaComVinculo(prisma, { clientId: conv.clientId, conversationId: conv.id, patch: { leadId } });
  if (!updated) {
    res.status(404).json({ error: "Conversa não encontrada" });
    return;
  }
  res.json({ conversation: { ...updated, potentialCents: Number(updated.potentialCents) } });
}

/** Histórico de uma conversa (mais antigas primeiro), até 500 mensagens. */
export async function listChatMessages(req: Request, res: Response): Promise<void> {
  const conv = await prisma.chatConversation.findUnique({ where: { id: String(req.params.id) }, select: { id: true, clientId: true } });
  if (!conv || !(await clientAllowed(req, conv.clientId))) {
    res.status(404).json({ error: "Conversa não encontrada" });
    return;
  }
  const rows = await prisma.chatMessage.findMany({
    where: { conversationId: conv.id },
    orderBy: { createdAt: "desc" },
    take: 500,
  });
  res.json({ messages: rows.reverse().map(chatMessageView) });
}

/**
 * Resposta da equipe na conversa: entra na fila de envio (outbox) e passa pelo SendGate.
 * O status da mensagem só vira SENT quando o gateway responder; sem gateway, NOT_SENT na hora.
 */
export async function sendChatMessage(req: Request, res: Response): Promise<void> {
  const { conversationId } = req.body;
  const text = typeof req.body.text === "string" ? req.body.text.trim() : "";
  const conv = conversationId
    ? await prisma.chatConversation.findUnique({
        where: { id: String(conversationId) },
        select: { id: true, chipKey: true, contactName: true, clientId: true, phone: true, contactPhone: true, numberId: true },
      })
    : null;
  // Restrito só envia em conversas do cliente-alvo
  if (!conv || !(await clientAllowed(req, conv.clientId))) {
    res.status(404).json({ error: "Conversa não encontrada" });
    return;
  }
  const orgId = orgDoUsuario(req);
  if (conv.chipKey && (!orgId || !(await chipDaOrganizacao(prisma, orgId, conv.chipKey)))) {
    res.status(404).json({ error: "Instância não encontrada" });
    return;
  }
  if (!text || text.length > 4096) {
    res.status(400).json({ error: "Escreva a mensagem (até 4096 caracteres)" });
    return;
  }
  const rawRequestId = req.body.clientRequestId;
  if (rawRequestId != null && (typeof rawRequestId !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(rawRequestId))) {
    res.status(400).json({ error: "Pedido inválido: clientRequestId" });
    return;
  }
  const clientRequestId: string | null = rawRequestId ?? null;
  const phone = (conv.phone || conv.contactPhone || "").replace(/\D/g, "");
  if (phone.length < 10) {
    res.status(400).json({ error: "Conversa sem telefone válido" });
    return;
  }

  const client = await prisma.client.findUnique({ where: { id: conv.clientId }, select: { organizationId: true } });
  const gateway = client ? await loadGatewayConfig(client.organizationId).catch(() => null) : null;
  const msgId = genId("cmsg");
  const outboxId = genId("wob");
  // Com clientRequestId, a repetição bate na chave única da fila (tipo, origem, destino)
  const sourceId = clientRequestId ? `${conv.clientId}:${req.user?.id ?? "anon"}:${clientRequestId}` : msgId;

  const target = conv;
  let created;
  try {
    created = await createChatMessage();
  } catch (err) {
    // 2.1b: conversa com outro responsável (CONVERSATION_SEND_LOCK_ENABLED); nada foi gravado
    if (err instanceof EnvioBloqueado) { await responderEnvioBloqueado(res, err); return; }
    // P2002 tem que ser tratado fora da transação: dentro dela a transação já abortou
    if (!(clientRequestId && gateway && err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
    const row = await prisma.whatsAppOutbox.findUnique({
      where: { sourceType_sourceId_recipient: { sourceType: "CHAT", sourceId, recipient: phone } },
      select: { id: true },
    });
    const existing = row ? await prisma.chatMessage.findFirst({ where: { outboxId: row.id } }) : null;
    if (!existing) throw err;
    res.status(200).json({ success: true, message: chatMessageView(existing) });
    return;
  }

  res.status(gateway ? 202 : 200).json({ success: Boolean(gateway), message: chatMessageView(created) });

  function createChatMessage() {
    return prisma.$transaction(async (tx) => {
      // 3.2: trava do cursor antes de qualquer escrita (ver inbox/chatCursor.ts)
      const cursor = chatCursorEnabled();
      if (cursor) await travarEscrita(tx, target.clientId);
      // 2.1b: só o responsável envia numa conversa assumida (chave desligada: não confere)
      await conferirEnvio(tx, target.id, target.clientId, req.user?.id);
      if (gateway) {
        await tx.whatsAppOutbox.create({
          data: {
            id: outboxId,
            clientId: target.clientId,
            instanceKey: target.chipKey || null,
            sourceType: "CHAT",
          ...outboxPriorityData("CHAT"),
            sourceId,
            recipient: phone,
            recipientKind: "CONTACT",
            recipientName: target.contactName,
            text,
            expiresAt: new Date(Date.now() + MAX_HOLD_MS),
            createdByUserId: req.user?.id ?? null,
          },
        });
      }
      const m = await tx.chatMessage.create({
        data: {
          id: msgId,
          conversationId: target.id,
          sender: "AGENT",
          text,
          status: gateway ? "QUEUED" : "NOT_SENT",
          statusReason: gateway ? (sendsGloballyDisabled() ? "envios de WhatsApp desligados no momento" : null) : NOT_CONFIGURED,
          outboxId: gateway ? outboxId : null,
          createdByUserId: req.user?.id ?? null,
          // 1.8-c: colunas novas só com a chave ligada (desligada, ficam nulas como hoje)
          ...(chatIdentityEnabled()
            ? colunasMensagem({ direction: "OUT", origin: "PANEL", clientId: target.clientId, numberId: target.numberId })
            : {}),
        },
      });
      await tx.chatConversation.update({
        where: { id: target.id },
        data: { lastMessage: text.slice(0, 200), lastMessageTime: chatMessageView(m).time },
      });
      // 1.7-c: data real da última mensagem (só anda para frente)
      if (chatIdentityEnabled()) await marcarSaida(tx, target.id, m.createdAt);
      // 2.1c: primeira resposta humana, só quando entrou na fila (sem gateway não saiu nada)
      if (gateway) await marcarRespostaHumana(tx, target.id, "PANEL", m.createdAt);
      if (cursor) {
        await tocarMensagens(tx, { ids: [m.id] });
        await tocarConversas(tx, target.clientId, [target.id]);
      }
      return m;
    });
  }
}

/**
 * Preview do motor SendGate (Spintax + Jitter Gaussiano)
 */
export async function previewSendGate(req: Request, res: Response): Promise<void> {
  const { text, leadName = "Contato" } = req.body;
  const p = previewText(text || "{Olá|Oi|Tudo bem}, {nome}! Segue seu {acesso|link exclusivo}.", String(leadName));
  res.json({
    success: true,
    originalText: text,
    parsedMessage: p.text,
    gaussianDelaySeconds: p.delaySeconds,
    isCoffeeBreak: false,
    diagnostic: `Intervalo sorteado de ${p.delaySeconds}s entre envios do mesmo chip (mínimo de 15s). Só pré-visualização: nada foi enviado.`,
  });
}

/** PATCH /api/whatsapp/instances/:instanceKey/cap: muda o teto diário (0.35). Subir é só da agência. */
export async function setInstanceCap(req: Request, res: Response): Promise<void> {
  if (!capRulesOn()) { res.status(404).json({ error: "Rota não encontrada" }); return; }
  if (denyAttendant(req, res, "alterar chips")) return;
  const instanceKey = String(req.params.instanceKey);
  const current = await prisma.whatsAppInstance.findUnique({ where: { instanceKey } });
  if (!current || !(await canManageInstance(req, current))) {
    res.status(404).json({ error: "Instância não encontrada" });
    return;
  }
  const scoped = isScopedUser(req.user);
  const d = decidirMudancaTeto({ atual: current.dailySendCap, novo: req.body?.dailySendCap, irrestrito: !scoped, motivo: req.body?.motivo });
  if ("erro" in d) {
    res.status(d.erro).json({ error: d.mensagem, code: d.code });
    return;
  }
  if ("semMudanca" in d) {
    res.json({ success: true, instance: { ...current, proxy: maskProxy(current.proxy, scoped) } });
    return;
  }
  let inst;
  try {
    inst = await prisma.$transaction(async (tx) => {
      // Só grava se o teto ainda é o lido: o before do evento fica certo
      const atualizado = await tx.whatsAppInstance.update({
        where: { instanceKey, dailySendCap: current.dailySendCap },
        data: { dailySendCap: d.teto },
      });
      await tx.governanceEvent.create({
        data: {
          organizationId: orgDoUsuario(req),
          clientId: current.clientId,
          actorUserId: req.user?.id ?? null,
          kind: "teto",
          target: `whatsapp.chip:${instanceKey}`,
          before: { dailySendCap: current.dailySendCap },
          after: { dailySendCap: d.teto },
          motivo: d.motivo,
          approvalVia: d.subiu ? "atestado_admin" : null,
        },
      });
      return atualizado;
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2025") {
      res.status(409).json({ error: "O limite deste número mudou agora. Abra de novo e tente outra vez.", code: "CAP_MUDOU" });
      return;
    }
    throw err;
  }
  res.json({ success: true, instance: { ...inst, proxy: maskProxy(inst.proxy, scoped) } });
}
