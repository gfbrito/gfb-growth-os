import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const {
  META_FIXTURE_DATE,
  META_FIXTURE_GRAPH_VERSION,
  META_FIXTURE_HEADER,
  metaFixtures,
} = await import("./fixtures.js");
const { splitWhatsAppBody } = await import("../../modules/channels/whatsappCloud.webhook.js");

const DIR = dirname(fileURLToPath(import.meta.url));
const FIXTURE_FILES = readdirSync(DIR)
  .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
  .sort();

test("cada arquivo de fixture tem o cabeçalho provisório, data e versão da Graph API", () => {
  assert.ok(FIXTURE_FILES.length >= 10, `esperava >= 10 arquivos de fixture, achou ${FIXTURE_FILES.length}`);
  for (const file of FIXTURE_FILES) {
    const raw = readFileSync(join(DIR, file), "utf8");
    const head = raw.split("\n").slice(0, 3).join("\n");
    assert.ok(head.includes(META_FIXTURE_HEADER), `${file}: falta cabeçalho provisório`);
    assert.match(head, /Data:\s*\d{4}-\d{2}-\d{2}/, `${file}: falta data ISO`);
    assert.ok(head.includes(META_FIXTURE_DATE), `${file}: data esperada ${META_FIXTURE_DATE}`);
    assert.ok(head.includes(`Graph API: ${META_FIXTURE_GRAPH_VERSION}`), `${file}: falta versão da Graph API`);
  }
});

test("fixture de envio de template ok tem formato de requisição e resposta da Cloud API", () => {
  const req = metaFixtures.sendTemplateRequest;
  assert.equal(req.messaging_product, "whatsapp");
  assert.match(req.to, /^\d{10,15}$/);
  assert.equal(req.type, "template");
  assert.ok(req.template.name.length > 0);
  assert.equal(req.template.language.code, "pt_BR");
  assert.ok(Array.isArray(req.template.components) && req.template.components.length >= 1);

  const res = metaFixtures.sendTemplateOkResponse;
  assert.equal(res.status, 200);
  assert.equal(res.body.messaging_product, "whatsapp");
  assert.equal(res.body.contacts.length, 1);
  assert.equal(res.body.contacts[0].input, req.to);
  assert.equal(res.body.messages.length, 1);
  assert.ok(res.body.messages[0].id.startsWith("wamid."));
  assert.equal(res.body.messages[0].message_status, "accepted");
});

test("fixtures de erro HTTP da Graph API cobrem 131048, 131051, 131026, 470, 131047 e 190", () => {
  const expected: Array<[keyof typeof metaFixtures.apiErrors, number, number]> = [
    [131048, 400, 131048],
    [131051, 400, 131051],
    [131026, 400, 131026],
    [470, 400, 470],
    [131047, 400, 131047],
    [190, 401, 190],
  ];
  for (const [key, httpStatus, code] of expected) {
    const fx = metaFixtures.apiErrors[key];
    assert.equal(fx.status, httpStatus, `HTTP status de ${code}`);
    assert.equal(fx.body.error.code, code, `error.code de ${code}`);
    assert.equal(typeof fx.body.error.message, "string");
    assert.ok(fx.body.error.message.length > 0);
    assert.equal(fx.body.error.type, "OAuthException");
    assert.ok(fx.body.error.fbtrace_id.length > 0);
  }
  assert.equal(metaFixtures.apiErrors[190].body.error.error_subcode, 463);
});

test("fixtures de webhook de status (sent, delivered, read, failed e erros) passam no parser do webhook", () => {
  const statusCases = [
    ["statusSent", "sent", null],
    ["statusDelivered", "delivered", null],
    ["statusRead", "read", null],
    ["statusFailed", "failed", 131026],
    ["error131048", "failed", 131048],
    ["error131051", "failed", 131051],
    ["error131026", "failed", 131026],
    ["error470", "failed", 470],
    ["error131047", "failed", 131047],
  ] as const;
  for (const [name, expectedStatus, expectedErrorCode] of statusCases) {
    const payload = metaFixtures.webhooks[name];
    assert.equal(payload.object, "whatsapp_business_account", name);
    const parsed = splitWhatsAppBody(payload);
    assert.equal(parsed.invalidos, 0, `${name}: não deve ter itens inválidos`);
    assert.equal(parsed.items.length, 1, `${name}: deve gerar 1 item`);
    assert.equal(parsed.items[0].kind, "status", name);
    assert.ok(parsed.items[0].key.endsWith(`:${expectedStatus}`), `${name}: chave ${parsed.items[0].key}`);
    assert.ok(parsed.items[0].at instanceof Date, `${name}: timestamp válido`);

    const rawStatus = payload.entry[0].changes[0].value.statuses[0];
    assert.equal(rawStatus.status, expectedStatus, name);
    if (expectedErrorCode !== null) {
      assert.ok("errors" in rawStatus && rawStatus.errors.length === 1, `${name}: deve conter errors[0]`);
      assert.equal(rawStatus.errors[0].code, expectedErrorCode, name);
    }
  }
});

test("fixtures de mensagem recebida (texto e mídia) e verificação GET têm formato válido", () => {
  for (const [name, expectedType] of [
    ["inboundText", "text"],
    ["inboundMedia", "image"],
  ] as const) {
    const payload = metaFixtures.webhooks[name];
    assert.equal(payload.object, "whatsapp_business_account", name);
    const parsed = splitWhatsAppBody(payload);
    assert.equal(parsed.invalidos, 0, `${name}: sem inválidos`);
    assert.equal(parsed.items.length, 1, `${name}: 1 item`);
    assert.equal(parsed.items[0].kind, "message", name);
    assert.ok(parsed.items[0].key.startsWith("message:wamid."), name);
    assert.equal(payload.entry[0].changes[0].value.messages[0].type, expectedType, name);
  }

  assert.equal(metaFixtures.verification["hub.mode"], "subscribe");
  assert.ok(metaFixtures.verification["hub.verify_token"].length > 0);
  assert.ok(metaFixtures.verification["hub.challenge"].length > 0);
});

test("fixtures de phone_number_quality_update passam no parser do webhook", () => {
  for (const name of [
    "qualityFlagged",
    "qualityYellow",
    "qualityRed",
    "qualityDowngrade",
    "qualityUpgrade",
    "qualityOnboarding",
    "qualityUnflagged",
  ] as const) {
    const payload = metaFixtures.webhooks[name];
    assert.equal(payload.object, "whatsapp_business_account", name);
    const parsed = splitWhatsAppBody(payload);
    assert.equal(parsed.invalidos, 0, `${name}: sem inválidos`);
    assert.equal(parsed.items.length, 1, `${name}: 1 item`);
    assert.equal(parsed.items[0].kind, "phone_number_quality_update", name);
    assert.ok(parsed.items[0].key.startsWith("account:phone_number_quality_update:"), name);
  }
});
