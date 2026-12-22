/**
 * 1.21 com banco: escritor da prova de permissão WhatsApp, CHECK "todos ou nenhum", formulário da Meta que
 * não marca sozinho, consentAt só para CONSENTIMENTO, dado antigo sem prova e a consulta do portão.
 * Sem ALLOW_DB_TESTS=1 pula; com ele, banco fora do padrão (_test, host local) fica vermelho.
 */
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";

describe("1.21 com banco: prova de permissão WhatsApp", { skip: enabled ? false : "sem ALLOW_DB_TESTS=1" }, () => {
  const f = novaFabrica();
  let prisma: typeof import("../../services/db.js").prisma;
  let pw: typeof import("./permissaoWhatsapp.js");
  let org: { id: string };
  let seq = 0;
  const fone = () => `+55649${String(81000000 + ++seq).padStart(8, "0")}`;
  const sel = { whatsappOptInAt: true, whatsappOptInSource: true, whatsappOptInTextVersion: true, whatsappOptInCategory: true } as const;
  const NULA = { whatsappOptInAt: null, whatsappOptInSource: null, whatsappOptInTextVersion: null, whatsappOptInCategory: null };

  before(async () => {
    assertTestDatabase(process.env.DATABASE_URL);
    ({ prisma } = await import("../../services/db.js"));
    pw = await import("./permissaoWhatsapp.js");
    org = await f.organizacao();
  });

  after(async () => {
    if (!prisma) return;
    const pre = `${f.prefixo}%`;
    await prisma.$executeRaw`DELETE FROM channel_contacts WHERE client_id LIKE ${pre}`;
    await prisma.$executeRaw`DELETE FROM channel_accounts WHERE client_id LIKE ${pre}`;
    await prisma.$executeRaw`DELETE FROM orders WHERE client_id LIKE ${pre}`;
    await prisma.$executeRaw`DELETE FROM ads_leads WHERE client_id LIKE ${pre}`;
    await prisma.$executeRaw`DELETE FROM ads_creatives WHERE client_id LIKE ${pre}`;
    await f.limpar();
  });

  /** FIX-lead-cliente: página só deste cliente (lead sem referência fica em quarentena e não vira contato). */
  async function paginaDo(cli: { id: string }): Promise<string> {
    const pageId = `9${++seq}${Date.now() % 1e9}`;
    await prisma.adsCreative.create({ data: { clientId: cli.id, id: `${f.prefixo}-cr-${seq}`, adAccountId: "act_1", pageId } });
    return pageId;
  }

  async function contatoWa(cli: { id: string }, externalId: string, extra: Record<string, unknown> = {}) {
    const ca = `${f.prefixo}-ca-${++seq}`;
    await prisma.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
      VALUES (${ca}, 'whatsapp', ${ca}, ${cli.id}, ${org.id}, 'CLIENT', 'evolution', 'evolution')`;
    return prisma.channelContact.create({ data: { id: `${f.prefixo}-cc-${++seq}`, channelAccountId: ca, clientId: cli.id, organizationId: org.id, channel: "whatsapp", externalId, ...extra } });
  }

  test("CHECK todos ou nenhum: lead e contato recusam prova pela metade; os 4 juntos e os 4 nulos passam", async () => {
    const cli = await f.cliente(org);
    const lead = await f.lead(cli);
    const prova = pw.colunasDaProva({ em: new Date(), origem: "cadastro_manual", versaoTexto: "v1", categoria: "marketing" });
    await assert.rejects(prisma.lead.update({ where: { id: lead.id }, data: { whatsappOptInAt: new Date() } }), /leads_whatsapp_opt_in_todos_chk/);
    await prisma.lead.update({ where: { id: lead.id }, data: prova });
    for (const campo of Object.keys(NULA)) {
      await assert.rejects(prisma.lead.update({ where: { id: lead.id }, data: { [campo]: null } }), /leads_whatsapp_opt_in_todos_chk/, campo);
    }
    await prisma.lead.update({ where: { id: lead.id }, data: NULA });
    const cc = await contatoWa(cli, "5564900000001");
    await assert.rejects(prisma.channelContact.update({ where: { id: cc.id }, data: { whatsappOptInCategory: "utility" } }), /channel_contacts_whatsapp_opt_in_todos_chk/);
    await prisma.channelContact.update({ where: { id: cc.id }, data: prova });
    const [k] = await prisma.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM pg_constraint
      WHERE conname IN ('leads_whatsapp_opt_in_todos_chk', 'channel_contacts_whatsapp_opt_in_todos_chk') AND NOT convalidated`;
    assert.equal(k.n, 2, "os dois CHECKs entram NOT VALID");
  });

  test("escritor automático: preenche vazio, sobe utility para marketing, nunca rebaixa nem troca marketing", async () => {
    const cli = await f.cliente(org);
    const lead = await f.lead(cli);
    const ref = { clientId: cli.id, leadId: lead.id };
    const t1 = new Date("2026-12-10T10:00:00.000Z");
    const t2 = new Date("2026-12-11T10:00:00.000Z");
    assert.equal(await pw.gravarProvaLeadTx(prisma, ref, pw.provaDaConversaDoContato(t1)), true);
    assert.deepEqual(await prisma.lead.findUniqueOrThrow({ where: { id: lead.id }, select: sel }), {
      whatsappOptInAt: t1, whatsappOptInSource: "whatsapp_contato", whatsappOptInTextVersion: pw.VERSAO_CONTATO_INICIOU, whatsappOptInCategory: "utility",
    });
    assert.equal(await pw.gravarProvaLeadTx(prisma, ref, pw.provaDaConversaDoContato(t2)), false, "utility sobre utility: fica a primeira");
    const site = pw.provaDoFormularioSite({ caixaMarcada: true, versaoTexto: "site-v2" }, t2)!;
    assert.equal(await pw.gravarProvaLeadTx(prisma, ref, site), true, "utility sobe para marketing");
    assert.equal(await pw.gravarProvaLeadTx(prisma, ref, pw.provaDaConversaDoContato(t2)), false, "marketing não rebaixa");
    assert.equal(await pw.gravarProvaLeadTx(prisma, ref, { ...site, versaoTexto: "site-v3" }), false, "marketing não é trocado");
    assert.deepEqual(await prisma.lead.findUniqueOrThrow({ where: { id: lead.id }, select: sel }), pw.colunasDaProva(site));
    // outro cliente: o id não basta
    const outro = await f.cliente(org);
    assert.equal(await pw.gravarProvaLeadTx(prisma, { clientId: outro.id, leadId: (await f.lead(cli)).id }, site), false);
  });

  test("dado antigo fica sem prova: CONSENTIMENTO com consent_at não vira permissão", async () => {
    const cli = await f.cliente(org);
    const phone = fone();
    await f.lead(cli, { phone, legalBasis: "CONSENTIMENTO", consentAt: new Date("2026-01-01T00:00:00Z"), origin: "META_LEAD_FORM" });
    assert.equal(await pw.temProvaDeMarketing(prisma, cli.id, phone), false);
  });

  test("portão: só prova de marketing do mesmo cliente conta, no lead ou no contato do WhatsApp", async () => {
    const a = await f.cliente(org);
    const b = await f.cliente(org);
    const pLead = fone();
    const pUtil = fone();
    const pCont = fone();
    const mk = pw.colunasDaProva({ em: new Date(), origem: "formulario_site", versaoTexto: "v1", categoria: "marketing" });
    await f.lead(a, { phone: pLead, ...mk });
    await f.lead(a, { phone: pUtil, ...pw.colunasDaProva(pw.provaDaConversaDoContato(new Date())) });
    const { contactKey } = await import("../../utils/phone.js");
    await contatoWa(a, contactKey(pCont)!, mk);
    assert.equal(await pw.temProvaDeMarketing(prisma, a.id, pLead), true);
    assert.equal(await pw.temProvaDeMarketing(prisma, a.id, pLead.replace(/^\+55/, "")), true, "variante do telefone");
    assert.equal(await pw.temProvaDeMarketing(prisma, a.id, pUtil), false, "utility não libera marketing");
    assert.equal(await pw.temProvaDeMarketing(prisma, a.id, pCont), true, "contato do WhatsApp com prova");
    assert.equal(await pw.temProvaDeMarketing(prisma, b.id, pLead), false, "outro cliente");
    assert.equal(await pw.temProvaDeMarketing(prisma, b.id, pCont), false, "outro cliente");
  });

  test("formulário da Meta sem a pergunta: lead nasce CONTRATO, sem consent_at e sem prova", async () => {
    const { syncAdsLeadSaleTx } = await import("./adsLeadLink.js");
    const cli = await f.cliente(org);
    const phone = fone();
    const id = `${f.prefixo}-al-${++seq}`;
    await prisma.adsLead.create({ data: { clientId: cli.id, id, formId: "form-1", pageId: await paginaDo(cli), routingState: "OWNED", createdTime: new Date("2026-12-01T10:00:00Z"), name: "Ana", phone,
      fieldData: [{ name: "full_name", values: ["Ana"] }, { name: "phone_number", values: [phone] }] } });
    await prisma.$transaction((tx) => syncAdsLeadSaleTx(tx, { clientId: cli.id, adsLeadId: id, from: "LEAD", to: "VENDA", correcao: false, value: 10, currency: "BRL", stageEventId: "se1", metaStatus: "PENDENTE" }));
    const al = await prisma.adsLead.findUniqueOrThrow({ where: { clientId_id: { clientId: cli.id, id } } });
    const lead = await prisma.lead.findUniqueOrThrow({ where: { id: al.crmLeadId! } });
    assert.equal(lead.legalBasis, "CONTRATO");
    assert.equal(lead.consentAt, null);
    assert.deepEqual({ ...NULA, ...Object.fromEntries(Object.keys(NULA).map((k) => [k, (lead as any)[k]])) }, NULA);
  });

  test("formulário da Meta com a pergunta respondida: CONSENTIMENTO e prova meta_lead_ads na hora da resposta", async () => {
    const { syncAdsLeadSaleTx } = await import("./adsLeadLink.js");
    const cli = await f.cliente(org);
    const phone = fone();
    const id = `${f.prefixo}-al-${++seq}`;
    const em = new Date("2026-12-02T15:30:00.000Z");
    await prisma.adsLead.create({ data: { clientId: cli.id, id, formId: "form-2", pageId: await paginaDo(cli), routingState: "OWNED", createdTime: em, name: "Bia", phone,
      fieldData: [{ name: "phone_number", values: [phone] }, { name: "permissao_whatsapp", values: ["Sim"] }] } });
    await prisma.$transaction((tx) => syncAdsLeadSaleTx(tx, { clientId: cli.id, adsLeadId: id, from: "LEAD", to: "VENDA", correcao: false, value: 10, currency: "BRL", stageEventId: "se2", metaStatus: "PENDENTE" }));
    const al = await prisma.adsLead.findUniqueOrThrow({ where: { clientId_id: { clientId: cli.id, id } } });
    const lead = await prisma.lead.findUniqueOrThrow({ where: { id: al.crmLeadId! } });
    assert.equal(lead.legalBasis, "CONSENTIMENTO");
    assert.ok(lead.consentAt);
    assert.deepEqual(await prisma.lead.findUniqueOrThrow({ where: { id: lead.id }, select: sel }), {
      whatsappOptInAt: em, whatsappOptInSource: "meta_lead_ads", whatsappOptInTextVersion: "meta_form:form-2", whatsappOptInCategory: "marketing",
    });
  });

  test("identityService: consent_at só com CONSENTIMENTO", async () => {
    const { identityService } = await import("../../services/identityService.js");
    const cli = await f.cliente(org);
    const c = await identityService.resolveOrCreateLead({ clientId: cli.id, phone: fone(), legalBasis: "CONTRATO" });
    assert.equal(c.legalBasis, "CONTRATO");
    assert.equal(c.consentAt, null);
    const s = await identityService.resolveOrCreateLead({ clientId: cli.id, phone: fone(), legalBasis: "CONSENTIMENTO" });
    assert.ok(s.consentAt);
    // lead existente sem base: preencher com LEGITIMO_INTERESSE não grava consent_at
    const phone = fone();
    await identityService.resolveOrCreateLead({ clientId: cli.id, phone });
    const l = await identityService.resolveOrCreateLead({ clientId: cli.id, phone, legalBasis: "LEGITIMO_INTERESSE" });
    assert.equal(l.legalBasis, "LEGITIMO_INTERESSE");
    assert.equal(l.consentAt, null);
    for (const x of [c, s, l]) assert.deepEqual(await prisma.lead.findUniqueOrThrow({ where: { id: x.id }, select: sel }), NULA, "base legal não é prova");
  });
});
