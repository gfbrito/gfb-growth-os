/**
 * Estado persistido do roteamento (FIX-lead-cliente, rodada 3). Sem banco: dependências falsas.
 *   cd backend && node --import tsx --test src/modules/traffic/leadRouting.estado.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { LeadRouter, stateOf, ownedWhere, isReleased } = await import("./leadRouting.js");
const est = await import("./leadRouting.estado.js");

type Row = Record<string, unknown>;
const live = (m: Record<string, string[]>) => new Map(Object.entries(m).map(([k, v]) => [k, new Set(v)]));
const NOW = new Date("2026-12-21T12:00:00Z");

/** Roteador: adA/111 são de A (act_a), adB/222 de B (act_b); página pA só de A, pAB dos dois; A e B vigentes. */
const router = () =>
  new LeadRouter({
    owners: async (level, ids) =>
      new Map(level === "anuncio" ? ids.flatMap((i) => (i === "adA" || i === "111" ? [[i, [{ clientId: "A", adAccountId: "act_a" }]]] : i === "adB" || i === "222" ? [[i, [{ clientId: "B", adAccountId: "act_b" }]]] : [])) as never : []),
    pageClients: async (p) => (p === "pA" ? [{ clientId: "A", adAccountId: "act_a" }] : p === "pAB" ? [{ clientId: "A", adAccountId: "act_a" }, { clientId: "B", adAccountId: "act_b" }] : []),
    liveClients: async () => live({ A: ["act_a"], B: ["act_b"] }),
  });

function fakeDb(rows: Row[]) {
  const quarantine = new Map<string, Row>();
  const updates: Array<{ where: Row; data: Row }> = [];
  const db = {
    adsLead: {
      updateMany: async (a: { where: Row; data: Row }) => {
        updates.push(a);
        const r = rows.find((x) => x.clientId === a.where.clientId && x.id === a.where.id);
        // compare-and-set na versão lida; a escrita sobe a versão
        const casOk = r && ("routingVersion" in a.where ? BigInt(r.routingVersion as never) === a.where.routingVersion : true);
        if (!r || !casOk) return { count: 0 };
        for (const [k, v] of Object.entries(a.data)) {
          r[k] = v && typeof v === "object" && "increment" in v ? BigInt(r[k] as never) + BigInt((v as { increment: number }).increment) : v;
        }
        return { count: 1 };
      },
    },
    adsLeadQuarantine: {
      findUnique: async (a: { where: { leadgenId: string } }) => quarantine.get(a.where.leadgenId) ?? null,
      create: async (a: { data: Row }) => (quarantine.set(String(a.data.leadgenId), { ...a.data }), a.data),
      update: async (a: { where: { leadgenId: string }; data: Row }) => (Object.assign(quarantine.get(a.where.leadgenId)!, a.data), {}),
    },
  };
  return { db, quarantine, updates };
}

const evalRow = (o: Row): Row => ({
  formId: "F1", adId: null, adsetId: null, campaignId: null, pageId: null,
  routingState: null, routingDirtyAt: null, routingVersion: 0n, notifiedAt: null, notifyStatus: "PENDING", notifyError: null, ...o,
});

test("stateOf: dono = cliente da linha → OWNED com a prova; outro dono → BLOCKED_OTHER_OWNER; sem dono → QUARANTINED", () => {
  assert.deepEqual(stateOf({ ok: true, clientId: "A", adAccountId: "act_a", via: "anuncio" }, "A"), { state: "OWNED", owner: "A", reason: "anuncio" });
  assert.deepEqual(stateOf({ ok: true, clientId: "A", adAccountId: null, via: "pagina" }, "B"), { state: "BLOCKED_OTHER_OWNER", owner: "A", reason: "outro_dono" });
  assert.deepEqual(stateOf({ ok: false, reason: "sem_referencia", clientIds: [] }, "B"), { state: "QUARANTINED", owner: null, reason: "sem_referencia" });
});

test("toda leitura só libera OWNED; nulo (sem prova) fica retido; chave desligada libera tudo", () => {
  assert.deepEqual(ownedWhere(), { routingState: "OWNED" });
  assert.equal(isReleased("OWNED"), true);
  for (const s of [null, undefined, "BLOCKED_OTHER_OWNER", "QUARANTINED"]) assert.equal(isReleased(s as never), false, String(s));
  process.env.LEAD_OWNER_GUARD_DISABLED = "1";
  try {
    assert.deepEqual(ownedWhere(), {});
    assert.equal(isReleased(null), true);
  } finally {
    delete process.env.LEAD_OWNER_GUARD_DISABLED;
  }
});

test("V2-2: avaliação sem pré-filtro: duplicata em B com página só de B e conta da linha de B, mas anúncio de A → BLOCKED_OTHER_OWNER", async () => {
  // Cenário da revisão: a linha antiga foi gravada em B com ad_account_id act_b e página exclusiva; o anúncio é de A.
  const rows = [evalRow({ clientId: "B", id: "L1", adId: "adA", pageId: "pB_exclusiva", notifiedAt: NOW, notifyStatus: "SENT" })];
  const f = fakeDb(rows);
  const s = await est.evaluateRows(rows as never, { router: router(), now: NOW, db: f.db as never, log: { warn: () => undefined } as never });
  assert.equal(s.blocked, 1);
  assert.equal(rows[0].routingState, "BLOCKED_OTHER_OWNER");
  assert.equal(rows[0].routingOwnerClientId, "A");
  // pendência resolvida para A (o replay confere se A tem a linha e grava se faltar)
  const q = f.quarantine.get("L1")!;
  assert.equal(q.state, "resolvida");
  assert.equal(q.ownerClientId, "A");
  assert.equal(q.adId, "adA");
  assert.ok(!("name" in q) && !("phone" in q) && !("email" in q) && !("fieldData" in q), "pendência sem dado pessoal");
});

test("evaluateRows: OWNED libera o aviso retido; escrita exige a versão lida (corrida = fica para depois)", async () => {
  const rows = [
    evalRow({ clientId: "A", id: "OPEN", adId: "adA" }), // sem estado, aviso aberto → OWNED + liberado agora
    evalRow({ clientId: "A", id: "OLD", adId: "adA", notifyStatus: "SKIPPED", notifiedAt: NOW, notifyError: est.QUARANTINE_TEXT }), // rodada 2: pulado
    evalRow({ clientId: "A", id: "DONE", adId: "adA", routingState: "OWNED", notifyStatus: "SENT", notifiedAt: NOW }),
    evalRow({ clientId: "B", id: "Q", pageId: "pAB" }), // orgânico em página dos dois
    evalRow({ clientId: "A", id: "RACE", adId: "adA", routingVersion: 4n }),
  ];
  const f = fakeDb(rows);
  rows[4].routingVersion = 5n; // retirada da prova entre a leitura e a escrita (versão subiu)
  const read = rows.map((r) => ({ ...r, ...(r.id === "RACE" ? { routingVersion: 4n } : {}) }));
  const s = await est.evaluateRows(read as never, { router: router(), now: NOW, db: f.db as never, log: { warn: () => undefined } as never });
  assert.deepEqual({ owned: s.owned, quarantined: s.quarantined, released: s.released, raced: s.raced }, { owned: 3, quarantined: 1, released: 2, raced: 1 });
  assert.equal(rows[0].routingReleasedAt, NOW);
  assert.equal(rows[1].notifyStatus, "PENDING");
  assert.equal(rows[1].notifiedAt, null);
  assert.equal(rows[2].routingReleasedAt, undefined, "linha que já era OWNED não mexe no aviso");
  assert.equal(rows[3].routingState, "QUARANTINED");
  assert.equal(rows[3].routingReason, "sem_anuncio_pagina_compartilhada");
  assert.equal(f.quarantine.get("Q")?.state, "aberta");
  assert.equal(rows[4].routingState, null, "linha suja de novo continua sem prova");
  assert.equal(rows[0].routingVersion, 1n, "a escrita sobe a versão");
});

test("V3-2: dois avaliadores concorrentes: o velho (entradas antigas) não grava OWNED por cima do novo", async () => {
  // A linha foi lida por dois avaliadores na versão 0. O primeiro (novo) grava; o segundo, com a mesma versão lida,
  // não grava (mesmo que a decisão dele fosse OWNED). E a volta a nulo (retirada) entre leitura e escrita também ganha.
  const rows = [evalRow({ clientId: "B", id: "L", adId: "adA" })];
  const f = fakeDb(rows);
  const readOld = rows.map((r) => ({ ...r }));
  const readNew = rows.map((r) => ({ ...r }));
  const newer = await est.evaluateRows(readNew as never, { router: router(), now: NOW, db: f.db as never, log: { warn: () => undefined } as never });
  assert.equal(newer.blocked, 1);
  assert.equal(rows[0].routingState, "BLOCKED_OTHER_OWNER");
  // avaliador velho: roteador antigo em que adA era de B
  const oldRouter = new LeadRouter({ owners: async (level, ids) => new Map(level === "anuncio" ? ids.map((i) => [i, [{ clientId: "B", adAccountId: "act_b" }]]) as never : []), pageClients: async () => [], liveClients: async () => live({ B: ["act_b"] }) });
  const older = await est.evaluateRows(readOld as never, { router: oldRouter, now: NOW, db: f.db as never, log: { warn: () => undefined } as never });
  assert.equal(older.raced, 1);
  assert.equal(rows[0].routingState, "BLOCKED_OTHER_OWNER", "o avaliador velho não restaura OWNED");
  // retirada (volta a nulo, versão +1) entre a leitura e a escrita: a escrita não volta a OWNED
  const read3 = rows.map((r) => ({ ...r }));
  Object.assign(rows[0], { routingState: null, routingVersion: BigInt(rows[0].routingVersion as never) + 1n });
  const third = await est.evaluateRows(read3 as never, { router: oldRouter, now: NOW, db: f.db as never, log: { warn: () => undefined } as never });
  assert.equal(third.raced, 1);
  assert.equal(rows[0].routingState, null);
});

test("releaseData: só aviso aberto ou pulado pelo roteamento; FAILED/SENT não reabre", () => {
  assert.deepEqual(est.releaseData({ routingState: null, notifiedAt: null, notifyStatus: "RETRY", notifyError: null }, NOW), { routingReleasedAt: NOW });
  assert.deepEqual(est.releaseData({ routingState: "OWNED", notifiedAt: null, notifyStatus: "PENDING", notifyError: null }, NOW), {});
  assert.deepEqual(est.releaseData({ routingState: "QUARANTINED", notifiedAt: NOW, notifyStatus: "SENT", notifyError: null }, NOW), {});
  assert.equal(est.releaseData({ routingState: "BLOCKED_OTHER_OWNER", notifiedAt: NOW, notifyStatus: "SKIPPED", notifyError: est.NOT_OWNER_TEXT }, NOW).notifyStatus, "PENDING");
});

test("recordPendency: aberta sem dono, resolvida com dono; entregue não regride", async () => {
  const f = fakeDb([]);
  const refs = { adId: "adX", adsetId: null, campaignId: null, pageId: "pAB" };
  await est.recordPendency(f.db as never, { leadgenId: "P1", refs, formId: "F1", route: { ok: false, reason: "anuncio_desconhecido_pagina_compartilhada", clientIds: ["A", "B"] }, origin: "webhook", seenBy: null, now: NOW });
  assert.deepEqual({ ...f.quarantine.get("P1"), lastSeenAt: undefined, firstSeenAt: undefined, nextAt: undefined }, {
    leadgenId: "P1", formId: "F1", pageId: "pAB", adId: "adX", adsetId: null, campaignId: null, reason: "anuncio_desconhecido_pagina_compartilhada",
    candidateClientIds: ["A", "B"], lastSeenAt: undefined, origin: "webhook", seenByClientId: null, state: "aberta", ownerClientId: null, resolvedAt: null, nextAt: undefined, firstSeenAt: undefined,
  });
  await est.recordPendency(f.db as never, { leadgenId: "P1", refs, formId: "F1", route: { ok: true, clientId: "A", adAccountId: "act_a", via: "anuncio" }, origin: "busca", seenBy: "B", now: NOW });
  assert.equal(f.quarantine.get("P1")?.state, "resolvida");
  assert.equal(f.quarantine.get("P1")?.ownerClientId, "A");
  f.quarantine.get("P1")!.state = "entregue";
  await est.recordPendency(f.db as never, { leadgenId: "P1", refs, formId: "F1", route: { ok: false, reason: "sem_referencia", clientIds: [] }, origin: "busca", seenBy: "B", now: NOW });
  assert.equal(f.quarantine.get("P1")?.state, "entregue");
});

test("V3-1: changedAccounts: contas cuja seleção mudou (status conta todas; sumido/novo)", () => {
  const s = (live: boolean, accs: string[]) => ({ live, accounts: new Set(accs) });
  assert.deepEqual([...est.changedAccounts(s(true, ["act_1"]), s(true, ["act_1"]))], []);
  assert.deepEqual([...est.changedAccounts(s(true, ["act_1"]), s(true, ["act_1", "act_2"]))], ["act_2"]);
  assert.deepEqual([...est.changedAccounts(s(true, ["act_1", "act_2"]), s(false, ["act_1", "act_2"]))].sort(), ["act_1", "act_2"]);
  assert.deepEqual([...est.changedAccounts(null, s(true, ["act_3"]))], ["act_3"]);
  assert.deepEqual([...est.changedAccounts(s(true, ["act_4"]), null)], ["act_4"]);
});

test("V3-1: structureDelta: anúncio/conjunto/campanha novos ou de outra conta e página com uso novo", () => {
  const m = (o: Record<string, string>) => new Map(Object.entries(o));
  const a = { ads: m({ ad1: "act_a" }), adsets: m({ s1: "act_a" }), campaigns: m({}), pages: new Set(["P|act_a"]) };
  const b = { ads: m({ ad1: "act_a" }), adsets: m({ s1: "act_b", s2: "act_a" }), campaigns: m({ c1: "act_a" }), pages: new Set(["P|act_a", "Q|act_a"]) };
  assert.deepEqual(est.structureDelta(a, b), { adIds: [], adsetIds: ["s1", "s2"], campaignIds: ["c1"], pageIds: ["Q"] });
  assert.deepEqual(est.structureDelta(a, a), { adIds: [], adsetIds: [], campaignIds: [], pageIds: [] });
});

// ---------------------------------------------------------------------------
// Replay da pendência (R5: dono sem busca agendada, webhook já respondido, janela móvel)
// ---------------------------------------------------------------------------
function replayWorld(pend: Row[], existing: Record<string, string | null> = {}) {
  const calls: string[] = [];
  const store = new Map<string, Row>(pend.map((p) => [String(p.leadgenId), { attempts: 0, firstSeenAt: NOW, formId: "F1", pageId: null, adId: null, adsetId: null, campaignId: null, state: "aberta", nextAt: NOW, ...p }]));
  const deps = {
    fetchLead: async (c: string, p: string, id: string): Promise<unknown> => (calls.push(`fetch:${c}:${p}:${id}`), { id, created_time: "2026-10-01T10:00:00+0000", ad_id: store.get(id)?.adId, form_id: "F1", field_data: [] }),
    formPage: async (c: string, f: string) => (calls.push(`formPage:${c}:${f}`), "pA"),
    pageAccounts: async () => ["act_a"],
    existing: async (c: string, id: string) => (`${c}:${id}` in existing ? { routingState: existing[`${c}:${id}`] } : null),
    epoch: async () => 7n,
    write: async (c: string, lead: unknown, ctx: Row): Promise<"gravado" | "invalido" | "vinculo_mudou"> => (calls.push(`write:${c}:${(lead as Row).id}:${ctx.adAccountId}:${ctx.via}:e${String(ctx.epoch)}`), "gravado"),
    dirty: async (c: string, id: string) => void calls.push(`dirty:${c}:${id}`),
    kick: (c: string) => void calls.push(`kick:${c}`),
    db: {
      adsLeadQuarantine: {
        findMany: async () => [...store.values()].filter((x) => ["aberta", "resolvida"].includes(String(x.state)) && (x.nextAt as Date) <= NOW),
        update: async (a: { where: { leadgenId: string }; data: Row }) => (Object.assign(store.get(a.where.leadgenId)!, a.data), {}),
        updateMany: async () => ({ count: 0 }),
      },
    },
  };
  return { deps, calls, store };
}

test("R5: replay grava no dono sem busca agendada (pendência por id, lida pela Graph com o token do dono)", async () => {
  // Lead de A visto pela busca de B (A sem busca agendada): pendência resolvida; o replay relê e grava em A.
  const w = replayWorld([{ leadgenId: "L1", adId: "adA", state: "resolvida", ownerClientId: "A" }]);
  const s = await est.processPendencies({ router: router(), now: NOW, deps: w.deps as never });
  assert.equal(s.entregues, 1);
  assert.deepEqual(w.calls, ["formPage:A:F1", "fetch:A:pA:L1", "write:A:L1:act_a:anuncio:e7", "kick:A"]);
  assert.equal(w.store.get("L1")?.state, "entregue");
});

test("R5: pendência aberta sem dono continua aberta com espera crescente; com mais de 90 dias, descartada", async () => {
  const w = replayWorld([{ leadgenId: "L2", pageId: "pAB" }, { leadgenId: "L3", pageId: "pAB", firstSeenAt: new Date(NOW.getTime() - 91 * 86_400_000) }]);
  const s = await est.processPendencies({ router: router(), now: NOW, deps: w.deps as never });
  assert.deepEqual({ abertas: s.abertas, descartadas: s.descartadas }, { abertas: 2, descartadas: 1 });
  assert.equal(w.store.get("L2")?.state, "aberta");
  assert.equal(w.store.get("L2")?.attempts, 1);
  assert.ok((w.store.get("L2")?.nextAt as Date).getTime() > NOW.getTime());
  assert.equal(w.store.get("L3")?.state, "descartada");
  assert.ok(!w.calls.some((c) => c.startsWith("fetch")), "sem dono não lê a Graph");
});

test("R5: dono já tem a linha (busca do dono gravou): entregue; linha sem prova é reavaliada", async () => {
  const w = replayWorld([{ leadgenId: "L4", adId: "adA" }, { leadgenId: "L5", adId: "adA" }], { "A:L4": "OWNED", "A:L5": null });
  await est.processPendencies({ router: router(), now: NOW, deps: w.deps as never });
  assert.deepEqual(w.calls, ["dirty:A:L5"]);
  assert.equal(w.store.get("L4")?.state, "entregue");
  assert.equal(w.store.get("L5")?.state, "entregue");
});

test("R5: Graph devolve anúncio de outro dono: não grava (confere de novo com as referências da Graph)", async () => {
  const w = replayWorld([{ leadgenId: "L6", adId: "adA" }]);
  w.deps.fetchLead = async (c: string, p: string, id: string) => (w.calls.push(`fetch:${c}:${p}:${id}`), { id, created_time: "2026-10-01T10:00:00+0000", ad_id: "222", form_id: "F1", field_data: [] });
  await est.processPendencies({ router: router(), now: NOW, deps: w.deps as never });
  assert.ok(!w.calls.some((c) => c.startsWith("write")));
  assert.equal(w.store.get("L6")?.state, "resolvida");
  assert.equal(w.store.get("L6")?.ownerClientId, "B");
  assert.equal(w.store.get("L6")?.lastError, "roteamento_divergente");
});

test("R5: falha da Graph agenda de novo sem perder a pendência", async () => {
  const w = replayWorld([{ leadgenId: "L7", adId: "adA" }]);
  w.deps.fetchLead = async () => {
    throw Object.assign(new Error("x"), { isRateLimit: true });
  };
  const s = await est.processPendencies({ router: router(), now: NOW, deps: w.deps as never });
  assert.equal(s.falhas, 1);
  assert.equal(w.store.get("L7")?.state, "resolvida");
  assert.equal(w.store.get("L7")?.lastError, "limite");
  assert.equal(w.store.get("L7")?.attempts, 1);
});

test("V3-3: vínculo mudou durante a Graph (época diferente): nada gravado, pendência volta já sem gastar tentativa", async () => {
  const w = replayWorld([{ leadgenId: "L8", adId: "adA", state: "resolvida", ownerClientId: "A" }]);
  w.deps.write = async (c: string, lead: unknown, ctx: Row) => (w.calls.push(`write:${c}:${(lead as Row).id}:e${String(ctx.epoch)}`), "vinculo_mudou" as const);
  const s = await est.processPendencies({ router: router(), now: NOW, deps: w.deps as never });
  assert.equal(s.entregues, 0);
  assert.ok(!w.calls.includes("kick:A"));
  assert.equal(w.store.get("L8")?.state, "resolvida");
  assert.equal(w.store.get("L8")?.lastError, "vinculo_mudou");
  assert.equal(w.store.get("L8")?.attempts, 0);
  assert.equal((w.store.get("L8")?.nextAt as Date).getTime(), NOW.getTime());
});

test("V4-4: pendência entregue ao dono antigo reabre quando outro dono é provado (e não reabre para o mesmo dono)", async () => {
  const f = fakeDb([]);
  const refs = { adId: "adX", adsetId: null, campaignId: null, pageId: "pAB" };
  await est.recordPendency(f.db as never, { leadgenId: "P9", refs, formId: "F1", route: { ok: true, clientId: "A", adAccountId: "act_a", via: "anuncio" }, origin: "webhook", seenBy: null, now: NOW });
  Object.assign(f.quarantine.get("P9")!, { state: "entregue", deliveredAt: NOW, attempts: 3 });
  // mesmo dono: continua entregue (deduplicação)
  await est.recordPendency(f.db as never, { leadgenId: "P9", refs, formId: "F1", route: { ok: true, clientId: "A", adAccountId: "act_a", via: "anuncio" }, origin: "reavaliacao", seenBy: null, now: NOW });
  assert.equal(f.quarantine.get("P9")?.state, "entregue");
  // a reavaliação prova B: reabre para B, já
  const later = new Date(NOW.getTime() + 60_000);
  await est.recordPendency(f.db as never, { leadgenId: "P9", refs, formId: "F1", route: { ok: true, clientId: "B", adAccountId: "act_b", via: "anuncio" }, origin: "reavaliacao", seenBy: null, now: later });
  const q = f.quarantine.get("P9")!;
  assert.equal(q.state, "resolvida", "entregue ao dono antigo nunca reabre");
  assert.equal(q.ownerClientId, "B");
  assert.equal((q.nextAt as Date).getTime(), later.getTime());
  assert.equal(q.attempts, 0);
});
