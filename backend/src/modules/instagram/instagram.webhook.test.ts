/**
 * Rota do webhook do Instagram (IG.2r): HMAC com _PREV, divisão do corpo e gravação antes do 200.
 * Sem banco e sem rede: deps falsos.
 *   cd backend && node --import tsx --test src/modules/instagram/instagram.webhook.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { createInstagramRouter, splitInstagramBody, cleanForPg, INSTAGRAM_PATH } = await import("./instagram.webhook.js");
const { keepRawBodyForWebhooks } = await import("../../middlewares/bodyPolicy.js");

const SECRET = "segredo-de-teste-instagram";
const PREV = "segredo-anterior-instagram";
const LEADGEN_SECRET = "segredo-de-teste-leadgen";
const CONTA_A = "17841400000000001";
const CONTA_B = "17841400000000002";
const TS = 1765713600000;
const realFetch = globalThis.fetch;

function sign(body: string, secret = SECRET): string {
  return "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
}

const dm = (mid: string, text: string, conta = CONTA_A, extra: Record<string, unknown> = {}) => ({
  sender: { id: "900001" },
  recipient: { id: conta },
  timestamp: TS,
  message: { mid, text, ...extra },
});
const comment = (id: string, text: string) => ({ field: "comments", value: { id, text, from: { id: "900002", username: "fulano" }, media: { id: "1790" } } });
const corpo = (entry: unknown[]) => JSON.stringify({ object: "instagram", entry });

interface Opts {
  secrets?: Array<string | null | undefined>;
  verifyToken?: string;
  accounts?: any[];
  saveThrows?: boolean;
  descadastros?: any[];
}

function fakeDeps(o: Opts = {}) {
  const calls = { find: [] as string[][], saves: [] as any[], logs: [] as any[], msgs: [] as string[] };
  const deps = {
    getSecrets: () => o.secrets ?? [SECRET, PREV],
    getVerifyToken: () => o.verifyToken,
    findAccounts: async (ids: string[]) => {
      calls.find.push(ids);
      return o.accounts ?? [{ id: "ca1", external_id: CONTA_A, client_id: "c1", organization_id: "o1", scope: "CLIENT", meta_app_key: "instagram" }];
    },
    save: async (ev: any) => {
      calls.saves.push(ev);
      if (o.saveThrows) throw new Error("conexão caiu");
      return { novos: ev.items.length, descadastros: o.descadastros };
    },
    log: {
      info: (x: any, m: string) => void (calls.logs.push(x), calls.msgs.push(m)),
      warn: (x: any) => void calls.logs.push(x),
      error: (x: any) => void calls.logs.push(x),
    },
  };
  return { deps, calls };
}

async function withApp(o: Opts, fn: (base: string, calls: ReturnType<typeof fakeDeps>["calls"]) => Promise<void>) {
  const { deps, calls } = fakeDeps(o);
  const app = express();
  app.use(INSTAGRAM_PATH, express.json({ limit: "2mb", verify: keepRawBodyForWebhooks }));
  app.use(createInstagramRouter(deps as any));
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}${INSTAGRAM_PATH}`;
  try {
    await fn(base, calls);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
}

function post(url: string, body: string, sig?: string) {
  return realFetch(url, { method: "POST", headers: { "content-type": "application/json", ...(sig ? { "x-hub-signature-256": sig } : {}) }, body });
}

const deps0 = (c: { find: unknown[]; saves: unknown[] }) => c.find.length + c.saves.length;

test("assinatura errada, ausente ou do app leadgen: 401 e nenhuma chamada aos deps", async () => {
  await withApp({}, async (base, calls) => {
    const b = corpo([{ id: CONTA_A, time: TS, messaging: [dm("m1", "oi")] }]);
    assert.equal((await post(base, b, sign(b, "errado"))).status, 401);
    assert.equal((await post(base, b)).status, 401);
    assert.equal((await post(base, b, sign(b, LEADGEN_SECRET))).status, 401);
    assert.equal(deps0(calls), 0);
  });
});

test("assinado com o _PREV passa; nenhum segredo preenchido dá 401", async () => {
  const b = corpo([{ id: CONTA_A, time: TS, messaging: [dm("m1", "oi")] }]);
  await withApp({}, async (base) => {
    assert.equal((await post(base, b, sign(b, PREV))).status, 200);
  });
  await withApp({ secrets: ["", undefined] }, async (base, calls) => {
    assert.equal((await post(base, b, sign(b, ""))).status, 401);
    assert.equal(deps0(calls), 0);
  });
});

test("GET: token certo devolve o challenge; errado 403; token vazio no env 403", async () => {
  await withApp({ verifyToken: "tok-certo" }, async (base) => {
    const ok = await realFetch(`${base}?hub.mode=subscribe&hub.verify_token=tok-certo&hub.challenge=12345`);
    assert.equal(ok.status, 200);
    assert.equal(await ok.text(), "12345");
    assert.equal((await realFetch(`${base}?hub.mode=subscribe&hub.verify_token=tok-errado&hub.challenge=12345`)).status, 403);
    assert.equal((await realFetch(`${base}?hub.mode=unsubscribe&hub.verify_token=tok-certo&hub.challenge=12345`)).status, 403);
    assert.equal((await realFetch(`${base}?hub.mode=subscribe&hub.verify_token=tok-certo&hub.challenge=%3Cscript%3E`)).status, 400);
  });
  await withApp({ verifyToken: "" }, async (base) => {
    assert.equal((await realFetch(`${base}?hub.mode=subscribe&hub.verify_token=&hub.challenge=12345`)).status, 403);
    assert.equal((await realFetch(`${base}?hub.mode=subscribe&hub.challenge=12345`)).status, 403);
  });
});

test("object diferente de instagram: 400 sem gravar", async () => {
  await withApp({}, async (base, calls) => {
    const b = JSON.stringify({ object: "page", entry: [{ id: CONTA_A, time: TS, messaging: [dm("m1", "oi")] }] });
    assert.equal((await post(base, b, sign(b))).status, 400);
    assert.equal(calls.saves.length, 0);
  });
});

test("SAIR e 2 mensagens no Direct: 3 itens, 1 optout, sem rede; comentário SAIR não conta", async () => {
  let redes = 0;
  globalThis.fetch = (async () => {
    redes++;
    throw new Error("rede proibida no webhook");
  }) as typeof fetch;
  try {
    await withApp({}, async (base, calls) => {
      const b = corpo([{ id: CONTA_A, time: TS, messaging: [dm("m1", "SAIR"), dm("m2", "oi"), dm("m3", "quero sair daqui")] }]);
      const r = await post(base, b, sign(b));
      assert.equal(r.status, 200);
      assert.deepEqual(await r.json(), { ok: true });
      const itens = calls.saves[0].items;
      assert.equal(itens.length, 3);
      assert.deepEqual(itens.map((i: any) => i.optoutCandidate), [true, false, false]);
      assert.deepEqual(itens.map((i: any) => i.dedupeKey), ["message:m1", "message:m2", "message:m3"]);
      assert.equal(itens[0].scope, "CLIENT");
      assert.equal(itens[0].clientId, "c1");
      assert.equal(itens[0].senderExternalId, "900001");
      assert.equal(itens[0].providerAt.getTime(), TS);
      assert.equal(calls.find.length, 1);

      const c = corpo([{ id: CONTA_A, time: Math.floor(TS / 1000), changes: [comment("17890001", "SAIR")] }]);
      assert.equal((await post(base, c, sign(c))).status, 200);
      const ci = calls.saves[1].items[0];
      assert.equal(ci.kind, "comment");
      assert.equal(ci.optoutCandidate, false);
      assert.equal(ci.senderExternalId, "900002");
      assert.equal(ci.providerAt.getTime(), Math.floor(TS / 1000) * 1000);
    });
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(redes, 0);
});

test("botão e resposta a Story com SAIR contam; eco nunca", () => {
  const { items } = splitInstagramBody({
    object: "instagram",
    entry: [
      {
        id: CONTA_A,
        time: TS,
        messaging: [
          { sender: { id: "900001" }, recipient: { id: CONTA_A }, timestamp: TS, postback: { mid: "p1", title: "Sair", payload: "X" } },
          dm("m4", "pare", CONTA_A, { reply_to: { story: { id: "s1", url: "https://x" } } }),
          { sender: { id: CONTA_A }, recipient: { id: "900001" }, timestamp: TS, message: { mid: "m5", text: "SAIR", is_echo: true } },
          { sender: { id: "900001" }, recipient: { id: CONTA_A }, timestamp: TS, reaction: { mid: "m5", action: "react", reaction: "love" } },
          { sender: { id: "900001" }, recipient: { id: CONTA_A }, timestamp: TS, read: { mid: "m5" } },
        ],
      },
    ],
  });
  assert.deepEqual(
    items.map((i) => [i.kind, i.dedupeKey, i.optoutCandidate, i.senderExternalId]),
    [
      ["postback", "postback:p1", true, "900001"],
      ["message", "message:m4", true, "900001"],
      ["echo", "echo:m5", false, "900001"],
      ["reaction", "reaction:m5:react", false, "900001"],
      ["read", "read:m5", false, "900001"],
    ]
  );
});

test("3 entradas com a do meio malformada: 2 itens gravados, 200, invalidos 1", async () => {
  await withApp({}, async (base, calls) => {
    const b = corpo([
      { id: CONTA_A, time: TS, messaging: [dm("m1", "oi")] },
      { time: TS, messaging: [dm("m2", "sem entry.id")] },
      { id: CONTA_A, time: TS, changes: [comment("17890002", "legal")] },
    ]);
    const r = await post(base, b, sign(b));
    assert.equal(r.status, 200);
    assert.equal(calls.saves[0].items.length, 2);
    const log = calls.logs.find((l) => l.tipo === "instagram_webhook");
    assert.equal(log.invalidos, 1);
    assert.equal(log.itens, 2);
  });
});

test("item veneno: sem id e sem hora, tipo estranho, campo com lixo não derrubam os outros", () => {
  const { items, invalidos } = splitInstagramBody({
    object: "instagram",
    entry: [
      { id: CONTA_A, messaging: [{ sender: { id: "1" }, recipient: { id: CONTA_A }, referral: { ref: "x" } }] },
      { id: CONTA_A, time: TS, messaging: [{ sender: { id: "1" }, recipient: { id: CONTA_A }, timestamp: TS, coisa_nova: {} }] },
      { id: CONTA_A, time: TS, changes: [{ field: "Campo Estranho!", value: { id: "1" } }, { field: "comments", value: null }] },
      { id: { x: 1 }, time: TS, messaging: [dm("m1", "oi")] },
      { id: CONTA_A, time: TS, messaging: "lixo" },
      "lixo",
      { id: CONTA_A, time: TS, messaging: [dm("m9", "ok")] },
    ],
  });
  assert.deepEqual(items.map((i) => i.dedupeKey), ["message:m9"]);
  assert.equal(invalidos, 7);
});

test("dono: CLIENT, MASTER, sem conta, app diferente e AGENCY_SHARED", async () => {
  const accounts = [
    { id: "ca1", external_id: CONTA_A, client_id: "c1", organization_id: "o1", scope: "CLIENT", meta_app_key: "instagram" },
    { id: "ca2", external_id: "17841400000000003", client_id: null, organization_id: "o9", scope: "MASTER", meta_app_key: "instagram" },
    { id: "ca3", external_id: "17841400000000004", client_id: "c4", organization_id: "o4", scope: "CLIENT", meta_app_key: "gfb" },
    { id: "ca5", external_id: "17841400000000005", client_id: "c5", organization_id: "o5", scope: "AGENCY_SHARED", meta_app_key: "instagram" },
  ];
  await withApp({ accounts }, async (base, calls) => {
    const ids = [CONTA_A, "17841400000000003", CONTA_B, "17841400000000004", "17841400000000005"];
    const b = corpo(ids.map((id, n) => ({ id, time: TS, messaging: [dm(`m${n}`, "oi", id)] })));
    assert.equal((await post(base, b, sign(b))).status, 200);
    assert.deepEqual(calls.find, [ids]);
    const got = calls.saves[0].items.map((i: any) => [i.externalAccountId, i.scope, i.state, i.clientId, i.organizationId, i.channelAccountId]);
    assert.deepEqual(got, [
      [CONTA_A, "CLIENT", "recebido", "c1", "o1", "ca1"],
      ["17841400000000003", "MASTER", "recebido", null, "o9", "ca2"],
      [CONTA_B, "UNKNOWN", "ignorado", null, null, null],
      ["17841400000000004", "CLIENT", "ignorado", "c4", "o4", "ca3"],
      ["17841400000000005", "UNKNOWN", "ignorado", null, "o5", "ca5"],
    ]);
    const log = calls.logs.find((l) => l.tipo === "instagram_webhook");
    assert.equal(log.sem_dono, 1);
    assert.equal(log.ignorados, 2);
  });
});

test("gravação que lança: 500 e log sem corpo", async () => {
  await withApp({ saveThrows: true }, async (base, calls) => {
    const b = corpo([{ id: CONTA_A, time: TS, messaging: [dm("m1", "texto secreto do seguidor")] }]);
    const r = await post(base, b, sign(b));
    assert.equal(r.status, 500);
    const flat = JSON.stringify(calls.logs);
    assert.ok(calls.logs.some((l) => l.tipo === "instagram_webhook_falha_gravacao"));
    assert.ok(!flat.includes("texto secreto"), "texto no log");
    assert.ok(!flat.includes("900001"), "id do remetente no log");
    assert.ok(!flat.includes("conexão caiu"), "mensagem do erro no log");
  });
});

test("log por POST: só contagens, sem texto nem remetente", async () => {
  await withApp({}, async (base, calls) => {
    const b = corpo([{ id: CONTA_A, time: TS, messaging: [dm("m1", "texto secreto do seguidor")] }]);
    await post(base, b, sign(b));
    const log = calls.logs.find((l) => l.tipo === "instagram_webhook");
    assert.deepEqual(Object.keys(log).sort(), ["ignorados", "invalidos", "itens", "ms", "novos", "repetidos", "sem_dono", "tipo"]);
    assert.equal(log.novos, 1);
    assert.equal(log.repetidos, 0);
    assert.ok(!JSON.stringify(calls.logs).includes("texto secreto"));
  });
});

test("cleanForPg: tira \\u0000 e troca surrogate solto em chave e valor, em array e objeto aninhado", () => {
  const par = "\ud83d\ude00";
  const out = cleanForPg({
    "a\u0000b": "x\u0000y",
    ["k\ud800"]: ["v\udc00", 1, null, true, { ["\udfff" + "z"]: "fim\ud83d" }],
    ok: par,
    n: 2,
  });
  assert.deepEqual(out, {
    ab: "xy",
    "k\ufffd": ["v\ufffd", 1, null, true, { "\ufffdz": "fim\ufffd" }],
    ok: par,
    n: 2,
  });
  assert.equal(cleanForPg("a\ud800\ud800\udc00"), "a\ufffd" + "\ud800\udc00");
  assert.equal(cleanForPg(null), null);
  // __proto__ do JSON.parse segue como chave própria, sem mexer no protótipo.
  const p = cleanForPg(JSON.parse('{"__proto__":{"x\\u0000":1}}')) as Record<string, unknown>;
  assert.equal(Object.getPrototypeOf(p), Object.prototype);
  assert.deepEqual(Object.getOwnPropertyDescriptor(p, "__proto__")?.value, { x: 1 });
});

test("descadastro gravado: um log por item, só id e contagens, sem IGSID nem hash", async () => {
  const hash = "a".repeat(64);
  const descadastros = [{ itemId: "42", supressaoNova: true, execucoes: 1, passos: 2 }];
  await withApp({ descadastros }, async (base, calls) => {
    const b = corpo([{ id: CONTA_A, time: TS, messaging: [dm("m1", "SAIR")] }]);
    assert.equal((await post(base, b, sign(b))).status, 200);
    const logs = calls.logs.filter((l) => l.tipo === "instagram_descadastro");
    assert.ok(calls.msgs.includes("Entrada: descadastro gravado"));
    assert.deepEqual(logs, [{ tipo: "instagram_descadastro", item_id: "42", supressao_nova: true, execucoes_canceladas: 1, passos_cancelados: 2 }]);
    const flat = JSON.stringify(calls.logs);
    assert.ok(!flat.includes("900001") && !flat.includes(hash) && !flat.includes("SAIR"));
  });
});
