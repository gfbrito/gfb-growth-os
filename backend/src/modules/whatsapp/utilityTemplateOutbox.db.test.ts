/**
 * V3.15b (1B.5): envio por modelo de utilidade pela fila contra o Postgres de teste, com Meta SIMULADA.
 * - Nunca chama a Meta real: sincronização e envio usam fetch simulado.
 * - Prova: chave desligada segura/não enfileira; fluxo completo (sync -> enqueue -> findDueOutboxRows ->
 *   processOutboxRow -> sendTemplate simulado -> SENT); recusa MARKETING/PENDING/não sincronizado/parâmetros
 *   errados como NOT_SENT; isolamento completo de conta, modelo e contato entre clientes e organizações;
 *   opt-out isolado por cliente; zero PII/token em log ou statusReason.
 * - Sem ALLOW_DB_TESTS=1 pula.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { inspect } from "node:util";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";
import { setEncryptionKeyForTests } from "../../utils/crypto.js";
import { metaFixtures } from "../../test-fixtures/meta/fixtures.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const RUN = `v315b${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
const TOKEN_A = `EAA${randomBytes(16).toString("hex")}`;
const TOKEN_B = `EAA${randomBytes(16).toString("hex")}`;
const PHONE_OK = "5511988881234";
const PHONE_OPT = "5511977774321";
const SECRET_LEAD_NAME = "Carlos Sigilo V315b";
const SECRET_LEAD_EMAIL = "carlos.sigilo@exemplo.com";

const f = enabled ? novaFabrica() : null;
type Prisma = (typeof import("../../services/db.js"))["prisma"];
let p: Prisma;

let cliA1: { id: string; organizationId: string };
let cliA2: { id: string; organizationId: string };
let cliB1: { id: string; organizationId: string };

const caA1 = `${RUN}-ca-a1`;
const waA1 = `${RUN}-wa-a1`;
const caA2 = `${RUN}-ca-a2`;
const waA2 = `${RUN}-wa-a2`;
const caMasterA = `${RUN}-ca-ma`;
const waMasterA = `${RUN}-wa-ma`;
const caB1 = `${RUN}-ca-b1`;
const waB1 = `${RUN}-wa-b1`;
const contactA1 = `${RUN}-ct-a1`;
const contactA2 = `${RUN}-ct-a2`;

const NOW = new Date("2026-12-16T15:00:00Z"); // 12h BRT (dentro da janela 08h-21h)

const SYNC_TEMPLATES_PAGE = {
  status: 200,
  body: {
    data: [
      {
        id: "900001",
        name: "aviso_lead_novo",
        language: "pt_BR",
        category: "UTILITY",
        status: "APPROVED",
        components: [
          {
            type: "BODY",
            text: "Novo lead: {{1}}\nRecebido em {{2}}\n\nNome: {{3}}\nTelefone: {{4}}\nE-mail: {{5}}\nRespostas: {{6}}\n\nChamar no WhatsApp: {{7}}\n\nFale com o lead o quanto antes.",
          },
          { type: "FOOTER", text: "Este número não lê respostas. Fale com a agência." },
        ],
      },
      {
        id: "900002",
        name: "aviso_teste",
        language: "pt_BR",
        category: "UTILITY",
        status: "APPROVED",
        components: [
          { type: "BODY", text: "Teste do aviso de novo lead. GFB Growth OS" },
          { type: "FOOTER", text: "Este número não lê respostas. Fale com a agência." },
        ],
      },
      {
        id: "900003",
        name: "promo_marketing",
        language: "pt_BR",
        category: "MARKETING",
        status: "APPROVED",
        components: [{ type: "BODY", text: "Oferta para {{1}}" }],
      },
      {
        id: "900004",
        name: "aviso_pendente",
        language: "pt_BR",
        category: "UTILITY",
        status: "PENDING",
        components: [{ type: "BODY", text: "Aguardando aprovação." }],
      },
    ],
    paging: {},
  },
};

function fakeSyncFetch(page: { status: number; body: unknown }): typeof fetch {
  return (async () => new Response(JSON.stringify(page.body), { status: page.status })) as unknown as typeof fetch;
}

const logLines: Array<{ level: string; obj: Record<string, unknown>; msg: string }> = [];
const captureLog = {
  info: (obj: Record<string, unknown>, msg: string) => logLines.push({ level: "info", obj, msg }),
  warn: (obj: Record<string, unknown>, msg: string) => logLines.push({ level: "warn", obj, msg }),
  error: (obj: Record<string, unknown>, msg: string) => logLines.push({ level: "error", obj, msg }),
};

const savedFlag = process.env.WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED;

before(async () => {
  if (!enabled) return;
  assertTestDatabase(process.env.DATABASE_URL);
  setEncryptionKeyForTests(randomBytes(32).toString("base64"), { kid: "v315b-k1" });
  p = (await import("../../services/db.js")).prisma;

  const orgA = await f!.organizacao();
  cliA1 = (await f!.cliente(orgA)) as unknown as { id: string; organizationId: string };
  cliA2 = (await f!.cliente(orgA)) as unknown as { id: string; organizationId: string };
  cliB1 = (await f!.cliente()) as unknown as { id: string; organizationId: string };
  assert.equal(cliA1.organizationId, cliA2.organizationId);
  assert.notEqual(cliA1.organizationId, cliB1.organizationId);

  // Contas oficiais (external_id numérico para buildMessagesUrl)
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES
      (${caA1}, 'whatsapp', '1000000000101', ${cliA1.id}, ${cliA1.organizationId}, 'CLIENT', 'whatsapp_cloud', 'whatsapp'),
      (${caA2}, 'whatsapp', '1000000000102', ${cliA2.id}, ${cliA2.organizationId}, 'CLIENT', 'whatsapp_cloud', 'whatsapp'),
      (${caMasterA}, 'whatsapp', '1000000000103', NULL, ${cliA1.organizationId}, 'MASTER', 'whatsapp_cloud', 'whatsapp'),
      (${caB1}, 'whatsapp', '1000000000201', ${cliB1.id}, ${cliB1.organizationId}, 'CLIENT', 'whatsapp_cloud', 'whatsapp')`;

  await p.$executeRaw`INSERT INTO whatsapp_cloud_accounts (id, channel_account_id, waba_id, status, updated_at)
    VALUES
      (${waA1}, ${caA1}, '102290129340101', 'CONNECTED', now()),
      (${waA2}, ${caA2}, '102290129340102', 'CONNECTED', now()),
      (${waMasterA}, ${caMasterA}, '102290129340103', 'CONNECTED', now()),
      (${waB1}, ${caB1}, '102290129340201', 'CONNECTED', now())`;

  await p.whatsAppCloudAccount.update({ where: { id: waA1 }, data: { accessToken: TOKEN_A } });
  await p.whatsAppCloudAccount.update({ where: { id: waA2 }, data: { accessToken: TOKEN_A } });
  await p.whatsAppCloudAccount.update({ where: { id: waMasterA }, data: { accessToken: TOKEN_A } });
  await p.whatsAppCloudAccount.update({ where: { id: waB1 }, data: { accessToken: TOKEN_B } });

  // Contatos isolados por cliente/conta
  await p.$executeRaw`INSERT INTO channel_contacts (id, channel_account_id, client_id, organization_id, channel, external_id)
    VALUES
      (${contactA1}, ${caA1}, ${cliA1.id}, ${cliA1.organizationId}, 'whatsapp', 'ck-a1'),
      (${contactA2}, ${caA2}, ${cliA2.id}, ${cliA2.organizationId}, 'whatsapp', 'ck-a2')`;

  // Sincroniza modelos simulados em waA1 e waMasterA (waA2 fica só com aviso_teste; waB1 sem modelos)
  const { syncWhatsAppTemplates } = await import("../channels/whatsappTemplates.js");
  const rA1 = await syncWhatsAppTemplates(waA1, { fetch: fakeSyncFetch(SYNC_TEMPLATES_PAGE), log: captureLog, enabled: () => true });
  assert.equal(rA1.ok, true);
  const rMA = await syncWhatsAppTemplates(waMasterA, { fetch: fakeSyncFetch(SYNC_TEMPLATES_PAGE), log: captureLog, enabled: () => true });
  assert.equal(rMA.ok, true);
  const rA2 = await syncWhatsAppTemplates(waA2, {
    fetch: fakeSyncFetch({ status: 200, body: { data: [SYNC_TEMPLATES_PAGE.body.data[1]], paging: {} } }),
    log: captureLog,
    enabled: () => true,
  });
  assert.equal(rA2.ok, true);
});

after(async () => {
  if (savedFlag === undefined) delete process.env.WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED;
  else process.env.WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED = savedFlag;
  if (!enabled) return;
  await p.$executeRaw`DELETE FROM whatsapp_outbox WHERE source_id LIKE ${`${RUN}%`}`;
  await p.$executeRaw`DELETE FROM whatsapp_templates WHERE whatsapp_cloud_account_id LIKE ${`${RUN}%`}`;
  await p.$executeRaw`DELETE FROM channel_contacts WHERE id LIKE ${`${RUN}%`}`;
  await p.$executeRaw`DELETE FROM whatsapp_cloud_accounts WHERE id LIKE ${`${RUN}%`}`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE id LIKE ${`${RUN}%`}`;
  await f!.limpar();
  setEncryptionKeyForTests(undefined);
  await p.$disconnect();
});

async function makeExecutorDeps(fakeFetch: typeof fetch) {
  const { sendTemplate } = await import("../channels/cloudApiGateway.js");
  const { defaultOutboxDeps } = await import("./outbox.executor.js");
  const base = defaultOutboxDeps();
  return {
    ...base,
    sendAllowed: async () => ({ ok: true as const }),
    utilityTemplate: {
      log: captureLog,
      sendTemplate: (account: import("../channels/cloudApiGateway.js").CloudApiAccount, input: import("../channels/cloudApiGateway.js").SendTemplateInput) =>
        sendTemplate(account, input, {
          fetch: fakeFetch,
          log: captureLog,
          sendAllowed: async () => ({ ok: true }),
          templatesEnabled: () => false,
        }),
    },
  };
}

test("fluxo completo no Postgres com Meta simulada: chave desligada, enfileiramento idempotente, envio CLIENT e MASTER", { skip }, async () => {
  const { enqueueUtilityTemplate, buildAvisoLeadNovoTemplate, buildAvisoTesteTemplate, UTILITY_TEMPLATE_MEDIA_TYPE, UTILITY_TEMPLATE_SOURCE } =
    await import("./utilityTemplateOutbox.js");
  const { processOutboxRow, findDueOutboxRows } = await import("./outbox.executor.js");
  const { TickContext } = await import("./tickContext.js");

  const metaCalls: Array<{ url: string; body: unknown }> = [];
  const fakeFetch: typeof fetch = async (url, init) => {
    metaCalls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    return new Response(JSON.stringify(metaFixtures.sendTemplateOkResponse.body), {
      status: metaFixtures.sendTemplateOkResponse.status,
      headers: { "content-type": "application/json" },
    });
  };

  // 1. Chave desligada: não enfileira
  delete process.env.WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED;
  const tplAviso = buildAvisoLeadNovoTemplate({
    formOrClient: "FORMULARIO TESTE",
    receivedAtAndOrigin: "16/12/2026 às 12:00 • Instagram",
    leadName: SECRET_LEAD_NAME,
    leadPhone: "(11) 98888-1234",
    leadEmail: SECRET_LEAD_EMAIL,
    answers: "Cidade: Campinas",
    whatsappLink: `https://wa.me/${PHONE_OK}`,
  });
  const off = await enqueueUtilityTemplate({
    clientId: cliA1.id,
    channelAccountId: caA1,
    sourceId: `${RUN}-off`,
    recipient: PHONE_OK,
    channelContactId: contactA1,
    ...tplAviso,
    now: NOW,
  }, { log: captureLog });
  assert.equal(off.ok, false);

  // 2. Chave ligada: enfileira idempotente na conta CLIENT e envia via processOutboxRow
  process.env.WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED = "1";
  const enq1 = await enqueueUtilityTemplate({
    clientId: cliA1.id,
    channelAccountId: caA1,
    sourceId: `${RUN}-ok-client`,
    recipient: PHONE_OK,
    channelContactId: contactA1,
    ...tplAviso,
    now: NOW,
  }, { log: captureLog });
  assert.equal(enq1.ok, true);
  if (!enq1.ok) return;
  assert.equal(enq1.duplicada, false);

  // Repetição da mesma origem + destino = duplicada (idempotente) e devolve o id da linha existente
  const enqDup = await enqueueUtilityTemplate({
    clientId: cliA1.id,
    channelAccountId: caA1,
    sourceId: `${RUN}-ok-client`,
    recipient: PHONE_OK,
    channelContactId: contactA1,
    ...tplAviso,
    now: NOW,
  }, { log: captureLog });
  assert.equal(enqDup.ok, true);
  if (enqDup.ok) {
    assert.equal(enqDup.duplicada, true);
    assert.equal(enqDup.outboxId, enq1.outboxId);
  }

  // Enfileira também na conta MASTER da mesma organização (aviso_teste sem variáveis)
  const enqMaster = await enqueueUtilityTemplate({
    clientId: cliA1.id,
    channelAccountId: caMasterA,
    sourceId: `${RUN}-ok-master`,
    recipient: PHONE_OK,
    recipientKind: "TEAM",
    ...buildAvisoTesteTemplate(),
    now: NOW,
  }, { log: captureLog });
  assert.equal(enqMaster.ok, true);
  if (!enqMaster.ok) return;

  // Confere que findDueOutboxRows carrega channelAccountId e mediaType = TEMPLATE
  const due = await findDueOutboxRows(NOW, 50);
  const rowClient = due.find((r) => r.id === enq1.outboxId);
  const rowMaster = due.find((r) => r.id === enqMaster.outboxId);
  assert.ok(rowClient && rowMaster);
  assert.equal(rowClient.channelAccountId, caA1);
  assert.equal(rowClient.mediaType, UTILITY_TEMPLATE_MEDIA_TYPE);
  assert.equal(rowClient.sourceType, UTILITY_TEMPLATE_SOURCE);

  const deps = await makeExecutorDeps(fakeFetch);
  const ctx = new TickContext();
  assert.equal(await processOutboxRow(rowClient, ctx, NOW, deps), "SENT");
  assert.equal(await processOutboxRow(rowMaster, ctx, NOW, deps), "SENT");
  assert.equal(metaCalls.length, 2);
  assert.match(metaCalls[0].url, /\/1000000000101\/messages$/);
  assert.match(metaCalls[1].url, /\/1000000000103\/messages$/);

  const savedClient = await p.whatsAppOutbox.findUniqueOrThrow({ where: { id: enq1.outboxId } });
  const savedMaster = await p.whatsAppOutbox.findUniqueOrThrow({ where: { id: enqMaster.outboxId } });
  assert.equal(savedClient.status, "SENT");
  assert.equal(savedClient.providerMessageId, "wamid.example-template-ok-001");
  assert.ok(savedClient.sentAt instanceof Date);
  assert.equal(savedMaster.status, "SENT");
});

test("Postgres: recusa MARKETING, PENDING, não sincronizado, parâmetros errados e isolamento (conta, modelo, contato, opt-out)", { skip }, async () => {
  process.env.WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED = "1";
  const {
    enqueueUtilityTemplate,
    serializeUtilityTemplatePayload,
    UTILITY_TEMPLATE_MEDIA_TYPE,
    UTILITY_TEMPLATE_SOURCE,
  } = await import("./utilityTemplateOutbox.js");
  const { processOutboxRow } = await import("./outbox.executor.js");
  const { TickContext } = await import("./tickContext.js");

  let metaCalls = 0;
  const fakeFetch: typeof fetch = async () => {
    metaCalls++;
    return new Response(JSON.stringify(metaFixtures.sendTemplateOkResponse.body), { status: 200 });
  };
  const deps = await makeExecutorDeps(fakeFetch);
  const ctx = new TickContext();

  // Enqueue já bloqueia MARKETING e conta de outra organização
  const badMkt = await enqueueUtilityTemplate({
    clientId: cliA1.id,
    channelAccountId: caA1,
    sourceId: `${RUN}-enq-mkt`,
    recipient: PHONE_OK,
    templateName: "promo_marketing",
    languageCode: "pt_BR",
    components: [{ type: "body", parameters: [{ type: "text", text: "Oferta" }] }],
    now: NOW,
  }, { log: captureLog });
  assert.equal(badMkt.ok, false);
  if (!badMkt.ok) assert.match(badMkt.motivo, /categoria de utilidade.*MARKETING/);

  const badOrg = await enqueueUtilityTemplate({
    clientId: cliA1.id,
    channelAccountId: caB1,
    sourceId: `${RUN}-enq-org`,
    recipient: PHONE_OK,
    templateName: "aviso_teste",
    languageCode: "pt_BR",
    now: NOW,
  }, { log: captureLog });
  assert.equal(badOrg.ok, false);
  if (!badOrg.ok) assert.match(badOrg.motivo, /outra organização/);

  // Insere linhas diretamente na fila (como se o modelo tivesse mudado após enfileirar) e prova NOT_SENT no executor
  const casos: Array<{
    tag: string;
    clientId: string;
    channelAccountId: string;
    payload: string;
    match: RegExp;
  }> = [
    {
      tag: "mkt",
      clientId: cliA1.id,
      channelAccountId: caA1,
      payload: serializeUtilityTemplatePayload({
        templateName: "promo_marketing",
        languageCode: "pt_BR",
        components: [{ type: "body", parameters: [{ type: "text", text: "x" }] }],
      }),
      match: /categoria de utilidade.*MARKETING/,
    },
    {
      tag: "pending",
      clientId: cliA1.id,
      channelAccountId: caA1,
      payload: serializeUtilityTemplatePayload({ templateName: "aviso_pendente", languageCode: "pt_BR" }),
      match: /não aprovado.*PENDING/,
    },
    {
      tag: "unsynced",
      clientId: cliA2.id,
      channelAccountId: caA2, // caA2 só tem aviso_teste, não aviso_lead_novo
      payload: serializeUtilityTemplatePayload({ templateName: "aviso_lead_novo", languageCode: "pt_BR" }),
      match: /não sincronizado/,
    },
    {
      tag: "params",
      clientId: cliA1.id,
      channelAccountId: caA1,
      payload: serializeUtilityTemplatePayload({
        templateName: "aviso_lead_novo",
        languageCode: "pt_BR",
        components: [{ type: "body", parameters: [{ type: "text", text: SECRET_LEAD_NAME }] }],
      }),
      match: /parâmetros do modelo inválidos/,
    },
    {
      tag: "other-org-client",
      clientId: cliA1.id,
      channelAccountId: caB1,
      payload: serializeUtilityTemplatePayload({ templateName: "aviso_teste", languageCode: "pt_BR" }),
      match: /outra organização/,
    },
    {
      tag: "other-org-master",
      clientId: cliB1.id,
      channelAccountId: caMasterA,
      payload: serializeUtilityTemplatePayload({ templateName: "aviso_teste", languageCode: "pt_BR" }),
      match: /outra organização/,
    },
    {
      tag: "other-client",
      clientId: cliA1.id,
      channelAccountId: caA2,
      payload: serializeUtilityTemplatePayload({ templateName: "aviso_teste", languageCode: "pt_BR" }),
      match: /outro cliente/,
    },
    {
      tag: "other-contact",
      clientId: cliA1.id,
      channelAccountId: caA1,
      payload: serializeUtilityTemplatePayload({
        templateName: "aviso_teste",
        languageCode: "pt_BR",
        channelContactId: contactA2,
      }),
      match: /contato não pertence/,
    },
  ];

  for (const c of casos) {
    const id = `${RUN}-row-${c.tag}`;
    const row = await p.whatsAppOutbox.create({
      data: {
        id,
        clientId: c.clientId,
        instanceKey: null,
        channelAccountId: c.channelAccountId,
        sourceType: UTILITY_TEMPLATE_SOURCE,
        sourceId: `${RUN}-${c.tag}`,
        recipient: PHONE_OK,
        recipientKind: "CONTACT",
        text: c.payload,
        mediaType: UTILITY_TEMPLATE_MEDIA_TYPE,
        status: "PENDING",
        nextAttemptAt: NOW,
        expiresAt: new Date(NOW.getTime() + 3600_000),
      },
    });
    const r = await processOutboxRow(row, ctx, NOW, deps);
    assert.equal(r, "NOT_SENT", c.tag);
    const saved = await p.whatsAppOutbox.findUniqueOrThrow({ where: { id } });
    assert.equal(saved.status, "NOT_SENT", c.tag);
    assert.match(saved.statusReason ?? "", c.match, c.tag);
    assert.ok(!(saved.statusReason ?? "").includes(SECRET_LEAD_NAME), `${c.tag}: vazou nome`);
    assert.ok(!(saved.statusReason ?? "").includes(PHONE_OK), `${c.tag}: vazou telefone`);
  }
  assert.equal(metaCalls, 0, "nenhum caso recusado pode chamar a Meta");

  // Opt-out isolado por cliente: opt-out em cliA1 bloqueia cliA1 (SKIPPED), mas não bloqueia cliA2 (SENT)
  await f!.lead(cliA1, { phone: PHONE_OPT, whatsappOptOut: true });
  const optA1 = await p.whatsAppOutbox.create({
    data: {
      id: `${RUN}-opt-a1`,
      clientId: cliA1.id,
      instanceKey: null,
      channelAccountId: caA1,
      sourceType: UTILITY_TEMPLATE_SOURCE,
      sourceId: `${RUN}-opt-a1`,
      recipient: PHONE_OPT,
      recipientKind: "CONTACT",
      text: serializeUtilityTemplatePayload({ templateName: "aviso_teste", languageCode: "pt_BR" }),
      mediaType: UTILITY_TEMPLATE_MEDIA_TYPE,
      status: "PENDING",
      nextAttemptAt: NOW,
      expiresAt: new Date(NOW.getTime() + 3600_000),
    },
  });
  const optA2 = await p.whatsAppOutbox.create({
    data: {
      id: `${RUN}-opt-a2`,
      clientId: cliA2.id,
      instanceKey: null,
      channelAccountId: caA2,
      sourceType: UTILITY_TEMPLATE_SOURCE,
      sourceId: `${RUN}-opt-a2`,
      recipient: PHONE_OPT,
      recipientKind: "CONTACT",
      text: serializeUtilityTemplatePayload({ templateName: "aviso_teste", languageCode: "pt_BR" }),
      mediaType: UTILITY_TEMPLATE_MEDIA_TYPE,
      status: "PENDING",
      nextAttemptAt: NOW,
      expiresAt: new Date(NOW.getTime() + 3600_000),
    },
  });

  assert.equal(await processOutboxRow(optA1, ctx, NOW, deps), "SKIP");
  assert.equal((await p.whatsAppOutbox.findUniqueOrThrow({ where: { id: optA1.id } })).status, "SKIPPED");
  assert.equal(metaCalls, 0);

  assert.equal(await processOutboxRow(optA2, ctx, NOW, deps), "SENT");
  assert.equal((await p.whatsAppOutbox.findUniqueOrThrow({ where: { id: optA2.id } })).status, "SENT");
  assert.equal(metaCalls, 1);

  // Linha de modelo em SENDING (aluguel vencido após reinício / SENT_NAO_GRAVADO): vai direto para FAILED sem chamar a Meta
  const { AMBIGUOUS_SEND_REASON } = await import("./utilityTemplateOutbox.js");
  const stuckSending = await p.whatsAppOutbox.create({
    data: {
      id: `${RUN}-sending-stuck`,
      clientId: cliA1.id,
      instanceKey: null,
      channelAccountId: caA1,
      sourceType: UTILITY_TEMPLATE_SOURCE,
      sourceId: `${RUN}-sending-stuck`,
      recipient: PHONE_OK,
      recipientKind: "CONTACT",
      text: serializeUtilityTemplatePayload({ templateName: "aviso_teste", languageCode: "pt_BR" }),
      mediaType: UTILITY_TEMPLATE_MEDIA_TYPE,
      status: "SENDING",
      attempts: 1,
      nextAttemptAt: new Date(NOW.getTime() - 1000),
      expiresAt: new Date(NOW.getTime() + 3600_000),
    },
  });
  assert.equal(await processOutboxRow(stuckSending, ctx, NOW, deps), "FAILED");
  const savedStuck = await p.whatsAppOutbox.findUniqueOrThrow({ where: { id: stuckSending.id } });
  assert.equal(savedStuck.status, "FAILED");
  assert.equal(savedStuck.statusReason, AMBIGUOUS_SEND_REASON);
  assert.equal(metaCalls, 1, "linha de modelo em SENDING não pode ser reenviada à Meta");

  // Verifica ausência total de telefone, texto de parâmetro e tokens nos logs capturados
  const dump = inspect(logLines, { depth: 8 });
  assert.ok(!dump.includes(PHONE_OK), "telefone não pode aparecer em log");
  assert.ok(!dump.includes(PHONE_OPT), "telefone opt-out não pode aparecer em log");
  assert.ok(!dump.includes(SECRET_LEAD_NAME), "nome do lead não pode aparecer em log");
  assert.ok(!dump.includes(SECRET_LEAD_EMAIL), "e-mail do lead não pode aparecer em log");
  assert.ok(!dump.includes(TOKEN_A), "token A não pode aparecer em log");
  assert.ok(!dump.includes(TOKEN_B), "token B não pode aparecer em log");
});
