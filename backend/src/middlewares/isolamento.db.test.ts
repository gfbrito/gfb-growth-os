/**
 * Matriz de isolamento com banco (0.5b): usuário restrito do cliente A contra recursos do cliente B.
 * Pilha real (buildApp + listen(0) + fetch), dados próprios com prefixo único, apagados no fim.
 * Sem ALLOW_DB_TESTS=1 pula. Rota nova entra em CASOS.
 */
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { assertTestDatabase } from "../test/dbGuard.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";

// Sem gateway e sem ingestão pública: nada sai para a rede
delete process.env.EVOLUTION_API_URL;
delete process.env.EVOLUTION_API_KEY;
delete process.env.PUBLIC_INGEST_ENABLED;
// 3.2: rota do cursor ligada para a matriz cobrir /api/whatsapp/changes
process.env.CHAT_CURSOR_ENABLED = "1";

const P = `iso05b${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
const digitos = () => `55119${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;

/** Valores semeados. Tudo que é de B começa com `${P}-B` (ou é o telefone de B). */
const S = {
  org: `${P}-org`,
  org2: `${P}-org2`,
  owner: `${P}-owner`,
  admin: `${P}-admin`,
  cli2: `${P}-cli2`,
  chip2: `${P}-chip2`,
  chipOrfao: `${P}-orphan`,
  A: `${P}-A`,
  B: `${P}-B`,
  C: `${P}-C`,
  ua: `${P}-ua`,
  uac: `${P}-uac`,
  chipA: `${P}-A-chip`,
  chipB: `${P}-B-chip`,
  chipComum: `${P}-comum-chip`,
  chipEscolhido: `${P}-escolhido-chip`,
  convA: `${P}-A-conv`,
  convB: `${P}-B-conv`,
  convC: `${P}-C-conv`,
  msgB: `${P}-B-msg`,
  msgC: `${P}-C-msg`,
  textoB: `${P}-B-texto-secreto`,
  textoC: `${P}-C-texto`,
  nomeB: `${P}-B-nome`,
  contatoB: `${P}-B-contato`,
  launchB: `${P}-B-launch`,
  grupoB: `${P}-B-grupo`,
  tarefaB: `${P}-B-tarefa`,
  leadB: `${P}-B-lead`,
  emailB: `${P}-B-lead@teste.invalid`,
  linkB: `${P}-B-link`,
  telA: digitos(),
  telB: digitos(),
  telC: digitos(),
  inexistente: `${P}-X-nada`,
};

const VALORES_B = [
  S.B, S.chipB, S.convB, S.msgB, S.textoB, S.nomeB, S.contatoB,
  S.launchB, S.grupoB, S.tarefaB, S.leadB, S.emailB, S.linkB, S.telB,
];

type Resposta = { status: number; error?: string; code?: string };
// Quem recusa: o guarda (clientResourceGuard), o portão de acesso (enforceAccess) ou o handler
const GUARDA: Resposta = { status: 404, code: "NOT_FOUND", error: "Não encontrado" };
const ACESSO: Resposta = { status: 403, code: "CLIENT_ACCESS_DENIED" };

type Caso = {
  nome: string;
  quem?: "ua" | "uac";
  metodo?: string;
  caminho: string;
  corpo?: unknown;
  cabecalhos?: Record<string, string>;
  espera: Resposta;
  /** Texto que tem que aparecer no corpo (só nos casos 200). */
  contem?: string[];
};

const CASOS: Caso[] = [
  // 3. /api/whatsapp (api.routes.ts:277-289)
  { nome: "PATCH instances/:instanceKey de B", metodo: "PATCH", caminho: `/api/whatsapp/instances/${S.chipB}`, corpo: { status: "QUARANTINED" }, espera: GUARDA },
  { nome: "GET connect/:instanceKey de B", caminho: `/api/whatsapp/connect/${S.chipB}`, espera: GUARDA },
  { nome: "GET chats?clientId=B", caminho: `/api/whatsapp/chats?clientId=${S.B}`, espera: ACESSO },
  { nome: "GET chats sem clientId só traz A", caminho: "/api/whatsapp/chats", espera: { status: 200 }, contem: [S.convA] },
  { nome: "POST chats/open com clientId de B", metodo: "POST", caminho: "/api/whatsapp/chats/open", corpo: { clientId: S.B, phone: `+${S.telB}` }, espera: ACESSO },
  { nome: "POST chats/open com lead de B", metodo: "POST", caminho: "/api/whatsapp/chats/open", corpo: { leadId: S.leadB, phone: `+${S.telB}` }, espera: { status: 404, error: "Lead não encontrado" } },
  // Mesma resposta de chip inexistente: não revela que o chip de B existe
  { nome: "POST chats/open com chip de B", metodo: "POST", caminho: "/api/whatsapp/chats/open", corpo: { instanceKey: S.chipB, phone: `+${S.telB}` }, espera: { status: 409, error: "NO_CONNECTED_INSTANCE" } },
  { nome: "POST chats/send em conversa de B", metodo: "POST", caminho: "/api/whatsapp/chats/send", corpo: { conversationId: S.convB, text: "oi" }, espera: { status: 404, error: "Conversa não encontrada" } },
  { nome: "GET chats/:id/messages de B", caminho: `/api/whatsapp/chats/${S.convB}/messages`, espera: GUARDA },
  { nome: "PATCH chats/:id de B", metodo: "PATCH", caminho: `/api/whatsapp/chats/${S.convB}`, corpo: { leadId: S.leadB }, espera: GUARDA },
  { nome: "GET status?clientId=B", caminho: `/api/whatsapp/status?clientId=${S.B}`, espera: ACESSO },
  { nome: "GET changes?clientId=B", caminho: `/api/whatsapp/changes?clientId=${S.B}`, espera: ACESSO },
  { nome: "GET changes sem clientId fica em A", caminho: "/api/whatsapp/changes", espera: { status: 200 }, contem: ['"cursor"'] },
  { nome: "GET changes com X-Client-Id de B fica em A", caminho: "/api/whatsapp/changes", cabecalhos: { "X-Client-Id": S.B }, espera: { status: 200 }, contem: ['"cursor"'] },
  { nome: "uac GET changes?clientId=B", quem: "uac", caminho: `/api/whatsapp/changes?clientId=${S.B}`, espera: ACESSO },
  // X-Client-Id de cliente sem acesso é ignorado: responde o freio de A (B está pausado, A não)
  { nome: "GET status com X-Client-Id de B", caminho: "/api/whatsapp/status", cabecalhos: { "X-Client-Id": S.B }, espera: { status: 200 }, contem: ['"clientPaused":false'] },
  { nome: "PUT clients/:clientId/pause de B", metodo: "PUT", caminho: `/api/whatsapp/clients/${S.B}/pause`, corpo: { paused: false }, espera: { status: 403, code: "FORBIDDEN" } },

  // 4. Rotas que o padrão do guarda deixa passar (L782 rodada 1)
  { nome: "GET launches/groups/:id de B", caminho: `/api/launches/groups/${S.grupoB}`, espera: GUARDA },
  { nome: "PATCH launches/groups/:id de B", metodo: "PATCH", caminho: `/api/launches/groups/${S.grupoB}`, corpo: { status: "PAUSED" }, espera: GUARDA },
  { nome: "GET launches/groups?clientId=B", caminho: `/api/launches/groups?clientId=${S.B}`, espera: ACESSO },
  { nome: "GET launches/groups?launchId de B", caminho: `/api/launches/groups?launchId=${S.launchB}`, espera: { status: 404 } },
  { nome: "GET organic/B", caminho: `/api/organic/${S.B}`, espera: GUARDA },
  { nome: "GET organic/B/visao-geral", caminho: `/api/organic/${S.B}/visao-geral`, espera: GUARDA },
  { nome: "GET reports/B/links", caminho: `/api/reports/${S.B}/links`, espera: GUARDA },
  { nome: "DELETE reports/A/links/<link de B>", metodo: "DELETE", caminho: `/api/reports/${S.A}/links/${S.linkB}`, espera: { status: 404, code: "NOT_FOUND", error: "Link não encontrado." } },
  { nome: "GET tasks/:id de B", caminho: `/api/tasks/${S.tarefaB}`, espera: GUARDA },
  { nome: "PATCH crm/leads/:id de B", metodo: "PATCH", caminho: `/api/crm/leads/${S.leadB}`, corpo: { name: "x" }, espera: GUARDA },

  // 5. Troca de user.clientId (L782 rodada 4): uac (A e C), mesma sessão
  { nome: "uac lê conversa de C", quem: "uac", caminho: `/api/whatsapp/chats/${S.convC}/messages`, espera: { status: 200 }, contem: [S.textoC] },
  { nome: "uac não lê conversa de B", quem: "uac", caminho: `/api/whatsapp/chats/${S.convB}/messages`, espera: GUARDA },
  { nome: "uac com X-Client-Id de C não lê conversa de B", quem: "uac", caminho: `/api/whatsapp/chats/${S.convB}/messages`, cabecalhos: { "X-Client-Id": S.C }, espera: GUARDA },
  { nome: "conversa inexistente", caminho: `/api/whatsapp/chats/${S.inexistente}/messages`, espera: { status: 404, error: "Conversa não encontrada" } },
  { nome: "grupo inexistente", metodo: "PATCH", caminho: `/api/launches/groups/${S.inexistente}`, corpo: { status: "PAUSED" }, espera: { status: 404, error: "Grupo não encontrado" } },

  // 6. Chip compartilhado (clientId nulo): consulta sim, altera e pareia não
  { nome: "chip compartilhado aparece na lista", caminho: "/api/whatsapp/instances", espera: { status: 200 }, contem: [S.chipComum, S.chipA] },
  { nome: "PATCH chip compartilhado", metodo: "PATCH", caminho: `/api/whatsapp/instances/${S.chipComum}`, corpo: { status: "QUARANTINED" }, espera: GUARDA },
  { nome: "GET connect chip compartilhado", caminho: `/api/whatsapp/connect/${S.chipComum}`, espera: GUARDA },

  // 7. Chave do chip e QR (1.4): restrito não escolhe chave nem pareia, nem o chip do próprio cliente
  { nome: "GET connect do próprio chip (restrito não pareia)", caminho: `/api/whatsapp/connect/${S.chipA}`, espera: { status: 404, error: "Instância não encontrada" } },
  { nome: "POST instances com chave escolhida", metodo: "POST", caminho: "/api/whatsapp/instances", corpo: { name: "x", instanceKey: S.chipEscolhido }, espera: { status: 400, error: "A chave do chip é criada pelo sistema. Deixe o campo vazio." } },
];

describe("isolamento com banco: usuário de A contra recurso de B", { skip: enabled ? false : "sem ALLOW_DB_TESTS=1" }, () => {
  let prisma: typeof import("../services/prisma.js").prisma;
  let server: http.Server;
  let base = "";
  const tokens: Record<"ua" | "uac" | "owner" | "admin", string> = { ua: "", uac: "", owner: "", admin: "" };
  const foraDaRede: string[] = [];
  const fetchOriginal = globalThis.fetch;

  /** Estado de B (e do chip comum) que nenhuma chamada da matriz pode mudar. */
  async function estado() {
    const [cliB, chips, conv, msgs, outbox, grupo, link, lead, tarefa, convsA] = await Promise.all([
      prisma.client.findUnique({ where: { id: S.B }, select: { whatsappSendsPausedAt: true, whatsappSendsPausedBy: true } }),
      prisma.whatsAppInstance.findMany({ where: { instanceKey: { in: [S.chipB, S.chipComum] } }, select: { instanceKey: true, status: true }, orderBy: { instanceKey: "asc" } }),
      prisma.chatConversation.findUnique({ where: { id: S.convB }, select: { leadId: true, lastMessage: true } }),
      prisma.chatMessage.count({ where: { conversationId: S.convB } }),
      prisma.whatsAppOutbox.count({ where: { clientId: { in: [S.A, S.B, S.C] } } }),
      prisma.launchGroup.findUnique({ where: { id: S.grupoB }, select: { status: true } }),
      prisma.clientReportLink.findUnique({ where: { id: S.linkB }, select: { revokedAt: true } }),
      prisma.lead.findUnique({ where: { id: S.leadB }, select: { name: true } }),
      prisma.task.findUnique({ where: { id: S.tarefaB }, select: { status: true, deletedAt: true } }),
      prisma.chatConversation.count({ where: { clientId: S.A } }),
    ]);
    return { cliB, chips, conv, msgs, outbox, grupo, link, lead, tarefa, convsA };
  }

  before(async () => {
    assertTestDatabase(process.env.DATABASE_URL);
    // Qualquer fetch para fora do servidor do teste é falha (gateway, Meta, ...)
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (base && url.startsWith(base)) return fetchOriginal(input, init);
      foraDaRede.push(url);
      throw new Error(`chamada de rede proibida no teste: ${url}`);
    }) as typeof fetch;

    ({ prisma } = await import("../services/prisma.js"));
    const { buildApp } = await import("../app.js");
    const { env } = await import("../config/env.js");
    const jwt = (await import("jsonwebtoken")).default;

    const agora = new Date();
    await prisma.organization.create({ data: { id: S.org, name: `${P} org`, slug: S.org } });
    for (const [id, nome] of [[S.A, `${P}-A-nome`], [S.B, S.nomeB], [S.C, `${P}-C-nome`]]) {
      await prisma.client.create({
        data: {
          id, organizationId: S.org, name: nome, slug: id, createdAt: agora, updatedAt: agora,
          ...(id === S.B ? { whatsappSendsPausedAt: agora, whatsappSendsPausedBy: `${P}-B-pausou` } : {}),
        },
      });
    }
    await prisma.organization.create({ data: { id: S.org2, name: S.org2, slug: S.org2 } });
    await prisma.client.create({ data: { id: S.cli2, organizationId: S.org2, name: S.cli2, slug: S.cli2, createdAt: agora, updatedAt: agora } });
    await prisma.user.create({ data: { id: S.owner, email: `${S.owner}@teste.invalid`, name: S.owner, passwordHash: "x" } });
    await prisma.organizationMember.create({ data: { organizationId: S.org2, userId: S.owner, role: "OWNER" } });
    tokens.owner = jwt.sign({ sub: S.owner, sv: 0 }, env.JWT_ACCESS_SECRET, { algorithm: "HS256", expiresIn: 600 });
    await prisma.user.create({ data: { id: S.admin, email: `${S.admin}@teste.invalid`, name: S.admin, passwordHash: "x" } });
    await prisma.organizationMember.create({ data: { organizationId: S.org2, userId: S.admin, role: "ADMIN" } });
    tokens.admin = jwt.sign({ sub: S.admin, sv: 0 }, env.JWT_ACCESS_SECRET, { algorithm: "HS256", expiresIn: 600 });
    const modulos = ["whatsapp", "reports", "organic", "tasks", "crm"];
    for (const [id, clientes] of [[S.ua, [S.A]], [S.uac, [S.A, S.C]]] as const) {
      await prisma.user.create({ data: { id, email: `${id}@teste.invalid`, name: id, passwordHash: "x" } });
      await prisma.organizationMember.create({ data: { organizationId: S.org, userId: id, role: "GESTOR" } });
      for (const c of clientes) await prisma.clientMember.create({ data: { clientId: c, userId: id, modules: modulos } });
      tokens[id === S.ua ? "ua" : "uac"] = jwt.sign({ sub: id, sv: 0 }, env.JWT_ACCESS_SECRET, { algorithm: "HS256", expiresIn: 600 });
    }

    await prisma.whatsAppInstance.createMany({
      data: [
        { instanceKey: S.chipA, clientId: S.A, name: `${P}-A-chip`, phone: `+${S.telA}`, status: "CONNECTED" },
        { instanceKey: S.chipB, clientId: S.B, name: `${S.nomeB} chip`, phone: `+${S.telB}`, status: "DISCONNECTED" },
        { instanceKey: S.chipOrfao, clientId: null, name: S.chipOrfao, status: "CONNECTED" },
        { instanceKey: S.chip2, clientId: S.cli2, name: S.chip2, status: "CONNECTED" },
        { instanceKey: S.chipComum, clientId: null, organizationId: S.org, name: `${P}-comum`, status: "CONNECTED" },
      ],
    });
    const conv = (id: string, clientId: string, tel: string, chipKey: string, extra = {}) => ({
      id, clientId, phone: `+${tel}`, contactName: `${id}-contato`, contactPhone: `+${tel}`, chipKey, stage: "Atendimento", ...extra,
    });
    await prisma.chatConversation.createMany({
      data: [
        conv(S.convA, S.A, S.telA, S.chipA),
        conv(S.convB, S.B, S.telB, S.chipB, { contactName: S.contatoB, lastMessage: S.textoB }),
        conv(S.convC, S.C, S.telC, S.chipA),
      ],
    });
    await prisma.chatMessage.createMany({
      data: [
        { id: S.msgB, conversationId: S.convB, sender: "CONTACT", text: S.textoB, status: "RECEIVED" },
        { id: S.msgC, conversationId: S.convC, sender: "CONTACT", text: S.textoC, status: "RECEIVED" },
      ],
    });
    await prisma.launch.create({ data: { id: S.launchB, clientId: S.B, name: `${S.nomeB} lançamento`, slug: S.launchB, groupNamePattern: `${S.nomeB} {n}`, createdAt: agora } });
    await prisma.launchGroup.create({
      data: { id: S.grupoB, launchId: S.launchB, name: `${S.nomeB} grupo`, number: 1, maxMembers: 100, inviteUrl: `https://chat.whatsapp.com/${S.grupoB}`, whatsappGroupId: `${S.grupoB}@g.us`, position: 1, createdAt: agora },
    });
    await prisma.task.create({ data: { id: S.tarefaB, clientId: S.B, title: `${S.nomeB} tarefa`, createdAt: agora } });
    await prisma.lead.create({ data: { id: S.leadB, clientId: S.B, name: `${S.nomeB} lead`, email: S.emailB, phone: `+${S.telB}`, lastSeen: agora } });
    await prisma.clientReportLink.create({ data: { id: S.linkB, clientId: S.B, tokenHash: `${S.linkB}-hash` } });

    server = http.createServer(buildApp());
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    if (server) {
      await new Promise<void>((r) => {
        server.close(() => r());
        server.closeAllConnections();
      });
    }
    globalThis.fetch = fetchOriginal;
    if (!prisma) return;
    const clientes = [S.A, S.B, S.C, S.cli2];
    const convs = await prisma.chatConversation.findMany({ where: { clientId: { in: clientes } }, select: { id: true } });
    await prisma.chatMessage.deleteMany({ where: { conversationId: { in: convs.map((c) => c.id) } } });
    await prisma.chatConversation.deleteMany({ where: { clientId: { in: clientes } } });
    await prisma.whatsAppOutbox.deleteMany({ where: { clientId: { in: clientes } } });
    await prisma.launchGroup.deleteMany({ where: { launchId: S.launchB } });
    await prisma.launch.deleteMany({ where: { clientId: { in: clientes } } });
    await prisma.task.deleteMany({ where: { clientId: { in: clientes } } });
    await prisma.lead.deleteMany({ where: { clientId: { in: clientes } } });
    await prisma.clientReportLink.deleteMany({ where: { clientId: { in: clientes } } });
    await prisma.whatsAppInstance.deleteMany({ where: { instanceKey: { in: [S.chipA, S.chipB, S.chipComum, S.chip2, S.chipOrfao] } } });
    await prisma.user.deleteMany({ where: { id: { in: [S.ua, S.uac, S.owner, S.admin] } } });
    await prisma.client.deleteMany({ where: { id: { in: clientes } } });
    await prisma.organization.deleteMany({ where: { id: { in: [S.org, S.org2] } } });
    await prisma.$disconnect();
  });

  for (const c of CASOS) {
    test(`${c.quem ?? "ua"}: ${c.nome}`, async () => {
      const antes = await estado();
      const r = await fetchOriginal(base + c.caminho, {
        method: c.metodo ?? "GET",
        headers: {
          Authorization: `Bearer ${tokens[c.quem ?? "ua"]}`,
          ...(c.corpo !== undefined ? { "Content-Type": "application/json" } : {}),
          ...c.cabecalhos,
        },
        body: c.corpo !== undefined ? JSON.stringify(c.corpo) : undefined,
      });
      const texto = await r.text();
      assert.equal(r.status, c.espera.status, `status ${r.status}: ${texto.slice(0, 300)}`);
      const corpo = (() => {
        try {
          return JSON.parse(texto);
        } catch {
          return {};
        }
      })();
      if (c.espera.code !== undefined) assert.equal(corpo.code, c.espera.code, texto.slice(0, 300));
      if (c.espera.error !== undefined) assert.equal(corpo.error, c.espera.error, texto.slice(0, 300));
      for (const v of VALORES_B) assert.ok(!texto.includes(v), `corpo traz dado de B (${v}): ${texto.slice(0, 300)}`);
      for (const v of c.contem ?? []) assert.ok(texto.includes(v), `corpo sem ${v}: ${texto.slice(0, 300)}`);
      assert.deepEqual(await estado(), antes, "o banco de B mudou");
    });
  }

  test("OWNER isolado por organização nas rotas do WhatsApp", async () => {
    async function chamada(path: string, method = "GET", body?: unknown) {
      return fetchOriginal(base + path, { method, headers: { Authorization: `Bearer ${tokens.owner}`, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    }
    const lista = await chamada("/api/whatsapp/instances");
    const texto = await lista.text();
    assert.equal(lista.status, 200);
    assert.ok(texto.includes(S.chip2));
    assert.ok(!texto.includes(S.chipA) && !texto.includes(S.chipComum) && !texto.includes(S.chipOrfao));
    const { refreshChipStatuses } = await import("../modules/whatsapp/chipStatus.job.js");
    const resultados = await refreshChipStatuses(S.org2);
    assert.deepEqual(resultados.map((r) => r.instanceKey), [S.chip2]);
    for (const [path, method, body] of [
      [`/api/whatsapp/instances/${S.chipA}`, "PATCH", { status: "QUARANTINED" }],
      [`/api/whatsapp/connect/${S.chipA}`, "GET", undefined],
      [`/api/whatsapp/chats?clientId=${S.A}`, "GET", undefined],
      ["/api/whatsapp/chats/open", "POST", { clientId: S.A, phone: S.telA }],
      [`/api/whatsapp/chats/${S.convA}/messages`, "GET", undefined],
      ["/api/whatsapp/chats/send", "POST", { conversationId: S.convA, text: "oi" }],
      [`/api/whatsapp/changes?clientId=${S.A}`, "GET", undefined],
    ] as const) assert.equal((await chamada(path, method, body)).status, 404, path);
    const refresh = await chamada("/api/whatsapp/instances/refresh-status", "POST");
    const refreshTexto = await refresh.text();
    assert.equal(refresh.status, 200);
    assert.ok(refreshTexto.includes(S.chip2) && !refreshTexto.includes(S.chipA) && !refreshTexto.includes(S.chipOrfao));
    assert.equal((await chamada(`/api/whatsapp/instances/${S.chip2}`, "PATCH", { status: "CONNECTED" })).status, 200);
    const aberta = await chamada("/api/whatsapp/chats/open", "POST", { clientId: S.cli2, phone: S.telA });
    assert.equal(aberta.status, 201);
    const conversa = (await aberta.json() as any).conversation;
    assert.equal(conversa.chipKey, S.chip2);
    assert.equal(conversa.messages, undefined);
    const repetida = await chamada("/api/whatsapp/chats/open", "POST", { clientId: S.cli2, phone: S.telA });
    assert.equal((await repetida.json() as any).conversation.messages, undefined);
    assert.equal((await chamada("/api/whatsapp/chats/send", "POST", { conversationId: conversa.id, text: "oi" })).status, 200);
    assert.equal((await chamada("/api/whatsapp/chats/open", "POST", { clientId: S.cli2, phone: S.telA, leadId: S.leadB })).status, 404);
  });

  test("ADMIN isolado por organização nas rotas do WhatsApp", async () => {
    const r = await fetchOriginal(`${base}/api/whatsapp/instances`, { headers: { Authorization: `Bearer ${tokens.admin}` } });
    const texto = await r.text();
    assert.equal(r.status, 200);
    assert.ok(texto.includes(S.chip2));
    assert.ok(!texto.includes(S.chipA) && !texto.includes(S.chipComum) && !texto.includes(S.chipOrfao));
    const outro = await fetchOriginal(`${base}/api/whatsapp/instances/${S.chipA}`, { method: "PATCH", headers: { Authorization: `Bearer ${tokens.admin}`, "Content-Type": "application/json" }, body: JSON.stringify({ status: "QUARANTINED" }) });
    assert.equal(outro.status, 404);
  });

  test("automações e painel não incluem chips de outra organização", async () => {
    const get = (path: string, token: string) => fetchOriginal(base + path, { headers: { Authorization: `Bearer ${token}` } });
    // Só sobra conectado o chip compartilhado da outra organização (e o órfão).
    await prisma.whatsAppInstance.update({ where: { instanceKey: S.chip2 }, data: { status: "DISCONNECTED" } });
    try {
      const automacoes = await get(`/api/crm/automations?clientId=${S.cli2}`, tokens.admin);
      assert.equal(automacoes.status, 200);
      const corpo = await automacoes.json() as any;
      assert.equal(corpo.isWhatsAppConnected, false);
      assert.equal(corpo.connectedChip, null);
      const painel = await get("/api/dashboard/agency", tokens.admin);
      assert.equal(painel.status, 200);
      assert.equal((await painel.json() as any).whatsappHealth.totalInstances, 1);
      // O middleware bloqueia esta rota para restritos; verifica o controller diretamente.
      const { getAgencyDashboard } = await import("../modules/dashboard/dashboard.controller.js");
      let resultado: any;
      await getAgencyDashboard({ user: { role: "GESTOR", organizationId: S.org, clientId: S.A, access: {} } } as any, { json: (body: any) => { resultado = body; } } as any);
      assert.equal(resultado.whatsappHealth.totalInstances, 2);
    } finally {
      await prisma.whatsAppInstance.update({ where: { instanceKey: S.chip2 }, data: { status: "CONNECTED" } });
    }
  });

  test("chip com chave escolhida pelo restrito não foi gravado", async () => {
    assert.equal(await prisma.whatsAppInstance.findUnique({ where: { instanceKey: S.chipEscolhido } }), null);
  });

  test("ua sem chave: chip novo nasce com o prefixo da organização e do cliente", async () => {
    const r = await fetchOriginal(`${base}/api/whatsapp/instances`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.ua}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: `${P} novo` }),
    });
    assert.equal(r.status, 201);
    const chave = ((await r.json()) as { instance: { instanceKey: string } }).instance.instanceKey;
    const { prefixoChip } = await import("../modules/whatsapp/instanceKey.js");
    assert.ok(chave.startsWith(prefixoChip(S.org)), chave);
    const gravado = await prisma.whatsAppInstance.findUnique({ where: { instanceKey: chave } });
    assert.equal(gravado?.clientId, S.A);
    await prisma.whatsAppInstance.delete({ where: { instanceKey: chave } });
  });

  test("nenhuma chamada de rede para fora", () => {
    assert.deepEqual(foraDaRede, []);
  });
});
