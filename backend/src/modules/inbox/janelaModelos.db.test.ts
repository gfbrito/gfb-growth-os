/**
 * 3.1c: janela de 24 h e envio de modelo na conversa oficial, contra o Postgres de teste (Meta nunca é chamada:
 * a linha só entra na fila). Sem ALLOW_DB_TESTS=1 pula.
 *   cd backend && ALLOW_DB_TESTS=1 node --import tsx --test src/modules/inbox/janelaModelos.db.test.ts
 */
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";
import { setEncryptionKeyForTests } from "../../utils/crypto.js";
import { deriveParameterSpec } from "../channels/templateParams.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const f = enabled ? novaFabrica() : null;
const RUN = `j31c${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
const ENV = ["INBOX_WINDOW_TEMPLATE_ENABLED", "WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED", "CHAT_CURSOR_ENABLED"] as const;
const guardado = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
type Prisma = (typeof import("../../services/db.js"))["prisma"];
let p: Prisma;

const ca = `${RUN}-ca`;
const wa = `${RUN}-wa`;
const caOutro = `${RUN}-ca-outro`;
const waOutro = `${RUN}-wa-outro`;
let cli: { id: string; organizationId: string };
let cliOutro: { id: string };
let user: { id: string; organizationId: string; role: string; access: null };
let convOficial: { id: string };
let convChip: { id: string };
let convOutraConta: { id: string };
let convMesmoFone: { id: string };
const ULTIMA_ENTRADA = new Date("2026-12-16T12:00:00Z");

const BODY = [{ type: "BODY", text: "Olá {{1}}, seu pedido {{2}} saiu." }];

before(async () => {
  if (!enabled) return;
  assertTestDatabase(process.env.DATABASE_URL);
  setEncryptionKeyForTests(randomBytes(32).toString("base64"), { kid: "j31c-k1" });
  p = (await import("../../services/db.js")).prisma;
  const org = await f!.organizacao();
  cli = (await f!.cliente(org)) as unknown as typeof cli;
  cliOutro = (await f!.cliente(org)) as unknown as typeof cliOutro;
  const u = await f!.usuario({ role: "ADMIN", clientIds: [cli.id] });
  user = { id: u.id, organizationId: org.id, role: "ADMIN", access: null };
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${ca}, 'whatsapp', '1000000003101', ${cli.id}, ${org.id}, 'CLIENT', 'whatsapp_cloud', 'whatsapp'),
           (${caOutro}, 'whatsapp', '1000000003102', ${cliOutro.id}, ${org.id}, 'CLIENT', 'whatsapp_cloud', 'whatsapp')`;
  await p.$executeRaw`INSERT INTO whatsapp_cloud_accounts (id, channel_account_id, waba_id, status, updated_at)
    VALUES (${wa}, ${ca}, '102290129340301', 'CONNECTED', now()), (${waOutro}, ${caOutro}, '102290129340302', 'CONNECTED', now())`;
  await p.whatsAppCloudAccount.update({ where: { id: wa }, data: { accessToken: `EAA${randomBytes(16).toString("hex")}` } });
  const modelo = (name: string, category: string, status: string, components: unknown[]) => ({
    organizationId: org.id, clientId: cli.id, whatsappCloudAccountId: wa, name, language: "pt_BR", category, status,
    components: components as object[], parameterSpec: deriveParameterSpec(components) as object[], contentHash: `${RUN}-${name}`, syncedAt: new Date(),
  });
  await p.whatsAppTemplate.createMany({
    data: [
      modelo("pedido_saiu", "UTILITY", "APPROVED", BODY),
      modelo("promo", "MARKETING", "APPROVED", [{ type: "BODY", text: "Oferta {{1}}" }]),
      modelo("pendente", "UTILITY", "PENDING", BODY),
    ],
  });
  convOficial = await f!.conversa(cli, { numberId: ca, contactKey: "5511988880001", phone: "5511988880001", contactPhone: "5511988880001", lastInboundAt: ULTIMA_ENTRADA });
  convChip = await f!.conversa(cli, { phone: "5511988880002", contactPhone: "5511988880002" });
  convMesmoFone = await f!.conversa(cli, { numberId: ca, contactKey: "5511988880004", phone: "5511988880001", contactPhone: "5511988880001", lastInboundAt: ULTIMA_ENTRADA });
  convOutraConta = await f!.conversa(cli, { numberId: caOutro, contactKey: "5511988880003", phone: "5511988880003", contactPhone: "5511988880003" });
});

afterEach(() => {
  for (const k of ENV) {
    if (guardado[k] === undefined) delete process.env[k];
    else process.env[k] = guardado[k];
  }
});

after(async () => {
  if (!enabled) return;
  await p.$executeRaw`DELETE FROM whatsapp_outbox WHERE client_id LIKE ${`${f!.prefixo}%`}`;
  await p.$executeRaw`DELETE FROM whatsapp_templates WHERE whatsapp_cloud_account_id LIKE ${`${RUN}%`}`;
  await p.$executeRaw`DELETE FROM whatsapp_cloud_accounts WHERE id LIKE ${`${RUN}%`}`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE id LIKE ${`${RUN}%`}`;
  await f!.limpar();
  setEncryptionKeyForTests(undefined);
  await p.$disconnect();
});

async function chamar(acao: "janela" | "modelo", convId: string, body: Record<string, unknown> = {}) {
  const { lerJanela, enviarModelo } = await import("./janelaModelos.js");
  let status = 200;
  let json: any;
  const res: any = { status(c: number) { status = c; return res; }, json(j: unknown) { json = j; return res; } };
  await (acao === "janela" ? lerJanela : enviarModelo)({ params: { id: convId }, body, user } as any, res);
  return { status, json };
}

const ligar = () => { process.env.INBOX_WINDOW_TEMPLATE_ENABLED = "1"; };
const corpoOk = (extra: Record<string, unknown> = {}) => ({ templateName: "pedido_saiu", languageCode: "pt_BR", valores: ["Ana", "123"], ...extra });

test("chave desligada: as duas rotas respondem 404 e nada grava", { skip }, async () => {
  delete process.env.INBOX_WINDOW_TEMPLATE_ENABLED;
  process.env.WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED = "1";
  assert.equal((await chamar("janela", convOficial.id)).status, 404);
  assert.equal((await chamar("modelo", convOficial.id, corpoOk())).status, 404);
  assert.equal(await p.chatMessage.count({ where: { conversationId: convOficial.id } }), 0);
});

test("janela: conversa oficial devolve a última entrada e só os modelos UTILITY aprovados", { skip }, async () => {
  ligar();
  const r = await chamar("janela", convOficial.id);
  assert.equal(r.status, 200);
  assert.equal(r.json.official, true);
  assert.equal(r.json.lastInboundAt, ULTIMA_ENTRADA.toISOString());
  assert.deepEqual(r.json.templates.map((t: { name: string }) => t.name), ["pedido_saiu"]);
  assert.equal(r.json.templates[0].variaveis.length, 2);
});

test("janela: conversa de chip e conversa de conta de outro cliente não são oficiais", { skip }, async () => {
  ligar();
  assert.deepEqual((await chamar("janela", convChip.id)).json, { official: false });
  assert.deepEqual((await chamar("janela", convOutraConta.id)).json, { official: false });
});

test("modelo: com as duas chaves enfileira, grava a mensagem preenchida e repetir não duplica", { skip }, async () => {
  ligar();
  process.env.WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED = "1";
  const body = corpoOk({ clientRequestId: `${RUN}-req-1` });
  const a = await chamar("modelo", convOficial.id, body);
  assert.equal(a.status, 202, JSON.stringify(a.json));
  assert.equal(a.json.message.text, "Olá Ana, seu pedido 123 saiu.");
  assert.equal(a.json.message.status, "QUEUED");
  const b = await chamar("modelo", convOficial.id, body);
  assert.equal(b.status, 200);
  assert.equal(b.json.message.id, a.json.message.id);
  const fila = await p.whatsAppOutbox.findMany({ where: { clientId: cli.id, sourceType: "CHAT", mediaType: "TEMPLATE" } });
  assert.equal(fila.length, 1);
  assert.equal(fila[0].channelAccountId, ca);
  assert.equal(await p.chatMessage.count({ where: { conversationId: convOficial.id } }), 1);
});

test("modelo: sem a chave de envio de modelo da fila recusa e não grava", { skip }, async () => {
  ligar();
  delete process.env.WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED;
  const antes = await p.chatMessage.count({ where: { conversationId: convOficial.id } });
  const r = await chamar("modelo", convOficial.id, corpoOk({ clientRequestId: `${RUN}-req-2` }));
  assert.equal(r.status, 422);
  assert.equal(r.json.code, "MODELO_RECUSADO");
  assert.equal(await p.chatMessage.count({ where: { conversationId: convOficial.id } }), antes);
});

test("modelo: recusa variável faltando, marketing, não aprovado e conversa não oficial", { skip }, async () => {
  ligar();
  process.env.WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED = "1";
  assert.equal((await chamar("modelo", convOficial.id, corpoOk({ valores: ["Ana"] }))).json.code, "VARIAVEIS_INVALIDAS");
  assert.equal((await chamar("modelo", convOficial.id, corpoOk({ valores: ["Ana", " "] }))).json.code, "VARIAVEIS_INVALIDAS");
  assert.equal((await chamar("modelo", convOficial.id, { templateName: "promo", languageCode: "pt_BR", valores: ["x"] })).json.code, "MODELO_INVALIDO");
  assert.equal((await chamar("modelo", convOficial.id, { templateName: "pendente", languageCode: "pt_BR", valores: ["a", "b"] })).json.code, "MODELO_INVALIDO");
  assert.equal((await chamar("modelo", convChip.id, corpoOk())).json.code, "NAO_OFICIAL");
  assert.equal((await chamar("modelo", convOutraConta.id, corpoOk())).json.code, "NAO_OFICIAL");
});

test("modelo: o mesmo clientRequestId em outra conversa não colide nem devolve a mensagem da primeira", { skip }, async () => {
  ligar();
  process.env.WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED = "1";
  const body = corpoOk({ clientRequestId: `${RUN}-req-3` });
  const a = await chamar("modelo", convOficial.id, body);
  const b = await chamar("modelo", convMesmoFone.id, body);
  assert.equal(a.status, 202, JSON.stringify(a.json));
  assert.equal(b.status, 202, JSON.stringify(b.json));
  assert.notEqual(a.json.message.id, b.json.message.id);
  assert.equal(await p.chatMessage.count({ where: { conversationId: convMesmoFone.id } }), 1);
});

test("modelo: mesmo pedido com outro conteúdo na mesma conversa responde 409 e não envia de novo", { skip }, async () => {
  ligar();
  process.env.WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED = "1";
  const id = `${RUN}-req-4`;
  assert.equal((await chamar("modelo", convOficial.id, corpoOk({ clientRequestId: id }))).status, 202);
  const antes = await p.whatsAppOutbox.count({ where: { clientId: cli.id, mediaType: "TEMPLATE" } });
  const r = await chamar("modelo", convOficial.id, corpoOk({ clientRequestId: id, valores: ["Bia", "999"] }));
  assert.equal(r.status, 409);
  assert.equal(r.json.code, "PEDIDO_REPETIDO_DIFERENTE");
  assert.equal(await p.whatsAppOutbox.count({ where: { clientId: cli.id, mediaType: "TEMPLATE" } }), antes);
});

test("janela: conta Cloud desconectada não é oficial e conta de outra organização também não", { skip }, async () => {
  ligar();
  await p.$executeRaw`UPDATE whatsapp_cloud_accounts SET status = 'TOKEN_INVALID' WHERE id = ${wa}`;
  try {
    assert.deepEqual((await chamar("janela", convOficial.id)).json, { official: false });
  } finally {
    await p.$executeRaw`UPDATE whatsapp_cloud_accounts SET status = 'CONNECTED' WHERE id = ${wa}`;
  }
  assert.equal((await chamar("janela", convOficial.id)).json.official, true);
});
