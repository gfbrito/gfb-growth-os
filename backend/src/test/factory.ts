/**
 * Fábrica de dados para teste com banco. Cada novaFabrica() tem um prefixo próprio:
 * todo id e todo campo único criado começa com ele, e limpar() apaga só isso.
 * Uso: const f = novaFabrica(); ...; after(() => f.limpar()).
 * Não lê process.env e não depende de usuário ou cliente semente.
 */
import type { PrismaClient } from "@prisma/client";

type Dados = Record<string, unknown>;
type Linha = { id: string; [campo: string]: any };

const usados = new Set<string>();

/** t + tempo em base36 + 4 letras: 13 caracteres, único por chamada no processo. */
export function gerarPrefixo(): string {
  for (;;) {
    let letras = "";
    for (let i = 0; i < 4; i++) letras += String.fromCharCode(97 + Math.floor(Math.random() * 26));
    const p = `t${Date.now().toString(36)}${letras}`;
    if (!usados.has(p)) {
      usados.add(p);
      return p;
    }
  }
}

export function novaFabrica(dbPassado?: PrismaClient) {
  const prefixo = gerarPrefixo();
  let n = 0;
  const proximo = () => ++n;
  let dbCache: PrismaClient | undefined = dbPassado;
  // Só importa o serviço de banco quando nenhum db foi passado (o teste puro não abre conexão).
  const db = async (): Promise<PrismaClient> => {
    if (!dbCache) dbCache = (await import("../services/db.js")).prisma;
    return dbCache;
  };

  async function organizacao(extra: Dados = {}): Promise<Linha> {
    const i = proximo();
    return (await db()).organization.create({
      data: { id: `${prefixo}-org-${i}`, name: `Org ${prefixo} ${i}`, slug: `${prefixo}-org-${i}`, ...extra },
    });
  }

  async function cliente(org?: { id: string } | null, extra: Dados = {}): Promise<Linha> {
    const dono = org ?? (await organizacao());
    const i = proximo();
    const agora = new Date();
    return (await db()).client.create({
      data: {
        id: `${prefixo}-cli-${i}`,
        organizationId: dono.id,
        name: `Cliente ${prefixo} ${i}`,
        slug: `${prefixo}-cli-${i}`,
        createdAt: agora,
        updatedAt: agora,
        ...extra,
      } as any,
    });
  }

  async function usuario(opts: {
    role: string;
    clientIds: string[];
    modules?: string[];
    organizationId?: string;
    extra?: Dados;
  }): Promise<Linha> {
    const d = await db();
    let achada = opts.organizationId;
    if (!achada && opts.clientIds[0]) {
      achada = (await d.client.findUnique({ where: { id: opts.clientIds[0] }, select: { organizationId: true } }))?.organizationId;
    }
    const organizationId: string = achada ?? (await organizacao()).id;
    const i = proximo();
    const user = await d.user.create({
      data: {
        id: `${prefixo}-usr-${i}`,
        email: `${prefixo}-usr-${i}@teste.local`,
        name: `Usuário ${prefixo} ${i}`,
        passwordHash: "sem-senha", // não é hash válido: o login por senha não funciona de propósito
        ...opts.extra,
      } as any,
    });
    await d.organizationMember.create({
      data: { id: `${prefixo}-mem-${i}`, organizationId, userId: user.id, role: opts.role as any },
    });
    for (const clientId of opts.clientIds) {
      await d.clientMember.create({
        data: {
          id: `${prefixo}-cm-${proximo()}`,
          clientId,
          userId: user.id,
          ...(opts.modules ? { modules: opts.modules } : {}),
        },
      });
    }
    return user;
  }

  async function chip(cli: { id: string }, extra: Dados = {}): Promise<Linha> {
    const i = proximo();
    return (await db()).whatsAppInstance.create({
      data: { id: `${prefixo}-chip-${i}`, clientId: cli.id, name: `Chip ${prefixo} ${i}`, instanceKey: `${prefixo}-chip-${i}`, ...extra },
    });
  }

  async function conversa(cli: { id: string }, extra: Dados = {}): Promise<Linha> {
    const i = proximo();
    return (await db()).chatConversation.create({
      data: {
        id: `${prefixo}-conv-${i}`,
        clientId: cli.id,
        phone: `5511${String(900000000 + i)}`,
        contactName: `Contato ${prefixo} ${i}`,
        contactPhone: `5511${String(900000000 + i)}`,
        chipKey: `${prefixo}-chip`,
        stage: "LEAD",
        ...extra,
      },
    });
  }

  async function mensagemChat(conv: { id: string }, extra: Dados = {}): Promise<Linha> {
    const i = proximo();
    return (await db()).chatMessage.create({
      data: { id: `${prefixo}-msg-${i}`, conversationId: conv.id, sender: "CONTACT", text: `Mensagem ${i}`, status: "RECEIVED", ...extra },
    });
  }

  async function linhaFila(cli: { id: string }, extra: Dados = {}): Promise<Linha> {
    const i = proximo();
    return (await db()).whatsAppOutbox.create({
      data: {
        id: `${prefixo}-out-${i}`,
        clientId: cli.id,
        sourceType: "CHAT",
        sourceId: `${prefixo}-src-${i}`,
        recipient: `5511${String(800000000 + i)}`,
        recipientKind: "CONTACT",
        text: `Texto ${i}`,
        status: "PENDING",
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        ...extra,
      },
    });
  }

  async function lead(cli: { id: string }, extra: Dados = {}): Promise<Linha> {
    const i = proximo();
    const agora = new Date();
    return (await db()).lead.create({
      data: {
        id: `${prefixo}-lead-${i}`,
        clientId: cli.id,
        name: `Lead ${prefixo} ${i}`,
        email: `${prefixo}-lead-${i}@teste.local`,
        phone: `5511${String(700000000 + i)}`,
        lastSeen: agora,
        createdAt: agora,
        updatedAt: agora,
        ...extra,
      } as any,
    });
  }

  /** Apaga na ordem das chaves estrangeiras só o que tem o prefixo; devolve a contagem por tabela. */
  async function limpar(): Promise<Record<string, number>> {
    const d = await db();
    const p = { startsWith: prefixo };
    const conta: Record<string, number> = {};
    const passos: Array<[string, () => Promise<{ count: number }>]> = [
      ["chat_messages", () => d.chatMessage.deleteMany({ where: { OR: [{ id: p }, { conversationId: p }] } })],
      // 2.1c: notas antes da conversa, do cliente e da organização (FK RESTRICT)
      ["chat_conversation_notes", () => d.chatConversationNote.deleteMany({ where: { OR: [{ id: p }, { conversationId: p }, { clientId: p }, { organizationId: p }] } })],
      ["whatsapp_outbox", () => d.whatsAppOutbox.deleteMany({ where: { OR: [{ id: p }, { clientId: p }] } })],
      ["chat_conversations", () => d.chatConversation.deleteMany({ where: { OR: [{ id: p }, { clientId: p }] } })],
      ["leads", () => d.lead.deleteMany({ where: { OR: [{ id: p }, { clientId: p }] } })],
      ["whatsapp_instances", () => d.whatsAppInstance.deleteMany({ where: { OR: [{ id: p }, { instanceKey: p }] } })],
      ["client_members", () => d.clientMember.deleteMany({ where: { OR: [{ id: p }, { clientId: p }, { userId: p }] } })],
      ["organization_members", () => d.organizationMember.deleteMany({ where: { OR: [{ id: p }, { userId: p }, { organizationId: p }] } })],
      ["users", () => d.user.deleteMany({ where: { id: p } })],
      // FK RESTRICT para clients e organizations: sai antes deles
      ["privacy_requests", () => d.privacyRequest.deleteMany({ where: { OR: [{ id: p }, { clientId: p }, { organizationId: p }] } })],
      // S-org4: tarefas e rotinas com organization_id (FK RESTRICT) saem antes da organização
      ["tasks", () => d.task.deleteMany({ where: { OR: [{ id: p }, { clientId: p }, { organizationId: p }] } })],
      ["task_routines", () => d.taskRoutine.deleteMany({ where: { OR: [{ id: p }, { organizationId: p }] } })],
      ["clients", () => d.client.deleteMany({ where: { id: p } })],
      ["organizations", () => d.organization.deleteMany({ where: { id: p } })],
    ];
    for (const [tabela, apagar] of passos) conta[tabela] = (await apagar()).count;
    return conta;
  }

  return { prefixo, organizacao, cliente, usuario, chip, conversa, mensagemChat, linhaFila, lead, limpar };
}
