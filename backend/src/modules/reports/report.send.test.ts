/**
 * Envio do relatório: mensagem e regra de agendamento.
 *   cd backend && node --import tsx --test src/modules/reports/report.send.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
process.env.NODE_ENV ||= "test";

const S = await import("./report.send.js");
const { DEFAULT_ENVIO } = await import("./report.config.js");
const { fixtureData } = await import("./report.fixture.test-helper.js");

test("valores e variações em pt-BR", () => {
  assert.equal(S.formatValue({ valor: 1234.5, formato: "moeda" }), "R$ 1.234,50");
  assert.equal(S.formatValue({ valor: 1.8, formato: "pct" }), "1,8%");
  assert.equal(S.formatValue({ valor: 3.25, formato: "decimal" }), "3,25");
  assert.equal(S.formatValue({ valor: 90000, formato: "numero" }), "90.000");
  assert.equal(S.formatValue({ valor: null, formato: "numero" }), "sem dado");
  assert.equal(S.formatDelta({ valor: 120, anterior: 100, formato: "numero" }, "setembro"), "↑ 20% vs setembro");
  assert.equal(S.formatDelta({ valor: 95, anterior: 100, formato: "numero" }, "setembro"), "↓ 5% vs setembro");
  assert.equal(S.formatDelta({ valor: 1.8, anterior: 1.5, formato: "pct" }, "setembro"), "↑ 0,3 p.p. vs setembro");
  assert.equal(S.formatDelta({ valor: 3.2, anterior: 3.2, formato: "decimal" }, "setembro"), "estável vs setembro");
  assert.equal(S.formatDelta({ valor: 10, anterior: 0, formato: "numero" }, "setembro"), null);
  assert.equal(S.formatDelta({ valor: 10, anterior: null, formato: "numero" }, "setembro"), null);
});

test("métricas da mensagem: até 6, só com valor, comparáveis primeiro, na ordem do resumo", () => {
  const ms = S.pickMetrics(fixtureData().resumo.metricas);
  assert.equal(ms.length, 6);
  assert.ok(ms.every((m) => m.valor !== null));
  assert.deepEqual(ms.map((m) => m.chave), ["investimento", "leads", "cpl", "ctr", "alcance", "roas"]);
});

test("mensagem: cliente, mês, números com variação, 1-2 destaques (positivo primeiro) e link", () => {
  const m = S.buildReportMessage(fixtureData(), "https://app.x/r/TOKEN");
  assert.equal(m.assunto, "Relatório de outubro de 2026 · Loja Exemplo");
  assert.match(m.texto, /Investimento: R\$ 1\.234,50 \(↑ 23% vs setembro\)/);
  assert.match(m.texto, /Leads: 120 \(↑ 20% vs setembro\)/);
  assert.doesNotMatch(m.texto, /Faturamento/);
  assert.match(m.texto, /Destaques:\n• Os leads subiram 20%[^\n]*\n• O investimento ficou dentro da verba\./);
  assert.doesNotMatch(m.texto, /CTR caiu/);
  assert.match(m.texto, /Relatório completo: https:\/\/app\.x\/r\/TOKEN$/);
  assert.ok(m.texto.length <= 3500);
  assert.match(m.html, /href="https:\/\/app\.x\/r\/TOKEN"/);
});

test("mensagem escapa HTML e funciona sem métricas", () => {
  const d = fixtureData({ cliente: { id: "c", nome: "<b>Loja</b>", logo_url: null }, resumo: { metricas: [], destaques: [] } });
  const m = S.buildReportMessage(d, null);
  assert.match(m.texto, /O relatório do mês está pronto\./);
  assert.doesNotMatch(m.html, /<b>Loja<\/b>/);
  assert.match(m.html, /&lt;b&gt;Loja/);
  assert.doesNotMatch(m.texto, /Relatório completo/);
});

test("IG.16: bloco tem apenas números e a taxa de resposta pode estar sem dado", () => {
  const msg = S.buildReportMessage(fixtureData(), null);
  const withBlock = S.withInstagramAutomationBlock(msg, { directsEnviados: 12, taxaResposta: 25, contatosColetados: 8, leadsLigados: 2 });
  assert.match(withBlock.texto, /Automação de Instagram:\n• Directs enviados: 12\n• Taxa de resposta: 25%\n• Contatos coletados: 8 \(contatos únicos com mensagem recebida no período\)\n• Leads ligados: 2/);
  assert.match(withBlock.html, /Leads ligados: 2/);
  assert.doesNotMatch(withBlock.texto, /@|\+\d|Olá|nome/i);
  const semEnvio = S.withInstagramAutomationBlock(msg, { directsEnviados: 0, taxaResposta: null, contatosColetados: 0, leadsLigados: 0 });
  assert.match(semEnvio.texto, /Taxa de resposta: sem dado/);
});

test("agendamento: no dia/hora BRT (ou depois no mesmo mês), mês anterior, uma vez", () => {
  const envio = { ...DEFAULT_ENVIO, ativo: true, dia: 5, hora: 9, canais: ["email" as const], emails: ["a@x.com"] };
  const brt = (iso: string) => new Date(new Date(iso).getTime() + 3 * 3600_000); // hora local BRT → UTC
  assert.equal(S.scheduledMonthDue(brt("2026-11-05T08:59:00Z"), envio), null);
  assert.equal(S.scheduledMonthDue(brt("2026-11-05T09:00:00Z"), envio), "2026-10");
  assert.equal(S.scheduledMonthDue(brt("2026-11-04T23:00:00Z"), envio), null);
  assert.equal(S.scheduledMonthDue(brt("2026-11-20T03:00:00Z"), envio), "2026-10"); // servidor estava fora
  assert.equal(S.scheduledMonthDue(brt("2026-11-20T03:00:00Z"), { ...envio, ultimo_envio_mes: "2026-10" }), null);
  assert.equal(S.scheduledMonthDue(brt("2027-01-05T10:00:00Z"), { ...envio, ultimo_envio_mes: "2026-11" }), "2026-12");
  assert.equal(S.scheduledMonthDue(brt("2026-11-05T09:00:00Z"), { ...envio, ativo: false }), null);
  assert.equal(S.scheduledMonthDue(brt("2026-11-05T09:00:00Z"), { ...envio, canais: [] }), null);
  // 00h30 do dia 1 em UTC ainda é dia 30/31 em BRT
  assert.equal(S.scheduledMonthDue(new Date("2026-12-01T00:30:00Z"), { ...envio, dia: 28, hora: 20 }), "2026-10");
});

test("tarefa agendada não roda em teste nem com REPORTS_SEND_DISABLED=1", async () => {
  let built = 0;
  await S.runMonthlyReports(new Date(), { build: async () => { built++; return fixtureData(); } });
  assert.equal(built, 0);
});

// sendReport com Prisma remendado (sem banco) e WhatsApp falso
const { prisma } = await import("../../services/prisma.js");
const { HeldError } = await import("../notifications/leadNotify.js");

async function sendWith(sendWhatsapp: (orgId: string, n: string, t: string) => Promise<void>) {
  const db = prisma as unknown as Record<string, Record<string, unknown>>;
  const patch: Array<[string, string, unknown]> = [
    ["client", "findUnique", async () => ({ id: "c1", organizationId: "org1", name: "Cliente", tradeName: null })],
    ["clientReportConfig", "findUnique", async () => ({ secoesVisiveis: [], layout: null, envio: { ativo: true, canais: ["whatsapp"], whatsapp: ["5564999998888"], emails: [] }, ultimoEnvioMes: null })],
    ["clientReportLink", "create", async () => ({ id: "l1" })],
    ["clientReportLink", "update", async () => ({ id: "l1" })],
  ];
  const saved = patch.map(([m, f]) => db[m][f]);
  for (const [m, f, v] of patch) db[m][f] = v;
  try {
    return await S.sendReport("c1", "2026-11", { origem: "manual" }, { build: async () => fixtureData(), sendWhatsapp, sendEmail: async () => undefined });
  } finally {
    patch.forEach(([m, f], i) => (db[m][f] = saved[i]));
  }
}

test("IG.16: flag desligada mantém o texto mensal atual mesmo sem automação", async () => {
  const db = prisma as unknown as Record<string, Record<string, unknown>>;
  const patch: Array<[string, string, unknown]> = [
    ["client", "findUnique", async () => ({ id: "c1", organizationId: "org1", name: "Cliente", tradeName: null })],
    ["clientReportConfig", "findUnique", async () => ({ secoesVisiveis: [], layout: null, envio: { ativo: true, canais: ["whatsapp"], whatsapp: ["5564999998888"], emails: [] }, ultimoEnvioMes: null })],
    ["clientReportLink", "create", async () => ({ id: "l1", url: "https://app.x/r/TOKEN" })],
    ["clientReportLink", "update", async () => ({ id: "l1" })],
  ];
  const saved = patch.map(([m, f]) => db[m][f]);
  const prev = process.env.REPORT_IG_BLOCK_ENABLED;
  delete process.env.REPORT_IG_BLOCK_ENABLED;
  patch.forEach(([m, f, v]) => (db[m][f] = v));
  let sent = "";
  try {
    await S.sendReport("c1", "2026-11", { origem: "manual" }, { build: async () => fixtureData(), sendWhatsapp: async (_o, _n, t) => { sent = t; }, sendEmail: async () => undefined });
  } finally {
    patch.forEach(([m, f], i) => (db[m][f] = saved[i]));
    if (prev === undefined) delete process.env.REPORT_IG_BLOCK_ENABLED; else process.env.REPORT_IG_BLOCK_ENABLED = prev;
  }
  assert.doesNotMatch(sent, /Automação de Instagram|Directs enviados|Contatos coletados|Leads ligados/);
});

test("IG.16: com a flag ligada, cliente sem dados de automação mantém o relatório de hoje", async () => {
  const db = prisma as unknown as Record<string, Record<string, unknown>>;
  const patch: Array<[string, string, unknown]> = [
    ["client", "findUnique", async () => ({ id: "c1", organizationId: "org1", name: "Cliente", tradeName: null })],
    ["clientReportConfig", "findUnique", async () => ({ secoesVisiveis: [], layout: null, envio: { ativo: true, canais: ["whatsapp"], whatsapp: ["5564999998888"], emails: [] }, ultimoEnvioMes: null })],
    ["clientReportLink", "create", async () => ({ id: "l1", url: "https://app.x/r/TOKEN" })],
    ["clientReportLink", "update", async () => ({ id: "l1" })],
  ];
  const saved = patch.map(([m, f]) => db[m]?.[f]);
  const prev = process.env.REPORT_IG_BLOCK_ENABLED;
  process.env.REPORT_IG_BLOCK_ENABLED = "1";
  patch.slice(0, 4).forEach(([m, f, v]) => (db[m][f] = v));
  const originalRaw = (prisma as any).$queryRaw;
  (prisma as any).$queryRaw = async () => [{ n: 0 }];
  let sent = "";
  try {
    assert.equal(await S.instagramAutomationStats("c1", "2026-11"), null);
    await S.sendReport("c1", "2026-11", { origem: "manual" }, { build: async () => fixtureData(), sendWhatsapp: async (_o, _n, t) => { sent = t; }, sendEmail: async () => undefined });
  } finally {
    patch.slice(0, 4).forEach(([m, f], i) => (db[m][f] = saved[i]));
    (prisma as any).$queryRaw = originalRaw;
    if (prev === undefined) delete process.env.REPORT_IG_BLOCK_ENABLED; else process.env.REPORT_IG_BLOCK_ENABLED = prev;
  }
  const semLink = (s: string) => s.replace(/\n\nRelatório completo:.*$/s, "");
  assert.equal(semLink(sent), semLink(S.buildReportMessage(fixtureData(), null).texto));
});

test("envio do relatório: WhatsApp segurado pelo freio vira erro e não conta como enviado", async () => {
  const r = await sendWith(async () => { throw new HeldError("report", "envios desligados pela chave geral"); });
  assert.deepEqual(r.enviados, []);
  assert.deepEqual(r.erros, ["WhatsApp 5564999998888: segurado pelo freio"]);
});

test("envio do relatório sem freio: igual a hoje", async () => {
  const ok = await sendWith(async () => undefined);
  assert.deepEqual(ok, { enviados: ["whatsapp:5564999998888"], erros: [] });
  const fail = await sendWith(async () => { throw new Error("EvoGo 500: x"); });
  assert.deepEqual(fail, { enviados: [], erros: ["WhatsApp 5564999998888: EvoGo 500: x"] });
});

// 0.21-a: 2 configs devidas e o sinal já dado; NODE_ENV trocado só aqui para passar da guarda de teste
const { resetShutdownForTest, stopTrackedTimers } = await import("../../utils/shutdown.js");

async function monthlyAfterSignal(key: string | undefined) {
  const db = prisma as unknown as Record<string, Record<string, unknown>>;
  const envio = { ...DEFAULT_ENVIO, ativo: true, dia: 5, hora: 9, canais: ["email"], emails: ["a@x.com"] };
  const row = (id: string) => ({ clientId: id, secoesVisiveis: [], layout: null, envio, ultimoEnvioMes: null, client: { name: id, tradeName: null } });
  let claims = 0;
  const patch: Array<[string, string, unknown]> = [
    ["clientReportConfig", "findMany", async () => [row("c1"), row("c2")]],
    // count 0: ninguém chega ao sendReport
    ["clientReportConfig", "updateMany", async () => (claims++, { count: 0 })],
  ];
  const saved = patch.map(([m, f]) => db[m][f]);
  const prevEnv = process.env.NODE_ENV;
  const prevKey = process.env.SHUTDOWN_WAIT_TICKS;
  for (const [m, f, v] of patch) db[m][f] = v;
  process.env.NODE_ENV = "development";
  if (key === undefined) delete process.env.SHUTDOWN_WAIT_TICKS;
  else process.env.SHUTDOWN_WAIT_TICKS = key;
  try {
    stopTrackedTimers();
    await S.runMonthlyReports(new Date("2026-11-20T15:00:00Z"), { build: async () => fixtureData() });
    return claims;
  } finally {
    patch.forEach(([m, f], i) => (db[m][f] = saved[i]));
    process.env.NODE_ENV = prevEnv;
    if (prevKey === undefined) delete process.env.SHUTDOWN_WAIT_TICKS;
    else process.env.SHUTDOWN_WAIT_TICKS = prevKey;
    resetShutdownForTest();
  }
}

test("0.21-a relatório mensal desligando com SHUTDOWN_WAIT_TICKS=1: nenhuma reserva de mês", async () => {
  assert.equal(await monthlyAfterSignal("1"), 0);
});

test("0.21-a relatório mensal desligando sem a chave: reserva as 2, como hoje", async () => {
  assert.equal(await monthlyAfterSignal(undefined), 2);
});
