/**
 * FIX-lead-cliente (H1-12 / DST-29), no Postgres de teste: página usada por dois clientes (A e B).
 * O lead do anúncio de A só pode ser gravado em A e o aviso de lead novo só pode sair para A.
 * Lead orgânico (sem anúncio) na página compartilhada fica em quarentena: nem A nem B, sem aviso.
 * Rodada 3: cada linha guarda o estado do roteamento (routing_state); toda leitura só libera OWNED.
 * Busca (jobLeads) real com banco real; só a Graph e os canais do aviso são falsos.
 * Sem ALLOW_DB_TESTS=1 pula.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const P = `fixlead${Date.now().toString(36)}`;
const orgId = `${P}-org`;
const A = `${P}-a`;
const B = `${P}-b`;
const ACT_A = `act_${P}a`;
const ACT_B = `act_${P}b`;
const PAGE = `9${Date.now()}`;
const FORM = `${PAGE}1`;
const AD_A = `${PAGE}2`;
const ADSET_A = `${PAGE}3`;
const CAMP_A = `${PAGE}4`;
const LEAD_AD = `${PAGE}5`;
const LEAD_ORG = `${PAGE}6`;
const LEAD_NEW_AD = `${PAGE}7`;
const AD_NEW = `${PAGE}8`;

const db = async () => (await import("../../services/db.js")).prisma;

// Os ganchos abaixo caem no comportamento da rodada 3 quando a função nova não existe: assim os testes da rodada 4
// rodam também numa cópia do código antigo (731477f8) e falham pelo motivo da revisão, não por import.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Old = any;

/** Mesma transação da rota PUT /clients/:id (vínculo travado, mudança, retirada da prova). */
async function setLink(id: string, data: { selectedAdAccountIds?: string[]; status?: string }) {
  const prisma = await db();
  const est = await import("./leadRouting.estado.js");
  if (!(est as Old).lockClientLink) {
    // rodada 3: a rota só gravava e chamava kickLeadRouting; a foto do vínculo (holdClients) retinha o cliente mudado
    await prisma.client.update({ where: { id }, data: data as never });
    await (est as Old).holdClients?.([id], new Date());
    return;
  }
  await prisma.$transaction(async (tx) => {
    const before = await est.lockClientLink(tx, id);
    const u = await tx.client.update({ where: { id }, data: data as never });
    await est.applyLinkChange(tx, id, before, est.linkSnapOf(u));
  });
}

/** Leads que a Graph devolve para o formulário da página (os mesmos para quem buscar). */
function graphLeads() {
  const now = new Date(Date.now() - 60_000).toISOString();
  const fd = (n: string) => [{ name: "full_name", values: [n] }, { name: "phone_number", values: ["+5571999990000"] }];
  return [
    { id: LEAD_AD, created_time: now, ad_id: AD_A, adset_id: ADSET_A, campaign_id: CAMP_A, form_id: FORM, is_organic: false, platform: "fb", field_data: fd("Lead do anuncio de A") },
    { id: LEAD_ORG, created_time: now, form_id: FORM, is_organic: true, platform: "fb", field_data: fd("Lead organico") },
    // anúncio novo (estrutura ainda não leu), mas o conjunto é de A: vai para A pelo conjunto
    { id: LEAD_NEW_AD, created_time: now, ad_id: AD_NEW, adset_id: ADSET_A, campaign_id: CAMP_A, form_id: FORM, is_organic: false, platform: "ig", field_data: fd("Lead anuncio novo") },
  ];
}

async function jobDeps() {
  const sync = await import("./traffic.sync.js");
  const routing = await import("./leadRouting.js");
  const prisma = await db();
  const kicks: Array<{ clientId?: string; rows?: number }> = [];
  return {
    kicks,
    deps: {
      db: prisma,
      pageIds: sync.accountPageIds,
      managedPages: async () => [{ id: PAGE, name: "Página da rede" }],
      pageGetAll: async (_c: string, _p: string, path: string) => {
        if (path.endsWith("/leadgen_forms")) return [{ id: FORM, name: "Form", status: "ACTIVE", leads_count: 3 }];
        return graphLeads();
      },
      upsertRows: sync.upsertLeadRows,
      kick: (ctx?: { clientId?: string; rows?: number }) => void kicks.push(ctx ?? {}),
      router: () => new routing.LeadRouter(),
      reopen: sync.reopenRoutedLeads,
      pendency: async (p: never) => (await import("./leadRouting.estado.js")).recordPendency(prisma as never, p),
      openPendencyForms: async (ids: string[]) => (await import("./leadRouting.estado.js")).formsWithOpenPendency(ids),
      epoch: async () => (await import("./leadRouting.estado.js")).readEpoch(),
      formUpsert: async (u: never) => (await import("./leadRouting.estado.js")).upsertFormRouted(u),
    },
  };
}

after(async () => {
  if (!enabled) return;
  const prisma = await db();
  const ids = [A, B];
  await prisma.adsLead.deleteMany({ where: { clientId: { in: ids } } });
  await prisma.adsLeadQuarantine.deleteMany({ where: { leadgenId: { startsWith: PAGE } } });
  await prisma.leadRoutingLink.deleteMany({ where: { clientId: { in: ids } } });
  await prisma.adsLeadForm.deleteMany({ where: { clientId: { in: ids } } });
  await prisma.adsAd.deleteMany({ where: { clientId: { in: ids } } });
  await prisma.adsAdset.deleteMany({ where: { clientId: { in: ids } } });
  await prisma.adsCampaign.deleteMany({ where: { clientId: { in: ids } } });
  await prisma.adsCreative.deleteMany({ where: { clientId: { in: ids } } });
  await prisma.privacyRequest.deleteMany({ where: { clientId: { in: ids } } });
  await prisma.adsAccount.deleteMany({ where: { clientId: { in: ids } } });
  await prisma.client.deleteMany({ where: { id: { in: ids } } });
  await prisma.organization.deleteMany({ where: { id: orgId } });
  await prisma.$disconnect();
});

test("prepara: página compartilhada, anúncio, conjunto e campanha só de A", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const prisma = await db();
  await prisma.organization.create({ data: { id: orgId, name: P, slug: orgId } });
  for (const id of [A, B]) {
    await prisma.client.create({
      data: {
        id, organizationId: orgId, name: id, slug: id, createdAt: new Date(), updatedAt: new Date(), leadNotifyEnabled: true,
        leadNotifyWhatsapp: id === A ? "5571999990001" : "5521999990002", selectedAdAccountIds: [id === A ? ACT_A : ACT_B],
      },
    });
  }
  await prisma.adsAccount.create({ data: { clientId: A, adAccountId: ACT_A } });
  await prisma.adsAccount.create({ data: { clientId: B, adAccountId: ACT_B } });
  await prisma.adsCampaign.create({ data: { clientId: A, id: CAMP_A, adAccountId: ACT_A, name: "Camp A" } });
  await prisma.adsAdset.create({ data: { clientId: A, id: ADSET_A, adAccountId: ACT_A, campaignId: CAMP_A, name: "Conj A", promotedObject: { page_id: PAGE } } });
  await prisma.adsAd.create({ data: { clientId: A, id: AD_A, adAccountId: ACT_A, campaignId: CAMP_A, adsetId: ADSET_A, name: "Anúncio A" } });
  // B usa a mesma página num criativo dele (rede, reaproveitamento ou erro de página)
  await prisma.adsCreative.create({ data: { clientId: B, id: `${PAGE}9`, adAccountId: ACT_B, pageId: PAGE } });
});

test("busca de B na página compartilhada não grava o lead do anúncio de A em B", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const prisma = await db();
  const sync = await import("./traffic.sync.js");
  const b = await jobDeps();
  await sync.jobLeads(B, ACT_B, false, b.deps as never);
  const a = await jobDeps();
  await sync.jobLeads(A, ACT_A, false, a.deps as never);

  const rows = await prisma.adsLead.findMany({ where: { id: { in: [LEAD_AD, LEAD_ORG, LEAD_NEW_AD] } }, select: { clientId: true, id: true, adAccountId: true } });
  const where = (id: string) => rows.filter((r) => r.id === id).map((r) => r.clientId).sort();
  assert.deepEqual(where(LEAD_AD), [A], "lead do anúncio de A só em A");
  assert.equal(rows.find((r) => r.id === LEAD_AD)?.adAccountId, ACT_A, "conta do lead é a do anúncio");
  assert.deepEqual(where(LEAD_NEW_AD), [A], "anúncio ainda desconhecido: o conjunto de A decide");
  assert.deepEqual(where(LEAD_ORG), [], "orgânico na página compartilhada: quarentena, nenhum cliente");
  // rodada 3: gravado com a prova; o orgânico vira pendência durável (sem dado pessoal)
  const st = await prisma.adsLead.findMany({ where: { clientId: A, id: { in: [LEAD_AD, LEAD_NEW_AD] } }, select: { id: true, routingState: true, routingOwnerClientId: true, routingReason: true } });
  assert.deepEqual(st.map((r) => [r.id, r.routingState, r.routingOwnerClientId, r.routingReason]).sort(), [[LEAD_AD, "OWNED", A, "anuncio"], [LEAD_NEW_AD, "OWNED", A, "conjunto"]].sort());
  const q = await prisma.adsLeadQuarantine.findUnique({ where: { leadgenId: LEAD_ORG } });
  assert.equal(q?.state, "aberta");
  assert.equal(q?.reason, "sem_anuncio_pagina_compartilhada");
  assert.deepEqual([...(q?.candidateClientIds ?? [])].sort(), [A, B].sort());
  const seen = await prisma.adsLeadQuarantine.findUnique({ where: { leadgenId: LEAD_AD } });
  assert.equal(seen?.ownerClientId, A, "lead de A visto na busca de B: pendência resolvida para A");
});

// ---------------------------------------------------------------------------
// Rodada 3: estado persistido, consumidores, reavaliação, replay e backfill
// ---------------------------------------------------------------------------
const LEAD_SEMREF = `${PAGE}10`;
const LEAD_REPLAY = `${PAGE}11`;
const LEAD_V22 = `${PAGE}12`;
const PAGE_B = `8${Date.now()}`;

async function oldRow(clientId: string, id: string, o: Record<string, unknown> = {}) {
  const prisma = await db();
  const now = new Date(Date.now() - 60_000);
  await prisma.adsLead.deleteMany({ where: { clientId, id } });
  await prisma.adsLead.create({
    data: { clientId, id, adAccountId: clientId === A ? ACT_A : ACT_B, formId: FORM, pageId: PAGE, createdTime: now, name: `Lead ${id}`, phone: "+5571999990000", syncedAt: now, ...o },
  });
}

test("duplicata antiga em B (sem estado) não aparece em lista, detalhe, contagens, lote, aviso; backfill prova BLOCKED e o aviso nunca sai para B", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const prisma = await db();
  const repo = await import("./traffic.repo.js");
  const ln = await import("../notifications/leadNotify.js");
  const est = await import("./leadRouting.estado.js");
  // Linhas de antes da correção: o lead de A gravado em B e o orgânico da página compartilhada em B; sem estado
  await oldRow(B, LEAD_AD, { adId: AD_A, adsetId: ADSET_A, campaignId: CAMP_A });
  await oldRow(B, LEAD_ORG, { isOrganic: true });
  await oldRow(B, LEAD_SEMREF, { pageId: null });
  for (const id of [LEAD_AD, LEAD_ORG]) {
    assert.equal(await repo.getLead(B, id), null, `detalhe de B abre ${id} sem prova`);
  }
  const listB = await repo.listLeads(B, { limit: 500 });
  assert.ok(!listB.rows.some((r) => [LEAD_AD, LEAD_ORG, LEAD_SEMREF].includes(r.id)), "lista de B mostra linha sem prova");
  assert.equal((await repo.leadFormsByIds(B, [LEAD_AD])).size, 0, "lote (etapa/reenvio) de B aceita linha sem prova");
  const stagesB = await repo.countLeadsByStage(B, {});
  assert.equal([...stagesB.values()].reduce((a, b) => a + b, 0), listB.total);
  assert.ok((await repo.listLeads(A, { limit: 500 })).rows.some((r) => r.id === LEAD_AD), "A perdeu o próprio lead (OWNED)");

  const sentTo: string[] = [];
  const deps = {
    db: prisma,
    send: async (c: { id: string }) => (sentTo.push(c.id), { app: false, whatsapp: { sent: 1, failed: 0, skipped: null }, email: { sent: 0, failed: 0, skipped: "sem e-mail" } }),
    loadOrg: async () => ({ whatsapp: { url: "http://x", token: "t" }, smtp: {} }),
    questionKeys: async () => [],
    now: Date.now,
    hold: async () => null,
    hours: () => false,
    outboxOn: () => false,
    masterOn: () => false,
  };
  for (let i = 0; i < 3; i++) await ln.runLeadNotifyOnce(deps as never);
  assert.ok(!sentTo.includes(B), `aviso saiu para B sem prova (${sentTo.join(",")})`);
  const held = await prisma.adsLead.findUniqueOrThrow({ where: { clientId_id: { clientId: B, id: LEAD_AD } } });
  assert.equal(held.notifyStatus, "PENDING", "retido não é pulado");

  // Backfill (só destes clientes): contagem sem escrever, depois aplica
  const dry = await est.backfillBatch({ after: null, limit: 100, aplicar: false, clientIds: [B] });
  assert.equal(dry.rows, 3);
  assert.equal(dry.stats.would["BLOCKED_OTHER_OWNER:outro_dono"], 1);
  assert.equal((await prisma.adsLead.findUniqueOrThrow({ where: { clientId_id: { clientId: B, id: LEAD_AD } } })).routingState, null, "contagem escreveu");
  let after: { clientId: string; id: string } | null = null;
  for (;;) {
    const r = await est.backfillBatch({ after, limit: 2, aplicar: true, clientIds: [B] });
    if (!r.rows) break;
    after = r.last;
  }
  const rows = await prisma.adsLead.findMany({ where: { clientId: B, id: { in: [LEAD_AD, LEAD_ORG, LEAD_SEMREF] } }, select: { id: true, routingState: true, routingOwnerClientId: true, routingReason: true } });
  const by = (id: string) => rows.find((r) => r.id === id)!;
  assert.deepEqual([by(LEAD_AD).routingState, by(LEAD_AD).routingOwnerClientId], ["BLOCKED_OTHER_OWNER", A]);
  assert.deepEqual([by(LEAD_ORG).routingState, by(LEAD_ORG).routingReason], ["QUARANTINED", "sem_anuncio_pagina_compartilhada"]);
  assert.equal(by(LEAD_SEMREF).routingState, "QUARANTINED");
  assert.equal((await est.backfillBatch({ after: null, limit: 100, aplicar: true, clientIds: [B] })).rows, 0, "backfill idempotente");
  for (let i = 0; i < 2; i++) await ln.runLeadNotifyOnce(deps as never);
  assert.ok(!sentTo.includes(B));
});

test("fila: aviso QUEUED do lead de A em B é cancelado e o lead volta retido; o de A segue", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const prisma = await db();
  const ln = await import("../notifications/leadNotify.js");
  await prisma.adsLead.update({ where: { clientId_id: { clientId: B, id: LEAD_AD } }, data: { notifyStatus: "QUEUED" } });
  assert.match((await ln.queuedLeadOwnerHold(B, LEAD_AD)) ?? "", /retido pelo roteamento/);
  assert.equal((await prisma.adsLead.findUniqueOrThrow({ where: { clientId_id: { clientId: B, id: LEAD_AD } } })).notifyStatus, "PENDING");
  // reenvio (#r) em fila como geração corrente também é retido
  await prisma.adsLead.update({ where: { clientId_id: { clientId: B, id: LEAD_AD } }, data: { notifyStatus: "QUEUED", notifyChannels: { whatsapp: { status: "QUEUED", sourceId: `${LEAD_AD}#rabc1` } } } });
  assert.match((await ln.queuedLeadOwnerHold(B, `${LEAD_AD}#rabc1`)) ?? "", /retido/, "reenvio (#r) também");
  // V6-3: a linha da geração anterior (sourceId do lead) é cancelada como substituída
  assert.match((await ln.queuedLeadOwnerHold(B, LEAD_AD)) ?? "", /substituído/);
  assert.equal(await ln.queuedLeadOwnerHold(A, LEAD_AD), null);
  assert.match((await ln.queuedLeadOwnerHold(B, "123456789")) ?? "", /não encontrado/);
});

test("vínculo muda (B passa a selecionar a conta de A): linhas retidas e reavaliadas; volta: A recupera", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const prisma = await db();
  const repo = await import("./traffic.repo.js");
  const est = await import("./leadRouting.estado.js");
  const routing = await import("./leadRouting.js");
  const evalAll = async () => {
    const rows = await prisma.adsLead.findMany({ where: { clientId: { in: [A, B] }, routingDirtyAt: { not: null } }, select: est.EVAL_SELECT });
    return est.evaluateRows(rows as never, { router: new routing.LeadRouter(), now: new Date() });
  };
  await setLink(B, { selectedAdAccountIds: [ACT_B, ACT_A] });
  try {
    assert.equal(await repo.getLead(A, LEAD_AD), null, "linha sem prova (vínculo mudou) aparece em A");
    await evalAll();
    const a = await prisma.adsLead.findUniqueOrThrow({ where: { clientId_id: { clientId: A, id: LEAD_AD } } });
    assert.equal(a.routingState, "QUARANTINED", "conta selecionada por A e B: ninguém prova");
    assert.equal(a.routingReason, "conta_em_varios_clientes");
    assert.equal(await repo.getLead(A, LEAD_AD), null);
  } finally {
    await setLink(B, { selectedAdAccountIds: [ACT_B] });
  }
  await evalAll();
  assert.equal((await prisma.adsLead.findUniqueOrThrow({ where: { clientId_id: { clientId: A, id: LEAD_AD } } })).routingState, "OWNED");
  assert.equal((await prisma.adsLead.findUniqueOrThrow({ where: { clientId_id: { clientId: B, id: LEAD_AD } } })).routingState, "BLOCKED_OTHER_OWNER");
  assert.notEqual(await repo.getLead(A, LEAD_AD), null);
});

test("vínculo atual: cliente CANCELADO que ainda tem criativo na página não deixa o orgânico de A em quarentena", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const prisma = await db();
  const routing = await import("./leadRouting.js");
  await prisma.client.update({ where: { id: B }, data: { status: "CANCELADO" } });
  try {
    const r = await new routing.LeadRouter().route({ adId: null, adsetId: null, campaignId: null, pageId: PAGE });
    assert.deepEqual(r, { ok: true, clientId: A, adAccountId: null, via: "pagina" });
  } finally {
    await prisma.client.update({ where: { id: B }, data: { status: "ONBOARDING" } });
  }
});

test("V2-2: duplicata em B com página só de B e conta de B, mas anúncio de A: BLOCKED (sem pré-filtro por página/conta)", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const prisma = await db();
  const est = await import("./leadRouting.estado.js");
  await prisma.adsCreative.create({ data: { clientId: B, id: `${PAGE_B}1`, adAccountId: ACT_B, pageId: PAGE_B } });
  await oldRow(B, LEAD_V22, { pageId: PAGE_B, adId: AD_A, adAccountId: ACT_B });
  await est.backfillBatch({ after: null, limit: 100, aplicar: true, clientIds: [B] });
  const r = await prisma.adsLead.findUniqueOrThrow({ where: { clientId_id: { clientId: B, id: LEAD_V22 } } });
  assert.equal(r.routingState, "BLOCKED_OTHER_OWNER");
  assert.equal(r.routingOwnerClientId, A);
});

test("estrutura: anúncio de A sincronizado depois retira a prova da linha OWNED de B pela página", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const prisma = await db();
  const id = `${PAGE}13`;
  const AD_LATE = `${PAGE}14`;
  // gravada em B como OWNED pela página exclusiva de B, com um anúncio que a estrutura ainda não conhecia
  await oldRow(B, id, { pageId: PAGE_B, adId: AD_LATE, routingState: "OWNED", routingOwnerClientId: B, routingReason: "pagina", routingCheckedAt: new Date() });
  await structureOfA("ads_ads", [{ id: AD_LATE, acc: ACT_A }], (tx) => tx.adsAd.create({ data: { clientId: A, id: AD_LATE, adAccountId: ACT_A, campaignId: CAMP_A, adsetId: ADSET_A, name: "Anúncio tardio" } }));
  const r = await prisma.adsLead.findUniqueOrThrow({ where: { clientId_id: { clientId: B, id } } });
  assert.equal(r.routingState, null, "linha de B perdeu a prova até a reavaliação");
  assert.ok(r.routingDirtyAt);
});

test("R5: replay grava no dono sem busca (pendência resolvida, Graph falsa) e o aviso sai como novo", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const prisma = await db();
  const est = await import("./leadRouting.estado.js");
  const routing = await import("./leadRouting.js");
  await prisma.adsLeadForm.upsert({ where: { clientId_id: { clientId: A, id: FORM } }, create: { clientId: A, id: FORM, pageId: PAGE }, update: { pageId: PAGE } });
  await est.recordPendency(prisma as never, {
    leadgenId: LEAD_REPLAY, refs: { adId: AD_A, adsetId: null, campaignId: null, pageId: PAGE }, formId: FORM,
    route: { ok: true, clientId: A, adAccountId: ACT_A, via: "anuncio" }, origin: "webhook", seenBy: null, now: new Date(),
  });
  const fetched: string[] = [];
  const deps = {
    ...est.dbReplayDeps(),
    fetchLead: async (c: string, p: string, id: string) => (fetched.push(`${c}:${p}:${id}`), {
      id, created_time: new Date(Date.now() - 3 * 86_400_000).toISOString(), ad_id: AD_A, adset_id: ADSET_A, campaign_id: CAMP_A, form_id: FORM, platform: "fb",
      field_data: [{ name: "full_name", values: ["Lead do replay"] }, { name: "phone_number", values: ["+5571999990000"] }],
    }),
    kick: () => undefined,
  };
  const s = await est.processPendencies({ router: new routing.LeadRouter(), now: new Date(), deps });
  assert.ok(s.entregues >= 1);
  assert.deepEqual(fetched.filter((f) => f.endsWith(LEAD_REPLAY)), [`${A}:${PAGE}:${LEAD_REPLAY}`]);
  const row = await prisma.adsLead.findUniqueOrThrow({ where: { clientId_id: { clientId: A, id: LEAD_REPLAY } } });
  assert.deepEqual([row.routingState, row.routingOwnerClientId, row.adAccountId], ["OWNED", A, ACT_A]);
  assert.ok(row.routingReleasedAt, "aviso conta da liberação, não da criação (3 dias)");
  assert.equal((await prisma.adsLeadQuarantine.findUniqueOrThrow({ where: { leadgenId: LEAD_REPLAY } })).state, "entregue");
  const ln = await import("../notifications/leadNotify.js");
  assert.equal(ln.notifySkip({ clientEnabled: true, formEnabled: true, createdTime: row.createdTime, syncedAt: row.syncedAt, releasedAt: row.routingReleasedAt }, Date.now()), null);
  assert.equal(await prisma.adsLead.count({ where: { clientId: B, id: LEAD_REPLAY } }), 0);
});

test("V2-1: lead retido não perde nada: CRM continua pendente (sem pedido) e o evento da Meta não vira ERRO final", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const prisma = await db();
  const pipeline = await import("./traffic.pipeline.js");
  const meta = await import("./traffic.leadsMeta.js");
  // B tem a duplicata BLOCKED de LEAD_AD (testes acima); marca venda pendente de CRM nela
  const pend = new Date(Date.now() - 5 * 60_000);
  await prisma.adsLead.update({ where: { clientId_id: { clientId: B, id: LEAD_AD } }, data: { stage: "VENDA", saleValue: 100, saleCurrency: "BRL", crmSyncPendingAt: pend } });
  const ev = await prisma.adsLeadStageEvent.create({
    data: { clientId: B, leadId: LEAD_AD, fromStage: "NOVO", toStage: "VENDA", metaEvent: "Purchase", metaStatus: "PENDENTE", datasetId: "123456", value: 100, currency: "BRL", metaNextAt: new Date(Date.now() - 1000) },
  });
  try {
    assert.equal(await pipeline.sincronizarCrm(B, LEAD_AD), true);
    const l = await prisma.adsLead.findUniqueOrThrow({ where: { clientId_id: { clientId: B, id: LEAD_AD } } });
    assert.equal(l.crmSyncPendingAt?.getTime(), pend.getTime(), "pendência do CRM apagada por retenção");
    assert.equal(await prisma.order.count({ where: { clientId: B, platformOrderId: { startsWith: `${LEAD_AD}:` } } }), 0, "pedido criado para lead sem prova");

    const calls: string[] = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (u: string) => (calls.push(String(u)), new Response("{}", { status: 200 }))) as typeof fetch;
    try {
      meta.kickLeadsMetaSender(B);
      for (let i = 0; i < 50; i++) {
        const e = await prisma.adsLeadStageEvent.findUniqueOrThrow({ where: { id: ev.id } });
        if (e.metaError) break;
        await new Promise((r) => setTimeout(r, 100));
      }
    } finally {
      globalThis.fetch = origFetch;
    }
    const e = await prisma.adsLeadStageEvent.findUniqueOrThrow({ where: { id: ev.id } });
    assert.equal(e.metaStatus, "PENDENTE", "evento terminou por retenção");
    assert.equal(e.metaError, meta.MSG_ROTEAMENTO);
    assert.ok(e.metaNextAt && e.metaNextAt.getTime() > Date.now() + 10 * 60_000, "volta em ~15 min");
    assert.equal(e.metaAttempts, 0);
    assert.deepEqual(calls.filter((c) => c.includes("graph.facebook.com")), []);
  } finally {
    await prisma.adsLeadStageEvent.deleteMany({ where: { id: ev.id } });
  }
});

// ---------------------------------------------------------------------------
// Rodada 4 (rev3): retirada completa, versão, época, envio e exportação
// ---------------------------------------------------------------------------
const ACT_C = `act_${P}c`;
const PAGE_C = `7${Date.now()}`;
const ADSET_C = `${PAGE_C}1`;
const LEAD_PC = `${PAGE_C}2`;
const ADSET_LATE = `${PAGE}20`;
const CAMP_LATE = `${PAGE}21`;
const LEAD_SET = `${PAGE}22`;
const LEAD_CAMP = `${PAGE}23`;
const LEAD_REPLAY2 = `${PAGE}24`;
const LEAD_DISP = `${PAGE}25`;
const LEAD_EPOCH = `${PAGE}26`;

/** Retirada da prova das linhas de um anúncio (rodada 3: UPDATE simples, sem versão nem época). */
async function holdAd(adId: string) {
  const prisma = await db();
  const est = await import("./leadRouting.estado.js");
  if ((est as Old).invalidate) return prisma.$transaction((tx) => est.invalidate(tx, { adIds: [adId] }, new Date()));
  return prisma.$executeRawUnsafe(`UPDATE ads_leads SET routing_state = NULL, routing_dirty_at = now() WHERE ad_id = $1`, adId);
}

/** Gravação da estrutura de A (rodada 3: grava e depois holdAfterStructure). */
async function structureOfA(table: string, items: Array<{ id: string; acc: string; page?: string | null }>, fn: (tx: Old) => Promise<unknown>) {
  const prisma = await db();
  const est = await import("./leadRouting.estado.js");
  if ((est as Old).withStructureInvalidation) return (est as Old).withStructureInvalidation(A, table, items, fn);
  await fn(prisma);
  return (est as Old).holdAfterStructure(A, ACT_A);
}

const stateOf = async (clientId: string, id: string) =>
  (await (await db()).adsLead.findUniqueOrThrow({ where: { clientId_id: { clientId, id } }, select: { routingState: true, routingVersion: true, routingDirtyAt: true } }));

test("V3-1: página compartilhada por contas diferentes: A seleciona conta com rastro na página → OWNED/pagina de B retida (na transação, job desligado)", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const prisma = await db();
  // A tem conjunto na conta act_c (ainda não selecionada) promovendo PAGE_C; B usa PAGE_C num criativo da conta dele
  await prisma.adsAccount.create({ data: { clientId: A, adAccountId: ACT_C } });
  await prisma.adsAdset.create({ data: { clientId: A, id: ADSET_C, adAccountId: ACT_C, campaignId: CAMP_A, name: "Conj C", promotedObject: { page_id: PAGE_C } } });
  await prisma.adsCreative.create({ data: { clientId: B, id: `${PAGE_C}9`, adAccountId: ACT_B, pageId: PAGE_C } });
  await oldRow(B, LEAD_PC, { pageId: PAGE_C, routingState: "OWNED", routingOwnerClientId: B, routingReason: "pagina", routingCheckedAt: new Date() });
  const v0 = (await stateOf(B, LEAD_PC)).routingVersion;
  process.env.LEAD_ROUTING_JOB_DISABLED = "1";
  try {
    await setLink(A, { selectedAdAccountIds: [ACT_A, ACT_C] });
    const r = await stateOf(B, LEAD_PC);
    assert.equal(r.routingState, null, "OWNED de B pela página continua liberada depois de A selecionar a conta com a página");
    assert.ok(r.routingVersion > v0, "versão não subiu");
    assert.ok(r.routingDirtyAt);
  } finally {
    delete process.env.LEAD_ROUTING_JOB_DISABLED;
    await setLink(A, { selectedAdAccountIds: [ACT_A] });
  }
});

test("V3-1: encerrar A (CANCELADO) retém na hora as linhas que dependiam das contas de A, sem esperar o ciclo", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const prisma = await db();
  const { encerrarCliente } = await import("../clients/encerrarCliente.js");
  // B bloqueado por A no LEAD_AD (testes acima): A sai, a decisão de B muda (deixa de ser de outro dono)
  await prisma.adsLead.update({ where: { clientId_id: { clientId: B, id: LEAD_AD } }, data: { routingState: "BLOCKED_OTHER_OWNER", routingOwnerClientId: A, routingDirtyAt: null } });
  await prisma.adsLead.update({ where: { clientId_id: { clientId: A, id: LEAD_AD } }, data: { routingState: "OWNED", routingOwnerClientId: A, routingDirtyAt: null } });
  const user = await prisma.user.findFirst({ select: { id: true } });
  process.env.LEAD_ROUTING_JOB_DISABLED = "1";
  try {
    await encerrarCliente(prisma, { clientId: A, organizationId: orgId, userId: user?.id ?? "u", motivo: "teste do roteamento" });
    assert.equal((await stateOf(A, LEAD_AD)).routingState, null, "A encerrado e o lead de A continua OWNED (liberado)");
    assert.equal((await stateOf(B, LEAD_AD)).routingState, null, "linha de B não foi para reavaliação");
  } finally {
    delete process.env.LEAD_ROUTING_JOB_DISABLED;
    await prisma.privacyRequest.deleteMany({ where: { clientId: A } });
    await setLink(A, { status: "ONBOARDING" });
    await prisma.client.update({ where: { id: A }, data: { whatsappSendsPausedAt: null, whatsappSendsPausedBy: null, cancellationReason: null } });
  }
});

test("V3-1: conjunto e campanha de A sincronizados (sem anúncio nem página) retiram a prova da linha OWNED de B", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const prisma = await db();
  await oldRow(B, LEAD_SET, { pageId: PAGE_B, adsetId: ADSET_LATE, routingState: "OWNED", routingOwnerClientId: B, routingReason: "pagina", routingCheckedAt: new Date() });
  await oldRow(B, LEAD_CAMP, { pageId: PAGE_B, campaignId: CAMP_LATE, routingState: "OWNED", routingOwnerClientId: B, routingReason: "pagina", routingCheckedAt: new Date() });
  await structureOfA("ads_campaigns", [{ id: CAMP_LATE, acc: ACT_A }], (tx) => tx.adsCampaign.create({ data: { clientId: A, id: CAMP_LATE, adAccountId: ACT_A, name: "Camp tardia" } }));
  await structureOfA("ads_adsets", [{ id: ADSET_LATE, acc: ACT_A, page: null }], (tx) => tx.adsAdset.create({ data: { clientId: A, id: ADSET_LATE, adAccountId: ACT_A, campaignId: CAMP_A, name: "Conj tardio" } }));
  assert.equal((await stateOf(B, LEAD_SET)).routingState, null, "conjunto de A não retirou a prova");
  assert.equal((await stateOf(B, LEAD_CAMP)).routingState, null, "campanha de A não retirou a prova");
});

test("V3-3: replay não grava no cliente que perdeu o vínculo durante a Graph (época conferida sob trava)", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const prisma = await db();
  const est = await import("./leadRouting.estado.js");
  const routing = await import("./leadRouting.js");
  await est.recordPendency(prisma as never, {
    leadgenId: LEAD_REPLAY2, refs: { adId: AD_A, adsetId: null, campaignId: null, pageId: PAGE }, formId: FORM,
    route: { ok: true, clientId: A, adAccountId: ACT_A, via: "anuncio" }, origin: "webhook", seenBy: null, now: new Date(),
  });
  await prisma.adsLeadQuarantine.update({ where: { leadgenId: LEAD_REPLAY2 }, data: { nextAt: new Date(Date.now() - 1000) } });
  const deps = {
    ...est.dbReplayDeps(),
    fetchLead: async (_c: string, _p: string, id: string) => {
      // durante a Graph: B passa a selecionar a conta de A (o dono deixa de ser provado)
      await setLink(B, { selectedAdAccountIds: [ACT_B, ACT_A] });
      return { id, created_time: new Date().toISOString(), ad_id: AD_A, adset_id: ADSET_A, campaign_id: CAMP_A, form_id: FORM, field_data: [{ name: "full_name", values: ["Replay"] }] };
    },
    kick: () => undefined,
  };
  try {
    await est.processPendencies({ router: new routing.LeadRouter(), now: new Date(), deps });
    assert.equal(await prisma.adsLead.count({ where: { id: LEAD_REPLAY2 } }), 0, "replay gravou depois de o vínculo mudar");
    assert.equal((await prisma.adsLeadQuarantine.findUniqueOrThrow({ where: { leadgenId: LEAD_REPLAY2 } })).lastError, "vinculo_mudou");
  } finally {
    await setLink(B, { selectedAdAccountIds: [ACT_B] });
  }
});

test("V3-3: busca com retirada entre o cálculo e a gravação: a linha é gravada retida (nunca OWNED com época velha)", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const prisma = await db();
  const sync = await import("./traffic.sync.js");
  const routing = await import("./leadRouting.js");
  const j = await jobDeps();
  let fired = false;
  const deps = {
    ...j.deps,
    pageGetAll: async (_c: string, _p: string, path: string) => {
      if (path.endsWith("/leadgen_forms")) return [{ id: FORM, name: "Form", status: "ACTIVE", leads_count: 99 }];
      return [{ id: LEAD_EPOCH, created_time: new Date().toISOString(), ad_id: AD_A, adset_id: ADSET_A, campaign_id: CAMP_A, form_id: FORM, field_data: [{ name: "full_name", values: ["Época"] }] }];
    },
    router: () => new routing.LeadRouter({
      ...routing.dbRoutingLookup,
      owners: async (level: never, ids: string[]) => {
        const r = await routing.dbRoutingLookup.owners(level, ids);
        if (!fired) {
          fired = true;
          await holdAd(AD_A); // retirada no meio do cálculo
        }
        return r;
      },
    } as never),
  };
  await sync.jobLeads(A, ACT_A, true, deps as never);
  const r = await stateOf(A, LEAD_EPOCH);
  assert.equal(r.routingState, null, "gravada OWNED com a prova calculada antes da retirada");
  assert.ok(r.routingDirtyAt, "fica para a reavaliação");
});

test("V3-4: aviso já lido não sai se a linha foi retida antes da reserva ou entre a reserva e o envio", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const prisma = await db();
  const ln = await import("../notifications/leadNotify.js");
  const now = new Date();
  await prisma.adsLead.deleteMany({ where: { id: LEAD_DISP } });
  await prisma.adsLead.create({
    data: { clientId: A, id: LEAD_DISP, adAccountId: ACT_A, formId: FORM, pageId: PAGE, adId: AD_A, createdTime: now, syncedAt: now, name: "Disp", phone: "+5571999990000", routingState: "OWNED", routingOwnerClientId: A, routingReason: "anuncio" },
  });
  const sent: string[] = [];
  let hook: "selecao" | "envio" | null = "selecao";
  const hold = () => holdAd(AD_A);
  const reown = () => prisma.adsLead.update({ where: { clientId_id: { clientId: A, id: LEAD_DISP } }, data: { routingState: "OWNED", routingVersion: { increment: 1 } } });
  const fakeDb = {
    adsLead: {
      findMany: async (a: { take?: number }) => {
        const r = (await prisma.adsLead.findMany(a as never)) as Array<{ id: string }>;
        if (hook === "selecao" && a.take !== 1 && r.some((x) => x.id === LEAD_DISP)) {
          hook = null;
          await hold(); // retida depois da leitura, antes da reserva
        }
        return r;
      },
      updateMany: (a: never) => prisma.adsLead.updateMany(a),
    },
    client: prisma.client,
    adsLeadForm: prisma.adsLeadForm,
    leadNotifyForm: prisma.leadNotifyForm,
  };
  const deps = {
    db: fakeDb,
    send: async (_c: unknown, l: { id: string }) => (sent.push(l.id), { app: false, whatsapp: { sent: 1, failed: 0, skipped: null }, email: { sent: 0, failed: 0, skipped: "sem e-mail" } }),
    loadOrg: async () => ({ whatsapp: { url: "http://x", token: "t" }, smtp: {} }),
    questionKeys: async () => {
      if (hook === "envio") {
        hook = null;
        await hold(); // retida depois da reserva, antes do envio
      }
      return [];
    },
    now: Date.now,
    hold: async () => null,
    hours: () => false,
    outboxOn: () => false,
    masterOn: () => false,
  };
  await ln.runLeadNotifyOnce(deps as never);
  assert.ok(!sent.includes(LEAD_DISP), "retida antes da reserva e o aviso saiu");
  let row = await prisma.adsLead.findUniqueOrThrow({ where: { clientId_id: { clientId: A, id: LEAD_DISP } } });
  assert.equal(row.notifyAttempts, 0);
  await reown();
  hook = "envio";
  await ln.runLeadNotifyOnce(deps as never);
  assert.ok(!sent.includes(LEAD_DISP), "retida entre a reserva e o envio e o aviso saiu");
  row = await prisma.adsLead.findUniqueOrThrow({ where: { clientId_id: { clientId: A, id: LEAD_DISP } } });
  assert.equal(row.notifyStatus, "PENDING", "reserva devolvida");
  assert.equal(row.notifyAttempts, 0, "tentativa gasta por retenção");
  await reown();
  await ln.runLeadNotifyOnce(deps as never);
  assert.ok(sent.includes(LEAD_DISP), "com a prova de volta o aviso sai");
});

test("V3-5: exportação LGPD de B não devolve a cópia retida/de outro dono (respostas reais do lead de A)", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const prisma = await db();
  const { exportSubject } = await import("../crm/privacy.service.js");
  const lead = await prisma.lead.create({ data: { clientId: B, name: "Titular B", email: `${P}@exemplo.com`, phone: "+5571999990000", lastSeen: new Date() } });
  try {
    await prisma.adsLead.update({ where: { clientId_id: { clientId: B, id: LEAD_AD } }, data: { routingState: "BLOCKED_OTHER_OWNER", routingOwnerClientId: A, crmLeadId: lead.id } });
    const out = (await exportSubject(B, lead.id)) as { leadsDeAnuncio: Array<{ id: string; clientId: string }> };
    assert.ok(!out.leadsDeAnuncio.some((l) => l.id === LEAD_AD), "exportação de B trouxe a cópia bloqueada (lead de A)");
  } finally {
    await prisma.adsLead.update({ where: { clientId_id: { clientId: B, id: LEAD_AD } }, data: { crmLeadId: null } });
    await prisma.lead.delete({ where: { id: lead.id } });
  }
});

// ---------------------------------------------------------------------------
// Rodada 5 (rev4): formulário, saídas, época e pendência
// ---------------------------------------------------------------------------
const FORM_M = `${PAGE}30`;
const LEAD_F = `${PAGE}31`;
const PAGE_A2 = `5${Date.now()}`;

test("V4-1: troca de página do formulário e retirada na mesma transação: avaliação no meio não restaura OWNED com a página antiga", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const prisma = await db();
  const sync = await import("./traffic.sync.js");
  const est = await import("./leadRouting.estado.js");
  // F de B estava em PAGE_B (só B); a cópia de B sem anúncio nem página foi provada OWNED pela página do formulário
  await prisma.adsLeadForm.create({ data: { clientId: B, id: FORM_M, pageId: PAGE_B, name: "F" } });
  await prisma.adsAdset.create({ data: { clientId: A, id: `${PAGE_A2}1`, adAccountId: ACT_A, campaignId: CAMP_A, name: "Conj A2", promotedObject: { page_id: PAGE_A2 } } });
  await oldRow(B, LEAD_F, { pageId: null, formId: FORM_M, routingState: "OWNED", routingOwnerClientId: B, routingReason: "pagina", routingCheckedAt: new Date() });
  const evalLead = async () => {
    const rows = await prisma.adsLead.findMany({ where: { clientId: B, id: LEAD_F }, select: est.EVAL_SELECT });
    return est.evaluateRows(rows as never, { now: new Date() });
  };
  const j = await jobDeps();
  // outra réplica avalia a linha logo antes da gravação da página nova do formulário
  const formDb = {
    findMany: (a: never) => prisma.adsLeadForm.findMany(a),
    findUnique: (a: never) => prisma.adsLeadForm.findUnique(a),
    update: (a: never) => prisma.adsLeadForm.update(a),
    upsert: async (a: never) => {
      await evalLead();
      return prisma.adsLeadForm.upsert(a);
    },
  };
  const deps = {
    ...j.deps,
    db: { adsAd: prisma.adsAd, adsLead: prisma.adsLead, adsAccount: prisma.adsAccount, adsLeadForm: formDb },
    pageIds: async () => [PAGE_A2],
    managedPages: async () => [{ id: PAGE_A2, name: "Página de A" }],
    pageGetAll: async (_c: string, _p: string, path: string) => (path.endsWith("/leadgen_forms") ? [{ id: FORM_M, name: "F", status: "ACTIVE", leads_count: 0 }] : []),
    // compatível com a assinatura da rodada 4 (clientId, formId) e com a nova (upsert)
    formUpsert: async (u: unknown) => (est as Old).upsertFormRouted(u),
    formMoved: async (u: unknown) => (est as Old).moveForm(u),
  };
  await sync.jobLeads(B, ACT_B, false, deps as never);
  assert.equal((await prisma.adsLeadForm.findUniqueOrThrow({ where: { clientId_id: { clientId: B, id: FORM_M } } })).pageId, PAGE_A2);
  assert.notEqual((await stateOf(B, LEAD_F)).routingState, "OWNED", "cópia de B liberada com a página antiga do formulário");
  await evalLead();
  assert.equal((await stateOf(B, LEAD_F)).routingState, "BLOCKED_OTHER_OWNER", "a página nova é de A");
});

/** Segura a trava do roteamento (e a época) por `ms`, como uma transação de roteamento em andamento. */
function holdRouting(ms: number) {
  return (async () => {
    const prisma = await db();
    return prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(hashtextextended('growthos:lead_routing', 0))`);
      await tx.$executeRawUnsafe(`UPDATE lead_routing_epoch SET value = value + 1 WHERE id = 1`);
      await tx.$queryRawUnsafe(`SELECT pg_sleep(${ms / 1000})::text`);
    }, { timeout: ms + 20_000 });
  })();
}

test("V4-3/V5-5: transação de roteamento que espera linha travada desiste em segundos (não prende a trava)", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const prisma = await db();
  const sync = await import("./traffic.sync.js");
  const est = await import("./leadRouting.estado.js");
  // outra transação (ex.: exclusão LGPD) trava a linha por 8 s
  const holder = prisma.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT 1 FROM ads_leads WHERE client_id = $1 AND id = $2 FOR UPDATE`, B, LEAD_SET);
    await tx.$queryRawUnsafe(`SELECT pg_sleep(8)::text`);
  }, { timeout: 30_000 });
  await new Promise((r) => setTimeout(r, 300));
  const t0 = Date.now();
  const inv = prisma.$transaction(async (tx) => {
    await (est as Old).routingLock(tx, 30_000);
    return est.invalidate(tx, { adsetIds: [ADSET_LATE] }, new Date());
  }, { timeout: 30_000 }).then(() => "ok", (e: unknown) => ((est as Old).isLockFailure(e) ? "desistiu" : `erro: ${String(e)}`));
  await new Promise((r) => setTimeout(r, 300));
  // ingestão independente (lead de A) no meio: nunca perde, no máximo espera a trava (3 s) e grava retida
  const id = `${PAGE}32`;
  const row = sync.leadRowFromGraph(
    { id, created_time: new Date().toISOString(), ad_id: AD_A, form_id: FORM, field_data: [{ name: "full_name", values: ["Independente"] }] },
    { clientId: A, adAccountId: ACT_A, pageId: PAGE, formId: FORM, now: new Date(), routing: { state: "OWNED", owner: A, reason: "anuncio", epoch: await est.readEpoch() } as never },
  )!;
  const t1 = Date.now();
  await sync.upsertLeadRows(A, sync.LEAD_COLS, [row]);
  const ms = Date.now() - t1;
  const r = await inv;
  const invMs = Date.now() - t0;
  await holder;
  assert.equal(r, "desistiu", "a retirada esperou a linha travada além do limite");
  assert.ok(invMs < 6500, `a retirada segurou a trava ${invMs} ms`);
  assert.ok(ms < 6500, `gravação do lead de A esperou ${ms} ms`);
  assert.equal(await prisma.adsLead.count({ where: { clientId: A, id } }), 1);
});

test("V4-3: trava do roteamento presa além do limite: o lead é gravado retido (nunca perdido)", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const sync = await import("./traffic.sync.js");
  const holder = holdRouting(8000);
  await new Promise((r) => setTimeout(r, 300));
  const id = `${PAGE}33`;
  const row = sync.leadRowFromGraph(
    { id, created_time: new Date().toISOString(), ad_id: AD_A, form_id: FORM, field_data: [{ name: "full_name", values: ["Retido"] }] },
    { clientId: A, adAccountId: ACT_A, pageId: PAGE, formId: FORM, now: new Date(), routing: { state: "OWNED", owner: A, reason: "anuncio", epoch: 0n } as never },
  )!;
  const t0 = Date.now();
  await sync.upsertLeadRows(A, sync.LEAD_COLS, [row]);
  const ms = Date.now() - t0;
  await holder;
  assert.ok(ms < 6000, `gravação esperou ${ms} ms a trava`);
  const r = await stateOf(A, id);
  assert.equal(r.routingState, null);
  assert.ok(r.routingDirtyAt, "gravado retido para a reavaliação");
});

test("V5-3: fallback sem trava: referências novas e versão +1 no MESMO comando (a reavaliação antiga não casa o CAS)", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const prisma = await db();
  const sync = await import("./traffic.sync.js");
  const est = await import("./leadRouting.estado.js");
  const id = `${PAGE}37`;
  await oldRow(B, id, { adId: `${PAGE}40`, routingState: "OWNED", routingOwnerClientId: B, routingReason: "anuncio" });
  // invariante: referência da linha nunca muda sem a versão subir no mesmo comando (senão uma reavaliação que leu a
  // linha antes casa o CAS com a referência nova)
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS fixlead_v53_log (id text, at timestamptz default now())`);
  await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION fixlead_v53_fn() RETURNS trigger AS $$ BEGIN
    INSERT INTO fixlead_v53_log (id) VALUES (NEW.id); RETURN NEW; END $$ LANGUAGE plpgsql`);
  await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS fixlead_v53_tr ON ads_leads`);
  await prisma.$executeRawUnsafe(`CREATE TRIGGER fixlead_v53_tr AFTER UPDATE ON ads_leads FOR EACH ROW
    WHEN (NEW.id = '${id}' AND OLD.ad_id IS DISTINCT FROM NEW.ad_id AND OLD.routing_version = NEW.routing_version)
    EXECUTE FUNCTION fixlead_v53_fn()`);
  try {
    const before = await prisma.adsLead.findMany({ where: { clientId: B, id }, select: est.EVAL_SELECT });
    // a ingestão traz a referência corrigida (anúncio de A) com a trava ocupada: cai no fallback
    const holder = holdRouting(5000);
    await new Promise((r) => setTimeout(r, 300));
    const row = sync.leadRowFromGraph(
      { id, created_time: new Date().toISOString(), ad_id: AD_A, form_id: FORM, field_data: [{ name: "full_name", values: ["Corrigido"] }] },
      { clientId: B, adAccountId: ACT_B, pageId: PAGE, formId: FORM, now: new Date(), routing: { state: "OWNED", owner: B, reason: "anuncio", epoch: 0n } as never },
    )!;
    await sync.upsertLeadRows(B, sync.LEAD_COLS, [row]);
    await holder;
    const log = await prisma.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM fixlead_v53_log WHERE id = $1`, id);
    assert.equal(log[0].n, 0, "referência mudou sem a versão subir no mesmo comando");
    // a reavaliação que leu a linha antes (anúncio de B) não casa
    const s2 = await est.evaluateRows(before as never, { now: new Date() });
    assert.equal(s2.raced, 1, "a reavaliação com a leitura antiga gravou");
    const r = await stateOf(B, id);
    assert.equal(r.routingState, null);
    assert.ok(r.routingDirtyAt);
  } finally {
    await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS fixlead_v53_tr ON ads_leads`);
    await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS fixlead_v53_fn()`);
    await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS fixlead_v53_log`);
  }
});

test("V5-1: formulário movido por outro job depois da leitura de `known`: a gravação compara com a página ATUAL e retira a prova", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const prisma = await db();
  const sync = await import("./traffic.sync.js");
  const est = await import("./leadRouting.estado.js");
  const F = `${PAGE}38`;
  const L = `${PAGE}39`;
  // F de B está em PAGE_A2 (de A): a cópia de B sem anúncio nem página está retida
  await prisma.adsLeadForm.create({ data: { clientId: B, id: F, pageId: PAGE_A2, name: "F2" } });
  await oldRow(B, L, { pageId: null, formId: F, routingState: "BLOCKED_OTHER_OWNER", routingOwnerClientId: A, routingReason: "pagina" });
  const j = await jobDeps();
  const deps = {
    ...j.deps,
    pageIds: async () => [PAGE_A2],
    managedPages: async () => [{ id: PAGE_A2, name: "Página de A" }],
    pageGetAll: async (_c: string, _p: string, path: string) => (path.endsWith("/leadgen_forms") ? [{ id: F, name: "F2", status: "ACTIVE", leads_count: 0 }] : []),
    // depois de `known` (F em PAGE_A2): outro job move F para PAGE_B (só B) e a reavaliação libera a cópia de B
    openPendencyForms: async () => {
      await prisma.$transaction(async (tx) => {
        await tx.adsLeadForm.update({ where: { clientId_id: { clientId: B, id: F } }, data: { pageId: PAGE_B } });
        await est.invalidate(tx, { formIds: [F] }, new Date());
      });
      const rows = await prisma.adsLead.findMany({ where: { clientId: B, id: L }, select: est.EVAL_SELECT });
      await est.evaluateRows(rows as never, { now: new Date() });
      assert.equal((await stateOf(B, L)).routingState, "OWNED", "montagem: a cópia de B ficou provada pela página nova");
      return new Set<string>();
    },
    formUpsert: async (u: unknown) => (est as Old).upsertFormRouted(u),
  };
  await sync.jobLeads(B, ACT_B, false, deps as never);
  assert.equal((await prisma.adsLeadForm.findUniqueOrThrow({ where: { clientId_id: { clientId: B, id: F } } })).pageId, PAGE_A2);
  assert.notEqual((await stateOf(B, L)).routingState, "OWNED", "a busca voltou o formulário para a página de A e a cópia de B seguiu provada");
  const rows = await prisma.adsLead.findMany({ where: { clientId: B, id: L }, select: est.EVAL_SELECT });
  await est.evaluateRows(rows as never, { now: new Date() });
  assert.equal((await stateOf(B, L)).routingState, "BLOCKED_OTHER_OWNER");
});

test("V4-2b: CAPI: lote recusado e reenvio um por um: lead retido durante o lote não sai no reenvio individual", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const prisma = await db();
  const meta = await import("./traffic.leadsMeta.js");
  const ids = [`${PAGE}34`, `${PAGE}35`];
  for (const id of ids) await oldRow(A, id, { adId: AD_A, routingState: "OWNED", routingOwnerClientId: A, routingReason: "anuncio", email: "x@exemplo.com" });
  await prisma.client.update({ where: { id: A }, data: { metaToken: "token-de-teste" } });
  const evs = [];
  for (const id of ids) {
    evs.push(await prisma.adsLeadStageEvent.create({
      data: { clientId: A, leadId: id, fromStage: "NOVO", toStage: "QUALIFICADO", metaEvent: "Lead", metaStatus: "PENDENTE", datasetId: "1234567", metaNextAt: new Date(Date.now() - 1000) },
    }));
  }
  const calls: string[] = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (u: string) => {
    calls.push(String(u));
    if (calls.length === 1) {
      // durante o POST do lote, os dois leads são retidos (outro dono provado)
      await prisma.adsLead.updateMany({ where: { clientId: A, id: { in: ids } }, data: { routingState: "BLOCKED_OTHER_OWNER", routingOwnerClientId: B } });
    }
    return new Response(JSON.stringify({ error: { code: 100, error_subcode: 2804003, message: "Invalid parameter" } }), { status: 400 });
  }) as typeof fetch;
  try {
    meta.kickLeadsMetaSender(A);
    for (let i = 0; i < 60; i++) {
      const e = await prisma.adsLeadStageEvent.findMany({ where: { id: { in: evs.map((e) => e.id) } } });
      if (e.every((x) => x.metaError)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
  } finally {
    globalThis.fetch = origFetch;
    await prisma.client.update({ where: { id: A }, data: { metaToken: null } });
  }
  const graph = calls.filter((c) => c.includes("/events"));
  assert.equal(graph.length, 1, `reenvio individual mandou ${graph.length - 1} evento(s) de lead retido`);
  const e = await prisma.adsLeadStageEvent.findMany({ where: { id: { in: evs.map((e) => e.id) } } });
  assert.ok(e.every((x) => x.metaStatus === "PENDENTE" && x.metaError === meta.MSG_ROTEAMENTO));
  await prisma.adsLeadStageEvent.deleteMany({ where: { id: { in: evs.map((e) => e.id) } } });
});

test("V6-7: CAPI: nenhuma escrita nossa entre a última conferência e o POST (lead que perde a prova durante a retenção de outro não sai)", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const prisma = await db();
  const meta = await import("./traffic.leadsMeta.js");
  const L100 = `${PAGE}50`;
  const L101 = `${PAGE}51`;
  const L102 = `${PAGE}52`;
  for (const id of [L100, L101]) await oldRow(A, id, { adId: AD_A, routingState: "OWNED", routingOwnerClientId: A, routingReason: "anuncio", email: "x@exemplo.com" });
  await oldRow(A, L102, { adId: AD_A, routingState: null, email: "x@exemplo.com" });
  await prisma.client.update({ where: { id: A }, data: { metaToken: "token-de-teste" } });
  const evs = [];
  for (const id of [L100, L101, L102]) {
    evs.push(await prisma.adsLeadStageEvent.create({
      data: { clientId: A, leadId: id, fromStage: "NOVO", toStage: "QUALIFICADO", metaEvent: "Lead", metaStatus: "PENDENTE", datasetId: "1234567", metaNextAt: new Date(Date.now() - 1000) },
    }));
  }
  // Retenção de L102 (1ª, antes da conferência do lote) faz L101 perder a prova; a retenção de L101 (feita pela
  // conferência colada no POST) faz L100 perder a prova. Escrita entre a conferência e o POST = L100 sai.
  await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION fixlead_v67_fn() RETURNS trigger AS $$ BEGIN
    IF NEW.lead_id = '${L102}' THEN UPDATE ads_leads SET routing_state = 'BLOCKED_OTHER_OWNER', routing_owner_client_id = '${B}' WHERE client_id = '${A}' AND id = '${L101}';
    ELSIF NEW.lead_id = '${L101}' THEN UPDATE ads_leads SET routing_state = 'BLOCKED_OTHER_OWNER', routing_owner_client_id = '${B}' WHERE client_id = '${A}' AND id = '${L100}';
    END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
  await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS fixlead_v67_tr ON ads_lead_stage_events`);
  await prisma.$executeRawUnsafe(`CREATE TRIGGER fixlead_v67_tr AFTER UPDATE ON ads_lead_stage_events FOR EACH ROW
    WHEN (NEW.client_id = '${A}' AND NEW.meta_error IS DISTINCT FROM OLD.meta_error AND NEW.meta_error IS NOT NULL)
    EXECUTE FUNCTION fixlead_v67_fn()`);
  const bodies: string[] = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (u: string, init?: { body?: unknown }) => {
    if (String(u).includes("/events")) bodies.push(String(init?.body ?? ""));
    return new Response(JSON.stringify({ events_received: 1, fbtrace_id: "t" }), { status: 200 });
  }) as typeof fetch;
  try {
    meta.kickLeadsMetaSender(A);
    for (let i = 0; i < 60; i++) {
      const e = await prisma.adsLeadStageEvent.findMany({ where: { id: { in: evs.map((e) => e.id) } } });
      if (e.every((x) => x.metaError || x.metaStatus === "ENVIADO")) break;
      await new Promise((r) => setTimeout(r, 100));
    }
  } finally {
    globalThis.fetch = origFetch;
    await prisma.client.update({ where: { id: A }, data: { metaToken: null } });
    await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS fixlead_v67_tr ON ads_lead_stage_events`);
    await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS fixlead_v67_fn()`);
  }
  assert.equal(bodies.length, 0, `POST com ${bodies.length} lote(s): evento de lead que perdeu a prova saiu`);
  const e = await prisma.adsLeadStageEvent.findMany({ where: { id: { in: evs.map((e) => e.id) } } });
  assert.ok(e.every((x) => x.metaStatus === "PENDENTE" && x.metaError === meta.MSG_ROTEAMENTO), JSON.stringify(e.map((x) => [x.leadId, x.metaStatus, x.metaError])));
  await prisma.adsLeadStageEvent.deleteMany({ where: { id: { in: evs.map((e) => e.id) } } });
});

test("V4-3: retirada que confirma enquanto a reavaliação lê as entradas: a decisão velha não vale (época conferida na escrita)", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const prisma = await db();
  const est = await import("./leadRouting.estado.js");
  const routing = await import("./leadRouting.js");
  const id = `${PAGE}36`;
  await oldRow(A, id, { adId: AD_A, routingState: null, routingDirtyAt: new Date() });
  let first = true;
  const lookup = {
    ...routing.dbRoutingLookup,
    owners: async (level: never, ids: string[]) => {
      if (first) {
        first = false;
        // a retirada (ex.: linha gravada retida no estouro, mudança de vínculo) confirma no meio da leitura
        await prisma.$transaction((tx) => est.invalidate(tx, { adIds: [`${PAGE}nao-existe`] }, new Date()));
      }
      return routing.dbRoutingLookup.owners(level, ids as never);
    },
  };
  const rows = await prisma.adsLead.findMany({ where: { clientId: A, id }, select: est.EVAL_SELECT });
  const s = await est.evaluateRows(rows as never, { router: new routing.LeadRouter(lookup as never), now: new Date() });
  assert.equal(s.owned, 0, "liberou com entradas lidas antes da retirada confirmar");
  assert.equal((await stateOf(A, id)).routingState, null);
  // próxima passada (época estável): decide
  const rows2 = await prisma.adsLead.findMany({ where: { clientId: A, id }, select: est.EVAL_SELECT });
  await est.evaluateRows(rows2 as never, { now: new Date() });
  assert.equal((await stateOf(A, id)).routingState, "OWNED");
});

test("V6-8: primeira foto do vínculo em lotes curtos sob a trava (várias transações), cada linha retida uma vez, foto gravada no fim", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const prisma = await db();
  const est = await import("./leadRouting.estado.js");
  const N = ((est as { LINK_PHOTO_BATCH?: number }).LINK_PHOTO_BATCH ?? 500) * 2 + 100;
  const ids = Array.from({ length: N }, (_, k) => `${PAGE}9${String(k).padStart(5, "0")}`);
  await prisma.adsLead.createMany({
    data: ids.map((id) => ({ clientId: A, id, formId: FORM, createdTime: new Date(), adId: AD_A, routingState: "OWNED", routingOwnerClientId: A, routingReason: "anuncio" })),
  });
  // tabela de vínculos vazia = primeira foto (banco de teste)
  const saved = await prisma.leadRoutingLink.findMany();
  await prisma.leadRoutingLink.deleteMany({});
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS fixlead_v68_log (tx bigint)`);
  await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION fixlead_v68_fn() RETURNS trigger AS $$ BEGIN
    INSERT INTO fixlead_v68_log (tx) VALUES (txid_current()); RETURN NULL; END $$ LANGUAGE plpgsql`);
  await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS fixlead_v68_tr ON ads_leads`);
  await prisma.$executeRawUnsafe(`CREATE TRIGGER fixlead_v68_tr AFTER UPDATE ON ads_leads FOR EACH STATEMENT EXECUTE FUNCTION fixlead_v68_fn()`);
  try {
    const r = await est.syncLinkSnapshot(new Date());
    assert.ok(r.rows >= N);
    const txs = await prisma.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(DISTINCT tx)::int AS n FROM fixlead_v68_log`);
    assert.ok(txs[0].n >= 3, `primeira foto numa transação só (${txs[0].n}): trava global presa pelo UPDATE de todas as linhas`);
    const left = await prisma.adsLead.count({ where: { clientId: A, id: { in: ids }, routingState: { not: null } } });
    assert.equal(left, 0);
    assert.equal(await prisma.adsLead.count({ where: { clientId: A, id: { in: ids }, routingDirtyAt: null } }), 0);
    assert.ok(await prisma.leadRoutingLink.findUnique({ where: { clientId: A } }), "foto gravada no fim");
    // segunda passada: foto existe, nada a fazer
    assert.deepEqual(await est.syncLinkSnapshot(new Date()), { clients: 0, rows: 0 });
  } finally {
    await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS fixlead_v68_tr ON ads_leads`);
    await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS fixlead_v68_fn()`);
    await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS fixlead_v68_log`);
    await prisma.adsLead.deleteMany({ where: { clientId: A, id: { in: ids } } });
    if (saved.length) await prisma.leadRoutingLink.createMany({ data: saved, skipDuplicates: true });
  }
});

test("rodada 9: formulário com muitos leads e teto curto: a troca de página aborta sem gravar nada, a ingestão grava o lead retido e a trava é liberada", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const prisma = await db();
  const est = await import("./leadRouting.estado.js");
  const sync = await import("./traffic.sync.js");
  const F = `${PAGE}60`;
  const P1 = `6${Date.now()}`;
  const P2 = `${P1}2`;
  const N = 1500;
  const ids = Array.from({ length: N }, (_, k) => `${PAGE}6${String(k).padStart(5, "0")}`);
  await prisma.adsLeadForm.create({ data: { clientId: B, id: F, pageId: P1, name: "Formulário grande" } });
  await prisma.adsLead.createMany({
    data: ids.map((id) => ({ clientId: B, id, formId: F, createdTime: new Date(), routingState: "OWNED", routingOwnerClientId: B, routingReason: "pagina" })),
  });
  // custo por linha do histórico (simula volume): a retirada da troca de página passa do teto
  await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION fixlead_r9_fn() RETURNS trigger AS $$ BEGIN PERFORM pg_sleep(0.002); RETURN NEW; END $$ LANGUAGE plpgsql`);
  await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION fixlead_r9_ins() RETURNS trigger AS $$ BEGIN PERFORM pg_sleep(0.6); RETURN NEW; END $$ LANGUAGE plpgsql`);
  await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS fixlead_r9_tr ON ads_leads`);
  await prisma.$executeRawUnsafe(`CREATE TRIGGER fixlead_r9_tr BEFORE UPDATE ON ads_leads FOR EACH ROW WHEN (OLD.form_id = '${F}') EXECUTE FUNCTION fixlead_r9_fn()`);
  await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS fixlead_r9_ti ON ads_leads`);
  await prisma.$executeRawUnsafe(`CREATE TRIGGER fixlead_r9_ti BEFORE INSERT ON ads_leads FOR EACH ROW WHEN (NEW.form_id = '${F}') EXECUTE FUNCTION fixlead_r9_ins()`);
  const lockFree = async () => {
    const t0 = Date.now();
    await prisma.$transaction(async (tx) => est.routingLock(tx as never, 500));
    return Date.now() - t0;
  };
  process.env.LEAD_ROUTING_TX_CEILING_MS = "300";
  try {
    // 1. troca de página do formulário: aborta pelo teto; nada gravado (formulário e linhas como estavam)
    const t0 = Date.now();
    const err = await est.upsertFormRouted({ where: { clientId_id: { clientId: B, id: F } }, create: { clientId: B, id: F, pageId: P2, name: "F" }, update: { pageId: P2 } } as never).then(() => null, (e: unknown) => e);
    assert.ok(err, "a troca de página com histórico grande não passou do teto");
    assert.ok(est.isLockFailure(err), `erro do teto não reconhecido: ${String((err as Error)?.message).slice(0, 200)}`);
    assert.ok(Date.now() - t0 < 5000, "a transação não foi cortada pelo teto");
    assert.equal((await prisma.adsLeadForm.findUniqueOrThrow({ where: { clientId_id: { clientId: B, id: F } } })).pageId, P1);
    assert.equal(await prisma.adsLead.count({ where: { clientId: B, id: { in: ids }, routingState: "OWNED" } }), N);
    assert.ok((await lockFree()) < 1000, "trava não foi liberada");

    // 2. ingestão de um lead novo do formulário: o INSERT passa do teto; cai no fallback retido (sem perda)
    const L = `${PAGE}69`;
    const row = sync.leadRowFromGraph(
      { id: L, created_time: new Date().toISOString(), form_id: F, field_data: [{ name: "full_name", values: ["Lead grande"] }] },
      { clientId: B, adAccountId: ACT_B, pageId: null as never, formId: F, now: new Date(), routing: { state: "OWNED", owner: B, reason: "pagina", epoch: await est.readEpoch() } as never },
    )!;
    const n = await sync.upsertLeadRows(B, sync.LEAD_COLS, [row]);
    assert.equal(n, 1);
    const r = await prisma.adsLead.findUniqueOrThrow({ where: { clientId_id: { clientId: B, id: L } } });
    assert.equal(r.routingState, null, "lead gravado OWNED depois do estouro");
    assert.ok(r.routingDirtyAt, "lead retido sem sujeira (não será reavaliado)");
    assert.ok((await lockFree()) < 1000, "trava não foi liberada");
  } finally {
    delete process.env.LEAD_ROUTING_TX_CEILING_MS;
    await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS fixlead_r9_tr ON ads_leads`);
    await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS fixlead_r9_ti ON ads_leads`);
    await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS fixlead_r9_fn()`);
    await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS fixlead_r9_ins()`);
    await prisma.adsLead.deleteMany({ where: { clientId: B, formId: F } });
    await prisma.adsLeadForm.deleteMany({ where: { clientId: B, id: F } });
  }
});

test("rodada 9: transação parada com a trava (réplica suspensa entre comandos) é encerrada pelo servidor e a trava sai", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const prisma = await db();
  const est = await import("./leadRouting.estado.js");
  process.env.LEAD_ROUTING_TX_CEILING_MS = "300";
  try {
    const stuck = prisma.$transaction(async (tx) => {
      await est.routingLock(tx as never, 500);
      await new Promise((r) => setTimeout(r, 1500)); // nenhum comando: só o servidor pode cortar
      await tx.$executeRawUnsafe(`SELECT 1`);
    }, { timeout: 10_000 }).then(() => null, (e: unknown) => e);
    await new Promise((r) => setTimeout(r, 900));
    const t0 = Date.now();
    await prisma.$transaction(async (tx) => est.routingLock(tx as never, 500));
    assert.ok(Date.now() - t0 < 500, "a trava continuou presa pela transação parada");
    assert.ok(await stuck, "a transação parada não foi encerrada");
  } finally {
    delete process.env.LEAD_ROUTING_TX_CEILING_MS;
  }
});

test("rodada 10: réplica parada logo depois de o servidor conceder a trava (sem mandar mais comandos) é encerrada pelo teto e a trava sai", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const prisma = await db();
  const est = await import("./leadRouting.estado.js");
  process.env.LEAD_ROUTING_TX_CEILING_MS = "300";
  // Réplica suspensa na fronteira de aquisição: o comando da trava volta do servidor e o cliente para antes de mandar
  // qualquer outro comando (nem os SET de depois). Só o que já estava armado no servidor pode cortar a sessão.
  const parada = (tx: object) =>
    new Proxy(tx, {
      get(t, p) {
        const v = (t as Record<string | symbol, unknown>)[p];
        if (p !== "$executeRaw" || typeof v !== "function") return typeof v === "function" ? v.bind(t) : v;
        return async (q: unknown, ...rest: unknown[]) => {
          const r = await (v as (...a: unknown[]) => Promise<unknown>).call(t, q, ...rest);
          const texto = String((q as { sql?: string })?.sql ?? (q as { strings?: string[] })?.strings?.join("?") ?? q);
          if (texto.includes("pg_advisory_xact_lock")) await new Promise((res) => setTimeout(res, 2500));
          return r;
        };
      },
    });
  try {
    const stuck = prisma.$transaction(async (tx) => {
      await est.routingLock(parada(tx) as never, 500);
      await tx.$executeRawUnsafe(`SELECT 1`);
    }, { timeout: 15_000 }).then(() => null, (e: unknown) => e);
    await new Promise((r) => setTimeout(r, 900));
    const t0 = Date.now();
    const outra = await prisma.$transaction(async (tx) => est.routingLock(tx as never, 500)).then(() => null, (e: unknown) => e);
    assert.equal(outra, null, `a trava continuou presa pela réplica parada: ${String(outra)}`);
    assert.ok(Date.now() - t0 < 500, "a trava continuou presa pela réplica parada");
    assert.ok(await stuck, "a transação parada não foi encerrada");
  } finally {
    delete process.env.LEAD_ROUTING_TX_CEILING_MS;
  }
});
