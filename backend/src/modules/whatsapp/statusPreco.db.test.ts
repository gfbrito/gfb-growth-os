/**
 * V3.13b com banco: o status da Meta grava categoria e cobrável na mensagem certa (lote, repetição, ordem),
 * só com WHATSAPP_PRICING_METER_ENABLED=1, sem cruzar cliente; soma por cliente e mês com tarifa.
 * Sem ALLOW_DB_TESTS=1 pula.
 */
import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const FLAGS = ["WHATSAPP_INBOUND_CYCLE_ENABLED", "WHATSAPP_PRICING_METER_ENABLED"] as const;
const antes = Object.fromEntries(FLAGS.map((k) => [k, process.env[k]]));
const f = enabled ? novaFabrica() : null;
const contas: string[] = [];
const eventos: bigint[] = [];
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
  await p.$executeRaw`DELETE FROM inbound_events WHERE body::text LIKE ${`%${f.prefixo}%`}`;
  if (eventos.length) await p.$executeRaw`DELETE FROM inbound_events WHERE id = ANY(${eventos.map(String)}::bigint[])`;
  await p.$executeRaw`DELETE FROM cost_rates WHERE id LIKE ${pre}`;
  await p.$executeRaw`DELETE FROM chat_messages WHERE conversation_id IN (SELECT id FROM chat_conversations WHERE client_id LIKE ${pre})`;
  await p.$executeRaw`DELETE FROM chat_conversations WHERE client_id LIKE ${pre}`;
  await p.whatsAppInstance.deleteMany({ where: { instanceKey: { startsWith: f.prefixo } } });
  await p.$executeRaw`DELETE FROM whatsapp_cloud_accounts WHERE id LIKE ${pre}`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE id LIKE ${pre}`;
  await f.limpar();
  await p.$disconnect();
});

async function numero(org?: { id: string }) {
  const p = await db();
  const o = org ?? (await f!.organizacao());
  const cli = await f!.cliente(o);
  const ext = `78${Date.now()}${++n}`;
  contas.push(ext);
  const conta = `${f!.prefixo}-ca-${n}`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${conta}, 'whatsapp', ${ext}, ${cli.id}, ${o.id}, 'CLIENT', 'nenhum', 'evogo')`;
  const chip = await f!.chip(cli, { status: "CONNECTED", organizationId: o.id, channelAccountId: conta });
  return { org: o, cli, conta, ext, chip };
}
type Num = Awaited<ReturnType<typeof numero>>;

async function enviada(num: Num, pid: string, at: string | null = "2099-03-10T12:00:00Z", criada?: string): Promise<string> {
  const p = await db();
  const conv = `${f!.prefixo}-cv-${++n}`;
  await p.$executeRaw`INSERT INTO chat_conversations (id, client_id, number_id, contact_key, phone, contact_name, contact_phone, chip_key, stage, last_message, last_message_time, tags)
    VALUES (${conv}, ${num.cli.id}, ${num.conta}, ${`k${n}`}, '+5511900000000', 'Contato', '+5511900000000', ${num.ext}, 'Atendimento', '', '', ARRAY[]::text[])`;
  const id = `${f!.prefixo}-msg-${++n}`;
  await p.$executeRaw`INSERT INTO chat_messages (id, conversation_id, client_id, number_id, direction, kind, origin, provider_message_id, message_at, sender, text, status)
    VALUES (${id}, ${conv}, ${num.cli.id}, ${num.conta}, 'OUT', 'template', 'PANEL', ${pid}, ${at ? new Date(at) : null}, 'AGENT', '', 'SENT')`;
  if (criada) await p.$executeRaw`UPDATE chat_messages SET created_at = ${new Date(criada)} WHERE id = ${id}`;
  return id;
}

function st(num: Num, id: string, status: string, pricing?: unknown) {
  return { id, status, timestamp: "1734264200", recipient_id: "5511900000000", ...(pricing === undefined ? {} : { pricing }) };
}

/** Corpo do webhook da Meta com os status do lote e um item por status, como o webhook grava. */
async function lote(num: Num, statuses: Array<ReturnType<typeof st>>, quais: number[]): Promise<string[]> {
  const p = await db();
  const body = { object: "whatsapp_business_account", entry: [{ id: "waba1", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { phone_number_id: num.ext }, statuses } }] }] };
  const [e] = await p.$queryRaw<Array<{ id: bigint }>>`INSERT INTO inbound_events (channel, body, body_bytes) VALUES ('whatsapp', ${JSON.stringify(body)}::jsonb, 10) RETURNING id`;
  eventos.push(e.id);
  const ids: string[] = [];
  for (const i of quais) {
    const s = statuses[i];
    const [r] = await p.$queryRaw<Array<{ id: bigint }>>`
      INSERT INTO inbound_items (event_id, channel, channel_account_id, external_account_id, sender_external_id, client_id, organization_id, scope, kind, dedupe_key, state, provider_at)
      VALUES (${e.id}, 'whatsapp', ${num.conta}, ${num.ext}, '5511900000000', ${num.cli.id}, ${num.org.id}, 'CLIENT', 'status', ${`status:${s.id}:${s.status}`}, 'recebido', now())
      ON CONFLICT (channel, external_account_id, dedupe_key) DO UPDATE SET event_id = EXCLUDED.event_id, state = 'recebido', attempts = 0, locked_until = NULL, last_error = NULL, created_at = now()
      RETURNING id`;
    ids.push(r.id.toString());
  }
  return ids;
}

async function preco(id: string) {
  const p = await db();
  const [m] = await p.$queryRaw<Array<{ category: string | null; billable: boolean | null; delivery_status: string | null }>>`
    SELECT pricing_category AS category, pricing_billable AS billable, delivery_status FROM chat_messages WHERE id = ${id}`;
  return m;
}

test("lote: cada status grava o preço dele na mensagem dele; sem a chave nada muda", { skip }, async () => {
  process.env.WHATSAPP_INBOUND_CYCLE_ENABLED = "1";
  const num = await numero();
  const { processarEntrada } = await import("./entradaMensagem.js");
  const a = await enviada(num, "PA1"), b = await enviada(num, "PB1"), c = await enviada(num, "PC1");
  const sts = [
    st(num, "PA1", "sent", { billable: true, pricing_model: "CBP", category: "utility" }),
    st(num, "PB1", "sent", { billable: true, category: "MARKETING" }),
    st(num, "PC1", "sent", { billable: false, category: "service" }),
  ];
  const [ia, ib, ic] = await lote(num, sts, [0, 1, 2]);
  // chave desligada: só a entrega avança
  await processarEntrada({ id: ia });
  assert.deepEqual(await preco(a), { category: null, billable: null, delivery_status: "SENT" });
  process.env.WHATSAPP_PRICING_METER_ENABLED = "1";
  const [ia2] = await lote(num, sts, [0]);
  const r = await processarEntrada({ id: ia2 });
  assert.equal(r.status?.mudou, false, "o estado já era SENT, mesmo assim o preço entra");
  assert.deepEqual(await preco(a), { category: "utility", billable: true, delivery_status: "SENT" });
  assert.equal((await preco(b)).category, null, "o status de A não vaza para B");
  await processarEntrada({ id: ib });
  await processarEntrada({ id: ic });
  assert.deepEqual(await preco(b), { category: "marketing", billable: true, delivery_status: "SENT" });
  assert.deepEqual(await preco(c), { category: "service", billable: false, delivery_status: "SENT" });
});

test("repetição e ordem: o primeiro preço fica; preço que chega depois de lida entra; id repetido não troca", { skip }, async () => {
  process.env.WHATSAPP_INBOUND_CYCLE_ENABLED = "1";
  process.env.WHATSAPP_PRICING_METER_ENABLED = "1";
  const num = await numero();
  const { processarEntrada } = await import("./entradaMensagem.js");
  const a = await enviada(num, "PR1");
  const [lida] = await lote(num, [st(num, "PR1", "read")], [0]);
  await processarEntrada({ id: lida });
  assert.deepEqual(await preco(a), { category: null, billable: null, delivery_status: "READ" });
  // sent com preço chega depois da leitura: o estado não volta, o preço entra
  const [enviado] = await lote(num, [st(num, "PR1", "sent", { billable: true, category: "utility" }), st(num, "PR1", "sent", { billable: true, category: "marketing" })], [0]);
  const r = await processarEntrada({ id: enviado });
  assert.equal(r.status?.mudou, false);
  assert.deepEqual(await preco(a), { category: "utility", billable: true, delivery_status: "READ" }, "primeiro status repetido do corpo vale");
  // reprocesso de outro corpo com categoria diferente não troca
  const [de_novo] = await lote(num, [st(num, "PR1", "sent", { billable: false, category: "marketing" })], [0]);
  await processarEntrada({ id: de_novo });
  assert.deepEqual(await preco(a), { category: "utility", billable: true, delivery_status: "READ" });
});

test("isolamento: mesmo id de provedor em outro número/cliente não é tocado", { skip }, async () => {
  process.env.WHATSAPP_INBOUND_CYCLE_ENABLED = "1";
  process.env.WHATSAPP_PRICING_METER_ENABLED = "1";
  const um = await numero();
  const dois = await numero();
  const { processarEntrada } = await import("./entradaMensagem.js");
  const mUm = await enviada(um, "SAME1"), mDois = await enviada(dois, "SAME1");
  const [i] = await lote(um, [st(um, "SAME1", "sent", { billable: true, category: "authentication" })], [0]);
  await processarEntrada({ id: i });
  assert.equal((await preco(mUm)).category, "authentication");
  assert.deepEqual(await preco(mDois), { category: null, billable: null, delivery_status: null });
});

test("soma por cliente e mês: tarifa vigente, não cobrável sem custo, isolamento por organização", { skip }, async () => {
  const p = await db();
  const num = await numero();
  const outra = await numero();
  const rate = async (cat: string, amount: string, from: string) =>
    p.$executeRaw`INSERT INTO cost_rates (id, provider, category, country, amount, currency, valid_from, read_at, source_url)
      VALUES (${`${f!.prefixo}-r-${++n}`}, 'meta_whatsapp', ${cat}, 'BR', ${amount}::numeric, 'BRL', ${from}::date, ${from}::date, 'https://developers.facebook.com/docs/whatsapp/pricing')`;
  await rate("utility", "0.04", "2099-01-01");
  await rate("utility", "0.05", "2099-03-15");
  await rate("marketing", "0.35", "2099-01-01");
  const marca = async (id: string, cat: string, bill: boolean | null) =>
    p.$executeRaw`UPDATE chat_messages SET pricing_category = ${cat}, pricing_billable = ${bill} WHERE id = ${id}`;
  await marca(await enviada(num, "K1", "2099-03-10T10:00:00Z"), "utility", true);
  await marca(await enviada(num, "K2", "2099-03-20T10:00:00Z"), "utility", true);
  await marca(await enviada(num, "K3", "2099-03-20T11:00:00Z"), "utility", false);
  await marca(await enviada(num, "K4", "2099-03-21T11:00:00Z"), "marketing", null);
  await marca(await enviada(num, "K5", "2099-04-01T00:00:00Z"), "utility", true); // outro mês
  await marca(await enviada(outra, "K6", "2099-03-10T10:00:00Z"), "utility", true); // outra organização
  const { custoMensagensPorClienteMes } = await import("../costs/messageCostDb.js");
  const r = await custoMensagensPorClienteMes(num.org.id, "2099-03");
  assert.equal(r.clientes.length, 1, "só o cliente da organização pedida");
  const [c] = r.clientes;
  assert.equal(c.clientId, num.cli.id);
  const util = c.categorias.find((x) => x.category === "utility")!;
  assert.deepEqual([util.cobraveis, util.naoCobraveis, util.custo], [2, 1, "0.090000"], "0,04 no dia 10 e 0,05 no dia 20");
  const mkt = c.categorias.find((x) => x.category === "marketing")!;
  assert.deepEqual([mkt.incertos, mkt.custo], [1, "0.000000"]);
  assert.equal(c.completo, false, "cobrável incerto deixa a soma incompleta");
  assert.equal(c.total, "0.090000");
  assert.equal((await custoMensagensPorClienteMes(num.org.id, "2099-03", outra.cli.id)).clientes.length, 0, "cliente de outra organização");
});

test("painel sem message_at entra pelo created_at; preço ausente conta como incerto; limite do mês em UTC", { skip }, async () => {
  const p = await db();
  const num = await numero();
  await p.$executeRaw`INSERT INTO cost_rates (id, provider, category, country, amount, currency, valid_from, read_at, source_url)
    VALUES (${`${f!.prefixo}-r-${++n}`}, 'meta_whatsapp', 'utility', 'BR', 0.04, 'BRL', '2098-01-01', '2098-01-01', 'https://developers.facebook.com/docs/whatsapp/pricing')`;
  await p.$executeRaw`INSERT INTO whatsapp_cloud_accounts (id, channel_account_id, waba_id, updated_at) VALUES (${`${f!.prefixo}-wq-${++n}`}, ${num.conta}, ${`${f!.prefixo}-wabaq`}, now())`;
  const sem = await enviada(num, "Q1", null, "2099-05-10T10:00:00Z"); // sem message_at, sem preço
  const soBill = await enviada(num, "Q2", null, "2099-05-11T10:00:00Z");
  const naoCob = await enviada(num, "Q3", null, "2099-05-12T10:00:00Z");
  await p.$executeRaw`UPDATE chat_messages SET pricing_billable = true WHERE id = ${soBill}`;
  await p.$executeRaw`UPDATE chat_messages SET pricing_billable = false WHERE id = ${naoCob}`;
  const viradaFim = await enviada(num, "Q4", "2099-05-31T23:30:00Z");
  const viradaIni = await enviada(num, "Q5", "2099-06-01T00:30:00Z");
  void sem; void viradaFim; void viradaIni;
  const { custoMensagensPorClienteMes } = await import("../costs/messageCostDb.js");
  for (const tz of ["UTC", "America/Sao_Paulo", "Pacific/Auckland"]) {
    const r = await p.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL TIME ZONE '${tz}'`);
      return custoMensagensPorClienteMes(num.org.id, "2099-05", null, tx as never);
    });
    const [c] = r.clientes;
    const d = c.categorias.find((x) => x.category === "desconhecida")!;
    assert.deepEqual([d.incertos, d.naoCobraveis, c.mensagens], [3, 1, 4], `fuso ${tz}: 3 incertos, 1 não cobrável, Q4 em maio, Q5 fora`);
    assert.equal(c.completo, false);
  }
});

test("webhook real: status repetido em outro corpo grava o preço; o par vem de um status só", { skip }, async () => {
  process.env.WHATSAPP_PRICING_METER_ENABLED = "1";
  const p = await db();
  const { splitWhatsAppBody, whatsappCloudDeps } = await import("../channels/whatsappCloud.webhook.js");
  const o = await f!.organizacao();
  const cli = await f!.cliente(o);
  const ext = `79${Date.now()}${++n}`, waba = `${f!.prefixo}-waba-${n}`, ca = `${f!.prefixo}-ca-${++n}`;
  contas.push(ext);
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${ca}, 'whatsapp', ${ext}, ${cli.id}, ${o.id}, 'CLIENT', 'whatsapp_cloud', 'whatsapp')`;
  await p.$executeRaw`INSERT INTO whatsapp_cloud_accounts (id, channel_account_id, waba_id, updated_at) VALUES (${`${f!.prefixo}-wa-${n}`}, ${ca}, ${waba}, now())`;
  const num = { org: o, cli, conta: ca, ext } as unknown as Num;
  const m1 = await enviada(num, "WH1"), m2 = await enviada(num, "WH2");
  const corpo = (statuses: unknown[]) => ({ object: "whatsapp_business_account", entry: [{ id: waba, changes: [{ field: "messages", value: { metadata: { phone_number_id: ext }, statuses } }] }] });
  const salvar = async (b: ReturnType<typeof corpo>) => { const { items, invalidos } = splitWhatsAppBody(b); return whatsappCloudDeps().save(b, 100, items, invalidos); };
  assert.equal(await salvar(corpo([st(num, "WH1", "sent"), st(num, "WH2", "sent")])), 2);
  // repetição do mesmo status, agora com preço: não vira item novo, mas o preço entra
  assert.equal(await salvar(corpo([st(num, "WH1", "sent", { category: "marketing", billable: true }), st(num, "WH2", "sent", { category: "marketing", billable: true })])), 0);
  assert.deepEqual(await preco(m1), { category: "marketing", billable: true, delivery_status: null });
  assert.deepEqual(await preco(m2), { category: "marketing", billable: true, delivery_status: null });
  // par: já tem preço, outro status (ou repetição) não mistura campos
  const { gravarParDePreco } = await import("./statusMensagem.js");
  assert.equal(await gravarParDePreco(p, { clientId: cli.id, numberId: ca, providerMessageId: "WH1" }, { category: "utility", billable: false }), false);
  const m3 = await enviada(num, "WH3");
  assert.equal(await gravarParDePreco(p, { clientId: cli.id, numberId: ca, providerMessageId: "WH3" }, { category: "utility", billable: null }), true);
  assert.equal(await gravarParDePreco(p, { clientId: cli.id, numberId: ca, providerMessageId: "WH3" }, { category: "marketing", billable: true }), false, "o par do primeiro status fica inteiro");
  assert.deepEqual(await preco(m3), { category: "utility", billable: null, delivery_status: null });
  assert.equal(await gravarParDePreco(p, { clientId: "outro", numberId: ca, providerMessageId: "WH1" }, { category: "x", billable: true }), false, "outro cliente");
});
