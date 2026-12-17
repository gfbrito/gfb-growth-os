/**
 * Integração do builder com um banco de verdade. Roda no CI por `npm run test:db`.
 * Sem ALLOW_DB_TESTS=1 pula; com ele, banco fora do padrão (_test, host local) ou sem DATABASE_URL fica vermelho.
 *   cd backend && ALLOW_DB_TESTS=1 DATABASE_URL=postgres://...@localhost/algo_test \
 *     JWT_ACCESS_SECRET=... JWT_REFRESH_SECRET=... COOKIE_SECRET=... \
 *     node --import tsx --test src/modules/reports/report.builder.db.test.ts
 * JWT_ACCESS_SECRET, JWT_REFRESH_SECRET e COOKIE_SECRET são obrigatórias: a cadeia de imports carrega a
 * config do servidor (config/env.ts), que recusa subir sem elas: valores de teste servem, com no mínimo
 * 32 caracteres nos dois JWT_* e 16 no COOKIE_SECRET (nada é assinado aqui).
 * Só leitura: monta o relatório do mês atual e do anterior do primeiro cliente e confere forma e tempo.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";

test("buildReportData monta o relatório em menos de 2 s", { skip: enabled ? false : "sem ALLOW_DB_TESTS=1" }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma } = await import("../../services/db.js");
  const { buildReportData } = await import("./report.builder.js");
  const { brtDay } = await import("../dashboard/dashboard.metrics.js");
  const { prevMonthOf } = await import("./report.metrics.js");
  const c = await prisma.client.findFirst({ select: { id: true } });
  if (!c) return;
  const mes = brtDay(new Date()).month;
  for (const m of [mes, prevMonthOf(mes)]) {
    const t0 = Date.now();
    const r = await buildReportData(c.id, m);
    const ms = Date.now() - t0;
    assert.equal(r.versao, 1);
    assert.equal(r.mes, m);
    assert.ok(r.resumo.destaques.length <= 6);
    for (const x of r.resumo.metricas) assert.ok(x.valor === null || Number.isFinite(x.valor), x.chave);
    assert.ok(ms < 2000, `${m}: ${ms} ms`);
  }
  await prisma.$disconnect();
});

test("buildReportData recusa mês inválido e futuro", { skip: enabled ? false : "sem ALLOW_DB_TESTS=1" }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { buildReportData, ReportInputError } = await import("./report.builder.js");
  await assert.rejects(buildReportData("x", "2026-13"), ReportInputError);
  await assert.rejects(buildReportData("x", "2999-01"), ReportInputError);
});

test("IG.16: quatro números do Instagram batem com SQL direto e isolam clientes", { skip: enabled ? false : "sem ALLOW_DB_TESTS=1" }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma } = await import("../../services/db.js");
  const { novaFabrica } = await import("../../test/factory.js");
  const { instagramAutomationStats } = await import("./report.send.js");
  const f = novaFabrica(prisma);
  const org = await f.organizacao();
  const a = await f.cliente(org);
  const b = await f.cliente(org);
  const mes = "2026-11";
  const ini = new Date("2026-11-01T03:00:00Z");
  const sent = new Date("2026-11-15T15:00:00Z");
  try {
    for (const [cli, suf] of [[a, "a"], [b, "b"]] as const) {
      const account = `${f.prefixo}-acct-${suf}`;
      const contact = `${f.prefixo}-contact-${suf}`;
      await prisma.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type) VALUES (${account}, 'instagram', ${`ext-${suf}`}, ${cli.id}, ${org.id}, 'CLIENT', 'instagram', 'facebook')`;
      await prisma.$executeRaw`INSERT INTO channel_contacts (id, client_id, organization_id, channel_account_id, channel, external_id, lead_ref) VALUES (${contact}, ${cli.id}, ${org.id}, ${account}, 'instagram', ${`sender-${suf}`}, ${`lead-${suf}`})`;
      const simulatedContact = `${f.prefixo}-sim-contact-${suf}`;
      if (suf === "a") await prisma.$executeRaw`INSERT INTO channel_contacts (id, client_id, organization_id, channel_account_id, channel, external_id, lead_ref) VALUES (${simulatedContact}, ${cli.id}, ${org.id}, ${account}, 'instagram', 'sender-sim-a', 'lead-a')`;
      const flow = `${f.prefixo}-flow-${suf}`;
      const version = `${f.prefixo}-version-${suf}`;
      await prisma.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name) VALUES (${flow}, ${cli.id}, ${org.id}, ${account}, 'IG.16 stats')`;
      await prisma.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash) VALUES (${version}, ${flow}, ${cli.id}, ${org.id}, 1, 1, '{}'::jsonb, 'ig16-test')`;
      await prisma.$executeRaw`INSERT INTO automation_runs (id, client_id, organization_id, flow_id, flow_version_id, channel_account_id, channel_contact_id, trigger_key, mode, created_at) VALUES (${`${f.prefixo}-run-real-${suf}`}, ${cli.id}, ${org.id}, ${flow}, ${version}, ${account}, ${contact}, 'ig16-real', 'real', ${sent})`;
      if (suf === "a") await prisma.$executeRaw`INSERT INTO automation_runs (id, client_id, organization_id, flow_id, flow_version_id, channel_account_id, channel_contact_id, trigger_key, mode, created_at) VALUES (${`${f.prefixo}-run-sim-${suf}`}, ${cli.id}, ${org.id}, ${flow}, ${version}, ${account}, ${simulatedContact}, 'ig16-simulacao', 'simulacao', ${sent})`;
      await prisma.$executeRaw`INSERT INTO instagram_outbox (id, client_id, channel_account_id, channel_contact_id, source_type, source_id, text, status, expires_at, sent_at) VALUES (${`${f.prefixo}-out-${suf}`}, ${cli.id}, ${account}, ${contact}, 'AUTOMATION', ${`${f.prefixo}-src-${suf}`}, 'x', 'SENT', ${new Date("2026-11-30T23:59:00Z")}, ${sent})`;
      await prisma.$executeRaw`INSERT INTO inbound_items (channel, channel_account_id, external_account_id, sender_external_id, client_id, organization_id, scope, kind, dedupe_key, state, provider_at) VALUES ('instagram', ${account}, ${`ext-${suf}`}, ${`sender-${suf}`}, ${cli.id}, ${org.id}, 'CLIENT', 'message', ${`${f.prefixo}-in-${suf}`}, 'feito', ${new Date(sent.getTime() + 60_000)})`;
    }
    const stats = await instagramAutomationStats(a.id, mes);
    assert.deepEqual(stats, { directsEnviados: 1, taxaResposta: 100, contatosColetados: 1, leadsLigados: 1 });
    const [direct, inbounds, contacts, recipients, leads] = await Promise.all([
      prisma.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int n FROM instagram_outbox WHERE client_id = ${a.id} AND source_type = 'AUTOMATION' AND comment_id IS NULL AND status = 'SENT' AND sent_at >= ${ini} AND sent_at < ${new Date("2026-12-01T03:00:00Z")}`,
      prisma.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int n FROM inbound_items WHERE client_id = ${a.id} AND channel = 'instagram' AND kind = 'message' AND state = 'feito' AND COALESCE(provider_at, created_at) >= ${ini} AND COALESCE(provider_at, created_at) < ${new Date("2026-12-01T03:00:00Z")}`,
      prisma.$queryRaw<Array<{ n: number }>>`SELECT count(DISTINCT c.id)::int n FROM channel_contacts c WHERE c.client_id = ${a.id} AND c.channel = 'instagram' AND EXISTS (SELECT 1 FROM inbound_items i WHERE i.client_id = ${a.id} AND i.channel = 'instagram' AND i.kind = 'message' AND i.state = 'feito' AND i.channel_account_id = c.channel_account_id AND i.sender_external_id = c.external_id AND COALESCE(i.provider_at, i.created_at) >= ${ini} AND COALESCE(i.provider_at, i.created_at) < ${new Date("2026-12-01T03:00:00Z")})`,
      prisma.$queryRaw<Array<{ n: number }>>`SELECT count(DISTINCT o.channel_contact_id)::int n FROM instagram_outbox o WHERE o.client_id = ${a.id} AND o.source_type = 'AUTOMATION' AND o.comment_id IS NULL AND o.status = 'SENT' AND o.sent_at >= ${ini} AND o.sent_at < ${new Date("2026-12-01T03:00:00Z")}`,
      prisma.$queryRaw<Array<{ n: number }>>`SELECT count(DISTINCT c.lead_ref)::int n FROM channel_contacts c WHERE c.client_id = ${a.id} AND c.channel = 'instagram' AND c.lead_ref IS NOT NULL AND EXISTS (SELECT 1 FROM automation_runs r WHERE r.client_id = ${a.id} AND r.channel_contact_id = c.id AND r.mode = 'real' AND r.created_at >= ${ini} AND r.created_at < ${new Date("2026-12-01T03:00:00Z")})`,
    ]);
    assert.deepEqual([direct[0].n, inbounds[0].n / recipients[0].n * 100, contacts[0].n, leads[0].n], [stats?.directsEnviados, stats?.taxaResposta, stats?.contatosColetados, stats?.leadsLigados]);
    assert.deepEqual(await instagramAutomationStats(b.id, mes), { directsEnviados: 1, taxaResposta: 100, contatosColetados: 1, leadsLigados: 1 });
    assert.equal(inbounds[0].n, 1);
  } finally {
    const like = `${f.prefixo}%`;
    await prisma.$executeRaw`DELETE FROM inbound_items WHERE client_id LIKE ${like}`;
    await prisma.$executeRaw`DELETE FROM instagram_outbox WHERE client_id LIKE ${like}`;
    await prisma.$executeRaw`DELETE FROM automation_runs WHERE client_id LIKE ${like}`;
    await prisma.$executeRaw`DELETE FROM automation_flow_versions WHERE client_id LIKE ${like}`;
    await prisma.$executeRaw`DELETE FROM automation_flows WHERE client_id LIKE ${like}`;
    await prisma.$executeRaw`DELETE FROM channel_contacts WHERE client_id LIKE ${like}`;
    await prisma.$executeRaw`DELETE FROM channel_accounts WHERE client_id LIKE ${like}`;
    await f.limpar();
  }
});
