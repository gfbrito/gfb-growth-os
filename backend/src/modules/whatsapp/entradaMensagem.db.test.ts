/**
 * 1.9/1 com banco: mensagem recebida vira linha em chat_messages, conversa achada ou criada,
 * idempotência, corrida, isolamento por cliente e organização, chave desligada.
 * Sem ALLOW_DB_TESTS=1 pula.
 */
import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const FLAGS = ["WHATSAPP_INBOUND_CYCLE_ENABLED", "INBOX_SSE_ENABLED"] as const;
const antes = Object.fromEntries(FLAGS.map((k) => [k, process.env[k]]));

const f = enabled ? novaFabrica() : null;
const contas: string[] = [];
let n = 0;

type Prisma = (typeof import("../../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}

afterEach(() => {
  for (const k of FLAGS) if (antes[k] === undefined) delete process.env[k]; else process.env[k] = antes[k];
});

after(async () => {
  if (!f) return;
  const p = await db();
  const pre = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM inbound_items WHERE external_account_id = ANY(${contas})`;
  await p.$executeRaw`DELETE FROM whatsapp_outbox WHERE client_id LIKE ${pre}`;
  await p.$executeRaw`DELETE FROM chat_messages WHERE conversation_id IN (SELECT id FROM chat_conversations WHERE client_id LIKE ${pre})`;
  await p.$executeRaw`DELETE FROM chat_conversations WHERE client_id LIKE ${pre}`;
  await p.whatsAppInstance.deleteMany({ where: { instanceKey: { startsWith: f.prefixo } } });
  await p.$executeRaw`DELETE FROM channel_accounts WHERE id LIKE ${pre}`;
  await f.limpar();
  await p.$disconnect();
});

const ligar = () => { process.env.WHATSAPP_INBOUND_CYCLE_ENABLED = "1"; };

/** Organização, cliente, conta do número e chip ligado à conta. */
async function numero(org?: { id: string }) {
  const p = await db();
  const o = org ?? (await f!.organizacao());
  const cli = await f!.cliente(o);
  const ext = `77${Date.now()}${++n}`;
  contas.push(ext);
  const conta = `${f!.prefixo}-ca-${n}`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${conta}, 'whatsapp', ${ext}, ${cli.id}, ${o.id}, 'CLIENT', 'nenhum', 'evogo')`;
  const chip = await f!.chip(cli, { status: "CONNECTED", organizationId: o.id, channelAccountId: conta });
  return { org: o, cli, conta, ext, chip };
}

type Num = Awaited<ReturnType<typeof numero>>;

async function item(num: Num, x: { sender?: string | null; pid?: string; kind?: string; scope?: string; clientId?: string | null; at?: Date; optout?: boolean } = {}): Promise<string> {
  const p = await db();
  const pid = x.pid ?? `3EB0${Date.now()}${++n}`;
  const kind = x.kind ?? "message";
  const [r] = await p.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO inbound_items (channel, channel_account_id, external_account_id, sender_external_id, client_id,
      organization_id, scope, kind, dedupe_key, state, provider_at, optout_candidate)
    VALUES ('whatsapp', ${num.conta}, ${num.ext}, ${x.sender === undefined ? "5511988887777" : x.sender},
      ${x.clientId === undefined ? num.cli.id : x.clientId}, ${num.org.id}, ${x.scope ?? "CLIENT"}, ${kind},
      ${`${kind}:${pid}`}, 'recebido', ${x.at ?? new Date("2026-12-15T12:00:00Z")}, ${x.optout ?? false})
    RETURNING id`;
  return r.id.toString();
}

async function mensagens(clientId: string) {
  const p = await db();
  return p.$queryRaw<Array<{ id: string; conversation_id: string; client_id: string; number_id: string; direction: string; origin: string; provider_message_id: string; message_at: Date; text: string; sender: string }>>`
    SELECT m.id, m.conversation_id, m.client_id, m.number_id, m.direction, m.origin, m.provider_message_id, m.message_at, m.text, m.sender
    FROM chat_messages m JOIN chat_conversations c ON c.id = m.conversation_id WHERE c.client_id = ${clientId} ORDER BY m.id`;
}

async function conversas(clientId: string) {
  const p = await db();
  return p.$queryRaw<Array<{ id: string; client_id: string; number_id: string; contact_key: string; last_inbound_at: Date | null; unread_count: number }>>`
    SELECT id, client_id, number_id, contact_key, last_inbound_at, unread_count FROM chat_conversations WHERE client_id = ${clientId}`;
}

test("grava a mensagem recebida com as colunas da 1.8 e acha ou cria a conversa", { skip }, async () => {
  ligar();
  const num = await numero();
  const { processarEntrada } = await import("./entradaMensagem.js");
  const at = new Date("2026-12-15T10:00:00Z");
  const r = await processarEntrada({ id: await item(num, { pid: "ABC1", at }) });
  assert.equal(r.resultado, "feito");
  const [m] = await mensagens(num.cli.id);
  assert.equal(m.direction, "IN");
  assert.equal(m.origin, "INBOUND");
  assert.equal(m.provider_message_id, "ABC1");
  assert.equal(m.client_id, num.cli.id);
  assert.equal(m.number_id, num.conta);
  assert.equal(m.sender, "CONTACT");
  assert.equal(m.text, "", "D17 provisória: conteúdo não é gravado");
  assert.equal(m.message_at.getTime(), at.getTime());
  const [c] = await conversas(num.cli.id);
  assert.equal(c.contact_key, "5511988887777");
  assert.equal(c.number_id, num.conta);
  assert.equal(c.last_inbound_at?.getTime(), at.getTime());
  assert.equal(c.unread_count, 1);
});

test("mesma mensagem entregue duas vezes = uma linha (reprocesso e corrida)", { skip }, async () => {
  ligar();
  const num = await numero();
  const { processarEntrada } = await import("./entradaMensagem.js");
  const id1 = await item(num, { pid: "DUP1" });
  const a = await processarEntrada({ id: id1 });
  const b = await processarEntrada({ id: id1 });
  assert.equal(a.messageId, b.messageId);
  assert.equal(b.gravou, false);
  // A entrada já deduplica o item (inbound_items_dedupe_uniq): webhook e consulta com o mesmo id caem na
  // mesma linha (ON CONFLICT). Aqui o mesmo item é processado cinco vezes ao mesmo tempo (dois ciclos ou
  // reprocesso em corrida); quem segura é a trava consultiva sobre (number_id, provider_message_id).
  const p = await db();
  const outros: string[] = [];
  for (let i = 0; i < 5; i++) {
    const [r] = await p.$queryRaw<Array<{ id: bigint }>>`
      INSERT INTO inbound_items (channel, channel_account_id, external_account_id, sender_external_id, client_id,
        organization_id, scope, kind, dedupe_key, state, via, provider_at)
      VALUES ('whatsapp', ${num.conta}, ${num.ext}, '5511988887777', ${num.cli.id}, ${num.org.id}, 'CLIENT', 'message',
        ${`message:DUP1`}, 'recebido', 'poll', now())
      ON CONFLICT (channel, external_account_id, dedupe_key) DO UPDATE SET via = 'poll' RETURNING id`;
    outros.push(r.id.toString());
  }
  const rs = await Promise.all(outros.map((id) => processarEntrada({ id })));
  assert.ok(rs.every((r) => r.resultado === "feito"));
  assert.equal((await mensagens(num.cli.id)).length, 1);
  assert.equal((await conversas(num.cli.id))[0].unread_count, 1);
});

test("duas mensagens simultâneas do mesmo contato = uma conversa e duas linhas", { skip }, async () => {
  ligar();
  const num = await numero();
  const { processarEntrada } = await import("./entradaMensagem.js");
  const ids = await Promise.all([item(num, { pid: "S1" }), item(num, { pid: "S2" }), item(num, { pid: "S3", sender: "551188887777" })]);
  const rs = await Promise.all(ids.map((id) => processarEntrada({ id })));
  assert.ok(rs.every((r) => r.resultado === "feito"));
  // 551188887777 é o mesmo celular sem o nono dígito: mesma contact_key
  const cs = await conversas(num.cli.id);
  assert.equal(cs.length, 1);
  assert.equal(cs[0].unread_count, 3);
  assert.equal((await mensagens(num.cli.id)).length, 3);
});

test("mesmo contato em clientes e organizações diferentes não mistura; item com cliente trocado é ignorado", { skip }, async () => {
  ligar();
  const a = await numero();
  const b = await numero(a.org);
  const c = await numero();
  const { processarEntrada } = await import("./entradaMensagem.js");
  for (const num of [a, b, c]) assert.equal((await processarEntrada({ id: await item(num, { pid: "IGUAL" }) })).resultado, "feito");
  for (const num of [a, b, c]) {
    const cs = await conversas(num.cli.id);
    assert.equal(cs.length, 1);
    assert.equal(cs[0].number_id, num.conta);
    const ms = await mensagens(num.cli.id);
    assert.equal(ms.length, 1);
    assert.equal(ms[0].client_id, num.cli.id);
    assert.equal(ms[0].conversation_id, cs[0].id);
  }
  // Item do número de A dizendo ser do cliente C (outra organização): nada é gravado
  const r = await processarEntrada({ id: await item(a, { pid: "TROCA", clientId: c.cli.id }) });
  assert.deepEqual([r.resultado, r.motivo], ["ignorado", "conta_divergente"]);
  assert.equal((await mensagens(c.cli.id)).length, 1);
  assert.equal((await mensagens(a.cli.id)).length, 1);
});

test("mestre, grupo, status e sem dono são ignorados com motivo e não gravam", { skip }, async () => {
  ligar();
  const num = await numero();
  const { processarEntrada } = await import("./entradaMensagem.js");
  const casos: Array<[Parameters<typeof item>[1], string]> = [
    [{ scope: "MASTER", clientId: null }, "mestre"],
    [{ sender: null }, "sem_contato"],
    [{ kind: "status" }, "adiado:status"],
    [{ kind: "chip_banido", sender: null }, "tipo_nao_tratado"],
    [{ scope: "UNKNOWN" }, "sem_dono"],
  ];
  for (const [x, motivo] of casos) {
    const r = await processarEntrada({ id: await item(num, x) });
    assert.deepEqual([r.resultado, r.motivo], ["ignorado", motivo]);
  }
  assert.equal((await mensagens(num.cli.id)).length, 0);
  assert.equal((await conversas(num.cli.id)).length, 0);
});

test("publica no barramento só com o SSE ligado, uma vez por mensagem, só com ids", { skip }, async () => {
  ligar();
  const num = await numero();
  const { processarEntrada } = await import("./entradaMensagem.js");
  const { subscribe } = await import("../inbox/bus.js");
  const vistos: any[] = [];
  const sair = subscribe((ev) => vistos.push(ev));
  try {
    delete process.env.INBOX_SSE_ENABLED;
    await processarEntrada({ id: await item(num, { pid: "B1" }) });
    assert.equal(vistos.length, 0);
    process.env.INBOX_SSE_ENABLED = "1";
    const id = await item(num, { pid: "B2" });
    const r = await processarEntrada({ id });
    await processarEntrada({ id });
    assert.equal(vistos.length, 1);
    assert.equal(vistos[0].type, "message.new");
    assert.equal(vistos[0].organizationId, num.org.id);
    assert.equal(vistos[0].clientId, num.cli.id);
    assert.deepEqual(vistos[0].data, { conversationId: r.conversationId, messageId: r.messageId, numberId: num.conta });
    assert.ok(!JSON.stringify(vistos[0]).includes("88887777"), "telefone não vai no evento");
  } finally { sair(); }
});

test("chave do ciclo desligada: nada registrado, ciclo não roda, item e conversa não mudam", { skip }, async () => {
  delete process.env.WHATSAPP_INBOUND_CYCLE_ENABLED;
  const num = await numero();
  const id = await item(num, { pid: "OFF1" });
  const { registrarEntradaWhatsapp, processarItemWhatsapp } = await import("./entradaMensagem.js");
  const { runWhatsAppInboundOnce } = await import("../channels/whatsappInbound.cycle.js");
  assert.equal(registrarEntradaWhatsapp(), false);
  assert.equal(await runWhatsAppInboundOnce(processarItemWhatsapp), null);
  const p = await db();
  const [it] = await p.$queryRaw<Array<{ state: string; attempts: number }>>`SELECT state, attempts FROM inbound_items WHERE id = ${BigInt(id)}`;
  assert.deepEqual(it, { state: "recebido", attempts: 0 });
  assert.equal((await mensagens(num.cli.id)).length, 0);
  assert.equal((await conversas(num.cli.id)).length, 0);
});

test("ciclo ligado de ponta a ponta: item vira feito e a mensagem é gravada uma vez", { skip }, async () => {
  ligar();
  const num = await numero();
  const id = await item(num, { pid: "CICLO1" });
  const { processarItemWhatsapp } = await import("./entradaMensagem.js");
  const { runWhatsAppInboundOnce, TRATAMENTOS_EXIGIDOS } = await import("../channels/whatsappInbound.cycle.js");
  const tudoPronto = () => runWhatsAppInboundOnce(processarItemWhatsapp, undefined, TRATAMENTOS_EXIGIDOS);
  await tudoPronto();
  const p = await db();
  const [it] = await p.$queryRaw<Array<{ state: string }>>`SELECT state FROM inbound_items WHERE id = ${BigInt(id)}`;
  assert.equal(it.state, "feito");
  // Queda entre gravar e fechar o item: o item volta e o reprocesso não duplica
  await p.$executeRaw`UPDATE inbound_items SET state = 'recebido', locked_until = NULL WHERE id = ${BigInt(id)}`;
  await tudoPronto();
  assert.equal((await mensagens(num.cli.id)).length, 1);
});

test("chave ligada com a trava: ciclo não roda e o item não muda", { skip }, async () => {
  ligar();
  const num = await numero();
  const id = await item(num, { pid: "TRAVA1" });
  const { processarItemWhatsapp, registrarEntradaWhatsapp } = await import("./entradaMensagem.js");
  const { runWhatsAppInboundOnce } = await import("../channels/whatsappInbound.cycle.js");
  assert.equal(registrarEntradaWhatsapp(), false);
  assert.equal(await runWhatsAppInboundOnce(processarItemWhatsapp), null);
  const p = await db();
  const [it] = await p.$queryRaw<Array<{ state: string; attempts: number }>>`SELECT state, attempts FROM inbound_items WHERE id = ${BigInt(id)}`;
  assert.deepEqual(it, { state: "recebido", attempts: 0 });
  assert.equal((await mensagens(num.cli.id)).length, 0);
});

test("pelo ciclo: status e descadastro ficam ignorados com last_error adiado:*; descadastro nunca vira feito", { skip }, async () => {
  ligar();
  const num = await numero();
  const ids = {
    status: await item(num, { kind: "status", pid: "ST1" }),
    optout: await item(num, { pid: "OPT1", optout: true }),
  };
  const { processarItemWhatsapp } = await import("./entradaMensagem.js");
  const { runInboundCycleOnce } = await import("../channels/inbound.cycle.js");
  // Mesmo contato: o ciclo solta um item por vez (ordem por contato), então roda algumas vezes
  for (let i = 0; i < 4; i++) await runInboundCycleOnce({ handlers: new Map([["whatsapp", processarItemWhatsapp]]) });
  const p = await db();
  for (const [k, id] of Object.entries(ids)) {
    const [it] = await p.$queryRaw<Array<{ state: string; last_error: string | null }>>`SELECT state, last_error FROM inbound_items WHERE id = ${BigInt(id)}`;
    assert.deepEqual(it, { state: "ignorado", last_error: `adiado:${k}` }, k);
  }
  assert.equal((await mensagens(num.cli.id)).length, 0);
  assert.equal((await conversas(num.cli.id)).length, 0);
});

test("mensagem fora de ordem: a mais antiga grava com a hora dela e não volta last_inbound_at", { skip }, async () => {
  ligar();
  const num = await numero();
  const { processarEntrada } = await import("./entradaMensagem.js");
  const nova = new Date("2026-12-15T11:00:00Z");
  const velha = new Date("2026-12-15T10:00:00Z");
  await processarEntrada({ id: await item(num, { pid: "ORD2", at: nova }) });
  await processarEntrada({ id: await item(num, { pid: "ORD1", at: velha }) });
  const [c] = await conversas(num.cli.id);
  assert.equal(c.last_inbound_at?.getTime(), nova.getTime());
  const ms = await mensagens(num.cli.id);
  assert.deepEqual(ms.map((m) => [m.provider_message_id, m.message_at.getTime()]).sort(), [["ORD1", velha.getTime()], ["ORD2", nova.getTime()]]);
});

test("provider_at no futuro: message_at e last_inbound_at ficam em no máximo agora + 5 min", { skip }, async () => {
  ligar();
  const num = await numero();
  const { processarEntrada, FOLGA_RELOGIO_MS } = await import("./entradaMensagem.js");
  const antesMs = Date.now();
  await processarEntrada({ id: await item(num, { pid: "FUT1", at: new Date(antesMs + 24 * 3600_000) }) });
  const depoisMs = Date.now();
  const [m] = await mensagens(num.cli.id);
  const [c] = await conversas(num.cli.id);
  for (const t of [m.message_at.getTime(), c.last_inbound_at!.getTime()]) {
    assert.ok(t >= antesMs + FOLGA_RELOGIO_MS && t <= depoisMs + FOLGA_RELOGIO_MS, String(t));
  }
});

// ---------------------------------------------------------------- 1.9/2: eco fromMe

/** Linha da fila como o executor deixa: SENT com id do provedor, ou em andamento sem id. */
async function fila(num: Num, x: { pid?: string | null; status?: string; recipient?: string; sourceType?: string } = {}): Promise<string> {
  const p = await db();
  const id = `${f!.prefixo}-ob-${++n}`;
  await p.$executeRaw`
    INSERT INTO whatsapp_outbox (id, client_id, instance_key, source_type, source_id, recipient, recipient_kind, text,
      status, expires_at, provider_message_id, channel_account_id, sent_at)
    VALUES (${id}, ${num.cli.id}, ${num.chip.instanceKey}, ${x.sourceType ?? "CHAT"}, ${`src-${id}`},
      ${x.recipient ?? "5511988887777"}, 'CONTACT', 'oi', ${x.status ?? "SENT"}, now() + interval '1 day',
      ${x.pid === undefined ? null : x.pid}, ${num.conta}, ${x.status === undefined || x.status === "SENT" ? new Date() : null})`;
  return id;
}

async function estadoItem(id: string) {
  const p = await db();
  const [it] = await p.$queryRaw<Array<{ state: string; last_error: string | null }>>`SELECT state, last_error FROM inbound_items WHERE id = ${BigInt(id)}`;
  return it;
}

test("eco do envio da fila (painel ou lançamento) só confirma: nada é gravado", { skip }, async () => {
  ligar();
  const num = await numero();
  const { processarEntrada } = await import("./entradaMensagem.js");
  await fila(num, { pid: "ECOF1" });
  await fila(num, { pid: "ECOF2", sourceType: "LAUNCH_MESSAGE" });
  for (const pid of ["ECOF1", "ECOF2"]) {
    const r = await processarEntrada({ id: await item(num, { kind: "echo", pid }) });
    assert.deepEqual([r.resultado, r.eco, r.gravou], ["feito", "fila", false]);
  }
  assert.equal((await mensagens(num.cli.id)).length, 0);
  assert.equal((await conversas(num.cli.id)).length, 0, "eco confirmado não cria conversa");
});

test("eco de mensagem já gravada com o id (1.8a) só confirma", { skip }, async () => {
  ligar();
  const num = await numero();
  const { processarEntrada } = await import("./entradaMensagem.js");
  // Primeiro o celular grava; depois a mesma mensagem com outro item do mesmo id (webhook e consulta)
  const a = await processarEntrada({ id: await item(num, { kind: "echo", pid: "ECOM1" }) });
  const p = await db();
  await p.$executeRaw`UPDATE chat_messages SET origin = 'PANEL' WHERE id = ${a.messageId!}`;
  const [r] = await p.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO inbound_items (channel, channel_account_id, external_account_id, sender_external_id, client_id,
      organization_id, scope, kind, dedupe_key, state, via, provider_at)
    VALUES ('whatsapp', ${num.conta}, ${num.ext}, '5511988887777', ${num.cli.id}, ${num.org.id}, 'CLIENT', 'echo',
      'echo:ECOM1', 'recebido', 'poll', now())
    ON CONFLICT (channel, external_account_id, dedupe_key) DO UPDATE SET via = 'poll' RETURNING id`;
  const b = await processarEntrada({ id: r.id.toString() });
  assert.deepEqual([b.resultado, b.eco, b.gravou, b.messageId], ["feito", "mensagem", false, a.messageId]);
  assert.equal((await mensagens(num.cli.id)).length, 1);
});

test("eco do celular grava uma vez: OUT, PHONE, AGENT, SENT, sem texto e sem contar como não lida", { skip }, async () => {
  ligar();
  const num = await numero();
  const { processarEntrada } = await import("./entradaMensagem.js");
  const at = new Date("2026-12-15T09:00:00Z");
  const id = await item(num, { kind: "echo", pid: "ECOC1", at });
  const a = await processarEntrada({ id });
  const b = await processarEntrada({ id });
  assert.deepEqual([a.resultado, a.eco, a.gravou], ["feito", "celular", true]);
  assert.deepEqual([b.resultado, b.eco, b.gravou, b.messageId], ["feito", "celular", false, a.messageId]);
  const ms = await mensagens(num.cli.id);
  assert.equal(ms.length, 1);
  const m = ms[0];
  assert.deepEqual([m.direction, m.origin, m.sender, m.text, m.provider_message_id, m.number_id, m.client_id],
    ["OUT", "PHONE", "AGENT", "", "ECOC1", num.conta, num.cli.id]);
  assert.equal(m.message_at.getTime(), at.getTime());
  const [c] = await conversas(num.cli.id);
  assert.equal(c.id, a.conversationId);
  assert.equal(c.unread_count, 0);
  assert.equal(c.last_inbound_at, null);
  // Mensagem do contato depois cai na mesma conversa
  await processarEntrada({ id: await item(num, { pid: "ECOC2" }) });
  assert.equal((await conversas(num.cli.id)).length, 1);
});

test("corrida: o mesmo eco do celular processado cinco vezes ao mesmo tempo = uma linha", { skip }, async () => {
  ligar();
  const num = await numero();
  const { processarEntrada } = await import("./entradaMensagem.js");
  const id = await item(num, { kind: "echo", pid: "ECOR1" });
  const rs = await Promise.all(Array.from({ length: 5 }, () => processarEntrada({ id })));
  assert.ok(rs.every((r) => r.resultado === "feito"));
  assert.equal(rs.filter((r) => r.gravou).length, 1);
  assert.equal((await mensagens(num.cli.id)).length, 1);
  assert.equal((await conversas(num.cli.id)).length, 1);
});

test("corrida com a fila: eco chega antes do id; espera e depois só confirma", { skip }, async () => {
  ligar();
  const num = await numero();
  const { processarEntrada, EcoAguardandoFila } = await import("./entradaMensagem.js");
  // Envio do painel em andamento para o mesmo contato (sem o nono dígito: mesma contact_key)
  const ob = await fila(num, { status: "SENDING", recipient: "551188887777" });
  const id = await item(num, { kind: "echo", pid: "ECOQ1" });
  await assert.rejects(processarEntrada({ id }), EcoAguardandoFila);
  assert.equal((await mensagens(num.cli.id)).length, 0);
  // O executor grava o id; o reprocesso só confirma
  const p = await db();
  await p.$executeRaw`UPDATE whatsapp_outbox SET status = 'SENT', provider_message_id = 'ECOQ1', sent_at = now() WHERE id = ${ob}`;
  const r = await processarEntrada({ id });
  assert.deepEqual([r.resultado, r.eco], ["feito", "fila"]);
  assert.equal((await mensagens(num.cli.id)).length, 0);
});

test("fila em andamento para outro contato ou depois de 5 min: o eco grava como celular", { skip }, async () => {
  ligar();
  const num = await numero();
  const { processarEntrada, ESPERA_FILA_MS } = await import("./entradaMensagem.js");
  await fila(num, { status: "SENDING", recipient: "5511911112222" });
  const r1 = await processarEntrada({ id: await item(num, { kind: "echo", pid: "ECOO1" }) });
  assert.deepEqual([r1.eco, r1.gravou], ["celular", true]);
  await fila(num, { status: "RETRY" });
  const id = await item(num, { kind: "echo", pid: "ECOO2" });
  const depois = new Date(Date.now() + ESPERA_FILA_MS + 1000);
  const r2 = await processarEntrada({ id }, undefined, depois);
  assert.deepEqual([r2.eco, r2.gravou], ["celular", true]);
  assert.equal((await mensagens(num.cli.id)).length, 2);
});

test("outra organização com o mesmo id na fila não mistura: o eco grava no cliente certo", { skip }, async () => {
  ligar();
  const a = await numero();
  const b = await numero();
  const { processarEntrada } = await import("./entradaMensagem.js");
  await fila(a, { pid: "ECOX1" });
  const r = await processarEntrada({ id: await item(b, { kind: "echo", pid: "ECOX1" }) });
  assert.deepEqual([r.eco, r.gravou], ["celular", true]);
  const ms = await mensagens(b.cli.id);
  assert.equal(ms.length, 1);
  assert.equal(ms[0].client_id, b.cli.id);
  assert.equal(ms[0].number_id, b.conta);
  assert.equal((await mensagens(a.cli.id)).length, 0);
  assert.equal((await conversas(a.cli.id)).length, 0);
  // Eco do número de A dizendo ser do cliente B: nada é gravado
  const t = await processarEntrada({ id: await item(a, { kind: "echo", pid: "ECOX2", clientId: b.cli.id }) });
  assert.deepEqual([t.resultado, t.motivo], ["ignorado", "conta_divergente"]);
  assert.equal((await mensagens(b.cli.id)).length, 1);
});

test("eco do celular publica message.new uma vez, só com ids", { skip }, async () => {
  ligar();
  process.env.INBOX_SSE_ENABLED = "1";
  const num = await numero();
  const { processarEntrada } = await import("./entradaMensagem.js");
  const { subscribe } = await import("../inbox/bus.js");
  const vistos: any[] = [];
  const sair = subscribe((ev) => vistos.push(ev));
  try {
    await fila(num, { pid: "ECOS0" });
    await processarEntrada({ id: await item(num, { kind: "echo", pid: "ECOS0" }) });
    const id = await item(num, { kind: "echo", pid: "ECOS1" });
    const r = await processarEntrada({ id });
    await processarEntrada({ id });
    assert.equal(vistos.length, 1);
    assert.deepEqual(vistos[0].data, { conversationId: r.conversationId, messageId: r.messageId, numberId: num.conta });
    assert.ok(!JSON.stringify(vistos[0]).includes("88887777"));
  } finally { sair(); }
});

test("pelo ciclo: eco vira feito; eco aguardando a fila volta para nova tentativa sem dado pessoal", { skip }, async () => {
  ligar();
  const num = await numero();
  const { processarItemWhatsapp } = await import("./entradaMensagem.js");
  const { runInboundCycleOnce } = await import("../channels/inbound.cycle.js");
  const ok = await item(num, { kind: "echo", pid: "ECOY1" });
  const outro = await numero();
  await fila(outro, { status: "SENDING" });
  const espera = await item(outro, { kind: "echo", pid: "ECOY2" });
  const handlers = new Map([["whatsapp", processarItemWhatsapp]] as const);
  await runInboundCycleOnce({ handlers: new Map(handlers) });
  assert.deepEqual(await estadoItem(ok), { state: "feito", last_error: null });
  const e = await estadoItem(espera);
  assert.equal(e.state, "recebido");
  assert.match(e.last_error ?? "", /EcoAguardandoFila/);
  assert.ok(!/8888/.test(e.last_error ?? ""));
  assert.equal((await mensagens(num.cli.id)).length, 1);
  assert.equal((await mensagens(outro.cli.id)).length, 0);
});

test("devolver adiados: só 'adiado:echo' de até 23 h volta e vira feito no ciclo; o velho fica com o marcador", { skip }, async () => {
  ligar();
  const num = await numero();
  const p = await db();
  const { contarAdiados, devolverAdiados, ContagemAdiadosMudou } = await import("./adiadosEntrada.js");
  const { processarItemWhatsapp } = await import("./entradaMensagem.js");
  const { runInboundCycleOnce } = await import("../channels/inbound.cycle.js");
  const agora = new Date();
  // Contatos diferentes: a ordem por contato não segura um item atrás do outro
  const novo = async (pid: string, motivo: string, horasAtras: number, sender: string) => {
    const id = await item(num, { kind: "echo", pid, sender });
    await p.$executeRaw`UPDATE inbound_items SET state = 'ignorado', last_error = ${motivo}, attempts = 1,
      created_at = ${new Date(agora.getTime() - horasAtras * 3600_000)} WHERE id = ${BigInt(id)}`;
    return id;
  };
  const antes = await contarAdiados(p, undefined, agora);
  const hoje = await novo("DEV1", "adiado:echo", 2, "5511900000001");
  const quase = await novo("DEV2", "adiado:echo", 23.5, "5511900000002");
  const tres = await novo("DEV3", "adiado:echo", 72, "5511900000003");
  const fora = await novo("DEV4", "adiado:echo", 20 * 24, "5511900000004");
  const status = await novo("DEV5", "adiado:status", 2, "5511900000005");
  const c = await contarAdiados(p, undefined, agora);
  assert.equal(c.total - antes.total, 1, "só o de 2 h volta");
  assert.equal(c.velhos - antes.velhos, 2, "23,5 h e 3 dias ficam como velhos; 20 dias está fora da janela");
  await assert.rejects(contarAdiados(p, ["adiado:status"], agora), /sem tratamento pronto/);
  await assert.rejects(devolverAdiados(p, { esperado: c.total + 1, agora }), ContagemAdiadosMudou);
  assert.equal((await estadoItem(hoje)).state, "ignorado", "contagem errada não muda nada");
  // Contar velhos junto (o número antigo) também é recusado
  if (c.velhos) await assert.rejects(devolverAdiados(p, { esperado: c.total + c.velhos, agora }), ContagemAdiadosMudou);
  const r = await devolverAdiados(p, { esperado: c.total, agora });
  assert.equal(r.devolvidos, c.total);
  const [it] = await p.$queryRaw<Array<{ state: string; last_error: string | null; attempts: number }>>`
    SELECT state, last_error, attempts FROM inbound_items WHERE id = ${BigInt(hoje)}`;
  assert.deepEqual(it, { state: "recebido", last_error: null, attempts: 0 });
  for (let i = 0; i < 3; i++) await runInboundCycleOnce({ handlers: new Map([["whatsapp", processarItemWhatsapp]]) });
  assert.deepEqual(await estadoItem(hoje), { state: "feito", last_error: null });
  for (const id of [quase, tres, fora]) assert.deepEqual(await estadoItem(id), { state: "ignorado", last_error: "adiado:echo" });
  assert.deepEqual(await estadoItem(status), { state: "ignorado", last_error: "adiado:status" });
  const ms = await mensagens(num.cli.id);
  assert.deepEqual(ms.map((m) => [m.provider_message_id, m.origin]), [["DEV1", "PHONE"]]);
});

test("ciclo em vários ticks: eco espera a fila, vira feito quando o id chega e destrava o item seguinte do contato", { skip }, async () => {
  ligar();
  const num = await numero();
  const p = await db();
  const { processarItemWhatsapp } = await import("./entradaMensagem.js");
  const { runInboundCycleOnce } = await import("../channels/inbound.cycle.js");
  const tick = () => runInboundCycleOnce({ handlers: new Map([["whatsapp", processarItemWhatsapp]]) });
  const soltar = (id: string) => p.$executeRaw`UPDATE inbound_items SET locked_until = now() - interval '1 second' WHERE id = ${BigInt(id)}`;
  const ob = await fila(num, { status: "SENDING" });
  const eco = await item(num, { kind: "echo", pid: "TK1", at: new Date(Date.now() - 2000) });
  const depois = await item(num, { pid: "TK2", at: new Date(Date.now() - 1000) });
  await tick();
  assert.equal((await estadoItem(eco)).state, "recebido");
  assert.match((await estadoItem(eco)).last_error ?? "", /EcoAguardandoFila/);
  assert.equal((await estadoItem(depois)).state, "recebido", "item seguinte do contato espera o eco");
  await soltar(eco);
  await tick();
  assert.equal((await estadoItem(eco)).state, "recebido", "fila ainda sem id: espera de novo");
  assert.equal((await estadoItem(depois)).state, "recebido");
  await p.$executeRaw`UPDATE whatsapp_outbox SET status = 'SENT', provider_message_id = 'TK1', sent_at = now() WHERE id = ${ob}`;
  await soltar(eco);
  await tick();
  assert.deepEqual(await estadoItem(eco), { state: "feito", last_error: null });
  await tick();
  assert.deepEqual(await estadoItem(depois), { state: "feito", last_error: null });
  const ms = await mensagens(num.cli.id);
  assert.deepEqual(ms.map((m) => [m.provider_message_id, m.origin]), [["TK2", "INBOUND"]], "eco da fila não grava");
});

test("ciclo em vários ticks: fila presa passa de 5 min, o eco grava como celular e destrava o contato", { skip }, async () => {
  ligar();
  const num = await numero();
  const p = await db();
  const { processarItemWhatsapp } = await import("./entradaMensagem.js");
  const { runInboundCycleOnce } = await import("../channels/inbound.cycle.js");
  const tick = () => runInboundCycleOnce({ handlers: new Map([["whatsapp", processarItemWhatsapp]]) });
  await fila(num, { status: "SENDING" });
  const eco = await item(num, { kind: "echo", pid: "TK5", at: new Date(Date.now() - 2000) });
  const depois = await item(num, { pid: "TK6", at: new Date(Date.now() - 1000) });
  await tick();
  await tick();
  assert.equal((await estadoItem(eco)).state, "recebido");
  // Passam 6 minutos desde a chegada do item
  await p.$executeRaw`UPDATE inbound_items SET created_at = now() - interval '6 minutes', locked_until = now() - interval '1 second' WHERE id = ${BigInt(eco)}`;
  await tick();
  assert.deepEqual(await estadoItem(eco), { state: "feito", last_error: null });
  await tick();
  assert.deepEqual(await estadoItem(depois), { state: "feito", last_error: null });
  const ms = await mensagens(num.cli.id);
  assert.deepEqual(ms.map((m) => [m.provider_message_id, m.origin]).sort(), [["TK5", "PHONE"], ["TK6", "INBOUND"]]);
});

test("fila que terminou sem id (SENT, FAILED, NOT_SENT) não segura o eco: grava PHONE uma vez", { skip }, async () => {
  ligar();
  const num = await numero();
  const { processarEntrada } = await import("./entradaMensagem.js");
  for (const [st, pid] of [["SENT", "NOID1"], ["FAILED", "NOID2"], ["NOT_SENT", "NOID3"]] as const) {
    await fila(num, { status: st, pid: null });
    const id = await item(num, { kind: "echo", pid });
    const r = await processarEntrada({ id });
    assert.deepEqual([r.resultado, r.eco, r.gravou], ["feito", "celular", true], st);
    assert.equal((await processarEntrada({ id })).gravou, false, st);
  }
  const ms = await mensagens(num.cli.id);
  assert.deepEqual(ms.map((m) => m.origin), ["PHONE", "PHONE", "PHONE"]);
});

test("fila em andamento com recipient legado sem 55 (10 e 11 dígitos) segura o eco", { skip }, async () => {
  ligar();
  const { processarEntrada, EcoAguardandoFila } = await import("./entradaMensagem.js");
  for (const [recipient, sender] of [["11988887777", "5511988887777"], ["1188887777", "5511988887777"], ["1133334444", "551133334444"]]) {
    const num = await numero();
    await fila(num, { status: "SENDING", recipient });
    await assert.rejects(processarEntrada({ id: await item(num, { kind: "echo", sender }) }), EcoAguardandoFila, recipient);
    assert.equal((await mensagens(num.cli.id)).length, 0);
  }
});

test("script devolver-adiados: conta (0), contagem errada (3), aplica (0)", { skip }, async () => {
  const { spawnSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const BACKEND = fileURLToPath(new URL("../../..", import.meta.url));
  const SCRIPT = fileURLToPath(new URL("../../../scripts/devolver-adiados.mjs", import.meta.url));
  const rodar = (args: string[]) => {
    const r = spawnSync(process.execPath, ["--import", "tsx", SCRIPT, ...args], {
      cwd: BACKEND, encoding: "utf8", timeout: 60_000,
      env: { PATH: process.env.PATH ?? "", NODE_ENV: "test", DATABASE_URL: process.env.DATABASE_URL ?? "" },
    });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const num = await numero();
  const p = await db();
  const id = await item(num, { kind: "echo", pid: "SCR1", sender: "5511900000099" });
  await p.$executeRaw`UPDATE inbound_items SET state = 'ignorado', last_error = 'adiado:echo' WHERE id = ${BigInt(id)}`;
  const { contarAdiados } = await import("./adiadosEntrada.js");
  const total = (await contarAdiados(p)).total;
  const c = rodar([]);
  assert.equal(c.code, 0, c.err);
  assert.match(c.out, new RegExp(`Itens que voltam \\(até 23 h\\): ${total}\\b`));
  assert.ok(!c.out.includes("900000099"), "sem telefone na saída");
  assert.equal((await estadoItem(id)).state, "ignorado", "contar não muda nada");
  const e = rodar(["--aplicar", "--esperado", String(total + 1)]);
  assert.equal(e.code, 3, e.err);
  assert.equal((await estadoItem(id)).state, "ignorado");
  const a = rodar(["--aplicar", "--esperado", String(total)]);
  assert.equal(a.code, 0, a.err);
  assert.equal((await estadoItem(id)).state, "recebido");
});
