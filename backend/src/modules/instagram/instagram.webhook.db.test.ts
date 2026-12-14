/**
 * Rota do webhook do Instagram com banco (IG.2r): evento e itens numa transação, sem duplicar.
 * IG.4a-c: SAIR no Direct grava a supressão e cancela as execuções abertas do contato na mesma transação.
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
const CHAVE = Buffer.alloc(32, 9).toString("base64");
process.env.APP_ENCRYPTION_KEY = CHAVE;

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
  const pre = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM automation_runs WHERE client_id LIKE ${pre}`;
  await p.$executeRaw`UPDATE automation_flows SET draft_version_id = NULL, current_version_id = NULL WHERE client_id LIKE ${pre}`;
  await p.$executeRaw`DELETE FROM automation_flow_versions WHERE client_id LIKE ${pre}`;
  await p.$executeRaw`DELETE FROM automation_flows WHERE client_id LIKE ${pre}`;
  await p.$executeRaw`DELETE FROM channel_contacts WHERE client_id LIKE ${pre}`;
  await p.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`ALTER TABLE contact_suppressions DISABLE TRIGGER contact_suppressions_no_delete`);
    await tx.$executeRaw`DELETE FROM contact_suppressions WHERE organization_id LIKE ${pre}`;
    await tx.$executeRawUnsafe(`ALTER TABLE contact_suppressions ENABLE TRIGGER contact_suppressions_no_delete`);
  });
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

// IG.4a-c: descadastro e cancelamento.

let seq = 0;
const novoId = (t: string) => `${f!.prefixo}-${t}-${++seq}`;
const IGSID = "900001";

async function contaMestre(ext: string, orgId: string): Promise<string> {
  const p = await db();
  const id = `${f!.prefixo}-ca-${ext}`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${id}, 'instagram', ${ext}, NULL, ${orgId}, 'MASTER', 'instagram', 'instagram')`;
  return id;
}

/** Contato com execução esperando (passo de espera) e passo aguardando, mais um passo feito. */
async function execucaoAberta(cli: { id: string; [k: string]: any }, contaId: string, ext = IGSID) {
  const p = await db();
  const org = cli.organizationId;
  const cc = novoId("cc");
  await p.$executeRaw`INSERT INTO channel_contacts (id, channel_account_id, client_id, organization_id, channel, external_id, updated_at)
    VALUES (${cc}, ${contaId}, ${cli.id}, ${org}, 'instagram', ${ext}, now())`;
  const fl = novoId("fl");
  await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, name, status, updated_at)
    VALUES (${fl}, ${cli.id}, ${org}, 'Fluxo', 'no_ar', now())`;
  const fv = novoId("fv");
  await p.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash)
    VALUES (${fv}, ${fl}, ${cli.id}, ${org}, 1, 1, '{"nodes":[]}'::jsonb, 'h')`;
  const run = novoId("run");
  await p.$executeRaw`INSERT INTO automation_runs (id, client_id, organization_id, flow_id, flow_version_id, channel_account_id, channel_contact_id, status, next_run_at, updated_at)
    VALUES (${run}, ${cli.id}, ${org}, ${fl}, ${fv}, ${contaId}, ${cc}, 'esperando', now() + interval '1 hour', now())`;
  await p.$executeRaw`INSERT INTO automation_run_steps (run_id, client_id, organization_id, node_id, passagem, idempotency_key, state, done_at, updated_at)
    VALUES (${run}, ${cli.id}, ${org}, 'n1', 1, ${novoId("k")}, 'feito', now(), now())`;
  await p.$executeRaw`INSERT INTO automation_run_steps (run_id, client_id, organization_id, node_id, passagem, idempotency_key, state, updated_at)
    VALUES (${run}, ${cli.id}, ${org}, 'espera', 1, ${novoId("k")}, 'aguardando', now())`;
  return run;
}

async function estado(run: string) {
  const p = await db();
  const [r] = await p.$queryRaw<Array<{ status: string; reason: string | null; finished: boolean }>>`
    SELECT status, reason, finished_at IS NOT NULL AS finished FROM automation_runs WHERE id = ${run}`;
  const passos = await p.$queryRaw<Array<{ node_id: string; state: string }>>`
    SELECT node_id, state FROM automation_run_steps WHERE run_id = ${run} ORDER BY node_id`;
  return { ...r, passos: passos.map((x) => `${x.node_id}:${x.state}`) };
}

async function supressoes(orgId: string) {
  const p = await db();
  return p.$queryRaw<Array<{ scope: string; client_id: string | null; contact_hash: string; state: string; origin: string; source_item_id: bigint | null }>>`
    SELECT scope, client_id, contact_hash, state, origin, source_item_id FROM contact_suppressions WHERE organization_id = ${orgId} ORDER BY created_at`;
}

async function postar(entry: unknown[]): Promise<number> {
  const app = await startApp();
  try {
    return (await post(app.base, entry)).status;
  } finally {
    await app.close();
  }
}

test("Direct SAIR: 1 supressão pending_review com hash; execução em espera cancelada; outro cliente intacto", { skip }, async () => {
  const { contactHash } = await import("../channels/suppressions.js");
  const cli = await f!.cliente();
  const outro = await f!.cliente();
  const ext = novaConta();
  const extOutro = novaConta();
  const caId = await conta(ext, cli);
  const caOutro = await conta(extOutro, outro);
  const run = await execucaoAberta(cli, caId);
  const runOutro = await execucaoAberta(outro, caOutro);

  assert.equal(await postar([{ id: ext, time: TS, messaging: [dm(ext, "sair1", "SAIR")] }]), 200);

  const [item] = await itens(ext);
  const p = await db();
  const [{ id: itemId }] = await p.$queryRaw<Array<{ id: bigint }>>`SELECT id FROM inbound_items WHERE external_account_id = ${ext}`;
  assert.equal(item.optout_candidate, true);
  const sup = await supressoes(cli.organizationId);
  assert.deepEqual(sup, [{ scope: "client", client_id: cli.id, contact_hash: contactHash("instagram", IGSID), state: "pending_review", origin: "mensagem", source_item_id: itemId }]);
  assert.ok(!JSON.stringify(sup, (_k, v) => (typeof v === "bigint" ? String(v) : v)).includes(IGSID), "IGSID em claro");
  assert.deepEqual(await estado(run), { status: "cancelada", reason: "descadastro", finished: true, passos: ["espera:cancelado", "n1:feito"] });
  assert.deepEqual(await estado(runOutro), { status: "esperando", reason: null, finished: false, passos: ["espera:aguardando", "n1:feito"] });
  assert.equal((await supressoes(outro.organizationId)).length, 0);
});

test("mesmo POST de SAIR 3 vezes: 1 supressão", { skip }, async () => {
  const cli = await f!.cliente();
  const ext = novaConta();
  await conta(ext, cli);
  const entry = [{ id: ext, time: TS, messaging: [dm(ext, "sair3", "SAIR")] }];
  for (let i = 0; i < 3; i++) assert.equal(await postar(entry), 200);
  assert.equal((await supressoes(cli.organizationId)).length, 1);
});

test("botão Sair: origem botao", { skip }, async () => {
  const cli = await f!.cliente();
  const ext = novaConta();
  await conta(ext, cli);
  const botao = { sender: { id: IGSID }, recipient: { id: ext }, timestamp: TS, postback: { mid: "pb1", title: "Sair", payload: "X" } };
  assert.equal(await postar([{ id: ext, time: TS, messaging: [botao] }]), 200);
  assert.deepEqual((await supressoes(cli.organizationId)).map((s) => s.origin), ["botao"]);
});

test("comentário SAIR: zero supressões e nenhuma execução cancelada", { skip }, async () => {
  const cli = await f!.cliente();
  const ext = novaConta();
  const caId = await conta(ext, cli);
  const run = await execucaoAberta(cli, caId, "900002");
  const comentario = { field: "comments", value: { id: "17890009", text: "SAIR", from: { id: "900002", username: "x" }, media: { id: "1790" } } };
  assert.equal(await postar([{ id: ext, time: Math.floor(TS / 1000), changes: [comentario] }]), 200);
  assert.equal((await itens(ext)).length, 1);
  assert.equal((await supressoes(cli.organizationId)).length, 0);
  assert.equal((await estado(run)).status, "esperando");
});

test("número mestre: supressão de escopo organização", { skip }, async () => {
  const cli = await f!.cliente();
  const ext = novaConta();
  await contaMestre(ext, cli.organizationId);
  assert.equal(await postar([{ id: ext, time: TS, messaging: [dm(ext, "sairm", "parar")] }]), 200);
  const sup = await supressoes(cli.organizationId);
  assert.deepEqual(sup.map((s) => [s.scope, s.client_id, s.state]), [["organization", null, "pending_review"]]);
});

test("conta desconhecida ou de outro app: SAIR não grava supressão", { skip }, async () => {
  const cli = await f!.cliente();
  const ext = novaConta();
  const extOutroApp = novaConta();
  await conta(extOutroApp, cli, "gfb");
  assert.equal(await postar([{ id: ext, time: TS, messaging: [dm(ext, "sairx", "SAIR")] }, { id: extOutroApp, time: TS, messaging: [dm(extOutroApp, "sairy", "SAIR")] }]), 200);
  assert.equal((await supressoes(cli.organizationId)).length, 0);
  const p = await db();
  const [r] = await p.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM contact_suppressions WHERE source_item_id IN (
    SELECT id FROM inbound_items WHERE external_account_id IN (${ext}, ${extOutroApp}))`;
  assert.equal(r.n, 0);
});

test("erro na gravação da supressão (sem chave do hash): 500 e tudo desfeito", { skip }, async () => {
  const cli = await f!.cliente();
  const ext = novaConta();
  const caId = await conta(ext, cli);
  const run = await execucaoAberta(cli, caId);
  delete process.env.APP_ENCRYPTION_KEY;
  try {
    assert.equal(await postar([{ id: ext, time: TS, messaging: [dm(ext, "oi0", "oi"), dm(ext, "sairE", "SAIR")] }]), 500);
  } finally {
    process.env.APP_ENCRYPTION_KEY = CHAVE;
  }
  assert.equal((await itens(ext)).length, 0);
  assert.equal(await eventos(ext), 0);
  assert.equal((await supressoes(cli.organizationId)).length, 0);
  assert.deepEqual(await estado(run), { status: "esperando", reason: null, finished: false, passos: ["espera:aguardando", "n1:feito"] });
  // A Meta reenvia com a chave de volta: grava e cancela.
  assert.equal(await postar([{ id: ext, time: TS, messaging: [dm(ext, "oi0", "oi"), dm(ext, "sairE", "SAIR")] }]), 200);
  assert.equal((await supressoes(cli.organizationId)).length, 1);
  assert.equal((await estado(run)).status, "cancelada");
});
