/**
 * GT.16: GET /api/agency/portfolio com banco. Chave GOV_PORTFOLIO_STATES_ENABLED desligada = resposta
 * igual à de antes (foto gravada do código anterior à mudança); ligada = estados do dado por classe.
 * A foto só é regravada com UPDATE_SNAPSHOT=1.
 */
import { test, before, after, mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { assertTestDatabase } from "./dbGuard.js";
import { novaFabrica } from "./factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const FOTO = new URL("../test-fixtures/carteira-desligada.json", import.meta.url);
const AGORA = new Date("2026-11-20T15:00:00.000Z");
const atras = (horas: number) => new Date(AGORA.getTime() - horas * 3_600_000);
const dia = (d: string) => new Date(`${d}T00:00:00Z`);

const f = enabled ? novaFabrica() : null;
let org = "";
const ids: Record<string, string> = {};

async function banco() {
  return (await import("../services/db.js")).prisma;
}

async function semear(): Promise<void> {
  assertTestDatabase(process.env.DATABASE_URL);
  const db = await banco();
  const o = await f!.organizacao();
  org = o.id;
  const cliente = async (nome: string, extra: Record<string, unknown>) => {
    const id = `${f!.prefixo}-${nome}`;
    await f!.cliente(o, { id, slug: id, name: nome, metaToken: "token-de-teste", metaTokenValid: true, createdAt: atras(999), updatedAt: atras(999), ...extra });
    ids[nome] = id;
    return id;
  };
  const conta = (clientId: string, act: string, insights: number | null, leads: number | null) =>
    db.adsAccount.create({
      data: { clientId, adAccountId: act, lastInsightsSyncAt: insights == null ? null : atras(insights), lastLeadsSyncAt: leads == null ? null : atras(leads) },
    });
  const campanha = (clientId: string, act: string, id: string) =>
    db.adsCampaign.create({ data: { clientId, id, adAccountId: act, name: id, status: "ACTIVE", effectiveStatus: "ACTIVE", objective: "OUTCOME_LEADS", dailyBudget: 50, startTime: atras(24 * 60) } });
  const gasto = (clientId: string, act: string, camp: string, d: string) =>
    db.adsInsightDaily.create({ data: { clientId, adAccountId: act, campaignId: camp, adsetId: "as1", adId: "ad1", date: dia(d), spend: 100, leadsForm: 5, leads: 5 } });
  const loja = (clientId: string, igUserId: string, horas: number | null, extra: Record<string, unknown> = {}) =>
    db.organicStore.create({ data: { clientId, igUserId, data: {}, lastSyncedAt: horas == null ? null : atras(horas), tokenIsValid: true, tokenNeverExpires: true, ...extra } });

  const saudavel = await cliente("saudavel", { selectedAdAccountIds: ["act_1001"], selectedInstagramAccounts: [{ id: "900001" }], mainResultType: "leads", targetCplCents: 3000n });
  await conta(saudavel, "act_1001", 2, 0.2);
  await campanha(saudavel, "act_1001", "camp1");
  await gasto(saudavel, "act_1001", "camp1", "2026-11-19");
  await loja(saudavel, "900001", 3);
  await db.adsLead.create({ data: { clientId: saudavel, id: "lead1", formId: "f1", createdTime: atras(2), routingState: "OWNED" } });

  await cliente("nunca", { selectedAdAccountIds: ["act_1002"], mainResultType: "leads" });

  const velho = await cliente("velho", { selectedAdAccountIds: ["act_1003"], mainResultType: "leads", targetCplCents: 3000n });
  await conta(velho, "act_1003", 72, 72);
  await campanha(velho, "act_1003", "camp3");
  await gasto(velho, "act_1003", "camp3", "2026-11-14");

  const zero = await cliente("zero", { selectedAdAccountIds: ["act_1004"], mainResultType: "leads", targetCplCents: 3000n });
  await conta(zero, "act_1004", 2, 0.2);
  await campanha(zero, "act_1004", "camp4");

  await cliente("vazio", { metaToken: null });

  const pausado = await cliente("pausado", { status: "PAUSADO", selectedAdAccountIds: ["act_1006"], mainResultType: "leads" });
  await conta(pausado, "act_1006", 100, 100);
  await campanha(pausado, "act_1006", "camp6");

  await cliente("seguidores", { mainResultType: "seguidores", selectedInstagramAccounts: [{ id: "900007" }], monthlyFollowersGoal: 300 });

  const erro = await cliente("erro", { selectedAdAccountIds: ["act_1008"], mainResultType: "leads" });
  await conta(erro, "act_1008", 2, 0.2);
  await campanha(erro, "act_1008", "camp8");
  await db.adsSyncLog.create({ data: { clientId: erro, adAccountId: "act_1008", job: "insights", status: "erro", startedAt: atras(1) } });
}

/** Chama o handler como um OWNER e devolve o JSON já com o prefixo aleatório trocado e os clientes em ordem. */
async function carteira(): Promise<any> {
  const { getPortfolio } = await import("../modules/dashboard/portfolio.routes.js");
  let corpo: unknown;
  let status = 200;
  const res = { status(s: number) { status = s; return this; }, json(b: unknown) { corpo = b; } };
  await getPortfolio({ user: { role: "OWNER", organizationId: org } } as any, res as any);
  assert.equal(status, 200);
  const json = JSON.parse(JSON.stringify(corpo).split(`${f!.prefixo}-`).join(""));
  json.clients.sort((a: any, b: any) => a.id.localeCompare(b.id));
  return json;
}

before(async () => {
  if (!enabled) return;
  delete process.env.GOV_PORTFOLIO_STATES_ENABLED;
  mock.timers.enable({ apis: ["Date"], now: AGORA });
  await semear();
});

after(async () => {
  if (!f) return;
  mock.timers.reset();
  delete process.env.GOV_PORTFOLIO_STATES_ENABLED;
  const db = await banco();
  const where = { clientId: { startsWith: f.prefixo } };
  await db.adsLead.deleteMany({ where });
  await db.adsInsightDaily.deleteMany({ where });
  await db.adsCampaign.deleteMany({ where });
  await db.adsSyncLog.deleteMany({ where });
  await db.adsAccount.deleteMany({ where });
  await db.organicStore.deleteMany({ where });
  await db.appSetting.deleteMany({ where: { organizationId: org } });
  await f.limpar();
  await db.$disconnect();
});

test("chave desligada: JSON igual ao de antes da GT.16", { skip }, async () => {
  const atual = await carteira();
  if (process.env.UPDATE_SNAPSHOT === "1") fs.writeFileSync(FOTO, JSON.stringify(atual, null, 2) + "\n");
  assert.equal(JSON.stringify(atual, null, 2) + "\n", fs.readFileSync(FOTO, "utf8"));
});

const politica = async (value: unknown) => {
  const db = await banco();
  const where = { organizationId_key: { organizationId: org, key: "frescor.limiares" } };
  await db.appSetting.upsert({ where, create: { organizationId: org, key: "frescor.limiares", value: value as any }, update: { value: value as any } });
};
const porId = (j: any) => Object.fromEntries(j.clients.map((c: any) => [c.id, c]));
const codigos = (c: any) => c.alerts.map((a: any) => a.code);

test("chave ligada sem política: nada é OK nem ZERO, nunca sincronizou alerta, 48 h não valem sozinhas", { skip }, async () => {
  process.env.GOV_PORTFOLIO_STATES_ENABLED = "1";
  const c = porId(await carteira());
  assert.deepEqual(c.saudavel.estadoDado.porClasse.insights, { estado: "NAO_AVALIADO", asOf: atras(2).toISOString(), motivo: "SEM_POLITICA" });
  assert.equal(c.nunca.estadoDado.pior, "SEM_DADOS");
  assert.deepEqual(codigos(c.nunca), ["SYNC_NEVER"]);
  assert.equal(c.nunca.alerts[0].message, "Nunca sincronizou: anúncios, leads");
  assert.equal(c.velho.estadoDado.pior, "NAO_AVALIADO");
  assert.deepEqual(codigos(c.velho), []);
  assert.equal(c.zero.leads24hValor, null);
  assert.equal(c.zero.mainMetric.semana.status, "sem_dados");
});

test("chave ligada com política: um cliente por estado", { skip }, async () => {
  process.env.GOV_PORTFOLIO_STATES_ENABLED = "1";
  await politica({ insights: { maxIdadeHoras: 48 }, leads: { maxIdadeHoras: 2 }, organico: { maxIdadeHoras: 48 } });
  // carimbo sem resultado registrado não prova zero
  const semLog = porId(await carteira()).zero;
  assert.equal(semLog.estadoDado.porClasse.leads.motivo, "sem_resultado_coleta");
  assert.equal(semLog.leads24hValor, null);
  assert.equal(semLog.mainMetric.semana.estado.motivo, "sem_resultado_coleta");
  assert.equal(semLog.mainMetric.semana.status, "sem_dados");
  // a coleta real grava o resultado; 10 dias atrás mostra que não há janela de 3 dias
  const banco_ = await banco();
  for (const [job, horas] of [["insights", 240], ["leads", 240]] as const) {
    await banco_.adsSyncLog.create({ data: { clientId: ids.zero, adAccountId: "act_1004", job, status: "ok", startedAt: atras(horas) } });
  }
  const j = await carteira();
  const c = porId(j);

  // OK, e lead recebido é número
  assert.equal(c.saudavel.estadoDado.pior, "OK");
  assert.deepEqual(Object.keys(c.saudavel.estadoDado.porClasse), ["insights", "leads", "organico"]);
  assert.equal(c.saudavel.leads24hValor, 1);
  assert.equal(c.saudavel.mainMetric.semana.estado.estado, "OK");

  // SEM_DADOS: nunca sincronizou
  assert.equal(c.nunca.estadoDado.pior, "SEM_DADOS");
  assert.equal(c.nunca.leads24h, 0, "campo antigo mantido");
  assert.equal(c.nunca.leads24hValor, null);
  assert.equal(c.seguidores.estadoDado.pior, "SEM_DADOS");
  assert.equal(c.seguidores.mainMetric.semana.estado.estado, "SEM_DADOS");
  assert.deepEqual(codigos(c.seguidores), ["SYNC_NEVER"]);

  // DESATUALIZADO: métrica boa não salva sync velho
  assert.equal(c.velho.mainMetric.semana.investimento, 100);
  assert.equal(c.velho.mainMetric.semana.estado.estado, "DESATUALIZADO");
  assert.equal(c.velho.estadoDado.pior, "DESATUALIZADO");
  assert.equal(c.velho.leads24hValor, null);
  assert.equal(c.velho.alerts[0].message, "Dados desatualizados: anúncios (limite de 48 h), leads (limite de 2 h)");

  // ZERO: coleta em dia, gasto 0, campanha ativa com orçamento não fica cinza
  assert.equal(c.zero.estadoDado.pior, "ZERO");
  assert.equal(c.zero.leads24hValor, 0);
  assert.equal(c.zero.mainMetric.semana.estado.estado, "ZERO");
  assert.equal(c.zero.mainMetric.semana.status, "atencao");
  assert.equal(c.zero.mainMetric.mes.status, "atencao");

  // PAUSADO: sem alerta de coleta
  assert.equal(c.pausado.estadoDado.pior, "PAUSADO");
  assert.equal(c.pausado.mainMetric.semana.status, "sem_dados");
  assert.deepEqual(codigos(c.pausado), []);

  // ERRO_COLETA
  assert.equal(c.erro.estadoDado.porClasse.insights.estado, "ERRO_COLETA");
  assert.equal(c.erro.estadoDado.pior, "ERRO_COLETA");
  assert.deepEqual(codigos(c.erro), ["SYNC_ERROR"]);

  // nada vinculado
  assert.deepEqual(c.vazio.estadoDado, { pior: "SEM_DADOS", porClasse: {} });
  assert.deepEqual(codigos(c.vazio), []);

  assert.equal(j.totals.criticalAlerts, j.clients.reduce((n: number, x: any) => n + x.alerts.length, 0));
});

test("política inválida e coleta parcial de leads não provam zero", { skip }, async () => {
  process.env.GOV_PORTFOLIO_STATES_ENABLED = "1";
  await politica({ insights: { maxIdadeHoras: "48" }, leads: { maxIdadeHoras: 2 } });
  const db = await banco();
  await db.adsSyncLog.create({ data: { clientId: ids.zero, adAccountId: "act_1004", job: "leads", status: "parcial", startedAt: atras(0.1) } });
  const c = porId(await carteira());
  assert.equal(c.zero.estadoDado.porClasse.insights.motivo, "politica_invalida");
  assert.equal(c.zero.mainMetric.semana.status, "sem_dados");
  assert.deepEqual(c.zero.estadoDado.porClasse.leads, { estado: "ERRO_COLETA", asOf: atras(0.2).toISOString(), parcial: true });
  assert.equal(c.zero.leads24hValor, null);
  assert.equal(c.saudavel.estadoDado.porClasse.organico.motivo, "SEM_POLITICA");
});

test("chave desligada de novo, com política e log parcial gravados: nada de campo novo", { skip }, async () => {
  delete process.env.GOV_PORTFOLIO_STATES_ENABLED;
  const atual = await carteira();
  assert.equal(JSON.stringify(atual, null, 2) + "\n", fs.readFileSync(FOTO, "utf8"));
});

test("cliente pausado com erro de coleta: ligada não alerta nem soma no total; desligada como antes", { skip }, async () => {
  const db = await banco();
  await db.adsSyncLog.create({ data: { clientId: ids.pausado, adAccountId: "act_1006", job: "leads", status: "erro", startedAt: atras(1) } });
  await db.organicStore.create({ data: { clientId: ids.pausado, igUserId: "900006", data: {}, syncStatus: "ERROR", tokenIsValid: true, tokenNeverExpires: true } });

  delete process.env.GOV_PORTFOLIO_STATES_ENABLED;
  const antes = await carteira();
  assert.deepEqual(codigos(porId(antes).pausado), ["SYNC_ERROR"]);

  process.env.GOV_PORTFOLIO_STATES_ENABLED = "1";
  const j = await carteira();
  const p = porId(j).pausado;
  assert.equal(p.estadoDado.pior, "PAUSADO");
  assert.deepEqual(p.alerts, []);
  assert.equal(p.criticalAlerts, 0);
  assert.equal(j.totals.criticalAlerts, j.clients.reduce((n: number, x: any) => n + x.alerts.length, 0));
});

test("2000 logs mais novos de outro cliente não transformam coleta parcial em zero", { skip }, async () => {
  process.env.GOV_PORTFOLIO_STATES_ENABLED = "1";
  await politica({ insights: { maxIdadeHoras: 48 }, leads: { maxIdadeHoras: 2 } });
  const db = await banco();
  await db.adsSyncLog.deleteMany({ where: { clientId: ids.zero, job: "leads" } });
  await db.adsSyncLog.create({ data: { clientId: ids.zero, adAccountId: "act_1004", job: "leads", status: "parcial", startedAt: atras(1) } });
  await db.adsSyncLog.createMany({
    data: Array.from({ length: 2001 }, (_, i) => ({ clientId: ids.saudavel, adAccountId: "act_1001", job: "leads", status: "ok", startedAt: new Date(atras(0.5).getTime() + i) })),
  });
  const z = porId(await carteira()).zero;
  assert.equal(z.estadoDado.porClasse.leads.estado, "ERRO_COLETA");
  assert.equal(z.estadoDado.porClasse.leads.parcial, true);
  assert.equal(z.leads24hValor, null);

  // erro antigo, fora da janela de 3 dias e do corte: continua erro e alerta; "rodando" não o apaga
  await db.adsSyncLog.deleteMany({ where: { clientId: ids.zero, job: "leads" } });
  await db.adsSyncLog.create({ data: { clientId: ids.zero, adAccountId: "act_1004", job: "leads", status: "erro", startedAt: atras(120) } });
  await db.adsSyncLog.create({ data: { clientId: ids.zero, adAccountId: "act_1004", job: "leads", status: "rodando", startedAt: atras(0.1) } });
  const e = porId(await carteira()).zero;
  assert.equal(e.estadoDado.porClasse.leads.estado, "ERRO_COLETA");
  assert.deepEqual(codigos(e), ["SYNC_ERROR"]);
  assert.equal(e.leads24hValor, null);
});
