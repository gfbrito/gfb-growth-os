/**
 * 3.2: cursor "o que mudou desde" (CHAT_CURSOR_ENABLED). Gravação marcada nos caminhos existentes,
 * keyset sem pular nem repetir, escopo, e alteração concorrente que não se perde.
 * Sem ALLOW_DB_TESTS=1 pula; com ele, banco fora do padrão (_test, host local) fica vermelho.
 */
import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";

const f = novaFabrica();
afterEach(() => { delete process.env.CHAT_CURSOR_ENABLED; });
after(async () => {
  if (!enabled) return;
  const { prisma } = await import("../../services/db.js");
  await prisma.appSetting.deleteMany({ where: { organizationId: { startsWith: f.prefixo } } });
  await f.limpar();
  await prisma.$disconnect();
});

const ligar = () => { process.env.CHAT_CURSOR_ENABLED = "1"; };
const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

function resFalso() {
  const out: { status: number; json: any } = { status: 200, json: undefined };
  const res: any = {
    status(c: number) { out.status = c; return res; },
    json(j: unknown) { out.json = j; return res; },
  };
  return { out, res };
}

async function cenario() {
  const { prisma } = await import("../../services/db.js");
  const org = await f.organizacao();
  const cli = await f.cliente(org);
  const chip = await f.chip(cli);
  const conv = await f.conversa(cli, { chipKey: chip.instanceKey });
  await prisma.appSetting.create({
    data: { organizationId: org.id, key: "whatsapp.gateway", value: { provider: "evolution", url: "http://127.0.0.1:1", token: "t-teste" } },
  });
  const user = { id: `${f.prefixo}-u`, organizationId: org.id, role: "ADMIN", access: null };
  return { prisma, org, cli, conv, user };
}

async function mudancas(user: unknown, query: Record<string, unknown>) {
  const { listChatChanges } = await import("./changes.controller.js");
  const { out, res } = resFalso();
  await listChatChanges({ query, user } as any, res);
  return out;
}

async function enviar(user: any, conversationId: string, text: string) {
  const { sendChatMessage } = await import("../whatsapp/whatsapp.controller.js");
  const { out, res } = resFalso();
  await sendChatMessage({ body: { conversationId, text }, user } as any, res);
  return out;
}

/** Lê tudo até hasMore=false, devolvendo as mensagens e o cursor final. */
async function drenar(user: unknown, clientId: string, cursor: string, limit = 2) {
  const msgs: string[] = [];
  const convs: string[] = [];
  for (let i = 0; i < 500; i++) {
    const r = await mudancas(user, { clientId, cursor, limit: String(limit) });
    // 503 RETRY (trava ocupada além de ESPERA_TRAVA): a tela tenta de novo com o mesmo cursor
    if (r.status === 503 && r.json?.code === "RETRY") { await esperar(20); continue; }
    assert.equal(r.status, 200, JSON.stringify(r.json));
    msgs.push(...r.json.messages.map((m: any) => m.id));
    convs.push(...r.json.conversations.map((c: any) => c.id));
    cursor = r.json.cursor;
    if (!r.json.hasMore) break;
  }
  return { msgs, convs, cursor };
}

test("chave desligada: rota 404 e envio não marca updated_at", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma, cli, conv, user } = await cenario();
  assert.equal((await mudancas(user, { clientId: cli.id })).status, 404);
  const r = await enviar(user, conv.id, "Oi");
  assert.equal(r.status, 202);
  const m = await prisma.chatMessage.findUniqueOrThrow({ where: { id: r.json.message.id } });
  assert.equal(m.updatedAt, null);
  assert.equal(m.clientId, null);
  assert.equal((await prisma.chatConversation.findUniqueOrThrow({ where: { id: conv.id } })).updatedAt, null);
});

test("ligada: envio, resultado da fila e vínculo aparecem; keyset em páginas de 2 sem pular nem repetir", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  ligar();
  const { prisma, cli, conv, user } = await cenario();
  const ini = await mudancas(user, { clientId: cli.id });
  assert.equal(ini.status, 200);
  assert.deepEqual([ini.json.messages.length, ini.json.conversations.length], [0, 0]);

  const ids: string[] = [];
  for (let i = 0; i < 5; i++) ids.push((await enviar(user, conv.id, `m${i}`)).json.message.id);
  const m0 = await prisma.chatMessage.findUniqueOrThrow({ where: { id: ids[0] } });
  assert.ok(m0.updatedAt, "envio marca updated_at");
  assert.equal(m0.clientId, cli.id, "client_id vem da conversa");

  const a = await drenar(user, cli.id, ini.json.cursor);
  assert.deepEqual(a.msgs, ids, "5 mensagens, em ordem, sem repetir");
  assert.deepEqual(a.convs, [conv.id], "conversa uma vez (estado atual)");

  // Nada novo: volta vazio e o cursor não anda para trás
  const b = await drenar(user, cli.id, a.cursor);
  assert.deepEqual([b.msgs, b.convs], [[], []]);

  // Resultado da fila (syncSource) muda o status da mensagem antiga: reaparece com o estado novo
  const outboxId = m0.outboxId!;
  const linha = await prisma.whatsAppOutbox.findUniqueOrThrow({ where: { id: outboxId } });
  const { comCursor, tocarMensagens } = await import("./chatCursor.js");
  await comCursor(prisma, linha.clientId, (db) => db.chatMessage.updateMany({ where: { outboxId }, data: { status: "SENT" } }),
    (tx) => tocarMensagens(tx, { ids: [ids[0]] }));
  const c = await drenar(user, cli.id, b.cursor);
  assert.deepEqual(c.msgs, [ids[0]]);

  // Vínculo de lead (PATCH) marca a conversa
  const { linkChatLead } = await import("../whatsapp/whatsapp.controller.js");
  const lead = await f.lead(cli);
  const { res } = resFalso();
  await linkChatLead({ params: { id: conv.id }, body: { leadId: lead.id }, user } as any, res);
  const d = await drenar(user, cli.id, c.cursor);
  assert.deepEqual(d.convs, [conv.id]);
});

test("ligada: resultado da fila pelo executor (settle → syncSource) marca a mensagem", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  ligar();
  const { prisma, cli, conv, user } = await cenario();
  const ini = await mudancas(user, { clientId: cli.id });
  const env = await enviar(user, conv.id, "fila");
  const a = await drenar(user, cli.id, ini.json.cursor);
  const msg = await prisma.chatMessage.findUniqueOrThrow({ where: { id: env.json.message.id } });
  const row = await prisma.whatsAppOutbox.findUniqueOrThrow({ where: { id: msg.outboxId! } });
  // Linha na última tentativa com aluguel vencido: o executor fecha FAILED sem enviar (settle → syncSource)
  await prisma.whatsAppOutbox.update({ where: { id: row.id }, data: { status: "SENDING", attempts: 99 } });
  const { processOutboxRow } = await import("../whatsapp/outbox.executor.js");
  const fresh = await prisma.whatsAppOutbox.findUniqueOrThrow({ where: { id: row.id } });
  assert.equal(await processOutboxRow(fresh as any, {} as any), "FAILED");
  const b = await drenar(user, cli.id, a.cursor);
  assert.deepEqual(b.msgs, [msg.id]);
  assert.equal((await prisma.chatMessage.findUniqueOrThrow({ where: { id: msg.id } })).status, "FAILED");
});

test("abrir conversa marca a conversa nova", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  ligar();
  const { cli, user } = await cenario();
  const ini = await mudancas(user, { clientId: cli.id });
  const { openChat } = await import("../whatsapp/whatsapp.controller.js");
  await f.chip(cli, { status: "CONNECTED" });
  const { out, res } = resFalso();
  await openChat({ body: { clientId: cli.id, phone: "5511987654321", contactName: "Novo" }, user } as any, res);
  assert.equal(out.status, 201);
  const a = await drenar(user, cli.id, ini.json.cursor);
  assert.deepEqual(a.convs, [out.json.conversation.id]);
});

test("escrita em voo quando o leitor chega: o leitor espera o commit e não perde a alteração", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  ligar();
  const { prisma, cli, conv, user } = await cenario();
  const ini = await mudancas(user, { clientId: cli.id });
  const { travarEscrita, tocarConversas } = await import("./chatCursor.js");

  let soltar!: () => void;
  const segura = new Promise<void>((r) => { soltar = r; });
  let marcou!: () => void;
  const marcada = new Promise<void>((r) => { marcou = r; });
  const escrita = prisma.$transaction(async (tx) => {
    await travarEscrita(tx, cli.id);
    await tx.chatConversation.update({ where: { id: conv.id }, data: { stage: "Em voo" } });
    await tocarConversas(tx, cli.id, [conv.id]); // updated_at já gravado, ainda sem commit
    marcou();
    await segura;
  }, { timeout: 10_000 });
  await marcada;

  let leu = false;
  let recusas = 0;
  // Como a tela: 503 RETRY (trava além de ESPERA_TRAVA) tenta de novo com o mesmo cursor
  const leitura = (async () => {
    for (;;) {
      const r = await mudancas(user, { clientId: cli.id, cursor: ini.json.cursor });
      if (r.status === 503 && r.json?.code === "RETRY") { recusas++; await esperar(20); continue; }
      leu = true;
      return r;
    }
  })();
  // Espera o evento (1ª recusa), não um tempo fixo: sob carga uma leitura passa de 600 ms (18/12).
  const limite = Date.now() + 15_000;
  while (recusas < 1 && !leu && Date.now() < limite) await esperar(20);
  assert.equal(leu, false, "sem resposta 200 enquanto a escrita está em voo");
  assert.ok(recusas >= 1, "trava presa além de 250 ms dá 503 RETRY");
  soltar();
  await escrita;
  const r = await leitura;
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.conversations.map((c: any) => [c.id, c.stage]), [[conv.id, "Em voo"]]);
  const de2 = await drenar(user, cli.id, r.json.cursor);
  assert.deepEqual(de2.convs, [], "não repete");
});

test("alteração concorrente durante a leitura (depois do ponto estável): sai na consulta seguinte, uma vez", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  ligar();
  const { prisma, cli, conv, user } = await cenario();
  const ini = await mudancas(user, { clientId: cli.id });
  const env1 = await enviar(user, conv.id, "antes");
  const { lerMudancas, decodificar } = await import("./chatCursor.js");

  let env2: any;
  // Entre o ponto estável e a leitura das linhas, outra transação envia e commita
  const r1 = await lerMudancas(cli.id, decodificar(ini.json.cursor, cli.id), 100, async () => {
    env2 = await enviar(user, conv.id, "durante");
  });
  assert.deepEqual(r1.messages.map((m) => m.id), [env1.json.message.id], "a do meio fica para depois");
  const r2 = await drenar(user, cli.id, r1.cursor);
  assert.deepEqual(r2.msgs, [env2.json.message.id], "aparece na seguinte, uma vez");
  assert.ok((await prisma.chatMessage.count({ where: { conversationId: conv.id } })) === 2);
});

test("muitas escritas concorrentes com leituras seguidas: nenhuma mensagem perdida nem repetida", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  ligar();
  const { cli, conv, user } = await cenario();
  const ini = await mudancas(user, { clientId: cli.id });
  let cursor = ini.json.cursor as string;
  const vistos: string[] = [];
  let fim = false;
  const leitor = (async () => {
    while (!fim) {
      const r = await drenar(user, cli.id, cursor, 3);
      vistos.push(...r.msgs);
      cursor = r.cursor;
      // Cede o pool de conexões e o laço de eventos às 20 escritas: sem isso o leitor satura ambos sob carga.
      await esperar(5);
    }
  })();
  // 20 escritas com no máximo 6 em voo ao mesmo tempo (janela deslizante): continua concorrente na trava do cliente,
  // mas não estoura o maxWait de 2 s da transação esperando conexão do pool quando a máquina está carregada.
  const ids: string[] = new Array(20);
  let prox = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let i = prox++; i < 20; i = prox++) ids[i] = (await enviar(user, conv.id, `c${i}`)).json.message.id;
  }));
  const enviados = ids;
  fim = true;
  await leitor;
  const r = await drenar(user, cli.id, cursor, 3);
  vistos.push(...r.msgs);
  assert.equal(new Set(vistos).size, vistos.length, "sem repetir");
  assert.deepEqual([...vistos].sort(), [...enviados].sort(), "sem perder");
});

test("trava presa além do prazo: 503 para a tela tentar de novo", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  ligar();
  const { prisma, cli, user } = await cenario();
  const { travarEscrita } = await import("./chatCursor.js");
  let soltar!: () => void;
  const segura = new Promise<void>((r) => { soltar = r; });
  let presa!: () => void;
  const travada = new Promise<void>((r) => { presa = r; });
  const escrita = prisma.$transaction(async (tx) => { await travarEscrita(tx, cli.id); presa(); await segura; }, { timeout: 10_000 });
  await travada;
  const r = await mudancas(user, { clientId: cli.id });
  soltar();
  await escrita;
  assert.equal(r.status, 503);
});

test("escopo: outra organização 404; restrito sem whatsapp 404; cursor de outro cliente 400", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  ligar();
  const a = await cenario();
  const b = await cenario();
  assert.equal((await mudancas(b.user, { clientId: a.cli.id })).status, 404);
  const restrito = { id: "r", organizationId: a.org.id, role: "COLLABORATOR", access: { [a.cli.id]: ["crm"] } };
  assert.equal((await mudancas(restrito, { clientId: a.cli.id })).status, 404);
  const cursorB = (await mudancas(b.user, { clientId: b.cli.id })).json.cursor;
  assert.equal((await mudancas(a.user, { clientId: a.cli.id, cursor: cursorB })).status, 400);
  assert.equal((await mudancas(a.user, { clientId: a.cli.id, cursor: "lixo" })).status, 400);
  assert.equal((await mudancas(a.user, { clientId: a.cli.id, limit: "0" })).status, 400);
  // Mensagem de B nunca sai no cursor de A
  const ini = await mudancas(a.user, { clientId: a.cli.id });
  await enviar(b.user, b.conv.id, "de B");
  const r = await drenar(a.user, a.cli.id, ini.json.cursor);
  assert.deepEqual([r.msgs, r.convs], [[], []]);
});

test("abrir conversa com a identidade ligada (acharOuCriarConversa) marca a conversa criada", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  ligar();
  process.env.WHATSAPP_CHAT_IDENTITY_ENABLED = "1";
  try {
    const { prisma, org, cli, user } = await cenario();
    const conta = `${f.prefixo}-ca-${cli.id.slice(-6)}`;
    const chip = await f.chip(cli, { status: "CONNECTED" });
    await prisma.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
      VALUES (${conta}, 'whatsapp', ${chip.instanceKey}, ${cli.id}, ${org.id}, 'CLIENT', 'nenhum', 'evolution')`;
    await prisma.whatsAppInstance.update({ where: { id: chip.id }, data: { channelAccountId: conta } });
    const ini = await mudancas(user, { clientId: cli.id });
    const { openChat } = await import("../whatsapp/whatsapp.controller.js");
    const { out, res } = resFalso();
    await openChat({ body: { clientId: cli.id, phone: "5511976543210", contactName: "Chave", instanceKey: chip.instanceKey }, user } as any, res);
    assert.equal(out.status, 201);
    const a = await drenar(user, cli.id, ini.json.cursor);
    assert.deepEqual(a.convs, [out.json.conversation.id]);
    await prisma.chatConversation.deleteMany({ where: { clientId: cli.id } });
    await prisma.whatsAppInstance.update({ where: { id: chip.id }, data: { channelAccountId: null } });
    await prisma.$executeRaw`DELETE FROM channel_accounts WHERE id = ${conta}`;
  } finally {
    delete process.env.WHATSAPP_CHAT_IDENTITY_ENABLED;
  }
});

test("mesma mensagem alterada duas vezes (envio e resultado da fila) entre leituras: sai uma vez, no estado final", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  ligar();
  const { prisma, cli, conv, user } = await cenario();
  const ini = await mudancas(user, { clientId: cli.id });
  const a = await drenar(user, cli.id, ini.json.cursor);
  const env = await enviar(user, conv.id, "duas vezes");
  const msg = await prisma.chatMessage.findUniqueOrThrow({ where: { id: env.json.message.id } });
  assert.equal(msg.status, "QUEUED");
  await prisma.whatsAppOutbox.update({ where: { id: msg.outboxId! }, data: { status: "SENDING", attempts: 99 } });
  const { processOutboxRow } = await import("../whatsapp/outbox.executor.js");
  const row = await prisma.whatsAppOutbox.findUniqueOrThrow({ where: { id: msg.outboxId! } });
  assert.equal(row.sourceId, msg.id, "sem clientRequestId o sourceId é o id da mensagem");
  assert.equal(await processOutboxRow(row as any, {} as any), "FAILED");
  const r = await mudancas(user, { clientId: cli.id, cursor: a.cursor });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.messages.map((m: any) => [m.id, m.status]), [[msg.id, "FAILED"]]);
  const de2 = await drenar(user, cli.id, r.json.cursor);
  assert.deepEqual(de2.msgs, []);
});

test("resultado da fila de envio com clientRequestId (sourceId composto) também marca a mensagem", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  ligar();
  const { prisma, cli, conv, user } = await cenario();
  const { sendChatMessage } = await import("../whatsapp/whatsapp.controller.js");
  const { out, res } = resFalso();
  await sendChatMessage({ body: { conversationId: conv.id, text: "com pedido", clientRequestId: "req-3-2-cursor" }, user } as any, res);
  const msg = await prisma.chatMessage.findUniqueOrThrow({ where: { id: out.json.message.id } });
  const a = await drenar(user, cli.id, (await mudancas(user, { clientId: cli.id })).json.cursor);
  await prisma.whatsAppOutbox.update({ where: { id: msg.outboxId! }, data: { status: "SENDING", attempts: 99 } });
  const row = await prisma.whatsAppOutbox.findUniqueOrThrow({ where: { id: msg.outboxId! } });
  assert.ok(row.sourceId.includes(":"));
  const { processOutboxRow } = await import("../whatsapp/outbox.executor.js");
  assert.equal(await processOutboxRow(row as any, {} as any), "FAILED");
  const b = await drenar(user, cli.id, a.cursor);
  assert.deepEqual(b.msgs, [msg.id]);
});
