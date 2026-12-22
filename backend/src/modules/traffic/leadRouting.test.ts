/**
 * Roteamento do lead pelo dono do anúncio (FIX-lead-cliente). Sem banco.
 *   cd backend && node --import tsx --test src/modules/traffic/leadRouting.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { decideLeadRoute, LeadRouter, leadOwnerGuardOn } = await import("./leadRouting.js");
const sync = await import("./traffic.sync.js");

const A = { clientId: "A", adAccountId: "act_a" };
const B = { clientId: "B", adAccountId: "act_b" };

test("decideLeadRoute: anúncio de um cliente decide, mesmo com página compartilhada", () => {
  assert.deepEqual(decideLeadRoute({ level: "anuncio", owners: [A] }, ["A", "B"], true), { ok: true, clientId: "A", adAccountId: "act_a", via: "anuncio" });
});

test("decideLeadRoute: anúncio em dois clientes é quarentena", () => {
  assert.deepEqual(decideLeadRoute({ level: "anuncio", owners: [B, A] }, null, true), { ok: false, reason: "anuncio_em_varios_clientes", clientIds: ["A", "B"] });
});

test("decideLeadRoute: sem anúncio conhecido, a página decide só se for de um cliente", () => {
  assert.deepEqual(decideLeadRoute(null, ["A"], false), { ok: true, clientId: "A", adAccountId: null, via: "pagina" });
  assert.deepEqual(decideLeadRoute(null, ["B", "A", "A"], false), { ok: false, reason: "sem_anuncio_pagina_compartilhada", clientIds: ["A", "B"] });
  assert.deepEqual(decideLeadRoute(null, ["A", "B"], true), { ok: false, reason: "anuncio_desconhecido_pagina_compartilhada", clientIds: ["A", "B"] });
  assert.deepEqual(decideLeadRoute(null, [], false), { ok: false, reason: "pagina_sem_cliente", clientIds: [] });
  assert.deepEqual(decideLeadRoute(null, null, false), { ok: false, reason: "sem_referencia", clientIds: [] });
});

test("LeadRouter: anúncio novo cai no conjunto, depois na campanha; consultas em lote e com cache", async () => {
  const calls: Array<[string, string[]]> = [];
  const known: Record<string, Record<string, Array<typeof A>>> = { anuncio: { ad1: [A] }, conjunto: { set1: [B] }, campanha: { camp1: [A] } };
  const r = new LeadRouter({
    owners: async (level, ids) => (calls.push([level, ids]), new Map(ids.filter((i) => known[level][i]).map((i) => [i, known[level][i]]))),
    pageClients: async () => ["A", "B"],
  });
  await r.prime([
    { adId: "ad1", adsetId: "set1", campaignId: "camp1", pageId: "p" },
    { adId: "adX", adsetId: "set1", campaignId: "camp1", pageId: "p" },
  ]);
  assert.deepEqual(calls, [["anuncio", ["ad1", "adX"]], ["conjunto", ["set1"]]], "campanha só de quem segue sem dono");
  assert.deepEqual(await r.route({ adId: "ad1", adsetId: "set1", campaignId: "camp1", pageId: "p" }), { ok: true, clientId: "A", adAccountId: "act_a", via: "anuncio" });
  assert.deepEqual(await r.route({ adId: "adX", adsetId: "set1", campaignId: "camp1", pageId: "p" }), { ok: true, clientId: "B", adAccountId: "act_b", via: "conjunto" });
  assert.deepEqual(await r.route({ adId: "adX", adsetId: "setX", campaignId: "camp1", pageId: "p" }), { ok: true, clientId: "A", adAccountId: "act_a", via: "campanha" });
  assert.deepEqual(await r.route({ adId: null, adsetId: null, campaignId: null, pageId: "p" }), { ok: false, reason: "sem_anuncio_pagina_compartilhada", clientIds: ["A", "B"] });
  assert.equal(calls.length, 4, "depois só o conjunto setX e a campanha camp1");
});

test("leadOwnerGuardOn: ligado por padrão; só LEAD_OWNER_GUARD_DISABLED=1 desliga", () => {
  const antes = process.env.LEAD_OWNER_GUARD_DISABLED;
  try {
    delete process.env.LEAD_OWNER_GUARD_DISABLED;
    assert.equal(leadOwnerGuardOn(), true);
    for (const v of ["0", "true", ""]) {
      process.env.LEAD_OWNER_GUARD_DISABLED = v;
      assert.equal(leadOwnerGuardOn(), true, v);
    }
    process.env.LEAD_OWNER_GUARD_DISABLED = "1";
    assert.equal(leadOwnerGuardOn(), false);
  } finally {
    if (antes === undefined) delete process.env.LEAD_OWNER_GUARD_DISABLED;
    else process.env.LEAD_OWNER_GUARD_DISABLED = antes;
  }
});

/** jobLeads do cliente B numa página que A também usa. */
function sharedPageJob(guardOff = false) {
  const upserts: Array<{ clientId: string; rows: unknown[][] }> = [];
  const pendencies: Array<{ leadgenId: string; route: { ok: boolean; clientId?: string; reason?: string }; origin: string; seenBy: string }> = [];
  const t = "2026-12-13T11:59:00+0000";
  const deps = {
    db: {
      adsAd: { findMany: async () => [] },
      adsLeadForm: { findMany: async () => [], upsert: async () => ({}), update: async () => ({}) },
      adsLead: { findFirst: async () => null, findMany: async () => [] },
      adsAccount: { update: async () => ({}) },
    } as never,
    pendency: async (p: (typeof pendencies)[number]) => void pendencies.push(p),
    pageIds: async () => ["111"],
    managedPages: async () => [{ id: "111", name: "Página" }],
    pageGetAll: async (_c: string, _p: string, path: string) =>
      path.endsWith("/leadgen_forms")
        ? [{ id: "F1", name: "F", status: "ACTIVE", leads_count: 3 }]
        : [
            { id: "L_A", created_time: t, ad_id: "adA", form_id: "F1", field_data: [] },
            { id: "L_B", created_time: t, ad_id: "adB", form_id: "F1", field_data: [] },
            { id: "L_ORG", created_time: t, form_id: "F1", is_organic: true, field_data: [] },
          ],
    upsertRows: async (clientId: string, _cols: unknown, rows: unknown[][]) => (upserts.push({ clientId, rows }), rows.length),
    kick: () => undefined,
    router: () =>
      new LeadRouter({
        owners: async (level, ids) => new Map(level === "anuncio" ? ids.flatMap((i) => (i === "adA" ? [[i, [A]]] : i === "adB" ? [[i, [B]]] : [])) as never : []),
        pageClients: async () => ["A", "B"],
      }),
  };
  return { deps, upserts, guardOff, pendencies };
}

test("jobLeads de B em página compartilhada: grava só o lead do anúncio de B; orgânico em quarentena no parcial", async () => {
  const f = sharedPageJob();
  const r = await sync.jobLeads("B", "act_b", false, f.deps);
  assert.deepEqual(f.upserts.map((u) => [u.clientId, u.rows.map((x) => `${x[0]}:${x[1]}:${x[2]}`)]), [["B", ["B:L_B:act_b"]]]);
  assert.equal(r.rows, 1);
  assert.match(r.partial ?? "", /1 lead\(s\) em quarentena/);
  // rodada 3: gravado com a prova (OWNED pelo anúncio); o de A e o orgânico viram pendência durável (só ids)
  const row = f.upserts[0].rows[0];
  const byCol = Object.fromEntries(sync.LEAD_COLS.map((c, i) => [c.name, row[i]]));
  assert.equal(byCol.routing_state, "OWNED");
  assert.equal(byCol.routing_owner_client_id, "B");
  assert.equal(byCol.routing_reason, "anuncio");
  assert.ok(byCol.routing_checked_at instanceof Date);
  assert.deepEqual(f.pendencies.map((p) => [p.leadgenId, p.route.ok ? `dono:${p.route.clientId}` : p.route.reason, p.origin, p.seenBy]).sort(), [
    ["L_A", "dono:A", "busca", "B"],
    ["L_ORG", "sem_anuncio_pagina_compartilhada", "busca", "B"],
  ]);
});

test("jobLeads com LEAD_OWNER_GUARD_DISABLED=1: grava tudo no cliente que buscou (comportamento anterior)", async () => {
  process.env.LEAD_OWNER_GUARD_DISABLED = "1";
  try {
    const f = sharedPageJob(true);
    const r = await sync.jobLeads("B", "act_b", false, f.deps);
    assert.equal(r.rows, 3);
    assert.deepEqual(f.upserts[0].rows.map((x) => x[0]), ["B", "B", "B"]);
    // sem a guarda, nada é provado: estado nulo
    const st = sync.LEAD_COLS.findIndex((c) => c.name === "routing_state");
    assert.deepEqual(f.upserts[0].rows.map((x) => x[st]), [null, null, null]);
  } finally {
    delete process.env.LEAD_OWNER_GUARD_DISABLED;
  }
});

// ---------------------------------------------------------------------------
// Revisão: R4 (conta em dois clientes), vínculo atual, R5 (quarentena se recupera), custo do prime
// ---------------------------------------------------------------------------
const live = (m: Record<string, string[]>) => new Map(Object.entries(m).map(([k, v]) => [k, new Set(v)]));

test("R4: anúncio só em A, mas a conta está selecionada por A e B: quarentena conta_em_varios_clientes", async () => {
  const r = new LeadRouter({
    owners: async (level, ids) => new Map(level === "anuncio" ? ids.filter((i) => i === "ad1").map((i) => [i, [{ clientId: "A", adAccountId: "act_1" }]] as const) : []),
    pageClients: async () => ["A"],
    liveClients: async () => live({ A: ["act_1"], B: ["act_1", "act_2"] }),
  });
  assert.deepEqual(await r.route({ adId: "ad1", adsetId: null, campaignId: null, pageId: "p" }), { ok: false, reason: "conta_em_varios_clientes", clientIds: ["A", "B"] });
});

test("vínculo atual: dono apagado/CANCELADO ou que não seleciona mais a conta = quarentena (nunca cai na página)", async () => {
  const mk = (l: Record<string, string[]>) =>
    new LeadRouter({
      owners: async (level, ids) => new Map(level === "anuncio" ? ids.map((i) => [i, [{ clientId: "A", adAccountId: "123" }]] as const) : []),
      pageClients: async () => ["B"],
      liveClients: async () => live(l),
    });
  assert.equal((await mk({ B: ["act_9"] }).route({ adId: "ad1", adsetId: null, campaignId: null, pageId: "p" })).ok, false);
  assert.deepEqual(await mk({ A: ["act_9"], B: [] }).route({ adId: "ad1", adsetId: null, campaignId: null, pageId: "p" }), { ok: false, reason: "dono_sem_vinculo_atual", clientIds: ["A"] });
  // "123" e "act_123" são a mesma conta
  assert.deepEqual(await mk({ A: ["act_123"] }).route({ adId: "ad1", adsetId: null, campaignId: null, pageId: "p" }), { ok: true, clientId: "A", adAccountId: "act_123", via: "anuncio" });
});

test("vínculo atual: rastro de cliente apagado (ou de outra organização que não existe mais) não divide a página", async () => {
  const r = new LeadRouter({ owners: async () => new Map(), pageClients: async () => ["A", "B_apagado"], liveClients: async () => live({ A: [] }) });
  assert.deepEqual(await r.route({ adId: null, adsetId: null, campaignId: null, pageId: "p" }), { ok: true, clientId: "A", adAccountId: null, via: "pagina" });
  // cliente vigente de outra organização continua dividindo a página
  const r2 = new LeadRouter({ owners: async () => new Map(), pageClients: async () => ["A", "C_outra_org"], liveClients: async () => live({ A: [], C_outra_org: [] }) });
  assert.equal((await r2.route({ adId: null, adsetId: null, campaignId: null, pageId: "p" })).ok, false);
});

test("custo: prime só busca conjunto e campanha de quem tem anúncio desconhecido", async () => {
  const calls: Array<[string, number]> = [];
  const r = new LeadRouter({
    owners: async (level, ids) => (calls.push([level, ids.length]), new Map(level === "anuncio" ? ids.filter((i) => i.startsWith("k")).map((i) => [i, [A]] as const) : [])),
    pageClients: async () => [],
  });
  await r.prime([
    { adId: "k1", adsetId: "s1", campaignId: "c1", pageId: null },
    { adId: "k2", adsetId: "s2", campaignId: "c2", pageId: null },
  ]);
  assert.deepEqual(calls, [["anuncio", 2]], "anúncios conhecidos: nenhuma consulta de conjunto/campanha");
});

test("R5: lead em quarentena (anúncio desconhecido) volta na próxima busca quando o anúncio entra na base", async () => {
  let known = false;
  const forms = new Map<string, { leadsCount: number | null; lastFetchedAt: Date | null }>();
  const upserts: string[] = [];
  const reopened: string[][] = [];
  const pend = new Map<string, { formId: string | null; open: boolean }>();
  const t = "2026-12-13T11:59:00+0000";
  const deps = {
    pendency: async (p: { leadgenId: string; formId: string | null; route: { ok: boolean } }) => void pend.set(p.leadgenId, { formId: p.formId, open: true }),
    openPendencyForms: async (ids: string[]) => new Set([...pend.values()].filter((x) => x.open && x.formId && ids.includes(x.formId)).map((x) => x.formId!)),
    db: {
      adsAd: { findMany: async () => [] },
      adsLeadForm: {
        findMany: async () => [...forms].map(([id, f]) => ({ id, ...f })),
        upsert: async () => ({}),
        update: async (a: { where: { clientId_id: { id: string } }; data: { lastFetchedAt: Date; leadsCount: number | null } }) =>
          (forms.set(a.where.clientId_id.id, { leadsCount: a.data.leadsCount, lastFetchedAt: a.data.lastFetchedAt }), {}),
      },
      adsLead: { findFirst: async () => null, findMany: async () => [] },
      adsAccount: { update: async () => ({}) },
    } as never,
    pageIds: async () => ["111"],
    managedPages: async () => [{ id: "111", name: "P" }],
    pageGetAll: async (_c: string, _p: string, path: string) =>
      path.endsWith("/leadgen_forms") ? [{ id: "F1", leads_count: 1 }] : [{ id: "L1", created_time: t, ad_id: "adNovo", form_id: "F1", field_data: [] }],
    upsertRows: async (_c: string, _cols: unknown, rows: unknown[][]) => (rows.forEach((r) => upserts.push(String(r[1]))), rows.length),
    kick: () => undefined,
    router: () =>
      new LeadRouter({
        owners: async (level, ids) => new Map(known && level === "anuncio" ? ids.map((i) => [i, [B]] as const) : []),
        pageClients: async () => ["A", "B"],
      }),
    reopen: async (_c: string, ids: string[]) => (reopened.push(ids), 0),
  };
  const r1 = await sync.jobLeads("B", "act_b", false, deps);
  assert.equal(r1.rows, 0);
  assert.match(r1.partial ?? "", /quarentena/);
  assert.equal(forms.get("F1")?.leadsCount, 1, "rodada 3: o contador avança (a pendência durável segura o formulário)");
  assert.deepEqual([...pend.keys()], ["L1"]);
  known = true; // a estrutura leu o anúncio
  const r2 = await sync.jobLeads("B", "act_b", false, deps); // mesmo contador da Meta
  assert.equal(r2.rows, 1, "a busca incremental pulou o formulário (contador igual) e o lead ficou perdido");
  assert.deepEqual(upserts, ["L1"]);
  assert.deepEqual(reopened.at(-1), ["L1"], "o aviso pulado pelo roteamento é reaberto");
});

// ---------------------------------------------------------------------------
// Rodada 3: vínculo atual antes de "vários donos" e também no rastro de página
// ---------------------------------------------------------------------------
test("rodada 3: cópia histórica do anúncio (cliente CANCELADO/apagado ou que desmarcou a conta) não impede o dono vigente", async () => {
  const mk = (l: Record<string, string[]>) =>
    new LeadRouter({
      owners: async (level, ids) => new Map(level === "anuncio" ? ids.map((i) => [i, [{ clientId: "A", adAccountId: "act_a" }, { clientId: "B", adAccountId: "act_b" }]] as const) : []),
      pageClients: async () => [],
      liveClients: async () => live(l),
    });
  const ref = { adId: "ad1", adsetId: null, campaignId: null, pageId: "p" };
  // B CANCELADO ou apagado (fora dos vigentes)
  assert.deepEqual(await mk({ A: ["act_a"] }).route(ref), { ok: true, clientId: "A", adAccountId: "act_a", via: "anuncio" });
  // B vigente, mas não seleciona mais a conta da cópia
  assert.deepEqual(await mk({ A: ["act_a"], B: ["act_z"] }).route(ref), { ok: true, clientId: "A", adAccountId: "act_a", via: "anuncio" });
  // os dois com vínculo atual: ambíguo de verdade
  assert.deepEqual(await mk({ A: ["act_a"], B: ["act_b"] }).route(ref), { ok: false, reason: "anuncio_em_varios_clientes", clientIds: ["A", "B"] });
  // nenhum com vínculo atual
  assert.deepEqual(await mk({ A: ["act_z"] }).route(ref), { ok: false, reason: "dono_sem_vinculo_atual", clientIds: ["A", "B"] });
});

test("rodada 3: na página, só conta o uso cuja conta o cliente seleciona hoje", async () => {
  const mk = (l: Record<string, string[]>) =>
    new LeadRouter({
      owners: async () => new Map(),
      pageClients: async () => [{ clientId: "A", adAccountId: "act_a" }, { clientId: "B", adAccountId: "123" }],
      liveClients: async () => live(l),
    });
  const org = { adId: null, adsetId: null, campaignId: null, pageId: "p" };
  // B desmarcou a conta do rastro: não divide mais a página com A
  assert.deepEqual(await mk({ A: ["act_a"], B: ["act_outra"] }).route(org), { ok: true, clientId: "A", adAccountId: null, via: "pagina" });
  // B seleciona a conta (123 = act_123): página compartilhada
  assert.deepEqual(await mk({ A: ["act_a"], B: ["act_123"] }).route(org), { ok: false, reason: "sem_anuncio_pagina_compartilhada", clientIds: ["A", "B"] });
  // A também desmarcou: página sem cliente com vínculo
  assert.deepEqual(await mk({ A: [], B: [] }).route(org), { ok: false, reason: "pagina_sem_cliente", clientIds: [] });
});
