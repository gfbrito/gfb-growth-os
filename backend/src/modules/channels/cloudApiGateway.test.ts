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
  sendTemplate: sendTemplateReal,
  sendTemplateByChannelAccount: sendByAccountReal,
} = await import("./cloudApiGateway.js");
const sendTemplate: typeof sendTemplateReal = (account, input, deps = {}) => sendTemplateReal(account, input, { sendAllowed: async () => ({ ok: true }), ...deps });
const sendTemplateByChannelAccount: typeof sendByAccountReal = (id, input, deps = {}) => sendByAccountReal(id, input, { sendAllowed: async () => ({ ok: true }), ...deps });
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
      assert.equal(result.ambiguo, false, `erro HTTP explícito ${code} não é ambíguo`);
      assert.ok(!result.message.includes(FAKE_TOKEN), `token vazou na mensagem (${code})`);
      assert.ok(!result.message.includes(FAKE_RECIPIENT), `telefone vazou na mensagem (${code})`);
    }
    assert.ok(!serialized().includes(FAKE_TOKEN), `token vazou no log (${code})`);
    assert.ok(!serialized().includes(FAKE_RECIPIENT), `telefone vazou no log (${code})`);
  }
});

test("sendTemplate marca ambiguo=true em timeout, erro de rede (ECONNRESET), falha ao ler corpo 2xx e 2xx sem messages[0].id", async () => {
  assert.ok(CLOUD_API_TIMEOUT_MS <= 15_000, "timeout padrão deve ser curto (<= 15 s)");

  // 1. Timeout real via AbortSignal.timeout curto (15 ms)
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
    assert.equal(timeoutRes.ambiguo, true);
    assert.equal(timeoutRes.httpStatus, null);
  }
  assert.ok(!timeoutSerialized().includes(FAKE_TOKEN));
  assert.ok(!timeoutSerialized().includes(FAKE_RECIPIENT));

  // 2. Erro de rede depois da requisição sair (ECONNRESET) contendo token e telefone
  const { log: netLog, serialized: netSerialized } = makeLogCapture();
  const econnresetFetch: typeof fetch = async () => {
    const err = new Error(`read ECONNRESET Bearer ${FAKE_TOKEN} to ${FAKE_RECIPIENT}`) as Error & { code?: string };
    err.code = "ECONNRESET";
    throw err;
  };
  const netRes = await sendTemplate(
    ACCOUNT,
    { to: FAKE_RECIPIENT, templateName: "aviso_novo_lead", languageCode: "pt_BR" },
    { fetch: econnresetFetch, log: netLog },
  );
  assert.equal(netRes.ok, false);
  if (!netRes.ok) {
    assert.equal(netRes.isNetworkError, true);
    assert.equal(netRes.isTimeout, false);
    assert.equal(netRes.ambiguo, true);
    assert.ok(!netRes.message.includes(FAKE_TOKEN), "token não pode vazar no erro de rede");
    assert.ok(!netRes.message.includes(FAKE_RECIPIENT), "telefone não pode vazar no erro de rede");
    assert.ok(netRes.message.includes("[redacted]"));
    assert.ok(netRes.message.includes("***0001"));
  }
  assert.ok(!netSerialized().includes(FAKE_TOKEN));
  assert.ok(!netSerialized().includes(FAKE_RECIPIENT));

  // 3. Falha ao ler o corpo (res.text() rejeita) de uma resposta 2xx -> ambiguo=true
  const { log: read2xxLog, serialized: read2xxSerialized } = makeLogCapture();
  const broken2xxFetch = (async () => ({
    ok: true,
    status: 200,
    text: async () => {
      throw new Error(`stream aborted ECONNRESET ${FAKE_TOKEN} ${FAKE_RECIPIENT}`);
    },
  })) as unknown as typeof fetch;

  const read2xxRes = await sendTemplate(
    ACCOUNT,
    { to: FAKE_RECIPIENT, templateName: "aviso_novo_lead", languageCode: "pt_BR" },
    { fetch: broken2xxFetch, log: read2xxLog },
  );
  assert.equal(read2xxRes.ok, false);
  if (!read2xxRes.ok) {
    assert.equal(read2xxRes.httpStatus, 200);
    assert.equal(read2xxRes.ambiguo, true);
    assert.equal(read2xxRes.isNetworkError, true);
    assert.ok(!read2xxRes.message.includes(FAKE_TOKEN));
    assert.ok(!read2xxRes.message.includes(FAKE_RECIPIENT));
  }
  assert.ok(!read2xxSerialized().includes(FAKE_TOKEN));
  assert.ok(!read2xxSerialized().includes(FAKE_RECIPIENT));

  // 3b. Falha ao ler o corpo de uma resposta 4xx -> ambiguo=false
  const broken400Fetch = (async () => ({
    ok: false,
    status: 400,
    text: async () => {
      throw new Error("socket closed");
    },
  })) as unknown as typeof fetch;
  const read400Res = await sendTemplate(
    ACCOUNT,
    { to: FAKE_RECIPIENT, templateName: "aviso_novo_lead", languageCode: "pt_BR" },
    { fetch: broken400Fetch, log: makeLogCapture().log },
  );
  assert.equal(read400Res.ok, false);
  if (!read400Res.ok) {
    assert.equal(read400Res.httpStatus, 400);
    assert.equal(read400Res.ambiguo, false);
  }

  // 4. Resposta 2xx sem messages[0].id ou sem JSON válido -> ambiguo=true
  for (const rawBody of [JSON.stringify({ messaging_product: "whatsapp", messages: [] }), "not-json", ""]) {
    const { log: noIdLog } = makeLogCapture();
    const noIdFetch: typeof fetch = async () => new Response(rawBody, { status: 200 });
    const noIdRes = await sendTemplate(
      ACCOUNT,
      { to: FAKE_RECIPIENT, templateName: "aviso_novo_lead", languageCode: "pt_BR" },
      { fetch: noIdFetch, log: noIdLog },
    );
    assert.equal(noIdRes.ok, false, `esperava falha para corpo 200=${rawBody}`);
    if (!noIdRes.ok) {
      assert.equal(noIdRes.httpStatus, 200);
      assert.equal(noIdRes.ambiguo, true, `2xx sem messages[0].id deve ser ambíguo (${rawBody})`);
    }
  }
});

test("resposta de erro HTTP com token e telefone completo em error.message não vaza nenhum dos dois no resultado nem no log", async () => {
  const { log, serialized } = makeLogCapture();
  const leakingErrorBody = {
    error: {
      message: `Falha ao enviar para ${FAKE_RECIPIENT} usando Bearer ${FAKE_TOKEN} e access_token=${FAKE_TOKEN}`,
      type: "OAuthException",
      code: 190,
      fbtrace_id: "fbtrace-leak-http-001",
    },
  };
  const fakeFetch: typeof fetch = async () =>
    new Response(JSON.stringify(leakingErrorBody), {
      status: 401,
      headers: { "content-type": "application/json" },
    });

  const result = await sendTemplate(
    ACCOUNT,
    { to: FAKE_RECIPIENT, templateName: "aviso_novo_lead", languageCode: "pt_BR" },
    { fetch: fakeFetch, log },
  );

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.httpStatus, 401);
    assert.equal(result.code, 190);
    assert.equal(result.ambiguo, false);
    assert.ok(result.message.includes("[redacted]"));
    assert.ok(result.message.includes("***0001"));
  }
  const resultJson = JSON.stringify(result);
  assert.ok(!resultJson.includes(FAKE_TOKEN), "token vazou no resultado");
  assert.ok(!resultJson.includes(FAKE_RECIPIENT), "telefone completo vazou no resultado");
  assert.ok(!serialized().includes(FAKE_TOKEN), "token vazou no log");
  assert.ok(!serialized().includes(FAKE_RECIPIENT), "telefone completo vazou no log");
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
    if (!res.ok) assert.equal(res.ambiguo, false);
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

test("loadCloudAccountForSend exige channelAccount.status=active e WhatsAppCloudAccount.status=CONNECTED", async () => {
  const rows: Record<string, { cloudStatus: string | null; channelStatus: string }> = {
    ca_connected: { cloudStatus: "CONNECTED", channelStatus: "active" },
    ca_token_invalid: { cloudStatus: "TOKEN_INVALID", channelStatus: "active" },
    ca_needs_payment: { cloudStatus: "NEEDS_PAYMENT", channelStatus: "active" },
    ca_disabled: { cloudStatus: "DISABLED", channelStatus: "active" },
    ca_null_status: { cloudStatus: null, channelStatus: "active" },
    ca_inactive_channel: { cloudStatus: "CONNECTED", channelStatus: "inactive" },
  };
  const fakeDb = {
    whatsAppCloudAccount: {
      findUnique: async (args: { where: { channelAccountId: string } }) => {
        const entry = rows[args.where.channelAccountId];
        if (!entry) return null;
        return {
          id: `wca_${args.where.channelAccountId}`,
          channelAccountId: args.where.channelAccountId,
          wabaId: "100000000000001",
          accessToken: FAKE_TOKEN,
          status: entry.cloudStatus,
          channelAccount: {
            id: args.where.channelAccountId,
            externalId: FAKE_PHONE_ID,
            channel: "whatsapp",
            status: entry.channelStatus,
          },
        };
      },
    },
  };

  let fetchCalls = 0;
  const spyFetch: typeof fetch = async () => {
    fetchCalls++;
    return new Response(JSON.stringify(metaFixtures.sendTemplateOkResponse.body), { status: 200 });
  };

  for (const id of ["ca_token_invalid", "ca_needs_payment", "ca_disabled", "ca_null_status", "ca_inactive_channel"]) {
    assert.equal(await loadCloudAccountForSend(id, fakeDb), null, `${id} deve ser recusada`);
    const res = await sendTemplateByChannelAccount(
      id,
      { to: FAKE_RECIPIENT, templateName: "aviso_novo_lead", languageCode: "pt_BR" },
      { db: fakeDb, fetch: spyFetch, log: makeLogCapture().log },
    );
    assert.equal(res.ok, false, `${id} não pode enviar`);
    if (!res.ok) assert.equal(res.ambiguo, false);
  }
  assert.equal(fetchCalls, 0, "contas não conectadas nunca chamam a Meta");

  // Também recusa chamada direta a sendTemplate se account.status !== CONNECTED
  for (const badStatus of ["TOKEN_INVALID", "NEEDS_PAYMENT", "DISABLED", null]) {
    const directRes = await sendTemplate(
      { ...ACCOUNT, status: badStatus },
      { to: FAKE_RECIPIENT, templateName: "aviso_novo_lead", languageCode: "pt_BR" },
      { fetch: spyFetch, log: makeLogCapture().log },
    );
    assert.equal(directRes.ok, false);
    if (!directRes.ok) assert.equal(directRes.ambiguo, false);
  }
  assert.equal(fetchCalls, 0);

  // Conta ativa + CONNECTED funciona
  const okAccount = await loadCloudAccountForSend("ca_connected", fakeDb);
  assert.ok(okAccount);
  const okRes = await sendTemplateByChannelAccount(
    "ca_connected",
    { to: FAKE_RECIPIENT, templateName: "aviso_novo_lead", languageCode: "pt_BR" },
    { db: fakeDb, fetch: spyFetch, log: makeLogCapture().log },
  );
  assert.equal(okRes.ok, true);
  assert.equal(fetchCalls, 1);
});

test("helpers validam phoneNumberId, payload (nome só minúsculas/números/_) e mascaramento de telefone e segredos", () => {
  assert.throws(() => buildMessagesUrl("../evil", "v22.0"), /phoneNumberId/);
  assert.throws(() => buildMessagesUrl(FAKE_PHONE_ID, "22.0"), /versão/);
  assert.throws(() => buildTemplatePayload({ to: "123", templateName: "ok", languageCode: "pt_BR" }), /número/);
  assert.throws(() => buildTemplatePayload({ to: FAKE_RECIPIENT, templateName: "com espaco", languageCode: "pt_BR" }), /modelo/);
  assert.throws(() => buildTemplatePayload({ to: FAKE_RECIPIENT, templateName: "Aviso_Lead", languageCode: "pt_BR" }), /modelo/);
  assert.throws(() => buildTemplatePayload({ to: FAKE_RECIPIENT, templateName: "aviso-lead", languageCode: "pt_BR" }), /modelo/);
  assert.throws(() => buildTemplatePayload({ to: FAKE_RECIPIENT, templateName: "aviso.lead", languageCode: "pt_BR" }), /modelo/);
  assert.equal(buildTemplatePayload({ to: FAKE_RECIPIENT, templateName: "aviso_novo_lead_2", languageCode: "pt_BR" }).template.name, "aviso_novo_lead_2");
  assert.throws(() => buildTemplatePayload({ to: FAKE_RECIPIENT, templateName: "ok", languageCode: "pt-BR" }), /idioma/);

  assert.equal(maskPhone(FAKE_RECIPIENT), "***0001");
  assert.equal(maskPhone("12"), "[invalido]");
  assert.equal(
    redactCloudApiText(`Bearer ${FAKE_TOKEN} phone ${FAKE_RECIPIENT} access_token=abc123`, [FAKE_TOKEN]),
    "Bearer [redacted] phone ***0001 access_token=[redacted]",
  );
});

test("chaves do mestre e geral impedem chamada à Meta", async () => {
  for (const motivo of ["CANAL", "SENDS_ALL"] as const) {
    let chamadas = 0;
    const result = await sendTemplateReal(ACCOUNT, { to: FAKE_RECIPIENT, templateName: "aviso", languageCode: "pt_BR" }, {
      sendAllowed: async (args) => { assert.equal(args.channel, "master"); assert.equal(args.clientId, null); return { ok: false, motivo }; },
      fetch: async () => { chamadas++; throw new Error("não deve enviar"); },
    });
    assert.equal(result.ok, false);
    if (!result.ok) { assert.equal(result.type, "SEND_BLOCKED"); assert.equal(result.ambiguo, false); }
    assert.equal(chamadas, 0);
  }
});

test("master.send no banco bloqueia o adaptador e liberá-la permite envio", async () => {
  const { sendAllowed } = await import("./sendAllowed.js");
  let desligado = true;
  let fetches = 0;
  const db = {
    appSetting: { findMany: async () => [{ key: "master.send", value: { desligado } }], upsert: async () => ({}) },
    client: { findUnique: async () => { throw new Error("mestre não tem cliente"); } },
  };
  const deps = {
    sendAllowed: (a: Parameters<typeof sendAllowed>[0]) => sendAllowed(a, db),
    fetch: (async () => { fetches++; return new Response(JSON.stringify(metaFixtures.sendTemplateOkResponse.body), { status: 200 }); }) as typeof fetch,
  };
  const input = { to: FAKE_RECIPIENT, templateName: "aviso", languageCode: "pt_BR" };
  assert.equal((await sendTemplateReal(ACCOUNT, input, deps)).ok, false);
  assert.equal(fetches, 0);
  desligado = false;
  assert.equal((await sendTemplateReal(ACCOUNT, input, deps)).ok, true);
  assert.equal(fetches, 1);
});

test("V3.14b: chave desligada não chama teto; ligada recusa MARKETING sem queimar vaga e aplica teto antes da Meta", async () => {
  const secretBody = "Texto privado do lead 123";
  const input = {
    to: FAKE_RECIPIENT,
    templateName: "aviso_lead_novo",
    languageCode: "pt_BR",
    components: [{ type: "body" as const, parameters: [{ type: "text" as const, text: secretBody }] }],
  };
  const masterAccount = { ...ACCOUNT, organizationId: "org_m1", scope: "MASTER" };
  let fetches = 0;
  let capCalls = 0;
  const spyFetch: typeof fetch = async () => {
    fetches++;
    return new Response(JSON.stringify(metaFixtures.sendTemplateOkResponse.body), { status: 200 });
  };

  // 1. Chave desligada: nada muda (nem checkTemplate nem reserveMasterCap rodam)
  const offRes = await sendTemplate(masterAccount, input, {
    fetch: spyFetch,
    log: makeLogCapture().log,
    masterCapEnabled: () => false,
    templatesEnabled: () => false,
    reserveMasterCap: async () => {
      capCalls++;
      return { ok: false, motivo: "nao deveria rodar", dailyCap: 1, sentToday: 1 };
    },
  });
  assert.equal(offRes.ok, true);
  assert.equal(fetches, 1);
  assert.equal(capCalls, 0);

  // 2. Chave ligada + MARKETING no mestre: recusa antes do teto e antes da Meta, sem vazar telefone/texto/token
  const mktLog = makeLogCapture();
  const mktRes = await sendTemplate(masterAccount, input, {
    fetch: spyFetch,
    log: mktLog.log,
    masterCapEnabled: () => true,
    templatesEnabled: () => true,
    checkTemplate: async (_id, _inp, opts) => {
      assert.equal(opts?.masterGuardEnabled, true);
      assert.equal(opts?.accountScope, "MASTER");
      return { ok: false, code: "MARKETING_BLOCKED", erros: ["Modelo da categoria MARKETING recusado no número mestre da agência."] };
    },
    reserveMasterCap: async () => {
      capCalls++;
      return { ok: true, sentToday: 1, dailyCap: 250 };
    },
  });
  assert.equal(mktRes.ok, false);
  if (!mktRes.ok) {
    assert.equal(mktRes.type, "TEMPLATE_MARKETING_BLOCKED");
    assert.equal(mktRes.ambiguo, false);
    assert.match(mktRes.message, /MARKETING/);
  }
  assert.equal(capCalls, 0, "recusa de MARKETING não pode consumir vaga do teto diário");
  assert.equal(fetches, 1);
  assert.ok(!mktLog.serialized().includes(FAKE_TOKEN));
  assert.ok(!mktLog.serialized().includes(FAKE_RECIPIENT));
  assert.ok(!mktLog.serialized().includes(secretBody));

  // 3. Chave ligada + teto atingido: recusa com MASTER_DAILY_CAP sem chamar Meta nem vazar dados
  const capLog = makeLogCapture();
  const capRes = await sendTemplate(masterAccount, input, {
    fetch: spyFetch,
    log: capLog.log,
    masterCapEnabled: () => true,
    templatesEnabled: () => true,
    checkTemplate: async () => ({ ok: true }),
    reserveMasterCap: async () => {
      capCalls++;
      return { ok: false, motivo: "Teto diário do número mestre atingido (5 envios hoje).", dailyCap: 5, sentToday: 5 };
    },
  });
  assert.equal(capRes.ok, false);
  if (!capRes.ok) {
    assert.equal(capRes.type, "MASTER_DAILY_CAP");
    assert.equal(capRes.ambiguo, false);
    assert.match(capRes.message, /Teto diário/);
  }
  assert.equal(capCalls, 1);
  assert.equal(fetches, 1);
  assert.ok(!capLog.serialized().includes(FAKE_TOKEN));
  assert.ok(!capLog.serialized().includes(FAKE_RECIPIENT));
  assert.ok(!capLog.serialized().includes(secretBody));

  // 4. Chave ligada + UTILITY válido + vaga disponível: reserva e envia
  const okRes = await sendTemplate(masterAccount, input, {
    fetch: spyFetch,
    log: makeLogCapture().log,
    masterCapEnabled: () => true,
    templatesEnabled: () => true,
    checkTemplate: async () => ({ ok: true }),
    reserveMasterCap: async () => {
      capCalls++;
      return { ok: true, sentToday: 1, dailyCap: 5 };
    },
  });
  assert.equal(okRes.ok, true);
  assert.equal(capCalls, 2);
  assert.equal(fetches, 2);
});

test("V3.14b revisão: só WHATSAPP_MASTER_CAP_ENABLED sem WHATSAPP_TEMPLATES_ENABLED não derruba o mestre e avisa uma vez", async () => {
  const { resetMasterCapWarnForTests } = await import("./masterCap.js");
  resetMasterCapWarnForTests();
  const masterAccount = { ...ACCOUNT, organizationId: "org_m1", scope: "MASTER" };
  const input = { to: FAKE_RECIPIENT, templateName: "aviso_lead_novo", languageCode: "pt_BR" };
  let fetches = 0;
  let checks = 0;
  let reserves = 0;
  const spyFetch: typeof fetch = async () => {
    fetches++;
    return new Response(JSON.stringify(metaFixtures.sendTemplateOkResponse.body), { status: 200 });
  };
  const capLog = makeLogCapture();

  for (let i = 0; i < 2; i++) {
    const r = await sendTemplate(masterAccount, input, {
      fetch: spyFetch,
      log: capLog.log,
      templatesEnabled: () => false,
      masterCapEnabled: () => true,
      checkTemplate: async () => {
        checks++;
        return { ok: false, erros: ["nao deveria chamar"] };
      },
      reserveMasterCap: async () => {
        reserves++;
        return { ok: false, motivo: "nao deveria chamar", dailyCap: 1, sentToday: 1 };
      },
    });
    assert.equal(r.ok, true);
  }
  assert.equal(fetches, 2);
  assert.equal(checks, 0);
  assert.equal(reserves, 0);
  const depWarns = capLog.entries.filter((e) => e.obj.tipo === "whatsapp_master_cap_sem_templates");
  assert.equal(depWarns.length, 1, "aviso de dependência entre chaves deve sair uma única vez");
  resetMasterCapWarnForTests();
});

test("V3.14b revisão: recusa definitiva 4xx (não limite) devolve vaga; ambíguo, 5xx e limite não devolvem", async () => {
  const masterAccount = { ...ACCOUNT, organizationId: "org_m1", scope: "MASTER" };
  const input = { to: FAKE_RECIPIENT, templateName: "aviso_lead_novo", languageCode: "pt_BR" };
  const baseDeps = {
    log: makeLogCapture().log,
    templatesEnabled: () => true,
    masterCapEnabled: () => true,
    checkTemplate: async () => ({ ok: true as const }),
    reserveMasterCap: async () => ({ ok: true as const, sentToday: 1, dailyCap: 5 }),
  };

  // 1. 4xx definitivo sem limite (131026) -> devolve vaga
  let released = 0;
  const fx131026 = metaFixtures.apiErrors[131026];
  const r131026 = await sendTemplate(masterAccount, input, {
    ...baseDeps,
    fetch: async () => new Response(JSON.stringify(fx131026.body), { status: fx131026.status }),
    releaseMasterCap: async () => { released++; },
  });
  assert.equal(r131026.ok, false);
  assert.equal(released, 1, "4xx definitivo (131026) deve devolver vaga");

  // 2. 4xx de limite (131048) -> NÃO devolve vaga
  const fx131048 = metaFixtures.apiErrors[131048];
  const r131048 = await sendTemplate(masterAccount, input, {
    ...baseDeps,
    fetch: async () => new Response(JSON.stringify(fx131048.body), { status: fx131048.status }),
    releaseMasterCap: async () => { released++; },
  });
  assert.equal(r131048.ok, false);
  assert.equal(released, 1, "erro de limite (131048) não pode devolver vaga");

  // 3. HTTP 500 -> NÃO devolve vaga
  const r500 = await sendTemplate(masterAccount, input, {
    ...baseDeps,
    fetch: async () => new Response(JSON.stringify({ error: { message: "Internal", code: 131000 } }), { status: 500 }),
    releaseMasterCap: async () => { released++; },
  });
  assert.equal(r500.ok, false);
  assert.equal(released, 1, "HTTP 500 não devolve vaga");

  // 4. Ambíguo (erro de rede) -> NÃO devolve vaga
  const rNet = await sendTemplate(masterAccount, input, {
    ...baseDeps,
    fetch: async () => { throw new Error("ECONNRESET"); },
    releaseMasterCap: async () => { released++; },
  });
  assert.equal(rNet.ok, false);
  if (!rNet.ok) assert.equal(rNet.ambiguo, true);
  assert.equal(released, 1, "falha ambígua não pode devolver vaga");
});

test("V5-2: beforePost recusa depois das consultas do adaptador: nenhum POST à Meta (ROUTING_BLOCKED)", async () => {
  const { log } = makeLogCapture();
  let posts = 0;
  const order: string[] = [];
  const fakeFetch: typeof fetch = async () => {
    posts++;
    return new Response(JSON.stringify(metaFixtures.sendTemplateOkResponse.body), { status: 200, headers: { "content-type": "application/json" } });
  };
  const r = await sendTemplateReal(
    ACCOUNT,
    { to: FAKE_RECIPIENT, templateName: "aviso_lead_novo", languageCode: "pt_BR", components: [] },
    {
      fetch: fakeFetch,
      log,
      sendAllowed: async () => (order.push("chaves"), { ok: true }),
      templatesEnabled: () => false,
      beforePost: async () => (order.push("dono"), "não enviado: retido pelo roteamento"),
    } as never,
  );
  assert.equal(posts, 0, "o modelo saiu sem a conferência final");
  assert.equal(r.ok, false);
  assert.equal((r as { type: string | null }).type, "ROUTING_BLOCKED");
  assert.deepEqual(order, ["chaves", "dono"]);
});
