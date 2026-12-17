/**
 * 3.5 com banco: mensagem recebida (1.9/1) numa conversa com responsável gera push só para ele, depois do
 * commit; sem responsável, ninguém; isolamento pelo módulo e pelo cliente; falha no push não derruba a
 * gravação; chave desligada não envia. O transporte é falso; membros, módulos, preferências e push_dedupe
 * são os do banco. Sem ALLOW_DB_TESTS=1 pula.
 *   cd backend && ALLOW_DB_TESTS=1 node --import tsx --test src/modules/push/push.mensagem.db.test.ts
 */
import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const ENV = ["WHATSAPP_INBOUND_CYCLE_ENABLED", "PUSH_MENSAGEM_RECEBIDA_ENABLED", "PUSH_DISABLED"] as const;
const antes = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

const f = enabled ? novaFabrica() : null;
const contas: string[] = [];
const convs: string[] = [];
let n = 0;

type Prisma = (typeof import("../../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}

afterEach(async () => {
  for (const k of ENV) if (antes[k] === undefined) delete process.env[k]; else process.env[k] = antes[k];
  if (enabled) (await import("./push.service.js")).setPushDepsForTests(null);
});

after(async () => {
  if (!f) return;
  const p = await db();
  const pre = `${f.prefixo}%`;
  for (const c of convs) await p.$executeRaw`DELETE FROM push_dedupe WHERE key LIKE ${`mensagem_recebida:${c}:%`}`;
  await p.$executeRaw`DELETE FROM inbound_items WHERE external_account_id = ANY(${contas})`;
  await p.$executeRaw`DELETE FROM chat_messages WHERE conversation_id IN (SELECT id FROM chat_conversations WHERE client_id LIKE ${pre})`;
  await p.$executeRaw`DELETE FROM chat_conversations WHERE client_id LIKE ${pre}`;
  await p.whatsAppInstance.deleteMany({ where: { instanceKey: { startsWith: f.prefixo } } });
  await p.$executeRaw`DELETE FROM channel_accounts WHERE id LIKE ${pre}`;
  await f.limpar();
  await p.$disconnect();
});

function ligar() {
  process.env.WHATSAPP_INBOUND_CYCLE_ENABLED = "1";
  process.env.PUSH_MENSAGEM_RECEBIDA_ENABLED = "1";
  delete process.env.PUSH_DISABLED;
}

/** Transporte falso com uma inscrição por usuário; o resto das dependências é o do banco. */
async function transporte(opts: { quebrar?: boolean } = {}) {
  const svc = await import("./push.service.js");
  const enviados: Array<{ userId: string; body: string }> = [];
  svc.setPushDepsForTests({
    transport: async (s, body) => {
      if (opts.quebrar) throw new Error("serviço de push fora");
      enviados.push({ userId: s.userId, body });
      return { statusCode: 201 };
    },
    subsForUsers: async (ids) => ids.map((u) => ({ id: `s-${u}`, userId: u, endpoint: "https://fcm.googleapis.com/x", p256dh: "p", auth: "a", failures: 0 })),
    markSuccess: async () => undefined,
    ...(opts.quebrar ? { members: async () => { throw new Error("banco do push fora"); } } : {}),
  });
  return enviados;
}

/** O push sai sem await: espera os disparos pendentes terminarem (sem relógio, vale sob carga). */
const esperar = async () => (await import("./push.mensagem.js")).aguardarPushesPendentes();

async function cenario() {
  const p = await db();
  const org = await f!.organizacao();
  const cli = await f!.cliente(org, { name: "Loja Azul" });
  const ext = `78${Date.now()}${++n}`;
  contas.push(ext);
  const conta = `${f!.prefixo}-ca-${n}`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${conta}, 'whatsapp', ${ext}, ${cli.id}, ${org.id}, 'CLIENT', 'nenhum', 'evogo')`;
  await f!.chip(cli, { status: "CONNECTED", organizationId: org.id, channelAccountId: conta });
  const ana = await f!.usuario({ role: "COLLABORATOR", clientIds: [cli.id], modules: ["whatsapp"] });
  const bia = await f!.usuario({ role: "COLLABORATOR", clientIds: [cli.id], modules: ["whatsapp"] });
  const owner = await f!.usuario({ role: "OWNER", clientIds: [], organizationId: org.id });
  return { org, cli, conta, ext, ana, bia, owner };
}
type Cen = Awaited<ReturnType<typeof cenario>>;

async function chega(c: Cen, sender = "5511988887777"): Promise<{ conversationId: string; messageId: string }> {
  const p = await db();
  const pid = `3EB0${Date.now()}${++n}`;
  const [r] = await p.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO inbound_items (channel, channel_account_id, external_account_id, sender_external_id, client_id,
      organization_id, scope, kind, dedupe_key, state, provider_at, optout_candidate)
    VALUES ('whatsapp', ${c.conta}, ${c.ext}, ${sender}, ${c.cli.id}, ${c.org.id}, 'CLIENT', 'message',
      ${`message:${pid}`}, 'recebido', ${new Date()}, false)
    RETURNING id`;
  const { processarEntrada } = await import("../whatsapp/entradaMensagem.js");
  const res = await processarEntrada({ id: r.id.toString() });
  assert.equal(res.resultado, "feito");
  assert.equal(res.gravou, true);
  convs.push(res.conversationId!);
  return { conversationId: res.conversationId!, messageId: res.messageId! };
}

async function atribuir(convId: string, userId: string | null) {
  const p = await db();
  await p.$executeRaw`UPDATE chat_conversations SET assigned_user_id = ${userId}, assigned_at = ${userId ? new Date() : null} WHERE id = ${convId}`;
}

async function gravada(messageId: string): Promise<boolean> {
  const p = await db();
  const r = await p.$queryRaw<Array<{ id: string }>>`SELECT id FROM chat_messages WHERE id = ${messageId}`;
  return r.length === 1;
}

test("com responsável: push só para ele, sem telefone, uma vez por conversa na janela", { skip }, async () => {
  ligar();
  const c = await cenario();
  const enviados = await transporte();
  const m1 = await chega(c);
  await esperar();
  assert.equal(enviados.length, 0, "sem responsável ainda: ninguém");
  await atribuir(m1.conversationId, c.ana.id);
  await chega(c);
  await esperar();
  assert.deepEqual(enviados.map((e) => e.userId), [c.ana.id]);
  const body = JSON.parse(enviados[0].body);
  assert.equal(body.title, "Nova mensagem no WhatsApp");
  assert.equal(body.body, "Cliente: Loja Azul. Toque para abrir a conversa.");
  assert.equal(body.tag, `conversa-${m1.conversationId}`);
  assert.equal(body.url, `/?cliente=${encodeURIComponent(c.cli.id)}&aba=whatsapp&conversa=${encodeURIComponent(m1.conversationId)}`);
  assert.ok(!enviados[0].body.includes("988887777"));
  await chega(c);
  await esperar();
  assert.equal(enviados.length, 1, "janela da conversa: não repete");
});

test("isolamento: responsável sem o módulo whatsapp no cliente não recebe", { skip }, async () => {
  ligar();
  const c = await cenario();
  const enviados = await transporte();
  const m1 = await chega(c, "5511977776666");
  await esperar(); // push da 1ª mensagem (sem await) termina antes de atribuir
  const p = await db();
  await p.clientMember.updateMany({ where: { clientId: c.cli.id, userId: c.bia.id }, data: { modules: ["tasks"] } });
  await atribuir(m1.conversationId, c.bia.id);
  await chega(c, "5511977776666");
  await esperar();
  assert.deepEqual(enviados, []);
});

test("isolamento: conversa lida pelo cliente certo; outro cliente não acha", { skip }, async () => {
  ligar();
  const c = await cenario();
  const outro = await f!.cliente(c.org);
  const m1 = await chega(c, "5511966665555");
  await esperar(); // push da 1ª mensagem (sem await) termina antes de atribuir
  await atribuir(m1.conversationId, c.owner.id);
  const { pushMensagemRecebida } = await import("./push.mensagem.js");
  const chamadas: unknown[] = [];
  const notify = async (inp: unknown) => { chamadas.push(inp); return { sent: 0, failed: 0, removed: 0, recipients: 0, deduped: false }; };
  await transporte();
  const r = await pushMensagemRecebida({ conversationId: m1.conversationId, clientId: outro.id, organizationId: c.org.id }, {
    conversa: (await import("./push.mensagem.js")).lerConversa,
    notify,
  });
  assert.equal(r, "sem_conversa");
  assert.equal(chamadas.length, 0);
});

test("falha no push não derruba a gravação da mensagem", { skip }, async () => {
  ligar();
  const c = await cenario();
  const m1 = await chega(c, "5511955554444");
  await esperar(); // push da 1ª mensagem (sem await) termina antes de atribuir
  await atribuir(m1.conversationId, c.ana.id);
  await transporte({ quebrar: true });
  const m2 = await chega(c, "5511955554444");
  await esperar();
  assert.ok(await gravada(m2.messageId));
});

test("chave desligada: nada sai, mesmo com responsável", { skip }, async () => {
  ligar();
  const c = await cenario();
  const enviados = await transporte();
  const m1 = await chega(c, "5511944443333");
  // O push da 1ª mensagem sai sem await e lê o responsável depois: espera antes de atribuir.
  await esperar();
  await atribuir(m1.conversationId, c.ana.id);
  delete process.env.PUSH_MENSAGEM_RECEBIDA_ENABLED;
  await chega(c, "5511944443333");
  await esperar();
  assert.deepEqual(enviados, []);
});
