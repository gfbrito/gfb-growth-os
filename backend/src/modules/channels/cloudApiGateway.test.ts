import { test } from "node:test";
import assert from "node:assert/strict";
import { inspect } from "node:util";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const {
  CLOUD_API_GRAPH_ORIGIN,
  CLOUD_API_GRAPH_VERSION,
  CLOUD_API_TIMEOUT_MS,
  buildMessagesUrl,
  buildTemplatePayload,
  loadCloudAccountForSend,
  maskPhone,
  redactCloudApiText,
  sendTemplate,
  sendTemplateByChannelAccount,
} = await import("./cloudApiGateway.js");
const { metaFixtures } = await import("../../test-fixtures/meta/fixtures.js");

const FAKE_TOKEN = "fake-token-cloud-api-super-secret-99999";
const FAKE_PHONE_ID = "100000000000002";
const FAKE_RECIPIENT = "5511999990001";

const ACCOUNT = {
  id: "wca_test_1",
  channelAccountId: "ca_test_1",
  phoneNumberId: FAKE_PHONE_ID,
  wabaId: "100000000000001",
  accessToken: FAKE_TOKEN,
  status: "CONNECTED",
};

function makeLogCapture() {
  const entries: Array<{ level: string; obj: Record<string, unknown>; msg: string }> = [];
  const log = {
    info: (obj: Record<string, unknown>, msg: string) => {
      entries.push({ level: "info", obj, msg });
    },
    warn: (obj: Record<string, unknown>, msg: string) => {
      entries.push({ level: "warn", obj, msg });
    },
  };
  const serialized = () => inspect(entries, { depth: 8 });
  return { entries, log, serialized };
}

test("sendTemplate monta URL da Graph API com versão do projeto, header Bearer e payload igual à fixture", async () => {
  const { entries, log, serialized } = makeLogCapture();
  const captured: Array<{ url: string; init?: RequestInit }> = [];

  const fakeFetch: typeof fetch = async (input, init) => {
    captured.push({ url: String(input), init });
    return new Response(JSON.stringify(metaFixtures.sendTemplateOkResponse.body), {
      status: metaFixtures.sendTemplateOkResponse.status,
      headers: { "content-type": "application/json" },
    });
  };

  const result = await sendTemplate(
    ACCOUNT,
    {
      to: "+55 (11) 99999-0001",
      templateName: metaFixtures.sendTemplateRequest.template.name,
      languageCode: metaFixtures.sendTemplateRequest.template.language.code,
      components: metaFixtures.sendTemplateRequest.template.components,
    },
    { fetch: fakeFetch, log },
  );

  assert.equal(captured.length, 1);
  assert.equal(captured[0].url, `${CLOUD_API_GRAPH_ORIGIN}/${CLOUD_API_GRAPH_VERSION}/${FAKE_PHONE_ID}/messages`);
  assert.match(CLOUD_API_GRAPH_VERSION, /^v\d+\.\d+$/);
  assert.equal(captured[0].init?.method, "POST");

  const headers = captured[0].init?.headers as Record<string, string>;
  assert.equal(headers.authorization, `Bearer ${FAKE_TOKEN}`);
  assert.equal(headers["content-type"], "application/json");
  assert.ok(captured[0].init?.signal instanceof AbortSignal, "deve passar AbortSignal de timeout");

  const sentBody = JSON.parse(String(captured[0].init?.body));
  assert.deepEqual(sentBody, metaFixtures.sendTemplateRequest);

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.httpStatus, 200);
    assert.equal(result.providerMessageId, "wamid.example-template-ok-001");
    assert.equal(result.waId, FAKE_RECIPIENT);
    assert.equal(result.messageStatus, "accepted");
  }

  assert.equal(entries.length, 1);
  assert.equal(entries[0].obj.toMasked, "***0001");
  assert.ok(!serialized().includes(FAKE_TOKEN), "token não pode aparecer no log");
  assert.ok(!serialized().includes(FAKE_RECIPIENT), "telefone completo não pode aparecer no log");
});

test("sendTemplate trata todos os erros HTTP das fixtures (131048, 131051, 131026, 470, 131047, 190) sem vazar token ou número", async () => {
  const codes = [131048, 131051, 131026, 470, 131047, 190] as const;
  for (const code of codes) {
    const fx = metaFixtures.apiErrors[code];
    const { log, serialized } = makeLogCapture();
    const fakeFetch: typeof fetch = async () =>
      new Response(JSON.stringify(fx.body), {
        status: fx.status,
        headers: { "content-type": "application/json" },
      });

    const result = await sendTemplate(
      ACCOUNT,
      { to: FAKE_RECIPIENT, templateName: "aviso_novo_lead", languageCode: "pt_BR" },
      { fetch: fakeFetch, log },
    );

    assert.equal(result.ok, false, `esperava falha para ${code}`);
    if (!result.ok) {
      assert.equal(result.httpStatus, fx.status, `status ${code}`);
      assert.equal(result.code, code, `code ${code}`);
      assert.equal(result.fbtraceId, fx.body.error.fbtrace_id, `fbtraceId ${code}`);
      assert.equal(result.type, "OAuthException", `type ${code}`);
      assert.equal(result.isTimeout, false);
      assert.equal(result.isNetworkError, false);
      assert.ok(!result.message.includes(FAKE_TOKEN), `token vazou na mensagem (${code})`);
      assert.ok(!result.message.includes(FAKE_RECIPIENT), `telefone vazou na mensagem (${code})`);
    }
    assert.ok(!serialized().includes(FAKE_TOKEN), `token vazou no log (${code})`);
    assert.ok(!serialized().includes(FAKE_RECIPIENT), `telefone vazou no log (${code})`);
  }
});

test("sendTemplate aplica timeout curto e redige token e número em erro de rede", async () => {
  assert.ok(CLOUD_API_TIMEOUT_MS <= 15_000, "timeout padrão deve ser curto (<= 15 s)");

  // Timeout real via AbortSignal.timeout curto (15 ms)
  const { log: timeoutLog, serialized: timeoutSerialized } = makeLogCapture();
  const slowFetch: typeof fetch = (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        reject(init.signal?.reason ?? new DOMException("The operation was aborted due to timeout", "TimeoutError"));
      });
    });

  const timeoutRes = await sendTemplate(
    ACCOUNT,
    { to: FAKE_RECIPIENT, templateName: "aviso_novo_lead", languageCode: "pt_BR" },
    { fetch: slowFetch, timeoutMs: 15, log: timeoutLog },
  );
  assert.equal(timeoutRes.ok, false);
  if (!timeoutRes.ok) {
    assert.equal(timeoutRes.isTimeout, true);
    assert.equal(timeoutRes.isNetworkError, false);
    assert.equal(timeoutRes.httpStatus, null);
  }
  assert.ok(!timeoutSerialized().includes(FAKE_TOKEN));
  assert.ok(!timeoutSerialized().includes(FAKE_RECIPIENT));

  // Erro de rede contendo token e telefone na mensagem da exceção
  const { log: netLog, serialized: netSerialized } = makeLogCapture();
  const leakingFetch: typeof fetch = async () => {
    throw new TypeError(`connect failed Bearer ${FAKE_TOKEN} to ${FAKE_RECIPIENT}`);
  };
  const netRes = await sendTemplate(
    ACCOUNT,
    { to: FAKE_RECIPIENT, templateName: "aviso_novo_lead", languageCode: "pt_BR" },
    { fetch: leakingFetch, log: netLog },
  );
  assert.equal(netRes.ok, false);
  if (!netRes.ok) {
    assert.equal(netRes.isNetworkError, true);
    assert.equal(netRes.isTimeout, false);
    assert.ok(!netRes.message.includes(FAKE_TOKEN), "token não pode vazar no erro de rede");
    assert.ok(!netRes.message.includes(FAKE_RECIPIENT), "telefone não pode vazar no erro de rede");
    assert.ok(netRes.message.includes("[redacted]"));
    assert.ok(netRes.message.includes("***0001"));
  }
  assert.ok(!netSerialized().includes(FAKE_TOKEN));
  assert.ok(!netSerialized().includes(FAKE_RECIPIENT));
});

test("sendTemplate recusa sem chamar fetch quando falta token ou token ainda está cifrado (enc:v3)", async () => {
  let called = 0;
  const spyFetch: typeof fetch = async () => {
    called++;
    return new Response("{}");
  };

  for (const badToken of [null, "", "   ", "enc:v3:kid1:payload-cifrado"]) {
    const { log, serialized } = makeLogCapture();
    const res = await sendTemplate(
      { ...ACCOUNT, accessToken: badToken },
      { to: FAKE_RECIPIENT, templateName: "aviso_novo_lead", languageCode: "pt_BR" },
      { fetch: spyFetch, log },
    );
    assert.equal(res.ok, false);
    assert.equal(called, 0, "não deve chamar fetch sem token decifrado");
    if (badToken && badToken.trim()) {
      assert.ok(!serialized().includes(badToken), "token cifrado não deve aparecer no log");
    }
    assert.ok(!serialized().includes(FAKE_RECIPIENT), "telefone completo não deve aparecer no log");
  }
});

test("loadCloudAccountForSend e sendTemplateByChannelAccount selecionam id junto com accessToken (compatível com enc:v3 do Prisma)", async () => {
  let capturedSelect: unknown = null;
  const fakeDb = {
    whatsAppCloudAccount: {
      findUnique: async (args: { where: { channelAccountId: string }; select: Record<string, unknown> }) => {
        capturedSelect = args.select;
        if (args.where.channelAccountId !== "ca_ok") return null;
        return {
          id: "wca_1",
          channelAccountId: "ca_ok",
          wabaId: "100000000000001",
          accessToken: FAKE_TOKEN,
          status: "CONNECTED",
          channelAccount: {
            id: "ca_ok",
            externalId: FAKE_PHONE_ID,
            channel: "whatsapp",
            status: "active",
          },
        };
      },
    },
  };

  const loaded = await loadCloudAccountForSend("ca_ok", fakeDb);
  assert.ok(loaded);
  assert.equal(loaded.id, "wca_1");
  assert.equal(loaded.phoneNumberId, FAKE_PHONE_ID);
  assert.equal(loaded.accessToken, FAKE_TOKEN);
  assert.equal((capturedSelect as Record<string, unknown>).id, true, "id deve estar no select para decifrar enc:v3");
  assert.equal((capturedSelect as Record<string, unknown>).accessToken, true);

  const { log } = makeLogCapture();
  const fakeFetch: typeof fetch = async () =>
    new Response(JSON.stringify(metaFixtures.sendTemplateOkResponse.body), { status: 200 });

  const okRes = await sendTemplateByChannelAccount(
    "ca_ok",
    { to: FAKE_RECIPIENT, templateName: "aviso_novo_lead", languageCode: "pt_BR" },
    { db: fakeDb, fetch: fakeFetch, log },
  );
  assert.equal(okRes.ok, true);

  const missingRes = await sendTemplateByChannelAccount(
    "ca_inexistente",
    { to: FAKE_RECIPIENT, templateName: "aviso_novo_lead", languageCode: "pt_BR" },
    { db: fakeDb, fetch: fakeFetch, log },
  );
  assert.equal(missingRes.ok, false);
});

test("helpers validam phoneNumberId, payload e mascaramento de telefone e segredos", () => {
  assert.throws(() => buildMessagesUrl("../evil", "v22.0"), /phoneNumberId/);
  assert.throws(() => buildMessagesUrl(FAKE_PHONE_ID, "22.0"), /versão/);
  assert.throws(() => buildTemplatePayload({ to: "123", templateName: "ok", languageCode: "pt_BR" }), /número/);
  assert.throws(() => buildTemplatePayload({ to: FAKE_RECIPIENT, templateName: "com espaco", languageCode: "pt_BR" }), /modelo/);
  assert.throws(() => buildTemplatePayload({ to: FAKE_RECIPIENT, templateName: "ok", languageCode: "pt-BR" }), /idioma/);

  assert.equal(maskPhone(FAKE_RECIPIENT), "***0001");
  assert.equal(maskPhone("12"), "[invalido]");
  assert.equal(
    redactCloudApiText(`Bearer ${FAKE_TOKEN} phone ${FAKE_RECIPIENT} access_token=abc123`, [FAKE_TOKEN]),
    "Bearer [redacted] phone ***0001 access_token=[redacted]",
  );
});
