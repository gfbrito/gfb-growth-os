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
  const server = app.listen(0, "127.0.0.1");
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

test("limite de recusas por numberId (429) funciona com chave ligada mesmo mudando o IP, e fica inativo com chave desligada", async () => {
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
    const badEvogo = (id: string, ip: string) =>
      fetch(`${srv.baseUrl}/api/webhooks/whatsapp/evogo/${id}/${"a".repeat(43)}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": ip },
        body: "{}",
      });
    const badEvo = (id: string, ip: string) =>
      fetch(`${srv.baseUrl}/api/webhooks/whatsapp/evolution/${id}/${"a".repeat(43)}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": ip, "x-webhook-secret": "errado" },
        body: "{}",
      });

    // Chave desligada: 61 recusas de IPs distintos no mesmo numberId -> todas 401
    delete process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED;
    for (let i = 1; i <= 61; i++) {
      assert.equal((await badEvogo("num-off", `10.1.0.${i}`)).status, 401);
    }

    // Chave ligada: 60 recusas de IPs distintos no mesmo numberId -> 61ª recebe 429; outro numberId recebe 401
    process.env.WHATSAPP_WEBHOOK_LIMITS_ENABLED = "1";
    for (let i = 1; i <= 60; i++) {
      assert.equal((await badEvogo("num-evogo-on", `10.2.0.${i}`)).status, 401);
    }
    const limitedEvogo = await badEvogo("num-evogo-on", "10.2.0.61");
    assert.equal(limitedEvogo.status, 429);
    assert.ok(limitedEvogo.headers.get("retry-after"));
    assert.equal((await badEvogo("num-evogo-outro", "10.2.0.62")).status, 401);

    for (let i = 1; i <= 60; i++) {
      assert.equal((await badEvo("num-evo-on", `10.3.0.${i}`)).status, 401);
    }
    const limitedEvo = await badEvo("num-evo-on", "10.3.0.61");
    assert.equal(limitedEvo.status, 429);
    assert.ok(limitedEvo.headers.get("retry-after"));
    assert.equal((await badEvo("num-evo-outro", "10.3.0.62")).status, 401);
  } finally {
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
