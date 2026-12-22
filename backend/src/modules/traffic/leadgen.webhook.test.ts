/**
 * Rota do webhook leadgen (V2a/b): HMAC antes de tudo, busca pelo id, gravação e kick.
 * Sem banco e sem rede: deps falsos.
 *   cd backend && node --import tsx --test src/modules/traffic/leadgen.webhook.test.ts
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

const { createLeadgenRouter, LEADGEN_PATH } = await import("./leadgen.webhook.js");
const { LeadRouter } = await import("./leadRouting.js");
const { LEAD_COLS, leadRowFromGraph } = await import("./traffic.sync.js");
const { AdsGraphError } = await import("./traffic.graph.js");
const { keepRawBodyForWebhooks } = await import("../../middlewares/bodyPolicy.js");

const SECRET = "segredo-de-teste-leadgen";
const NOW = new Date("2026-12-14T12:00:00Z");

function sign(body: string, secret = SECRET): string {
  return "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
}

function graphLead(id: string, adId = "201") {
  return {
    id,
    created_time: "2026-12-14T11:59:00+0000",
    ad_id: adId,
    form_id: "f1",
    field_data: [{ name: "full_name", values: ["Fulano de Tal"] }, { name: "email", values: ["fulano@exemplo.com"] }],
  };
}

interface Opts {
  clients?: Record<string, string[]>;
  /** donos de cada anúncio em todos os clientes (padrão: 201 é de c1 na act_1) */
  ads?: Record<string, Array<{ clientId: string; adAccountId: string }>>;
  fetch?: (id: string, n: number) => unknown;
}

function fakeDeps(o: Opts = {}) {
  const calls = { clients: 0, fetch: [] as string[], upserts: [] as Array<{ clientId: string; cols: unknown; rows: unknown[][] }>, kicks: [] as unknown[], sleeps: [] as number[], logs: [] as any[], pendencies: [] as any[] };
  const tries = new Map<string, number>();
  const deps = {
    getSecret: () => SECRET,
    getVerifyToken: () => process.env.META_WEBHOOK_VERIFY_TOKEN_LEADGEN,
    clientsByPage: async (pageId: string) => (calls.clients++, (o.clients ?? { "111": ["c1"] })[pageId] ?? []),
    adAccountOfAd: async (_c: string, adId: string) => (adId === "201" ? "act_1" : null),
    pageAccounts: async () => ["act_1"],
    fetchLead: async (_c: string, _p: string, id: string) => {
      calls.fetch.push(id);
      const n = (tries.get(id) ?? 0) + 1;
      tries.set(id, n);
      return o.fetch ? o.fetch(id, n) : graphLead(id);
    },
    upsertRows: async (clientId: string, cols: unknown, rows: unknown[][]) => (calls.upserts.push({ clientId, cols, rows }), rows.length),
    kick: (ctx: unknown) => void calls.kicks.push(ctx),
    sleep: async (ms: number) => void calls.sleeps.push(ms),
    now: () => NOW,
    log: { info: (o: any) => void calls.logs.push(o), warn: (o: any) => void calls.logs.push(o) },
    pendency: async (p: any) => void calls.pendencies.push(p),
    router: () =>
      new LeadRouter({
        owners: async (level: string, ids: string[]) => {
          const ads = o.ads ?? { "201": [{ clientId: "c1", adAccountId: "act_1" }] };
          return new Map(level === "anuncio" ? ids.filter((i) => ads[i]).map((i) => [i, ads[i]] as const) : []);
        },
        pageClients: (pageId: string) => deps.clientsByPage(pageId),
      }),
  };
  return { deps, calls };
}

async function startApp(deps: any) {
  const app = express();
  app.use(LEADGEN_PATH, express.json({ limit: "2mb", verify: keepRawBodyForWebhooks }));
  app.use(createLeadgenRouter(deps));
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}${LEADGEN_PATH}`;
  return { base, close: () => new Promise<void>((r) => server.close(() => r())) };
}

async function withApp(o: Opts, fn: (base: string, calls: ReturnType<typeof fakeDeps>["calls"]) => Promise<void>) {
  const { deps, calls } = fakeDeps(o);
  const app = await startApp(deps);
  try {
    await fn(app.base, calls);
  } finally {
    await app.close();
  }
}

function leadBody(items: Array<{ leadgen_id: string; page_id?: string; ad_id?: string }>, object = "page") {
  return JSON.stringify({
    object,
    entry: [{ id: "111", time: 1, changes: items.map((i) => ({ field: "leadgen", value: { form_id: "f1", page_id: "111", ad_id: "201", created_time: 1, ...i } })) }],
  });
}

function post(url: string, body: string, sig: string | null = sign(body)) {
  return fetch(url, { method: "POST", headers: { "content-type": "application/json", ...(sig ? { "x-hub-signature-256": sig } : {}) }, body });
}

test("assinatura errada ou ausente: 401 e nenhuma chamada aos deps", async () => {
  await withApp({}, async (base, calls) => {
    const body = leadBody([{ leadgen_id: "100" }]);
    assert.equal((await post(base, body, sign(body, "errado"))).status, 401);
    assert.equal((await post(base, body, null)).status, 401);
    assert.equal(calls.clients, 0);
    assert.equal(calls.fetch.length, 0);
    assert.equal(calls.upserts.length, 0);
  });
});

test("segredo vazio: 401 mesmo com o corpo assinado com segredo vazio", async () => {
  const { deps, calls } = fakeDeps();
  const app = await startApp({ ...deps, getSecret: () => "" });
  try {
    const body = leadBody([{ leadgen_id: "100" }]);
    assert.equal((await post(app.base, body, sign(body, ""))).status, 401);
    assert.equal(calls.clients, 0);
  } finally {
    await app.close();
  }
});

test("GET: token certo devolve o challenge; errado 403; token vazio no env 403", async () => {
  const prev = process.env.META_WEBHOOK_VERIFY_TOKEN_LEADGEN;
  try {
    await withApp({}, async (base) => {
      process.env.META_WEBHOOK_VERIFY_TOKEN_LEADGEN = "tok-certo";
      const ok = await fetch(`${base}?hub.mode=subscribe&hub.verify_token=tok-certo&hub.challenge=12345`);
      assert.equal(ok.status, 200);
      assert.equal(await ok.text(), "12345");
      assert.equal((await fetch(`${base}?hub.mode=subscribe&hub.verify_token=tok-errado&hub.challenge=12345`)).status, 403);
      assert.equal((await fetch(`${base}?hub.mode=unsubscribe&hub.verify_token=tok-certo&hub.challenge=12345`)).status, 403);
      process.env.META_WEBHOOK_VERIFY_TOKEN_LEADGEN = "";
      assert.equal((await fetch(`${base}?hub.mode=subscribe&hub.verify_token=&hub.challenge=12345`)).status, 403);
      delete process.env.META_WEBHOOK_VERIFY_TOKEN_LEADGEN;
      assert.equal((await fetch(`${base}?hub.mode=subscribe&hub.challenge=12345`)).status, 403);
    });
  } finally {
    if (prev === undefined) delete process.env.META_WEBHOOK_VERIFY_TOKEN_LEADGEN;
    else process.env.META_WEBHOOK_VERIFY_TOKEN_LEADGEN = prev;
  }
});

test("lead de página com um cliente: 1 busca, 1 gravação com a linha de leadRowFromGraph, 1 kick, 200", async () => {
  await withApp({}, async (base, calls) => {
    const r = await post(base, leadBody([{ leadgen_id: "100" }]));
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true });
    assert.deepEqual(calls.fetch, ["100"]);
    assert.equal(calls.upserts.length, 1);
    // rodada 3: gravado já com a prova (OWNED pelo anúncio)
    const expected = leadRowFromGraph(graphLead("100"), { clientId: "c1", adAccountId: "act_1", pageId: "111", formId: "f1", now: NOW, routing: { state: "OWNED", owner: "c1", reason: "anuncio" } });
    assert.deepEqual(calls.upserts[0], { clientId: "c1", cols: LEAD_COLS, rows: [expected] });
    assert.deepEqual(calls.kicks, [{ clientId: "c1", rows: 1 }]);
    const log = calls.logs.find((l) => l.leadgen_id === "100");
    assert.equal(log.resultado, "gravado");
    assert.equal(log.origem, "webhook");
    assert.equal(log.clientId, "c1");
    assert.equal(log.tentativas, 1);
    assert.equal(typeof log.ms, "number");
    // nada de contato no log
    const txt = JSON.stringify(calls.logs);
    assert.ok(!txt.includes("Fulano") && !txt.includes("fulano@"), "log com dado de contato");
  });
});

test("mesmo POST duas vezes: duas gravações com o mesmo (client_id, id)", async () => {
  await withApp({}, async (base, calls) => {
    const body = leadBody([{ leadgen_id: "100" }]);
    assert.equal((await post(base, body)).status, 200);
    assert.equal((await post(base, body)).status, 200);
    assert.equal(calls.upserts.length, 2);
    const keys = calls.upserts.map((u) => `${u.rows[0][0]}:${u.rows[0][1]}`);
    assert.deepEqual(keys, ["c1:100", "c1:100"]);
  });
});

test("página de dois clientes e anúncio desconhecido: não grava, não avisa, 200 e log pagina_em_varios_clientes", async () => {
  await withApp({ clients: { "111": ["c1", "c2"] } }, async (base, calls) => {
    const r = await post(base, leadBody([{ leadgen_id: "100", ad_id: "209" }]));
    assert.equal(r.status, 200);
    assert.equal(calls.fetch.length, 0);
    assert.equal(calls.upserts.length, 0);
    assert.equal(calls.kicks.length, 0);
    const log = calls.logs.find((l) => l.leadgen_id === "100" && l.resultado);
    assert.equal(log.resultado, "pagina_em_varios_clientes");
    assert.equal(calls.logs.find((l) => l.tipo === "lead_roteamento").quarentena, "anuncio_desconhecido_pagina_compartilhada");
    // R5 (rodada 3): o 200 não perde o lead: pendência durável (só ids) para o replay
    assert.equal(calls.pendencies.length, 1);
    assert.deepEqual(
      { id: calls.pendencies[0].leadgenId, origin: calls.pendencies[0].origin, ad: calls.pendencies[0].refs.adId, page: calls.pendencies[0].refs.pageId, motivo: calls.pendencies[0].route.reason },
      { id: "100", origin: "webhook", ad: "209", page: "111", motivo: "anuncio_desconhecido_pagina_compartilhada" },
    );
  });
});

test("página sem cliente e anúncio desconhecido: não grava, 200 e log pagina_sem_cliente", async () => {
  await withApp({ clients: {}, ads: {} }, async (base, calls) => {
    assert.equal((await post(base, leadBody([{ leadgen_id: "100" }]))).status, 200);
    assert.equal(calls.upserts.length, 0);
    assert.equal(calls.logs.find((l) => l.leadgen_id === "100" && l.resultado).resultado, "pagina_sem_cliente");
  });
});

test("busca falha 3 vezes: não grava, 200, log com leadgen_id e tentativas 3; espera crescente", async () => {
  await withApp({ fetch: () => { throw new Error("timeout"); } }, async (base, calls) => {
    assert.equal((await post(base, leadBody([{ leadgen_id: "100" }]))).status, 200);
    assert.equal(calls.fetch.length, 3);
    assert.deepEqual(calls.sleeps, [300, 900]);
    assert.equal(calls.upserts.length, 0);
    assert.equal(calls.kicks.length, 0);
    const log = calls.logs.find((l) => l.leadgen_id === "100");
    assert.equal(log.resultado, "falhou");
    assert.equal(log.tentativas, 3);
  });
});

test("erro de token ou limite da Meta: 1 tentativa só", async () => {
  for (const code of [190, 17]) {
    await withApp({ fetch: () => { throw new AdsGraphError("x", { code }); } }, async (base, calls) => {
      assert.equal((await post(base, leadBody([{ leadgen_id: "100" }]))).status, 200);
      assert.equal(calls.fetch.length, 1);
      assert.equal(calls.upserts.length, 0);
      assert.equal(calls.logs.find((l) => l.leadgen_id === "100").tentativas, 1);
    });
  }
});

test("falha na 1a tentativa e sucesso na 2a: grava", async () => {
  await withApp({ fetch: (id, n) => { if (n === 1) throw new Error("timeout"); return graphLead(id); } }, async (base, calls) => {
    assert.equal((await post(base, leadBody([{ leadgen_id: "100" }]))).status, 200);
    assert.equal(calls.fetch.length, 2);
    assert.equal(calls.upserts.length, 1);
    assert.equal(calls.logs.find((l) => l.leadgen_id === "100").tentativas, 2);
  });
});

test("3 leads do mesmo cliente no mesmo POST: 1 kick", async () => {
  await withApp({}, async (base, calls) => {
    assert.equal((await post(base, leadBody([{ leadgen_id: "100" }, { leadgen_id: "101" }, { leadgen_id: "102" }]))).status, 200);
    assert.equal(calls.upserts.length, 3);
    assert.deepEqual(calls.kicks, [{ clientId: "c1", rows: 3 }]);
  });
});

test("conta incerta: anúncio fora da base e página com duas contas no cliente não grava", async () => {
  const { deps, calls } = fakeDeps();
  const app = await startApp({ ...deps, pageAccounts: async () => ["act_1", "act_2"] });
  try {
    assert.equal((await post(app.base, leadBody([{ leadgen_id: "100", ad_id: "209" }]))).status, 200);
    assert.equal(calls.fetch.length, 0);
    assert.equal(calls.upserts.length, 0);
    assert.equal(calls.logs.find((l) => l.leadgen_id === "100").resultado, "conta_incerta");
  } finally {
    await app.close();
  }
});

test("object instagram nesta rota: 400 e nenhuma busca", async () => {
  await withApp({}, async (base, calls) => {
    const r = await post(base, leadBody([{ leadgen_id: "100" }], "instagram"));
    assert.equal(r.status, 400);
    assert.equal(calls.clients, 0);
  });
});

test("leadRowFromGraph: linha na ordem de LEAD_COLS, conta do anúncio quando conhecida", () => {
  const row = leadRowFromGraph(graphLead("100", "207"), { clientId: "c1", adAccountId: "act_1", pageId: "111", formId: "f9", now: NOW, adAccountOf: (id) => (id === "207" ? "act_7" : undefined) });
  assert.ok(row);
  assert.equal(row.length, LEAD_COLS.length);
  const byCol = Object.fromEntries(LEAD_COLS.map((c, i) => [c.name, row[i]]));
  assert.equal(byCol.client_id, "c1");
  assert.equal(byCol.id, "100");
  assert.equal(byCol.ad_account_id, "act_7");
  assert.equal(byCol.form_id, "f1");
  assert.equal(byCol.page_id, "111");
  assert.equal(byCol.name, "Fulano de Tal");
  assert.equal(byCol.email, "fulano@exemplo.com");
  assert.equal(byCol.synced_at, NOW);
  assert.equal(leadRowFromGraph({ id: "1" }, { clientId: "c1", adAccountId: "a", pageId: "p", formId: "f", now: NOW }), null);
});

test("pior caso com espera real: 1 item que falha 3 vezes responde em menos de 2 s", async () => {
  const { deps, calls } = fakeDeps({ fetch: () => { throw new Error("timeout"); } });
  const app = await startApp({ ...deps, sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)) });
  try {
    const t0 = Date.now();
    assert.equal((await post(app.base, leadBody([{ leadgen_id: "100" }]))).status, 200);
    const ms = Date.now() - t0;
    console.log(`pior caso medido: ${ms} ms`);
    assert.ok(ms >= 1200 && ms < 2000, `levou ${ms} ms`);
    assert.equal(calls.fetch.length, 3);
  } finally {
    await app.close();
  }
});

// ---------------------------------------------------------------------------
// FIX-lead-cliente: o dono é o cliente do anúncio, não a página
// ---------------------------------------------------------------------------
test("página de dois clientes e anúncio de c1: grava só em c1, na conta do anúncio, e avisa só c1", async () => {
  await withApp({ clients: { "111": ["c1", "c2"] } }, async (base, calls) => {
    assert.equal((await post(base, leadBody([{ leadgen_id: "100" }]))).status, 200);
    assert.deepEqual(calls.upserts.map((u) => [u.clientId, u.rows[0][0], u.rows[0][2]]), [["c1", "c1", "act_1"]]);
    assert.deepEqual(calls.kicks, [{ clientId: "c1", rows: 1 }]);
  });
});

test("anúncio de c2 numa página de c1: grava em c2 (o dono), nunca em c1", async () => {
  await withApp({ clients: { "111": ["c1"] }, ads: { "201": [{ clientId: "c2", adAccountId: "act_9" }] } }, async (base, calls) => {
    assert.equal((await post(base, leadBody([{ leadgen_id: "100" }]))).status, 200);
    assert.deepEqual(calls.upserts.map((u) => [u.clientId, u.rows[0][0], u.rows[0][2]]), [["c2", "c2", "act_9"]]);
  });
});

test("orgânico (sem ad_id) em página de dois clientes: quarentena, sem busca, sem gravação, evento lead_roteamento", async () => {
  await withApp({ clients: { "111": ["c1", "c2"] } }, async (base, calls) => {
    const body = JSON.stringify({ object: "page", entry: [{ id: "111", time: 1, changes: [{ field: "leadgen", value: { form_id: "f1", page_id: "111", leadgen_id: "100", created_time: 1 } }] }] });
    assert.equal((await post(base, body)).status, 200);
    assert.equal(calls.fetch.length, 0);
    assert.equal(calls.upserts.length, 0);
    assert.equal(calls.kicks.length, 0);
    const ev = calls.logs.find((l) => l.tipo === "lead_roteamento");
    assert.equal(ev.quarentena, "sem_anuncio_pagina_compartilhada");
    assert.deepEqual(ev.clientes, ["c1", "c2"]);
    assert.ok(!JSON.stringify(ev).includes("Fulano"), "evento sem PII");
  });
});

test("mesmo anúncio em dois clientes (conta ligada a 2 clientes): quarentena", async () => {
  await withApp({ ads: { "201": [{ clientId: "c1", adAccountId: "act_1" }, { clientId: "c2", adAccountId: "act_1" }] } }, async (base, calls) => {
    assert.equal((await post(base, leadBody([{ leadgen_id: "100" }]))).status, 200);
    assert.equal(calls.upserts.length, 0);
    assert.equal(calls.logs.find((l) => l.leadgen_id === "100" && l.resultado).resultado, "anuncio_em_varios_clientes");
  });
});

test("aviso sem ad_id, mas a Graph devolve anúncio de outro cliente: não grava (roteamento_divergente)", async () => {
  await withApp(
    { clients: { "111": ["c1"] }, ads: { "777": [{ clientId: "c2", adAccountId: "act_9" }] }, fetch: (id) => graphLead(id, "777") },
    async (base, calls) => {
      const body = JSON.stringify({ object: "page", entry: [{ id: "111", time: 1, changes: [{ field: "leadgen", value: { form_id: "f1", page_id: "111", leadgen_id: "100", created_time: 1 } }] }] });
      assert.equal((await post(base, body)).status, 200);
      assert.equal(calls.upserts.length, 0);
      assert.equal(calls.logs.find((l) => l.leadgen_id === "100" && l.resultado).resultado, "roteamento_divergente");
    }
  );
});

test("LEAD_OWNER_GUARD_DISABLED=1: volta ao comportamento anterior (página de dois clientes recusa, sem roteador)", async () => {
  process.env.LEAD_OWNER_GUARD_DISABLED = "1";
  try {
    await withApp({ clients: { "111": ["c1", "c2"] } }, async (base, calls) => {
      // V6-1: sem pendência com a guarda desligada, a recusa responde 503 (a Meta reenvia) em vez de 200 sem registro
      assert.equal((await post(base, leadBody([{ leadgen_id: "100" }]))).status, 503);
      assert.equal(calls.upserts.length, 0);
      assert.equal(calls.logs.find((l) => l.leadgen_id === "100").resultado, "pagina_em_varios_clientes");
    });
  } finally {
    delete process.env.LEAD_OWNER_GUARD_DISABLED;
  }
});

// ---------------------------------------------------------------------------
// FIX-lead-cliente (V4-3): webhook nunca confirma lead não gravado sem registro durável
// ---------------------------------------------------------------------------
test("V4-3: gravação que estoura (trava/timeout) e item sem tempo viram pendência antes do 200", async () => {
  const { deps, calls } = fakeDeps();
  const realNow = Date.now;
  const app = await startApp({
    ...deps,
    upsertRows: async () => {
      // a gravação esperou a trava até estourar: o orçamento do POST acabou junto
      const t = realNow() + 60_000;
      Date.now = () => t;
      throw new Error("Transaction already closed: timeout");
    },
  });
  try {
    const res = await post(app.base, leadBody([{ leadgen_id: "100" }, { leadgen_id: "101" }]));
    assert.equal(res.status, 200);
    const ids = calls.pendencies.map((p: any) => p.leadgenId).sort();
    assert.deepEqual(ids, ["100", "101"], "lead confirmado à Meta sem gravar e sem pendência");
    const p100 = calls.pendencies.find((p: any) => p.leadgenId === "100");
    assert.equal(p100.route.ok, true, "a pendência do que falhou na gravação já tem o dono provado");
    assert.equal(p100.route.clientId, "c1");
  } finally {
    Date.now = realNow;
    await app.close();
  }
});

test("V4-3: sem gravar e sem conseguir registrar a pendência: 503 (a Meta reenvia), nunca 200", async () => {
  const { deps } = fakeDeps();
  const app = await startApp({
    ...deps,
    upsertRows: async () => { throw new Error("lock timeout"); },
    pendency: async () => { throw new Error("banco fora"); },
  });
  try {
    const res = await post(app.base, leadBody([{ leadgen_id: "100" }]));
    assert.equal(res.status, 503);
  } finally {
    await app.close();
  }
});

test("V5-7: guarda desligada e gravação que falha: 503 (a Meta reenvia), nunca 200 sem registro", async () => {
  process.env.LEAD_OWNER_GUARD_DISABLED = "1";
  const { deps, calls } = fakeDeps();
  const app = await startApp({ ...deps, upsertRows: async () => { throw new Error("insert falhou"); } });
  try {
    const res = await post(app.base, leadBody([{ leadgen_id: "100" }]));
    assert.equal(res.status, 503, "lead perdido: 200 sem gravação nem pendência");
    assert.equal(calls.pendencies.length, 0);
  } finally {
    delete process.env.LEAD_OWNER_GUARD_DISABLED;
    await app.close();
  }
});

test("V6-1: guarda desligada, página sem cliente ou com vários: 503 (a Meta reenvia), nunca 200 sem registro", async () => {
  process.env.LEAD_OWNER_GUARD_DISABLED = "1";
  try {
    for (const clients of [[], ["c1", "c2"]]) {
      const { deps, calls } = fakeDeps();
      const app = await startApp({ ...deps, clientsByPage: async () => clients });
      try {
        const res = await post(app.base, leadBody([{ leadgen_id: "100" }]));
        assert.equal(res.status, 503, `clientes=${clients.length}: 200 sem gravação nem pendência`);
        assert.equal(calls.pendencies.length, 0);
      } finally {
        await app.close();
      }
    }
  } finally {
    delete process.env.LEAD_OWNER_GUARD_DISABLED;
  }
});
