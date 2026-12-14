/**
 * Testes do envio de etapas para a Meta (funções puras + fetch mockado; sem banco, sem rede).
 *   cd backend && node --import tsx --test src/modules/traffic/traffic.leadsMeta.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

// services/prisma.ts → config/env.ts valida o env no import; o cliente nunca conecta aqui.
process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
process.env.NODE_ENV ||= "test";

const m = await import("./traffic.leadsMeta.js");
const { ADS_GRAPH_VERSION } = await import("./traffic.graph.js");

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

// ---------------------------------------------------------------------------
// Normalização e hash
// ---------------------------------------------------------------------------
test("normalizeEmail: minúsculas e sem espaços", () => {
  assert.equal(m.normalizeEmail("  Fulano.Silva@Gmail.COM "), "fulano.silva@gmail.com");
  assert.equal(m.normalizeEmail("Ana @ Exemplo.com"), "ana@exemplo.com");
  assert.equal(m.normalizeEmail("sem-arroba"), null);
  assert.equal(m.normalizeEmail(""), null);
  assert.equal(m.normalizeEmail(null), null);
});

test("normalizePhone: máscara, sem DDI e com DDI", () => {
  assert.equal(m.normalizePhone("(11) 98888-7777"), "5511988887777"); // celular sem DDI
  assert.equal(m.normalizePhone("11 3333-4444"), "551133334444"); // fixo sem DDI
  assert.equal(m.normalizePhone("+55 11 98888-7777"), "5511988887777");
  assert.equal(m.normalizePhone("5511988887777"), "5511988887777"); // DDI sem +
  assert.equal(m.normalizePhone("551133334444"), "551133334444");
  assert.equal(m.normalizePhone("011 98888-7777"), "5511988887777"); // 0 de tronco
  assert.equal(m.normalizePhone("0055 11 98888-7777"), "5511988887777");
  assert.equal(m.normalizePhone("+1 (415) 555-0100"), "14155550100"); // estrangeiro com +
  assert.equal(m.normalizePhone("(55) 99999-8888"), "5555999998888"); // DDD 55 (RS) sem DDI
  assert.equal(m.normalizePhone("1234"), null);
  assert.equal(m.normalizePhone(""), null);
  assert.equal(m.normalizePhone(undefined), null);
});

test("sha256Hex confere com o hash esperado", () => {
  assert.equal(m.sha256Hex("fulano@gmail.com"), sha("fulano@gmail.com"));
  assert.match(m.sha256Hex("x"), /^[0-9a-f]{64}$/);
});

// ---------------------------------------------------------------------------
// Montagem do corpo
// ---------------------------------------------------------------------------
const createdAt = new Date("2026-11-14T12:00:00.500Z");

test("buildMetaEvent: QualifiedLead com hash, lead_id e event_time em segundos", () => {
  const ev = m.buildMetaEvent(
    { id: "evt1", leadId: "1234567890123456", metaEvent: "QualifiedLead", createdAt, value: 100, currency: "BRL" },
    { email: " Ana@X.com ", phone: "(11) 98888-7777" }
  );
  assert.equal(ev.event_name, "QualifiedLead");
  assert.equal(ev.event_time, Math.floor(createdAt.getTime() / 1000));
  assert.equal(ev.action_source, "system_generated");
  assert.equal(ev.event_id, "evt1");
  assert.deepEqual(ev.user_data.em, [sha("ana@x.com")]);
  assert.deepEqual(ev.user_data.ph, [sha("5511988887777")]);
  assert.deepEqual(ev.custom_data, { event_source: "crm", lead_event_source: "GFB Growth OS" }); // sem value fora do Purchase
});

test("buildMetaEvent: value/currency sempre no Purchase (exigidos pela Meta)", () => {
  const p = m.buildMetaEvent({ id: "e", leadId: "1", metaEvent: "Purchase", createdAt, value: { toString: () => "1500.50" }, currency: "brl" }, null);
  assert.equal(p.custom_data.value, 1500.5);
  assert.equal(p.custom_data.currency, "BRL");
  const semValor = m.buildMetaEvent({ id: "e", leadId: "1", metaEvent: "Purchase", createdAt, value: null }, null);
  assert.equal(semValor.custom_data.value, 0);
  assert.equal(semValor.custom_data.currency, "BRL");
  const semValorUsd = m.buildMetaEvent({ id: "e", leadId: "1", metaEvent: "Purchase", createdAt, value: undefined, currency: "usd" }, null);
  assert.equal(semValorUsd.custom_data.value, 0);
  assert.equal(semValorUsd.custom_data.currency, "USD");
  const invalido = m.buildMetaEvent({ id: "e", leadId: "1", metaEvent: "Purchase", createdAt, value: -5, currency: "  " }, null);
  assert.equal(invalido.custom_data.value, 0);
  assert.equal(invalido.custom_data.currency, "BRL");
  const moedaPadrao = m.buildMetaEvent({ id: "e", leadId: "1", metaEvent: "Purchase", createdAt, value: 10 }, null);
  assert.equal(moedaPadrao.custom_data.currency, "BRL");
  assert.equal(p.user_data.em, undefined);
  assert.equal(p.user_data.ph, undefined);
});

test("buildMetaEvent: DisqualifiedLead leva o motivo", () => {
  const d = m.buildMetaEvent({ id: "e", leadId: "1", metaEvent: "DisqualifiedLead", createdAt, reason: "SEM_PERFIL" }, null);
  assert.equal(d.custom_data.motivo, "SEM_PERFIL");
  const q = m.buildMetaEvent({ id: "e", leadId: "1", metaEvent: "QualifiedLead", createdAt, reason: "SEM_PERFIL" }, null);
  assert.equal(q.custom_data.motivo, undefined);
});

test("buildMetaEvent recusa lead sem id numérico", () => {
  assert.throws(() => m.buildMetaEvent({ id: "e", leadId: "manual-1", metaEvent: "Contact", createdAt }, null));
});

test("serializeMetaBody: lead_id numérico exato (acima de 2^53) e test_event_code opcional", () => {
  const big = "98765432109876543";
  const ev = m.buildMetaEvent({ id: "e", leadId: big, metaEvent: "Contact", createdAt }, null);
  const s = m.serializeMetaBody([ev]);
  assert.ok(s.includes(`"lead_id":${big}`), s);
  assert.ok(!s.includes("test_event_code"));
  const parsed = JSON.parse(s);
  assert.equal(typeof parsed.data[0].user_data.lead_id, "number");
  assert.equal(parsed.data[0].event_time, Math.floor(createdAt.getTime() / 1000));
  const t = JSON.parse(m.serializeMetaBody([ev], "TEST12345"));
  assert.equal(t.test_event_code, "TEST12345");
});

// ---------------------------------------------------------------------------
// Dedupe
// ---------------------------------------------------------------------------
test("decideMetaPlan: regras do contrato", () => {
  assert.deepEqual(m.decideMetaPlan("NOVO", "123", []), { metaEvent: null, metaStatus: "NAO_ENVIA", datasetId: "123" });
  assert.deepEqual(m.decideMetaPlan("QUALIFICADO", null, []), { metaEvent: "QualifiedLead", metaStatus: "NAO_ENVIA", datasetId: null });
  assert.deepEqual(m.decideMetaPlan("QUALIFICADO", "123", []), { metaEvent: "QualifiedLead", metaStatus: "PENDENTE", datasetId: "123" });
  const s = (metaStatus: string, metaNextAt: Date | null = null) => ({ metaStatus, metaNextAt });
  assert.equal(m.decideMetaPlan("QUALIFICADO", "123", [s("ENVIADO")]).metaStatus, "IGNORADO");
  assert.equal(m.decideMetaPlan("QUALIFICADO", "123", [s("PENDENTE", new Date())]).metaStatus, "IGNORADO");
  assert.equal(m.decideMetaPlan("QUALIFICADO", "123", [s("ERRO", new Date())]).metaStatus, "IGNORADO"); // ainda com tentativas
  assert.equal(m.decideMetaPlan("QUALIFICADO", "123", [s("ERRO", null)]).metaStatus, "PENDENTE"); // erro final → nova tentativa
  assert.equal(m.decideMetaPlan("QUALIFICADO", "123", [s("NAO_ENVIA"), s("IGNORADO")]).metaStatus, "PENDENTE");
  assert.equal(m.decideMetaPlan("VENDA", "123", []).metaEvent, "Purchase");
  assert.equal(m.decideMetaPlan("DESQUALIFICADO", "123", []).metaEvent, "DisqualifiedLead");
  assert.equal(m.decideMetaPlan("CONTATO", "123", []).metaEvent, "Contact");
});

test("Novo → Qualificado → Contato → Qualificado gera um QualifiedLead só", () => {
  const history: Array<{ metaEvent: string | null; metaStatus: string; metaNextAt: Date | null }> = [];
  for (const etapa of ["QUALIFICADO", "CONTATO", "QUALIFICADO"] as const) {
    const plan = m.decideMetaPlan(etapa, "123", history.filter((h) => h.metaEvent === m.decideMetaPlan(etapa, "123", []).metaEvent));
    history.push({ metaEvent: plan.metaEvent, metaStatus: plan.metaStatus, metaNextAt: plan.metaStatus === "PENDENTE" ? new Date() : null });
  }
  assert.equal(history.filter((h) => h.metaEvent === "QualifiedLead" && h.metaStatus === "PENDENTE").length, 1);
  assert.equal(history[2].metaStatus, "IGNORADO");
});

// ---------------------------------------------------------------------------
// Tentativas, erros permanentes e prazo
// ---------------------------------------------------------------------------
test("nextRetryDelayMs: 1, 5, 15, 60 min e fim na 5ª", () => {
  assert.equal(m.nextRetryDelayMs(1), 60_000);
  assert.equal(m.nextRetryDelayMs(2), 5 * 60_000);
  assert.equal(m.nextRetryDelayMs(3), 15 * 60_000);
  assert.equal(m.nextRetryDelayMs(4), 60 * 60_000);
  assert.equal(m.nextRetryDelayMs(5), null);
  assert.equal(m.nextRetryDelayMs(9), null);
});

test("isPermanentMetaError classifica token, permissão, limite e rede", () => {
  const e = (status: number, code: number | null, subcode: number | null = null) => ({ status, code, subcode, message: "x" });
  assert.equal(m.isPermanentMetaError(e(400, 190)), true);
  assert.equal(m.isPermanentMetaError(e(403, 200)), true);
  assert.equal(m.isPermanentMetaError(e(403, 10)), true);
  assert.equal(m.isPermanentMetaError(e(400, 100, 33)), true);
  assert.equal(m.isPermanentMetaError(e(400, 100, 2804003)), true);
  assert.equal(m.isPermanentMetaError(e(400, 17)), false);
  assert.equal(m.isPermanentMetaError(e(400, 80004)), false);
  assert.equal(m.isPermanentMetaError(e(429, null)), false);
  assert.equal(m.isPermanentMetaError(e(500, 1)), false);
  assert.equal(m.isPermanentMetaError(e(500, null)), false);
  assert.equal(m.isPermanentMetaError(e(599, 2)), false);
});

test("friendlyMetaError: português e sem token", () => {
  assert.match(m.friendlyMetaError({ status: 400, code: 190, subcode: null, message: "Invalid OAuth" }), /Token da Meta/);
  assert.match(m.friendlyMetaError({ status: 403, code: 200, subcode: null, message: "perm" }), /Sem permissão/);
  assert.match(m.friendlyMetaError({ status: 400, code: 100, subcode: 33, message: "x" }), /Sem permissão/);
  assert.match(m.friendlyMetaError({ status: 599, code: 2, subcode: null, message: "x" }), /rede/);
  const leaked = m.friendlyMetaError({ status: 400, code: 100, subcode: 2804003, message: "bad access_token=EAAB1234567890abcdefghijklmnop" });
  assert.ok(!leaked.includes("EAAB1234567890abcdefghijklmnop"), leaked);
  assert.match(leaked, /A Meta recusou o evento/);
});

test("isTooOldForMeta: 6,5 dias", () => {
  const now = Date.parse("2026-11-14T12:00:00Z");
  assert.equal(m.isTooOldForMeta(new Date(now - 6 * 24 * 3600_000), now), false);
  assert.equal(m.isTooOldForMeta(new Date(now - 6.6 * 24 * 3600_000), now), true);
});

test("generateTestEventCode: TEST + dígitos", () => {
  assert.match(m.generateTestEventCode(), /^TEST\d{5}$/);
});

// ---------------------------------------------------------------------------
// Chamada à Meta (fetch mockado)
// ---------------------------------------------------------------------------
type Call = { url: string; init: RequestInit };
async function withFetch<T>(impl: (url: string, init: RequestInit) => Response | Promise<Response>, fn: (calls: Call[]) => Promise<T>): Promise<T> {
  const orig = globalThis.fetch;
  const calls: Call[] = [];
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return impl(String(url), init ?? {});
  }) as typeof fetch;
  try {
    return await fn(calls);
  } finally {
    globalThis.fetch = orig;
  }
}
const TOKEN = "EAABsecretsecretsecretsecretsecret";
const ev = () => m.buildMetaEvent({ id: "evt9", leadId: "1234567890123456", metaEvent: "QualifiedLead", createdAt }, { email: "a@b.co" });

test("postMetaEvents: sucesso guarda events_received e fbtrace_id; token só no cabeçalho", async () => {
  await withFetch(
    () => new Response(JSON.stringify({ events_received: 1, messages: [], fbtrace_id: "Atrace1" }), { status: 200 }),
    async (calls) => {
      const r = await m.postMetaEvents("1122334455", TOKEN, [ev()]);
      assert.deepEqual(r, { ok: true, eventsReceived: 1, traceId: "Atrace1" });
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, `https://graph.facebook.com/${ADS_GRAPH_VERSION}/1122334455/events`);
      assert.equal(calls[0].init.method, "POST");
      assert.ok(!calls[0].url.includes(TOKEN));
      const body = String(calls[0].init.body);
      assert.ok(!body.includes(TOKEN));
      assert.equal((calls[0].init.headers as Record<string, string>).authorization, `Bearer ${TOKEN}`);
      const parsed = JSON.parse(body);
      assert.equal(parsed.data[0].user_data.lead_id, 1234567890123456);
      assert.equal(parsed.data[0].action_source, "system_generated");
      assert.equal(parsed.data[0].custom_data.event_source, "crm");
    }
  );
});

test("postMetaEvents: erro da Meta vira MetaCallError redigido", async () => {
  await withFetch(
    () =>
      new Response(JSON.stringify({ error: { message: `Invalid token ${TOKEN}`, code: 190, error_subcode: 463, fbtrace_id: "Atrace2" } }), { status: 400 }),
    async () => {
      const r = await m.postMetaEvents("1122334455", TOKEN, [ev()]);
      assert.equal(r.ok, false);
      if (r.ok) return;
      assert.equal(r.error.code, 190);
      assert.equal(r.error.subcode, 463);
      assert.equal(r.traceId, "Atrace2");
      assert.ok(!r.error.message.includes(TOKEN), r.error.message);
      assert.equal(m.isPermanentMetaError(r.error), true);
    }
  );
});

test("postMetaEvents: falha de rede é temporária", async () => {
  await withFetch(
    () => {
      throw new TypeError("fetch failed");
    },
    async () => {
      const r = await m.postMetaEvents("1122334455", TOKEN, [ev()]);
      assert.equal(r.ok, false);
      if (r.ok) return;
      assert.equal(m.isPermanentMetaError(r.error), false);
    }
  );
});

test("postMetaEvents: dataset inválido não chama a Meta", async () => {
  await withFetch(
    () => new Response("{}", { status: 200 }),
    async (calls) => {
      const r = await m.postMetaEvents("../me", TOKEN, [ev()]);
      assert.equal(r.ok, false);
      assert.equal(calls.length, 0);
    }
  );
});

test("postMetaEvents: test_event_code vai no corpo", async () => {
  await withFetch(
    () => new Response(JSON.stringify({ events_received: 1, fbtrace_id: "T" }), { status: 200 }),
    async (calls) => {
      await m.postMetaEvents("1122334455", TOKEN, [ev()], "TEST55555");
      assert.equal(JSON.parse(String(calls[0].init.body)).test_event_code, "TEST55555");
    }
  );
});

test("kickLeadsMetaSender nunca lança", () => {
  assert.doesNotThrow(() => m.kickLeadsMetaSender(""));
});

test("shouldRenewLease: renova só quando faltam menos de 3 min (ou já venceu)", () => {
  const now = Date.UTC(2026, 0, 1);
  assert.equal(m.shouldRenewLease(new Date(now + 10 * 60_000), now), false);
  assert.equal(m.shouldRenewLease(new Date(now + m.LEASE_RENEW_MARGIN_MS), now), false);
  assert.equal(m.shouldRenewLease(new Date(now + m.LEASE_RENEW_MARGIN_MS - 1), now), true);
  assert.equal(m.shouldRenewLease(new Date(now - 1), now), true);
});

test("Purchase sem valor fica AGUARDANDO_VALOR em vez de ir com value 0 (P1-15)", () => {
  const purchase = { metaEvent: "Purchase" as const, metaStatus: "PENDENTE" as const, datasetId: "123" };
  assert.equal(m.holdPurchaseWithoutValue(purchase, null).metaStatus, "AGUARDANDO_VALOR");
  assert.equal(m.holdPurchaseWithoutValue(purchase, null).datasetId, "123");
  assert.equal(m.holdPurchaseWithoutValue(purchase, 1500).metaStatus, "PENDENTE");
  assert.equal(m.holdPurchaseWithoutValue(purchase, 0).metaStatus, "PENDENTE"); // zero informado é um valor
  // outros eventos e outros status passam sem mudança
  assert.equal(m.holdPurchaseWithoutValue({ metaEvent: "QualifiedLead" as const, metaStatus: "PENDENTE" as const }, null).metaStatus, "PENDENTE");
  assert.equal(m.holdPurchaseWithoutValue({ ...purchase, metaStatus: "NAO_ENVIA" as const }, null).metaStatus, "NAO_ENVIA");
  assert.equal(m.holdPurchaseWithoutValue({ ...purchase, metaStatus: "IGNORADO" as const }, null).metaStatus, "IGNORADO");
  // uma compra aguardando valor não bloqueia a próxima (só ENVIADO, PENDENTE e ERRO com tentativas bloqueiam)
  assert.equal(m.decideMetaPlan("VENDA", "123", [{ metaStatus: "AGUARDANDO_VALOR", metaNextAt: null }]).metaStatus, "PENDENTE");
});

// 0.21-a: kick depois do sinal, com a busca do Prisma trocada por um contador
const { prisma } = await import("../../services/db.js");
const { resetShutdownForTest, stopTrackedTimers } = await import("../../utils/shutdown.js");

async function kickAfterSignal(key: string | undefined) {
  const prev = process.env.SHUTDOWN_WAIT_TICKS;
  if (key === undefined) delete process.env.SHUTDOWN_WAIT_TICKS;
  else process.env.SHUTDOWN_WAIT_TICKS = key;
  const db = prisma.adsLeadStageEvent as unknown as Record<string, unknown>;
  const saved = db.findMany;
  let reads = 0;
  db.findMany = async () => (reads++, []);
  try {
    stopTrackedTimers();
    m.kickLeadsMetaSender("c1");
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    return reads;
  } finally {
    db.findMany = saved;
    if (prev === undefined) delete process.env.SHUTDOWN_WAIT_TICKS;
    else process.env.SHUTDOWN_WAIT_TICKS = prev;
    resetShutdownForTest();
  }
}

test("0.21-a kickLeadsMetaSender com SHUTDOWN_WAIT_TICKS=1 depois do sinal: não abre envio", async () => {
  assert.equal(await kickAfterSignal("1"), 0);
});

test("0.21-a kickLeadsMetaSender sem a chave depois do sinal: abre envio, como hoje", async () => {
  assert.equal(await kickAfterSignal(undefined), 1);
});
