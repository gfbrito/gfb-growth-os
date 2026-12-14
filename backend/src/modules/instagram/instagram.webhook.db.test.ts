/**
 * Rota do webhook do Instagram com banco (IG.2r): evento e itens numa transação, sem duplicar.
 * Só SQL cru: o cliente Prisma gerado é compartilhado e pode não ter as tabelas.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/modules/instagram/instagram.webhook.db.test.ts
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomInt } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const SECRET = "segredo-de-teste-instagram-db";
process.env.META_APP_SECRET_INSTAGRAM = SECRET;

const f = enabled ? novaFabrica() : null;
const contas: string[] = [];

type Prisma = (typeof import("../../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}

/** Conta numérica nova (o webhook só aceita id numérico). */
function novaConta(): string {
  const id = `99${Date.now()}${randomInt(100000, 999999)}`;
  contas.push(id);
  return id;
}

after(async () => {
  if (!f) return;
  const p = await db();
  await p.$executeRaw`DELETE FROM inbound_items WHERE external_account_id = ANY(${contas})`;
  await p.$executeRaw`DELETE FROM inbound_events WHERE body->'entry'->0->>'id' = ANY(${contas})`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE external_id = ANY(${contas})`;
  await f.limpar();
  await p.$disconnect();
});

async function conta(ext: string, cli: { id: string; [k: string]: any }, metaAppKey = "instagram"): Promise<string> {
  const p = await db();
  const id = `${f!.prefixo}-ca-${ext}`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${id}, 'instagram', ${ext}, ${cli.id}, ${cli.organizationId}, 'CLIENT', ${metaAppKey}, 'instagram')`;
  return id;
}

async function startApp() {
  const { createInstagramRouter, instagramDeps, INSTAGRAM_PATH } = await import("./instagram.webhook.js");
  const { keepRawBodyForWebhooks } = await import("../../middlewares/bodyPolicy.js");
  const app = express();
  app.use(INSTAGRAM_PATH, express.json({ limit: "2mb", verify: keepRawBodyForWebhooks }));
  app.use(createInstagramRouter(instagramDeps()));
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}${INSTAGRAM_PATH}`;
  return { base, close: () => new Promise<void>((r) => server.close(() => r())) };
}

const TS = 1765713600000;
const dm = (conta: string, mid: string, text = "oi") => ({ sender: { id: "900001" }, recipient: { id: conta }, timestamp: TS, message: { mid, text } });

function post(url: string, entry: unknown[]) {
  const body = JSON.stringify({ object: "instagram", entry });
  const sig = "sha256=" + createHmac("sha256", SECRET).update(body).digest("hex");
  return fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": sig }, body });
}

async function itens(ext: string) {
  const p = await db();
  return p.$queryRaw<Array<{ dedupe_key: string; client_id: string | null; organization_id: string | null; scope: string; state: string; channel_account_id: string | null; optout_candidate: boolean; event_id: bigint | null; meta_app_key: string | null; kind: string }>>`
    SELECT dedupe_key, client_id, organization_id, scope, state, channel_account_id, optout_candidate, event_id, meta_app_key, kind
    FROM inbound_items WHERE channel = 'instagram' AND external_account_id = ${ext} ORDER BY id`;
}

async function eventos(ext: string): Promise<number> {
  const p = await db();
  const [r] = await p.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM inbound_events WHERE body->'entry'->0->>'id' = ${ext}`;
  return r.n;
}

test("o mesmo POST 3 vezes: 1 evento e N itens; reenvio não deixa evento sem item", { skip }, async () => {
  const cli = await f!.cliente();
  const ext = novaConta();
  const caId = await conta(ext, cli);
  const app = await startApp();
  try {
    const entry = [{ id: ext, time: TS, messaging: [dm(ext, "m1", "SAIR"), dm(ext, "m2"), dm(ext, "m3")] }];
    for (let i = 0; i < 3; i++) assert.equal((await post(app.base, entry)).status, 200);
  } finally {
    await app.close();
  }
  const rows = await itens(ext);
  assert.equal(rows.length, 3);
  assert.equal(await eventos(ext), 1);
  assert.equal(new Set(rows.map((r) => String(r.event_id))).size, 1);
  assert.deepEqual(rows.map((r) => [r.dedupe_key, r.client_id, r.scope, r.state, r.channel_account_id, r.optout_candidate, r.meta_app_key]), [
    ["message:m1", cli.id, "CLIENT", "recebido", caId, true, "instagram"],
    ["message:m2", cli.id, "CLIENT", "recebido", caId, false, "instagram"],
    ["message:m3", cli.id, "CLIENT", "recebido", caId, false, "instagram"],
  ]);
});

test("conta desconhecida: item ignorado, scope UNKNOWN, client_id nulo", { skip }, async () => {
  const ext = novaConta();
  const app = await startApp();
  try {
    assert.equal((await post(app.base, [{ id: ext, time: TS, messaging: [dm(ext, "mx")] }])).status, 200);
  } finally {
    await app.close();
  }
  const [r] = await itens(ext);
  assert.deepEqual([r.scope, r.state, r.client_id, r.organization_id, r.channel_account_id], ["UNKNOWN", "ignorado", null, null, null]);
});

test("conta de outro app: item ignorado com o dono anotado", { skip }, async () => {
  const cli = await f!.cliente();
  const ext = novaConta();
  await conta(ext, cli, "gfb");
  const app = await startApp();
  try {
    assert.equal((await post(app.base, [{ id: ext, time: TS, messaging: [dm(ext, "my")] }])).status, 200);
  } finally {
    await app.close();
  }
  const [r] = await itens(ext);
  assert.deepEqual([r.scope, r.state, r.client_id], ["CLIENT", "ignorado", cli.id]);
});

test("duas contas de clientes diferentes no mesmo POST; mesmo mid nas duas vira dois itens", { skip }, async () => {
  const a = await f!.cliente();
  const b = await f!.cliente();
  const extA = novaConta();
  const extB = novaConta();
  await conta(extA, a);
  await conta(extB, b);
  const app = await startApp();
  try {
    const entry = [
      { id: extA, time: TS, messaging: [dm(extA, "igual"), dm(extA, "so-a")] },
      { id: extB, time: TS, messaging: [dm(extB, "igual")] },
    ];
    assert.equal((await post(app.base, entry)).status, 200);
  } finally {
    await app.close();
  }
  const ra = await itens(extA);
  const rb = await itens(extB);
  assert.deepEqual(ra.map((r) => [r.dedupe_key, r.client_id]), [["message:igual", a.id], ["message:so-a", a.id]]);
  assert.deepEqual(rb.map((r) => [r.dedupe_key, r.client_id]), [["message:igual", b.id]]);
  const p = await db();
  const [x] = await p.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM inbound_items WHERE client_id = ${b.id} AND external_account_id <> ${extB}`;
  assert.equal(x.n, 0, "cliente B recebeu item de outra conta");
});

test("texto com \\u0000 grava (jsonb recusa o caractere)", { skip }, async () => {
  const ext = novaConta();
  const app = await startApp();
  try {
    assert.equal((await post(app.base, [{ id: ext, time: TS, messaging: [dm(ext, "nul", "a\u0000b")] }])).status, 200);
  } finally {
    await app.close();
  }
  assert.equal((await itens(ext)).length, 1);
  assert.equal(await eventos(ext), 1);
});

test("chave com \\u0000 e surrogate solto em chave e valor: 200 e evento gravado limpo", { skip }, async () => {
  const ext = novaConta();
  const app = await startApp();
  const msg = dm(ext, "veneno", "oi\ud800");
  Object.assign(msg.message, { "x\u0000y": 1, ["k\ud800"]: "v\udc00" });
  try {
    const r = await post(app.base, [{ id: ext, time: TS, messaging: [msg], "e\u0000": "\udbff" }]);
    assert.equal(r.status, 200);
  } finally {
    await app.close();
  }
  assert.equal((await itens(ext)).length, 1);
  assert.equal(await eventos(ext), 1);
  const p = await db();
  const [ev] = await p.$queryRaw<Array<{ body: any }>>`SELECT body FROM inbound_events WHERE body->'entry'->0->>'id' = ${ext}`;
  const e = ev.body.entry[0];
  assert.equal(e.e, "\ufffd");
  assert.deepEqual(e.messaging[0].message, { mid: "veneno", text: "oi\ufffd", xy: 1, "k\ufffd": "v\ufffd" });
});

test("p95 de 200 POSTs com fixture (medida, não trava)", { skip }, async () => {
  const cli = await f!.cliente();
  const ext = novaConta();
  await conta(ext, cli);
  const app = await startApp();
  const ms: number[] = [];
  try {
    for (let i = 0; i < 200; i++) {
      const t0 = performance.now();
      const r = await post(app.base, [{ id: ext, time: TS, messaging: [dm(ext, `p${i}`), dm(ext, `q${i}`)] }]);
      ms.push(performance.now() - t0);
      assert.equal(r.status, 200);
    }
  } finally {
    await app.close();
  }
  ms.sort((x, y) => x - y);
  const p95 = ms[Math.ceil(0.95 * ms.length) - 1];
  console.log(`IG.2r p95 de 200 POSTs: ${p95.toFixed(1)} ms (mediana ${ms[100].toFixed(1)} ms)`);
  assert.equal((await itens(ext)).length, 400);
});
