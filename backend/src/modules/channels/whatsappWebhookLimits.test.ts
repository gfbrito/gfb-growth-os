import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import express from "express";
import type { AddressInfo } from "node:net";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { createEvogoRouter } = await import("./evogo.webhook.js");
const { createEvolutionRouter } = await import("./evolution.webhook.js");
const { createWhatsAppCloudRouter, WHATSAPP_CLOUD_PATH } = await import("./whatsappCloud.webhook.js");
const { createWebhookSemaphore, cloudAccountKeys, defaultWebhookSemaphore } = await import("./webhookLimits.js");
const { keepRawBodyForWebhooks } = await import("../../middlewares/bodyPolicy.js");
const { assinarCaminho } = await import("../webhooks/pathSignature.js");

const N = 4;
const GLOBAL_MAX = 16;

function makeChip(id: string) {
  return {
    instanceKey: `chip-${id}`,
    providerInstanceId: `ext-${id}`,
    token: `tok-${id}`,
    conta: {
      id,
      external_id: `ext-${id}`,
      client_id: `cli-${id}`,
      organization_id: "org-1",
      scope: "CLIENT" as const,
      active_since: new Date("2024-01-01"),
    },
  };
}

function makeCloudPayload(phoneId: string, msgId = "wamid.1") {
  const body = JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        id: `waba-${phoneId}`,
        changes: [
          {
            field: "messages",
            value: {
              metadata: { phone_number_id: phoneId },
              messages: [{ id: msgId, from: "5511999999999", timestamp: "1700000000" }],
            },
          },
        ],
      },
    ],
  });
  const sig = "sha256=" + createHmac("sha256", "cloud-secret").update(body).digest("hex");
  return { body, sig };
}

async function waitFor(cond: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error("timeout aguardando condição");
    await new Promise((r) => setTimeout(r, 5));
  }
}

function assertShortRetryAfter(res: Response) {
  const header = res.headers.get("retry-after");
  assert.ok(header, "esperava cabeçalho Retry-After no 503");
  const seconds = Number(header);
  assert.ok(Number.isInteger(seconds) && seconds >= 1 && seconds <= 10, `Retry-After curto esperado, veio ${header}`);
}

async function listen(app: express.Express) {
  // Uma conexão por requisição (Connection: close): o fetch nunca reaproveita um socket keep-alive que o servidor
  // acabou de fechar, corrida que sob carga da máquina vira "fetch failed". Não muda o que os testes provam (vagas em voo).
  const outer = express();
  outer.use((_req, res, next) => {
    res.setHeader("Connection", "close");
    next();
  });
  outer.use(app);
  const server = outer.listen(0, "127.0.0.1", 1024);
  await new Promise<void>((r) => server.once("listening", r));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

test("chave desligada mantém comportamento idêntico ao de hoje (sem 503 acima de N)", async () => {
  const prevFlag = process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED;
  const prevKey = process.env.WEBHOOK_PATH_KEY;
  delete process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED;
  process.env.WEBHOOK_PATH_KEY = "k".repeat(32);
  const evoSecret = "s".repeat(32);

  let evogoIn = 0, evoIn = 0, cloudIn = 0;
  let releaseEvogo!: () => void, releaseEvo!: () => void, releaseCloud!: () => void;
  const evogoGate = new Promise<void>((r) => { releaseEvogo = r; });
  const evoGate = new Promise<void>((r) => { releaseEvo = r; });
  const cloudGate = new Promise<void>((r) => { releaseCloud = r; });

  const app = express();
  app.use(WHATSAPP_CLOUD_PATH, express.json({ verify: keepRawBodyForWebhooks }));
  app.use(express.json());
  app.use(createEvogoRouter({
    enabled: () => true,
    lookup: async (id) => makeChip(id),
    save: async () => { evogoIn++; await evogoGate; },
  }));
  app.use(createEvolutionRouter({
    enabled: () => true,
    secret: () => evoSecret,
    lookup: async (id) => makeChip(id),
    save: async () => { evoIn++; await evoGate; },
  }));
  app.use(createWhatsAppCloudRouter({
    enabled: () => true,
    secrets: () => ["cloud-secret"],
    token: () => "verify-token",
    save: async () => { cloudIn++; await cloudGate; return 1; },
  }));

  const srv = await listen(app);
  try {
    const sigEvogo = assinarCaminho("conta-off", process.env.WEBHOOK_PATH_KEY);
    const evogoReqs = Array.from({ length: N + 1 }, () =>
      fetch(`${srv.baseUrl}/api/webhooks/whatsapp/evogo/conta-off/${sigEvogo}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ instanceName: "chip-conta-off", instanceToken: "tok-conta-off" }),
      })
    );
    await waitFor(() => evogoIn === N + 1);
    releaseEvogo();
    assert.deepEqual((await Promise.all(evogoReqs)).map((r) => r.status), Array(N + 1).fill(200));

    const sigEvo = assinarCaminho("evolution:conta-off", process.env.WEBHOOK_PATH_KEY);
    const evoReqs = Array.from({ length: N + 1 }, () =>
      fetch(`${srv.baseUrl}/api/webhooks/whatsapp/evolution/conta-off/${sigEvo}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-webhook-secret": evoSecret },
        body: JSON.stringify({ instance: "chip-conta-off" }),
      })
    );
    await waitFor(() => evoIn === N + 1);
    releaseEvo();
    assert.deepEqual((await Promise.all(evoReqs)).map((r) => r.status), Array(N + 1).fill(200));

    const cloudPayload = makeCloudPayload("phone-off");
    const cloudReqs = Array.from({ length: N + 1 }, () =>
      fetch(`${srv.baseUrl}${WHATSAPP_CLOUD_PATH}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-hub-signature-256": cloudPayload.sig },
        body: cloudPayload.body,
      })
    );
    await waitFor(() => cloudIn === N + 1);
    releaseCloud();
    assert.deepEqual((await Promise.all(cloudReqs)).map((r) => r.status), Array(N + 1).fill(200));
  } finally {
    releaseEvogo();
    releaseEvo();
    releaseCloud();
    await srv.close();
    if (prevFlag === undefined) delete process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED;
    else process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED = prevFlag;
    if (prevKey === undefined) delete process.env.WEBHOOK_PATH_KEY;
    else process.env.WEBHOOK_PATH_KEY = prevKey;
  }
});

test("EvoGo com chave ligada: (N+1)º POST da mesma conta recebe 503, outra conta passa, libera após concluir e em erro", async () => {
  const prevFlag = process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED;
  const prevKey = process.env.WEBHOOK_PATH_KEY;
  process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED = "1";
  process.env.WEBHOOK_PATH_KEY = "k".repeat(32);

  let heldA = 0;
  let shouldFail = false;
  let releaseA!: () => void;
  let gateA = new Promise<void>((r) => { releaseA = r; });

  const app = express();
  app.use(express.json());
  app.use(createEvogoRouter({
    enabled: () => true,
    lookup: async (id) => makeChip(id),
    save: async (_body, _bytes, chip) => {
      if (shouldFail) throw new Error("db indisponível");
      if (chip.conta.id === "evogo-A" && heldA < N) {
        heldA++;
        await gateA;
      }
    },
  }));

  const srv = await listen(app);
  try {
    const post = (id: string, token = `tok-${id}`) => {
      const sig = assinarCaminho(id, process.env.WEBHOOK_PATH_KEY!);
      return fetch(`${srv.baseUrl}/api/webhooks/whatsapp/evogo/${id}/${sig}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ instanceName: `chip-${id}`, instanceToken: token }),
      });
    };

    const inflight = Array.from({ length: N }, () => post("evogo-A"));
    await waitFor(() => heldA === N);

    const overflow = await post("evogo-A");
    assert.equal(overflow.status, 503);
    assertShortRetryAfter(overflow);

    // Outra conta não é afetada
    const other = await post("evogo-B");
    assert.equal(other.status, 200);

    // Libera após terminar
    releaseA();
    assert.deepEqual((await Promise.all(inflight)).map((r) => r.status), Array(N).fill(200));

    heldA = N; // próximas não seguram
    assert.equal((await post("evogo-A")).status, 200);

    // Libera também em erro (500) e em recusa após lookup (401)
    shouldFail = true;
    for (let i = 0; i < N + 2; i++) assert.equal((await post("evogo-A")).status, 500);
    shouldFail = false;
    for (let i = 0; i < N + 2; i++) assert.equal((await post("evogo-A", "token-errado")).status, 401);
    assert.equal((await post("evogo-A")).status, 200);
  } finally {
    releaseA();
    await srv.close();
    if (prevFlag === undefined) delete process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED;
    else process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED = prevFlag;
    if (prevKey === undefined) delete process.env.WEBHOOK_PATH_KEY;
    else process.env.WEBHOOK_PATH_KEY = prevKey;
  }
});

test("Evolution com chave ligada: (N+1)º POST da mesma conta recebe 503, outra conta passa, libera após concluir e em erro", async () => {
  const prevFlag = process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED;
  const prevKey = process.env.WEBHOOK_PATH_KEY;
  process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED = "1";
  process.env.WEBHOOK_PATH_KEY = "k".repeat(32);
  const evoSecret = "s".repeat(32);

  let heldA = 0;
  let shouldFail = false;
  let releaseA!: () => void;
  const gateA = new Promise<void>((r) => { releaseA = r; });

  const app = express();
  app.use(express.json());
  app.use(createEvolutionRouter({
    enabled: () => true,
    secret: () => evoSecret,
    lookup: async (id) => makeChip(id),
    save: async (_body, _bytes, chip) => {
      if (shouldFail) throw new Error("falha de gravação");
      if (chip.conta.id === "evo-A" && heldA < N) {
        heldA++;
        await gateA;
      }
    },
  }));

  const srv = await listen(app);
  try {
    const post = (id: string, instance = `chip-${id}`) => {
      const sig = assinarCaminho(`evolution:${id}`, process.env.WEBHOOK_PATH_KEY!);
      return fetch(`${srv.baseUrl}/api/webhooks/whatsapp/evolution/${id}/${sig}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-webhook-secret": evoSecret },
        body: JSON.stringify({ instance }),
      });
    };

    const inflight = Array.from({ length: N }, () => post("evo-A"));
    await waitFor(() => heldA === N);

    const overflow = await post("evo-A");
    assert.equal(overflow.status, 503);
    assertShortRetryAfter(overflow);

    const other = await post("evo-B");
    assert.equal(other.status, 200);

    releaseA();
    assert.deepEqual((await Promise.all(inflight)).map((r) => r.status), Array(N).fill(200));

    heldA = N;
    assert.equal((await post("evo-A")).status, 200);

    shouldFail = true;
    for (let i = 0; i < N + 2; i++) assert.equal((await post("evo-A")).status, 500);
    shouldFail = false;
    for (let i = 0; i < N + 2; i++) assert.equal((await post("evo-A", "instancia-errada")).status, 401);
    assert.equal((await post("evo-A")).status, 200);
  } finally {
    releaseA();
    await srv.close();
    if (prevFlag === undefined) delete process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED;
    else process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED = prevFlag;
    if (prevKey === undefined) delete process.env.WEBHOOK_PATH_KEY;
    else process.env.WEBHOOK_PATH_KEY = prevKey;
  }
});

test("WhatsApp Cloud com chave ligada: (N+1)º POST da mesma conta recebe 503, outra conta passa, libera após concluir e em erro", async () => {
  const prevFlag = process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED;
  process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED = "1";

  let heldA = 0;
  let shouldFail = false;
  let releaseA!: () => void;
  const gateA = new Promise<void>((r) => { releaseA = r; });

  const app = express();
  app.use(WHATSAPP_CLOUD_PATH, express.json({ verify: keepRawBodyForWebhooks }));
  app.use(createWhatsAppCloudRouter({
    enabled: () => true,
    secrets: () => ["cloud-secret"],
    token: () => "verify-token",
    save: async (_body, _bytes, items) => {
      if (shouldFail) throw new Error("erro no banco");
      if (items[0]?.account === "phone-A" && heldA < N) {
        heldA++;
        await gateA;
      }
      return items.length;
    },
  }));

  const srv = await listen(app);
  try {
    const post = (phoneId: string) => {
      const { body, sig } = makeCloudPayload(phoneId);
      return fetch(`${srv.baseUrl}${WHATSAPP_CLOUD_PATH}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-hub-signature-256": sig },
        body,
      });
    };

    const inflight = Array.from({ length: N }, () => post("phone-A"));
    await waitFor(() => heldA === N);

    const overflow = await post("phone-A");
    assert.equal(overflow.status, 503);
    assertShortRetryAfter(overflow);

    const other = await post("phone-B");
    assert.equal(other.status, 200);

    releaseA();
    assert.deepEqual((await Promise.all(inflight)).map((r) => r.status), Array(N).fill(200));

    heldA = N;
    assert.equal((await post("phone-A")).status, 200);

    shouldFail = true;
    for (let i = 0; i < N + 2; i++) assert.equal((await post("phone-A")).status, 500);
    shouldFail = false;
    assert.equal((await post("phone-A")).status, 200);
  } finally {
    releaseA();
    await srv.close();
    if (prevFlag === undefined) delete process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED;
    else process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED = prevFlag;
  }
});

test("teto global compartilhado bloqueia nova conta acima do limite e libera quando um POST termina", async () => {
  const prevFlag = process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED;
  const prevKey = process.env.WEBHOOK_PATH_KEY;
  process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED = "1";
  process.env.WEBHOOK_PATH_KEY = "k".repeat(32);
  const evoSecret = "s".repeat(32);

  let heldCount = 0;
  const releases: Array<() => void> = [];
  const holdIfUnderGlobal = async () => {
    if (heldCount < GLOBAL_MAX) {
      heldCount++;
      await new Promise<void>((r) => { releases.push(r); });
    }
  };

  const app = express();
  app.use(WHATSAPP_CLOUD_PATH, express.json({ verify: keepRawBodyForWebhooks }));
  app.use(express.json());
  app.use(createEvogoRouter({
    enabled: () => true,
    lookup: async (id) => makeChip(id),
    save: async () => { await holdIfUnderGlobal(); },
  }));
  app.use(createEvolutionRouter({
    enabled: () => true,
    secret: () => evoSecret,
    lookup: async (id) => makeChip(id),
    save: async () => { await holdIfUnderGlobal(); },
  }));
  app.use(createWhatsAppCloudRouter({
    enabled: () => true,
    secrets: () => ["cloud-secret"],
    token: () => "verify-token",
    save: async () => { await holdIfUnderGlobal(); return 1; },
  }));

  const srv = await listen(app);
  try {
    const postEvogo = (id: string) => {
      const sig = assinarCaminho(id, process.env.WEBHOOK_PATH_KEY!);
      return fetch(`${srv.baseUrl}/api/webhooks/whatsapp/evogo/${id}/${sig}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ instanceName: `chip-${id}`, instanceToken: `tok-${id}` }),
      });
    };
    const postEvo = (id: string) => {
      const sig = assinarCaminho(`evolution:${id}`, process.env.WEBHOOK_PATH_KEY!);
      return fetch(`${srv.baseUrl}/api/webhooks/whatsapp/evolution/${id}/${sig}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-webhook-secret": evoSecret },
        body: JSON.stringify({ instance: `chip-${id}` }),
      });
    };
    const postCloud = (phoneId: string) => {
      const { body, sig } = makeCloudPayload(phoneId);
      return fetch(`${srv.baseUrl}${WHATSAPP_CLOUD_PATH}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-hub-signature-256": sig },
        body,
      });
    };

    // 4 contas x 4 POSTs = 16 (teto global), espalhados pelos 3 provedores
    const inflight = [
      ...Array.from({ length: N }, () => postEvogo("g-evogo-1")),
      ...Array.from({ length: N }, () => postEvogo("g-evogo-2")),
      ...Array.from({ length: N }, () => postEvo("g-evo-1")),
      ...Array.from({ length: N }, () => postCloud("g-cloud-1")),
    ];
    await waitFor(() => releases.length === GLOBAL_MAX);

    // Nova conta em qualquer provedor recebe 503 pelo teto global
    const blockedCloud = await postCloud("g-cloud-nova");
    assert.equal(blockedCloud.status, 503);
    assertShortRetryAfter(blockedCloud);

    const blockedEvogo = await postEvogo("g-evogo-nova");
    assert.equal(blockedEvogo.status, 503);
    assertShortRetryAfter(blockedEvogo);

    // Libera 1 POST e verifica que uma nova conta consegue passar mesmo com 15 ainda em andamento
    const firstDone = releases.shift()!;
    firstDone();
    const finishedFirst = await Promise.race(inflight.map((p, idx) => p.then((r) => ({ idx, status: r.status }))));
    assert.equal(finishedFirst.status, 200);
    assert.equal((await postEvogo("g-evogo-nova")).status, 200);

    // Libera os demais
    while (releases.length) releases.shift()!();
    const statuses = await Promise.all(inflight);
    assert.deepEqual(statuses.map((r) => r.status), Array(GLOBAL_MAX).fill(200));
  } finally {
    while (releases.length) releases.shift()!();
    await srv.close();
    if (prevFlag === undefined) delete process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED;
    else process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED = prevFlag;
    if (prevKey === undefined) delete process.env.WEBHOOK_PATH_KEY;
    else process.env.WEBHOOK_PATH_KEY = prevKey;
  }
});

test("limite de recusas por numberId (429) só conta após assinatura (pós-lookup), e fica inativo com chave desligada", async () => {
  const prevFlag = process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED;
  const prevKey = process.env.WEBHOOK_PATH_KEY;
  process.env.WEBHOOK_PATH_KEY = "k".repeat(32);
  const evoSecret = "s".repeat(32);

  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json());
  app.use(createEvogoRouter({
    enabled: () => true,
    lookup: async () => null,
    save: async () => {},
  }));
  app.use(createEvolutionRouter({
    enabled: () => true,
    secret: () => evoSecret,
    lookup: async () => null,
    save: async () => {},
  }));

  const srv = await listen(app);
  try {
    const badSigEvogo = (id: string, ip: string) =>
      fetch(`${srv.baseUrl}/api/webhooks/whatsapp/evogo/${id}/${"a".repeat(43)}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": ip },
        body: "{}",
      });
    const signedBadEvogo = (id: string, ip: string) => {
      const sig = assinarCaminho(id, process.env.WEBHOOK_PATH_KEY!);
      return fetch(`${srv.baseUrl}/api/webhooks/whatsapp/evogo/${id}/${sig}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": ip },
        body: "{}",
      });
    };
    const badSigEvo = (id: string, ip: string, secret = "errado") =>
      fetch(`${srv.baseUrl}/api/webhooks/whatsapp/evolution/${id}/${"a".repeat(43)}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": ip, "x-webhook-secret": secret },
        body: "{}",
      });
    const signedBadEvo = (id: string, ip: string) => {
      const sig = assinarCaminho(`evolution:${id}`, process.env.WEBHOOK_PATH_KEY!);
      return fetch(`${srv.baseUrl}/api/webhooks/whatsapp/evolution/${id}/${sig}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": ip, "x-webhook-secret": evoSecret },
        body: "{}",
      });
    };

    // Chave desligada: 61 recusas pós-lookup (assinadas) de IPs distintos no mesmo numberId -> todas 401
    delete process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED;
    for (let i = 1; i <= 61; i++) {
      assert.equal((await signedBadEvogo("num-off", `10.1.0.${i}`)).status, 401);
      assert.equal((await signedBadEvo("num-evo-off", `10.1.1.${i}`)).status, 401);
    }

    // Chave ligada: assinatura inválida de IPs distintos NÃO conta no contador por numberId
    process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED = "1";
    for (let i = 1; i <= 61; i++) {
      assert.equal((await badSigEvogo("num-evogo-vitima", `10.4.0.${i}`)).status, 401);
      assert.equal((await badSigEvo("num-evo-vitima", `10.4.1.${i}`)).status, 401);
      assert.equal((await badSigEvo("num-evo-vitima", `10.4.2.${i}`, evoSecret)).status, 401);
    }
    // Recusa legítima (assinada, pós-lookup) da vítima continua 401 e não vira 429
    assert.equal((await signedBadEvogo("num-evogo-vitima", "10.4.0.200")).status, 401);
    assert.equal((await signedBadEvo("num-evo-vitima", "10.4.1.200")).status, 401);

    // Assinatura inválida do mesmo IP continua limitada pelo limite por IP
    for (let i = 1; i <= 60; i++) {
      assert.equal((await badSigEvogo("num-ip-test", "10.5.0.1")).status, 401);
    }
    const limitedByIpEvogo = await badSigEvogo("num-ip-test", "10.5.0.1");
    assert.equal(limitedByIpEvogo.status, 429);
    assert.ok(limitedByIpEvogo.headers.get("retry-after"));

    for (let i = 1; i <= 60; i++) {
      assert.equal((await badSigEvo("num-ip-test", "10.5.0.2")).status, 401);
    }
    const limitedByIpEvo = await badSigEvo("num-ip-test", "10.5.0.2");
    assert.equal(limitedByIpEvo.status, 429);
    assert.ok(limitedByIpEvo.headers.get("retry-after"));

    // Chave ligada: 60 recusas pós-lookup (assinadas) de IPs distintos no mesmo numberId -> 61ª recebe 429; outro numberId recebe 401
    for (let i = 1; i <= 60; i++) {
      assert.equal((await signedBadEvogo("num-evogo-on", `10.2.0.${i}`)).status, 401);
    }
    const limitedEvogo = await signedBadEvogo("num-evogo-on", "10.2.0.61");
    assert.equal(limitedEvogo.status, 429);
    assert.ok(limitedEvogo.headers.get("retry-after"));
    assert.equal((await signedBadEvogo("num-evogo-outro", "10.2.0.62")).status, 401);

    for (let i = 1; i <= 60; i++) {
      assert.equal((await signedBadEvo("num-evo-on", `10.3.0.${i}`)).status, 401);
    }
    const limitedEvo = await signedBadEvo("num-evo-on", "10.3.0.61");
    assert.equal(limitedEvo.status, 429);
    assert.ok(limitedEvo.headers.get("retry-after"));
    assert.equal((await signedBadEvo("num-evo-outro", "10.3.0.62")).status, 401);
  } finally {
    await srv.close();
    if (prevFlag === undefined) delete process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED;
    else process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED = prevFlag;
    if (prevKey === undefined) delete process.env.WEBHOOK_PATH_KEY;
    else process.env.WEBHOOK_PATH_KEY = prevKey;
  }
});

test("POST com assinatura inválida não ocupa vaga do semáforo (stats() continua zerado)", async () => {
  const prevFlag = process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED;
  const prevKey = process.env.WEBHOOK_PATH_KEY;
  process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED = "1";
  process.env.WEBHOOK_PATH_KEY = "k".repeat(32);
  const evoSecret = "s".repeat(32);

  const baseSem = createWebhookSemaphore({ maxPerAccount: 1, maxGlobal: 1 });
  let tryAcquireCalls = 0;
  let maxGlobalSeen = 0;
  const sem = {
    tryAcquire(accountIds: string | readonly string[]) {
      tryAcquireCalls++;
      const res = baseSem.tryAcquire(accountIds);
      maxGlobalSeen = Math.max(maxGlobalSeen, baseSem.stats().global);
      return res;
    },
    stats() {
      return baseSem.stats();
    },
  };

  const app = express();
  app.use(WHATSAPP_CLOUD_PATH, express.json({ verify: keepRawBodyForWebhooks }));
  app.use(express.json());
  app.use(createEvogoRouter({
    enabled: () => true,
    lookup: async (id) => makeChip(id),
    save: async () => {},
    semaphore: sem,
  }));
  app.use(createEvolutionRouter({
    enabled: () => true,
    secret: () => evoSecret,
    lookup: async (id) => makeChip(id),
    save: async () => {},
    semaphore: sem,
  }));
  app.use(createWhatsAppCloudRouter({
    enabled: () => true,
    secrets: () => ["cloud-secret"],
    token: () => "verify-token",
    save: async () => 1,
    semaphore: sem,
  }));

  const srv = await listen(app);
  try {
    const evogoBad = await fetch(`${srv.baseUrl}/api/webhooks/whatsapp/evogo/conta-1/${"a".repeat(43)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ instanceName: "chip-conta-1", instanceToken: "tok-conta-1" }),
    });
    assert.equal(evogoBad.status, 401);

    const evoBadSecret = await fetch(
      `${srv.baseUrl}/api/webhooks/whatsapp/evolution/conta-1/${assinarCaminho("evolution:conta-1", process.env.WEBHOOK_PATH_KEY!)}`,
      {
        method: "POST",
        headers: { "content-type": "application/json", "x-webhook-secret": "errado" },
        body: JSON.stringify({ instance: "chip-conta-1" }),
      }
    );
    assert.equal(evoBadSecret.status, 401);

    const evoBadSig = await fetch(`${srv.baseUrl}/api/webhooks/whatsapp/evolution/conta-1/${"a".repeat(43)}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-webhook-secret": evoSecret },
      body: JSON.stringify({ instance: "chip-conta-1" }),
    });
    assert.equal(evoBadSig.status, 401);

    const cloudPayload = makeCloudPayload("phone-1");
    const cloudBadSig = await fetch(`${srv.baseUrl}${WHATSAPP_CLOUD_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-hub-signature-256": "sha256=" + "0".repeat(64) },
      body: cloudPayload.body,
    });
    assert.equal(cloudBadSig.status, 401);

    const cloudNoSig = await fetch(`${srv.baseUrl}${WHATSAPP_CLOUD_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: cloudPayload.body,
    });
    assert.equal(cloudNoSig.status, 401);

    assert.equal(tryAcquireCalls, 0);
    assert.equal(maxGlobalSeen, 0);
    assert.deepEqual(sem.stats(), { global: 0, accounts: {} });
  } finally {
    await srv.close();
    if (prevFlag === undefined) delete process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED;
    else process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED = prevFlag;
    if (prevKey === undefined) delete process.env.WEBHOOK_PATH_KEY;
    else process.env.WEBHOOK_PATH_KEY = prevKey;
  }
});

test("cliente que aborta a conexão no meio do save: a vaga volta quando o save termina", async () => {
  const prevFlag = process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED;
  const prevKey = process.env.WEBHOOK_PATH_KEY;
  process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED = "1";
  process.env.WEBHOOK_PATH_KEY = "k".repeat(32);
  const evoSecret = "s".repeat(32);

  const sem = createWebhookSemaphore({ maxPerAccount: 1, maxGlobal: 1 });
  let inSave = false;
  let holdSave = true;
  let abortedOnServer = false;
  let releaseSave!: () => void;
  let saveGate = new Promise<void>((r) => { releaseSave = r; });

  const resetGate = () => {
    inSave = false;
    holdSave = true;
    abortedOnServer = false;
    saveGate = new Promise<void>((r) => { releaseSave = r; });
  };

  const app = express();
  app.use((_req, res, next) => {
    res.once("close", () => {
      if (!res.writableEnded) abortedOnServer = true;
    });
    next();
  });
  app.use(WHATSAPP_CLOUD_PATH, express.json({ verify: keepRawBodyForWebhooks }));
  app.use(express.json());
  app.use(createEvogoRouter({
    enabled: () => true,
    lookup: async (id) => makeChip(id),
    save: async () => {
      if (holdSave) {
        inSave = true;
        await saveGate;
      }
    },
    semaphore: sem,
  }));
  app.use(createEvolutionRouter({
    enabled: () => true,
    secret: () => evoSecret,
    lookup: async (id) => makeChip(id),
    save: async () => {
      if (holdSave) {
        inSave = true;
        await saveGate;
      }
    },
    semaphore: sem,
  }));
  app.use(createWhatsAppCloudRouter({
    enabled: () => true,
    secrets: () => ["cloud-secret"],
    token: () => "verify-token",
    save: async () => {
      if (holdSave) {
        inSave = true;
        await saveGate;
      }
      return 1;
    },
    semaphore: sem,
  }));

  const srv = await listen(app);
  try {
    const cases = [
      {
        accountKey: "evogo:abort-1",
        send: (signal?: AbortSignal) => {
          const sig = assinarCaminho("abort-1", process.env.WEBHOOK_PATH_KEY!);
          return fetch(`${srv.baseUrl}/api/webhooks/whatsapp/evogo/abort-1/${sig}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ instanceName: "chip-abort-1", instanceToken: "tok-abort-1" }),
            signal,
          });
        },
      },
      {
        accountKey: "evolution:abort-2",
        send: (signal?: AbortSignal) => {
          const sig = assinarCaminho("evolution:abort-2", process.env.WEBHOOK_PATH_KEY!);
          return fetch(`${srv.baseUrl}/api/webhooks/whatsapp/evolution/abort-2/${sig}`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-webhook-secret": evoSecret },
            body: JSON.stringify({ instance: "chip-abort-2" }),
            signal,
          });
        },
      },
      {
        accountKey: "cloud:phone-abort",
        send: (signal?: AbortSignal) => {
          const { body, sig } = makeCloudPayload("phone-abort");
          return fetch(`${srv.baseUrl}${WHATSAPP_CLOUD_PATH}`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-hub-signature-256": sig },
            body,
            signal,
          });
        },
      },
    ];

    for (const c of cases) {
      resetGate();
      const ac = new AbortController();
      const pending = c.send(ac.signal);

      await waitFor(() => inSave);
      assert.deepEqual(sem.stats(), { global: 1, accounts: { [c.accountKey]: 1 } });

      ac.abort();
      await assert.rejects(pending);
      await waitFor(() => abortedOnServer);

      // Enquanto o save não termina, a vaga permanece ocupada
      assert.deepEqual(sem.stats(), { global: 1, accounts: { [c.accountKey]: 1 } });

      // Quando o save termina, a vaga é devolvida e o próximo POST passa normalmente
      releaseSave();
      await waitFor(() => sem.stats().global === 0);
      assert.deepEqual(sem.stats(), { global: 0, accounts: {} });

      holdSave = false;
      assert.equal((await c.send()).status, 200);
      assert.deepEqual(sem.stats(), { global: 0, accounts: {} });
    }
  } finally {
    releaseSave();
    await srv.close();
    if (prevFlag === undefined) delete process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED;
    else process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED = prevFlag;
    if (prevKey === undefined) delete process.env.WEBHOOK_PATH_KEY;
    else process.env.WEBHOOK_PATH_KEY = prevKey;
  }
});

test("semáforo unitário: liberação idempotente, lote multi-conta atômico, stats zerado e validação", () => {
  assert.throws(() => createWebhookSemaphore({ maxPerAccount: 0 }));
  assert.throws(() => createWebhookSemaphore({ maxGlobal: -1 }));
  assert.throws(() => createWebhookSemaphore({ retryAfterS: 0 }));

  const sem = createWebhookSemaphore({ maxPerAccount: 2, maxGlobal: 3, retryAfterS: 3 });
  const a1 = sem.tryAcquire("acc-a");
  assert.equal(a1.ok, true);
  const a2 = sem.tryAcquire("acc-a");
  assert.equal(a2.ok, true);

  // Terceiro da mesma conta falha sem alterar contadores
  const a3 = sem.tryAcquire("acc-a");
  assert.deepEqual(a3, { ok: false, reason: "account", retryAfterS: 3 });
  assert.deepEqual(sem.stats(), { global: 2, accounts: { "acc-a": 2 } });

  // Lote multi-conta que inclui conta cheia falha atomicamente (não retém acc-b)
  const batchFail = sem.tryAcquire(["acc-b", "acc-a"]);
  assert.deepEqual(batchFail, { ok: false, reason: "account", retryAfterS: 3 });
  assert.deepEqual(sem.stats(), { global: 2, accounts: { "acc-a": 2 } });

  // Outra conta ocupa a 3ª vaga global
  const b1 = sem.tryAcquire(["acc-b", "acc-c"]);
  assert.equal(b1.ok, true);
  assert.deepEqual(sem.stats(), { global: 3, accounts: { "acc-a": 2, "acc-b": 1, "acc-c": 1 } });

  // 4ª vaga global falha com motivo global
  const d1 = sem.tryAcquire("acc-d");
  assert.deepEqual(d1, { ok: false, reason: "global", retryAfterS: 3 });

  // release é idempotente e limpa o Map quando zera
  if (a1.ok) { a1.release(); a1.release(); }
  assert.deepEqual(sem.stats(), { global: 2, accounts: { "acc-a": 1, "acc-b": 1, "acc-c": 1 } });
  if (a2.ok) a2.release();
  if (b1.ok) b1.release();
  assert.deepEqual(sem.stats(), { global: 0, accounts: {} });

  // Semáforo padrão ficou limpo após todos os testes HTTP
  assert.deepEqual(defaultWebhookSemaphore.stats(), { global: 0, accounts: {} });

  // Extração de chaves de conta no Cloud
  assert.deepEqual(cloudAccountKeys({}, [{ account: "p1" }, { account: "p1" }, { account: "p2" }]), ["cloud:p1", "cloud:p2"]);
  assert.deepEqual(cloudAccountKeys({ entry: [{ id: "waba-1" }] }, []), ["cloud:waba-1"]);
  assert.deepEqual(cloudAccountKeys({ entry: [] }, []), ["cloud:unknown"]);
});
