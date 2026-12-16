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

test("mestre, grupo, eco, status e sem dono são ignorados com motivo e não gravam", { skip }, async () => {
  ligar();
  const num = await numero();
  const { processarEntrada } = await import("./entradaMensagem.js");
  const casos: Array<[Parameters<typeof item>[1], string]> = [
    [{ scope: "MASTER", clientId: null }, "mestre"],
    [{ sender: null }, "sem_contato"],
    [{ kind: "echo" }, "adiado:echo"],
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

test("pelo ciclo: eco, status e descadastro ficam ignorados com last_error adiado:*; descadastro nunca vira feito", { skip }, async () => {
  ligar();
  const num = await numero();
  const ids = {
    echo: await item(num, { kind: "echo", pid: "E1" }),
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
