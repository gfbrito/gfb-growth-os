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
const FLAGS = ["WHATSAPP_INBOUND_CYCLE_ENABLED", "INBOX_SSE_ENABLED", "CHAT_CURSOR_ENABLED"] as const;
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
    [{ kind: "status" }, "sem_id_provedor"],
    [{ kind: "status", pid: "NINGUEM:Read", at: new Date(Date.now() - 3600_000) }, "sem_mensagem"],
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

test("pelo ciclo: descadastro fica ignorado com last_error adiado:optout e nunca vira feito", { skip }, async () => {
  ligar();
  const num = await numero();
  const ids = {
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

test("devolver adiados: 'adiado:echo' e 'adiado:status' de até 23 h voltam e viram feito no ciclo; o velho fica com o marcador", { skip }, async () => {
  ligar();
  const num = await numero();
  const p = await db();
  const { contarAdiados, devolverAdiados, ContagemAdiadosMudou } = await import("./adiadosEntrada.js");
  const { processarItemWhatsapp } = await import("./entradaMensagem.js");
  const { runInboundCycleOnce } = await import("../channels/inbound.cycle.js");
  const agora = new Date();
  // Contatos diferentes: a ordem por contato não segura um item atrás do outro
  const novo = async (pid: string, motivo: string, horasAtras: number, sender: string, kind = "echo", at?: Date) => {
    const id = await item(num, { kind, pid, sender, at });
    await p.$executeRaw`UPDATE inbound_items SET state = 'ignorado', last_error = ${motivo}, attempts = 1,
      created_at = ${new Date(agora.getTime() - horasAtras * 3600_000)} WHERE id = ${BigInt(id)}`;
    return id;
  };
  const antes = await contarAdiados(p, undefined, agora);
  const hoje = await novo("DEV1", "adiado:echo", 2, "5511900000001");
  const quase = await novo("DEV2", "adiado:echo", 23.5, "5511900000002");
  const tres = await novo("DEV3", "adiado:echo", 72, "5511900000003");
  const fora = await novo("DEV4", "adiado:echo", 20 * 24, "5511900000004");
  // Receipt do eco DEV1 (mesmo contato, hora depois): adiado pela 1.9/1, volta e marca Entregue
  const status = await novo("DEV1:Delivered", "adiado:status", 2, "5511900000001", "status", new Date("2026-12-15T12:00:05Z"));
  const statusVelho = await novo("DEV9:Read", "adiado:status", 23.5, "5511900000009", "status");
  const c = await contarAdiados(p, undefined, agora);
  assert.equal(c.total - antes.total, 2, "só os de 2 h voltam (eco e status)");
  assert.equal(c.velhos - antes.velhos, 3, "23,5 h (eco e status) e 3 dias ficam como velhos; 20 dias está fora da janela");
  assert.equal((await contarAdiados(p, ["adiado:status"], agora)).porMotivo["adiado:status"], (antes.porMotivo["adiado:status"] ?? 0) + 1);
  await assert.rejects(contarAdiados(p, ["adiado:optout"], agora), /sem tratamento pronto/);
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
  assert.deepEqual(await estadoItem(status), { state: "feito", last_error: null });
  for (const id of [quase, tres, fora]) assert.deepEqual(await estadoItem(id), { state: "ignorado", last_error: "adiado:echo" });
  assert.deepEqual(await estadoItem(statusVelho), { state: "ignorado", last_error: "adiado:status" });
  const ms = await mensagens(num.cli.id);
  assert.deepEqual(ms.map((m) => [m.provider_message_id, m.origin]), [["DEV1", "PHONE"]]);
  const [{ delivery_status }] = await p.$queryRaw<Array<{ delivery_status: string | null }>>`
    SELECT delivery_status FROM chat_messages WHERE id = ${ms[0].id}`;
  assert.equal(delivery_status, "DELIVERED");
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

// ---------------------------------------------------------------- 1.8a-status: Entregue e Lida

/** Conversa do contato padrão, criada por uma mensagem recebida. */
async function conversaDe(num: Num): Promise<string> {
  const { processarEntrada } = await import("./entradaMensagem.js");
  const r = await processarEntrada({ id: await item(num, { pid: `CV${Date.now()}${++n}` }) });
  return r.conversationId!;
}

/** Mensagem como o executor deixa depois do SENT (1.8a): OUT, PANEL, status SENT, com o id do provedor. */
async function enviada(num: Num, pid: string, conv?: string): Promise<string> {
  const p = await db();
  const c = conv ?? (await conversaDe(num));
  const id = `${f!.prefixo}-msg-${++n}`;
  await p.$executeRaw`
    INSERT INTO chat_messages (id, conversation_id, client_id, number_id, direction, kind, origin, provider_message_id, sender, text, status)
    VALUES (${id}, ${c}, ${num.cli.id}, ${num.conta}, 'OUT', 'text', 'PANEL', ${pid}, 'AGENT', 'oi', 'SENT')`;
  return id;
}

/**
 * Item de status. O mesmo status repetido cai na mesma linha (inbound_items_dedupe_uniq), como no webhook:
 * aqui a linha volta a 'recebido' (dono e escopo ficam: a troca de dono por UPDATE é recusada no banco).
 */
async function statusItem(num: Num, pid: string, estado: string, x: { at?: Date; scope?: string; clientId?: string | null } = {}): Promise<string> {
  const p = await db();
  const [r] = await p.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO inbound_items (channel, channel_account_id, external_account_id, sender_external_id, client_id,
      organization_id, scope, kind, dedupe_key, state, provider_at)
    VALUES ('whatsapp', ${num.conta}, ${num.ext}, '5511988887777', ${x.clientId === undefined ? num.cli.id : x.clientId},
      ${num.org.id}, ${x.scope ?? "CLIENT"}, 'status', ${`status:${pid}:${estado}`}, 'recebido', ${x.at ?? new Date()})
    ON CONFLICT (channel, external_account_id, dedupe_key) DO UPDATE SET provider_at = EXCLUDED.provider_at, state = 'recebido', attempts = 0,
      locked_until = NULL, last_error = NULL, created_at = now()
    RETURNING id`;
  return r.id.toString();
}

async function entrega(id: string) {
  const p = await db();
  const [m] = await p.$queryRaw<Array<{ delivery_status: string | null; delivered_at: Date | null; read_at: Date | null; delivery_error: string | null; status: string; updated_at: Date | null }>>`
    SELECT delivery_status, delivered_at, read_at, delivery_error, status, updated_at FROM chat_messages WHERE id = ${id}`;
  return m;
}

test("status: Entregue e depois Lida (EvoGo, Evolution e Meta); status da fila não muda", { skip }, async () => {
  ligar();
  const num = await numero();
  const { processarEntrada } = await import("./entradaMensagem.js");
  for (const [pid, entregue, lida] of [["EV1", "Delivered", "Read"], ["EVO1", "DELIVERY_ACK", "READ"], ["wamid.HBg1==", "delivered", "read"]]) {
    const msg = await enviada(num, pid);
    const t1 = new Date(Date.now() - 60_000);
    const t2 = new Date(Date.now() - 30_000);
    const a = await processarEntrada({ id: await statusItem(num, pid, entregue, { at: t1 }) });
    assert.deepEqual([a.resultado, a.messageId, a.status], ["feito", msg, { estado: "DELIVERED", mudou: true }], pid);
    let m = await entrega(msg);
    assert.deepEqual([m.delivery_status, m.delivered_at?.getTime(), m.read_at, m.status], ["DELIVERED", t1.getTime(), null, "SENT"], pid);
    const b = await processarEntrada({ id: await statusItem(num, pid, lida, { at: t2 }) });
    assert.deepEqual([b.resultado, b.status], ["feito", { estado: "READ", mudou: true }], pid);
    m = await entrega(msg);
    assert.deepEqual([m.delivery_status, m.delivered_at?.getTime(), m.read_at?.getTime(), m.status], ["READ", t1.getTime(), t2.getTime(), "SENT"], pid);
  }
  // Lida sem Entregue antes: delivered_at também é preenchido
  const msg = await enviada(num, "SOLIDA");
  await processarEntrada({ id: await statusItem(num, "SOLIDA", "Read") });
  const m = await entrega(msg);
  assert.equal(m.delivery_status, "READ");
  assert.ok(m.delivered_at && m.read_at);
});

test("status nunca volta: Entregue depois de Lida não muda; falhou vale sempre e não sai mais", { skip }, async () => {
  ligar();
  const num = await numero();
  const { processarEntrada } = await import("./entradaMensagem.js");
  const msg = await enviada(num, "NV1");
  await processarEntrada({ id: await statusItem(num, "NV1", "Read") });
  const lida = await entrega(msg);
  for (const e of ["Delivered", "sent", "Read"]) {
    const r = await processarEntrada({ id: await statusItem(num, "NV1", e) });
    assert.deepEqual([r.resultado, r.status?.mudou], ["feito", false], e);
  }
  assert.deepEqual(await entrega(msg), lida, "nada mudou (nem updated_at, nem horas)");
  const f1 = await processarEntrada({ id: await statusItem(num, "NV1", "failed") });
  assert.deepEqual(f1.status, { estado: "FAILED", mudou: true });
  let m = await entrega(msg);
  assert.deepEqual([m.delivery_status, m.delivery_error, m.status], ["FAILED", "provedor", "SENT"]);
  for (const e of ["Read", "delivered", "ERROR"]) {
    const r = await processarEntrada({ id: await statusItem(num, "NV1", e) });
    assert.equal(r.status?.mudou, false, e);
  }
  m = await entrega(msg);
  assert.equal(m.delivery_status, "FAILED");

  // Corrida na mesma linha: Entregue e Lida juntos terminam em Lida, qualquer ordem
  for (let i = 0; i < 3; i++) {
    const pid = `NVC${i}`;
    const id = await enviada(num, pid);
    const its = await Promise.all([statusItem(num, pid, "Delivered"), statusItem(num, pid, "Read"), statusItem(num, pid, "sent")]);
    const rs = await Promise.all(its.map((x) => processarEntrada({ id: x })));
    assert.ok(rs.every((r) => r.resultado === "feito"));
    assert.equal((await entrega(id)).delivery_status, "READ");
  }
});

test("status de outro cliente ou organização não mexe; item com cliente trocado é ignorado", { skip }, async () => {
  ligar();
  const a = await numero();
  const mesmaOrg = await numero(a.org);
  const outraOrg = await numero();
  const { processarEntrada } = await import("./entradaMensagem.js");
  const msg = await enviada(a, "ISO1");
  const antes = await entrega(msg);
  for (const num of [mesmaOrg, outraOrg]) {
    const r = await processarEntrada({ id: await statusItem(num, "ISO1", "Read", { at: new Date(Date.now() - 3600_000) }) });
    assert.deepEqual([r.resultado, r.motivo, r.messageId], ["ignorado", "sem_mensagem", undefined]);
  }
  // Item do número de A dizendo ser do cliente de outra organização
  const troca = await statusItem(a, "ISO1", "Read", { clientId: outraOrg.cli.id });
  const r = await processarEntrada({ id: troca });
  assert.deepEqual([r.resultado, r.motivo], ["ignorado", "conta_divergente"]);
  assert.deepEqual(await entrega(msg), antes);
  // Sem dono e mestre também não mexem
  // Estados diferentes (mesmo efeito, Lida) para não cair na linha do item anterior
  for (const [estado, x] of [["read", { scope: "UNKNOWN" }], ["READ", { scope: "MASTER", clientId: null }]] as const) {
    const r2 = await processarEntrada({ id: await statusItem(a, "ISO1", estado, x) });
    assert.equal(r2.resultado, "ignorado");
  }
  assert.deepEqual(await entrega(msg), antes);
  // O próprio cliente muda
  assert.equal((await processarEntrada({ id: await statusItem(a, "ISO1", "Played") })).status?.mudou, true);
});

test("status de mensagem recebida e estado que não é entrega ficam ignorados com motivo", { skip }, async () => {
  ligar();
  const num = await numero();
  const { processarEntrada } = await import("./entradaMensagem.js");
  await processarEntrada({ id: await item(num, { pid: "ENT1" }) });
  const r = await processarEntrada({ id: await statusItem(num, "ENT1", "Read") });
  assert.deepEqual([r.resultado, r.motivo], ["ignorado", "mensagem_de_entrada"]);
  const msg = await enviada(num, "ST2");
  for (const e of ["read-self", "retry", "PENDING"]) {
    const r2 = await processarEntrada({ id: await statusItem(num, "ST2", e) });
    assert.deepEqual([r2.resultado, r2.motivo], ["ignorado", "estado_nao_tratado"], e);
  }
  assert.equal((await entrega(msg)).delivery_status, null);
  const p = await db();
  const [{ delivery_status }] = await p.$queryRaw<Array<{ delivery_status: string | null }>>`
    SELECT delivery_status FROM chat_messages WHERE number_id = ${num.conta} AND provider_message_id = 'ENT1'`;
  assert.equal(delivery_status, null);
});

test("corrida com o executor: status antes da mensagem espera a fila; sem fila de chat vira sem_mensagem na hora", { skip }, async () => {
  ligar();
  const num = await numero();
  const p = await db();
  const { processarEntrada } = await import("./entradaMensagem.js");
  const { StatusAguardandoMensagem } = await import("./statusMensagem.js");
  const conv = await conversaDe(num);
  // Envio de chat em andamento para o contato: espera
  const ob = await fila(num, { status: "SENDING" });
  const st = await statusItem(num, "RC1", "Delivered");
  await assert.rejects(processarEntrada({ id: st }), StatusAguardandoMensagem);
  // Executor terminou a fila (SENT com id) mas ainda não copiou o id para a mensagem: espera
  await p.$executeRaw`UPDATE whatsapp_outbox SET status = 'SENT', provider_message_id = 'RC1', sent_at = now() WHERE id = ${ob}`;
  await assert.rejects(processarEntrada({ id: st }), StatusAguardandoMensagem);
  // Copiou: o mesmo item agora marca Entregue
  const msg = await enviada(num, "RC1", conv);
  const r = await processarEntrada({ id: st });
  assert.deepEqual([r.resultado, r.messageId], ["feito", msg]);
  assert.equal((await entrega(msg)).delivery_status, "DELIVERED");

  // Envio de lançamento com o id (não tem mensagem de chat) e fila de outro contato: não espera
  await fila(num, { pid: "LANC1", sourceType: "LAUNCH_MESSAGE" });
  await fila(num, { status: "SENDING", recipient: "5511911112222" });
  const r2 = await processarEntrada({ id: await statusItem(num, "LANC1", "Read") });
  assert.deepEqual([r2.resultado, r2.motivo], ["ignorado", "sem_mensagem"]);
});

test("corrida pelo ciclo: espera em ticks e passa de 5 min sem mensagem vira sem_mensagem; não guarda telefone", { skip }, async () => {
  ligar();
  const num = await numero();
  const p = await db();
  const { processarItemWhatsapp } = await import("./entradaMensagem.js");
  const { runInboundCycleOnce } = await import("../channels/inbound.cycle.js");
  const tick = () => runInboundCycleOnce({ handlers: new Map([["whatsapp", processarItemWhatsapp]]) });
  const conv = await conversaDe(num);
  await fila(num, { status: "SENDING" });
  const st = await statusItem(num, "RCC1", "Read", { at: new Date(Date.now() - 2000) });
  const st2 = await statusItem(num, "RCC2", "Read", { at: new Date(Date.now() - 1000) });
  // Sobras de outros testes no mesmo banco podem ocupar o lote: roda até o item ser tentado
  const tentado = async (id: string) => {
    for (let i = 0; i < 10; i++) {
      await tick();
      const [r] = await p.$queryRaw<Array<{ attempts: number; state: string }>>`SELECT attempts, state FROM inbound_items WHERE id = ${BigInt(id)}`;
      if (r.attempts > 0 || r.state !== "recebido") return;
    }
  };
  await tentado(st);
  const e = await estadoItem(st);
  assert.equal(e.state, "recebido");
  assert.match(e.last_error ?? "", /StatusAguardandoMensagem/);
  assert.ok(!/8888/.test(e.last_error ?? ""));
  // A mensagem RCC1 chega: o próximo tick marca Lida
  const msg = await enviada(num, "RCC1", conv);
  await p.$executeRaw`UPDATE inbound_items SET locked_until = now() - interval '1 second' WHERE id = ${BigInt(st)}`;
  for (let i = 0; i < 10 && (await estadoItem(st)).state === "recebido"; i++) await tick();
  assert.deepEqual(await estadoItem(st), { state: "feito", last_error: null });
  assert.equal((await entrega(msg)).delivery_status, "READ");
  // RCC2 nunca chega: espera enquanto o item tem menos de 5 min; depois vira sem_mensagem
  await tentado(st2);
  assert.equal((await estadoItem(st2)).state, "recebido");
  assert.match((await estadoItem(st2)).last_error ?? "", /StatusAguardandoMensagem/);
  await p.$executeRaw`UPDATE inbound_items SET created_at = now() - interval '6 minutes', locked_until = now() - interval '1 second' WHERE id = ${BigInt(st2)}`;
  for (let i = 0; i < 10 && (await estadoItem(st2)).state === "recebido"; i++) await tick();
  assert.deepEqual(await estadoItem(st2), { state: "ignorado", last_error: "sem_mensagem" });
});

test("status publica message.status só com ids, só quando muda; com o cursor ligado toca updated_at", { skip }, async () => {
  ligar();
  const num = await numero();
  const { processarEntrada } = await import("./entradaMensagem.js");
  const { subscribe } = await import("../inbox/bus.js");
  const msg = await enviada(num, "SSE1");
  const vistos: any[] = [];
  const sair = subscribe((ev) => vistos.push(ev));
  try {
    process.env.INBOX_SSE_ENABLED = "1";
    delete process.env.CHAT_CURSOR_ENABLED;
    await processarEntrada({ id: await statusItem(num, "SSE1", "Delivered") });
    assert.equal((await entrega(msg)).updated_at, null, "cursor desligado: updated_at não muda");
    process.env.CHAT_CURSOR_ENABLED = "1";
    await processarEntrada({ id: await statusItem(num, "SSE1", "Read") });
    await processarEntrada({ id: await statusItem(num, "SSE1", "Delivered") });
    const m = await entrega(msg);
    assert.ok(m.updated_at, "cursor ligado: updated_at tocado na mesma transação");
    const toque = m.updated_at!.getTime();
    await processarEntrada({ id: await statusItem(num, "SSE1", "Read") });
    assert.equal((await entrega(msg)).updated_at?.getTime(), toque, "sem mudança não toca");
    const st = vistos.filter((v) => v.type === "message.status");
    assert.equal(st.length, 2, "Entregue e Lida; repetido e mais velho não publicam");
    const p = await db();
    const [{ conversation_id }] = await p.$queryRaw<Array<{ conversation_id: string }>>`SELECT conversation_id FROM chat_messages WHERE id = ${msg}`;
    for (const ev of st) {
      assert.equal(ev.organizationId, num.org.id);
      assert.equal(ev.clientId, num.cli.id);
      assert.deepEqual(ev.data, { conversationId: conversation_id, messageId: msg, numberId: num.conta });
      assert.ok(!JSON.stringify(ev).includes("88887777"));
    }
    delete process.env.INBOX_SSE_ENABLED;
    const msg2 = await enviada(num, "SSE2");
    await processarEntrada({ id: await statusItem(num, "SSE2", "Read") });
    assert.equal(vistos.filter((v) => v.type === "message.status").length, 2, "SSE desligado não publica");
    assert.equal((await entrega(msg2)).delivery_status, "READ");
  } finally { sair(); }
});
