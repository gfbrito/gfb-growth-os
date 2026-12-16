/**
 * IG.6b-c com banco: deauthorize cancela as linhas abertas da conta, fecha os passos, marca o token
 * inválido, pausa os fluxos e avisa 1 vez. Pula sem ALLOW_DB_TESTS=1.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";
import { stepKey } from "../automations/stepKey.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const CHAVE = "IG_CONNECTION_PAUSE_ENABLED";
const CHAVE_ROTA = "IG_DEAUTHORIZE_ENABLED";
const SECRET = "segredo-de-teste-deauth";
let f: ReturnType<typeof novaFabrica> | undefined;
let seq = 0;

async function db() {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}

after(async () => {
  if (!enabled || !f) return;
  const p = await db();
  const like = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM instagram_outbox WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_runs WHERE client_id LIKE ${like}`;
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = NULL WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_flow_versions WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_flows WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM channel_contacts WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM organic_stores WHERE client_id LIKE ${like}`;
  await f.limpar().catch(() => {});
  await p.$disconnect();
});

const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
function assinar(userId: string): string {
  const payload = b64u(JSON.stringify({ algorithm: "HMAC-SHA256", issued_at: Math.floor(Date.now() / 1000), user_id: userId }));
  return `${b64u(createHmac("sha256", SECRET).update(payload).digest())}.${payload}`;
}

interface Cenario {
  cli: { id: string; organizationId: string };
  conta: string;
  flow: string;
  linhas: Array<{ outbox: string; step: string; run: string }>;
}

/** Conta com meta_user_id, fluxo no_ar e uma linha na fila por status pedido (cada uma com contato, execução e passo). */
async function cenario(metaUserId: string, statuses: string[], metaAppKey = "instagram"): Promise<Cenario> {
  const p = await db();
  f ??= novaFabrica(p as any);
  const cli = (await f.cliente()) as any;
  const n = ++seq;
  const conta = `${f.prefixo}-ca-${n}`;
  const ext = `178416000${String(n).padStart(6, "0")}`;
  const flow = `${f.prefixo}-fl-${n}`;
  const versao = `${flow}-v1`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type, meta_user_id)
    VALUES (${conta}, 'instagram', ${ext}, ${cli.id}, ${cli.organizationId}, 'CLIENT', ${metaAppKey}, 'facebook', ${metaUserId})`;
  await p.$executeRaw`INSERT INTO organic_stores (client_id, ig_user_id, data, updated_at, token_is_valid)
    VALUES (${cli.id}, ${ext}, '{}'::jsonb, now(), true)`;
  await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name, status)
    VALUES (${flow}, ${cli.id}, ${cli.organizationId}, ${conta}, 'fluxo', 'no_ar')`;
  await p.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash, published_at)
    VALUES (${versao}, ${flow}, ${cli.id}, ${cli.organizationId}, 1, 1, '{}'::jsonb, 'h1', now())`;
  const linhas: Cenario["linhas"] = [];
  for (const [i, st] of statuses.entries()) {
    const run = `${flow}-run-${i}`;
    const step = stepKey({ clientId: cli.id, runId: run, nodeId: "m1", passagem: 1 });
    const outbox = `${flow}-igo-${i}`;
    const fim = st === "SENT";
    // um contato por linha: o índice só deixa uma execução aberta por fluxo e contato
    const contato = `${f.prefixo}-ct-${n}-${i}`;
    await p.$executeRaw`INSERT INTO channel_contacts (id, channel_account_id, client_id, organization_id, channel, external_id, updated_at)
      VALUES (${contato}, ${conta}, ${cli.id}, ${cli.organizationId}, 'instagram', ${`178416999${String(n).padStart(6, "0")}${i}`}, now())`;
    await p.$executeRaw`INSERT INTO automation_runs (id, client_id, organization_id, flow_id, flow_version_id, channel_account_id, channel_contact_id, status)
      VALUES (${run}, ${cli.id}, ${cli.organizationId}, ${flow}, ${versao}, ${conta}, ${contato}, ${fim ? "concluida" : "aguardando"})`;
    await p.$executeRaw`INSERT INTO automation_run_steps (run_id, client_id, organization_id, node_id, passagem, idempotency_key, state)
      VALUES (${run}, ${cli.id}, ${cli.organizationId}, 'm1', 1, ${step}, ${fim ? "feito" : "aguardando"})`;
    await p.$executeRaw`INSERT INTO instagram_outbox (id, client_id, channel_account_id, channel_contact_id, source_type, source_id, comment_id, text, status, next_attempt_at, expires_at)
      VALUES (${outbox}, ${cli.id}, ${conta}, ${contato}, 'AUTOMATION', ${step}, ${`17990${n}${i}`}, 'oi', ${st}, now(), now() + interval '1 day')`;
    linhas.push({ outbox, step, run });
  }
  return { cli, conta, flow, linhas };
}

async function estado(c: Cenario) {
  const p = await db();
  const out = [];
  for (const l of c.linhas) {
    const [o] = await p.$queryRaw<Array<{ status: string; last_error: string | null }>>`SELECT status, last_error FROM instagram_outbox WHERE id = ${l.outbox}`;
    const [s] = await p.$queryRaw<Array<{ state: string }>>`SELECT state FROM automation_run_steps WHERE idempotency_key = ${l.step}`;
    const [r] = await p.$queryRaw<Array<{ status: string; reason: string | null }>>`SELECT status, reason FROM automation_runs WHERE id = ${l.run}`;
    out.push({ fila: o.status, erro: o.last_error, passo: s.state, execucao: r.status, razao: r.reason });
  }
  const [st] = await p.$queryRaw<Array<{ token_is_valid: boolean | null }>>`SELECT token_is_valid FROM organic_stores WHERE client_id = ${c.cli.id}`;
  const [fl] = await p.$queryRaw<Array<{ status: string }>>`SELECT status FROM automation_flows WHERE id = ${c.flow}`;
  const [ev] = await p.$queryRaw<Array<{ n: number; motivo: string | null }>>`
    SELECT count(*)::int AS n, max(motivo) AS motivo FROM governance_events WHERE client_id = ${c.cli.id}`;
  const [ca] = await p.$queryRaw<Array<{ status: string }>>`SELECT status FROM channel_accounts WHERE id = ${c.conta}`;
  return { linhas: out, token: st.token_is_valid, fluxo: fl.status, eventos: ev.n, motivo: ev.motivo, conta: ca.status };
}

async function servir(fn: (post: (userId: string) => Promise<Response>, avisos: string[]) => Promise<void>) {
  const { createDeauthorizeRouter, deauthorizeDeps } = await import("./deauthorize.webhook.js");
  const { notifyOwnersDisconnect, IG_DISCONNECT_DEDUP_MS } = await import("./igConnection.js");
  const { createDeduper } = await import("../ops/alertOps.js");
  const { requireApiAuth, setPublicIngestForTests } = await import("../../middlewares/auth.js");
  const bp = await import("../../middlewares/bodyPolicy.js");
  const avisos: string[] = [];
  const deduper = createDeduper(IG_DISCONNECT_DEDUP_MS);
  const deps = {
    ...deauthorizeDeps(),
    getSecrets: () => [SECRET],
    avisar: (cid: string, n: number) =>
      notifyOwnersDisconnect(cid, n, {
        deduper,
        alvo: async () => ({ ownerIds: ["dono"], nome: "Cliente" }),
        enviar: async () => void avisos.push(cid),
      }),
  };
  const app = express();
  app.use(bp.FORM_WEBHOOK_PATHS, express.urlencoded({ extended: false, limit: "100kb", verify: bp.keepRawBodyForWebhooks }));
  app.use(bp.rejectFormBodies);
  app.use(requireApiAuth);
  app.use(createDeauthorizeRouter(deps));
  setPublicIngestForTests("meta_webhooks");
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (userId: string) =>
    fetch(base + "/api/webhooks/meta/deauthorize", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "signed_request=" + encodeURIComponent(assinar(userId)),
    });
  try {
    await fn(post, avisos);
  } finally {
    setPublicIngestForTests(undefined);
    await new Promise((r) => server.close(r));
  }
}

test("deauthorize: cancela as abertas, fecha os passos, token inválido, pausa e avisa 1 vez; outro cliente intacto", { skip }, async () => {
  process.env[CHAVE_ROTA] = "1";
  process.env[CHAVE] = "1";
  const uid = `9${Date.now()}`;
  const a = await cenario(uid, ["PENDING", "PENDING", "SENT"]);
  const b = await cenario(`8${Date.now()}`, ["PENDING"]);
  const outroApp = await cenario(uid, ["PENDING"], "outro_app");
  const bAntes = await estado(b);
  const outroAntes = await estado(outroApp);

  try {
    await servir(async (post, avisos) => {
      const r = await post(uid);
      assert.equal(r.status, 200);
      assert.deepEqual(await r.json(), { ok: true });

      const depois = await estado(a);
      const aberta = { fila: "CANCELED", erro: "conta desconectada", passo: "falhou", execucao: "parada", razao: "conta desconectada" };
      assert.deepEqual(depois.linhas, [aberta, aberta, { fila: "SENT", erro: null, passo: "feito", execucao: "concluida", razao: null }]);
      assert.equal(depois.token, false);
      assert.equal(depois.fluxo, "pausada");
      assert.equal(depois.eventos, 1);
      assert.equal(depois.motivo, "conta desconectada: app removido pelo cliente");
      assert.equal(depois.conta, "active");
      assert.deepEqual(avisos, [a.cli.id]);

      // repetir o aviso não muda nada nem avisa de novo
      assert.equal((await post(uid)).status, 200);
      assert.deepEqual(await estado(a), depois);
      assert.deepEqual(avisos, [a.cli.id]);

      assert.deepEqual(await estado(b), bAntes);
      assert.deepEqual(await estado(outroApp), outroAntes);
    });
  } finally {
    delete process.env[CHAVE_ROTA];
    delete process.env[CHAVE];
  }
});

test("deauthorize: user_id desconhecido dá 200 e nada muda; IG_DEAUTHORIZE_ENABLED desligada dá 404 e nada grava", { skip }, async () => {
  process.env[CHAVE_ROTA] = "1";
  const c = await cenario(`7${Date.now()}`, ["PENDING"]);
  const antes = await estado(c);
  try {
    await servir(async (post, avisos) => {
      assert.equal((await post("1")).status, 200);
      assert.deepEqual(await estado(c), antes);
      assert.deepEqual(avisos, []);
    });

    delete process.env[CHAVE_ROTA];
    process.env[CHAVE] = "1";
    const uid = `6${Date.now()}`;
    const d = await cenario(uid, ["RETRY"]);
    const dAntes = await estado(d);
    await servir(async (post, avisos) => {
      assert.equal((await post(uid)).status, 404);
      assert.deepEqual(await estado(d), dAntes);
      assert.deepEqual(avisos, []);
    });
  } finally {
    delete process.env[CHAVE_ROTA];
    delete process.env[CHAVE];
  }
});
