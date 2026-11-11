/**
 * GFB Growth OS — Bateria de Testes Automatizados dos 8 Critérios de Aceite
 * Validação rigorosa do módulo de Conversões de WhatsApp & Negócios Locais
 *
 * Teste de INTEGRAÇÃO contra Postgres (Prisma): cria uma organização e clientes
 * de teste com ids únicos, roda os critérios e apaga tudo no final (finally).
 * Por segurança só executa com ALLOW_DB_TESTS=1 — aponte DATABASE_URL para um
 * banco de testes. Ex.:
 *   ALLOW_DB_TESTS=1 DATABASE_URL=postgres://... npx tsx src/modules/conversions/conversion.test.ts
 */

import assert from "node:assert/strict";

// Global BigInt JSON serialization support
(BigInt.prototype as any).toJSON = function () {
  return Number(this);
};

import { Prisma, Lead } from "@prisma/client";
import { prisma, nowIso } from "../../services/db.js";
import { identityService } from "../../services/identityService.js";
import { ruleEngineService, conversionRuleToData } from "./ruleEngine.service.js";
import { conversionRouterService } from "./conversionRouter.service.js";
import { ConversionRule } from "./conversion.types.js";

// Ids únicos por execução (não colidem com dados reais nem com execuções anteriores)
const RUN = `t${Date.now().toString(36)}${Math.random().toString(36).substring(2, 6)}`;
const ORG_ID = `org_test_${RUN}`;
const INFO_CLIENT_ID = `cli_test_info_${RUN}`;
const LOCAL_CLIENT_ID = `cli_test_local_${RUN}`;
const CLIENT_IDS = [INFO_CLIENT_ID, LOCAL_CLIENT_ID];

/** Cria as fixtures mínimas: 1 organização, 1 cliente INFOPRODUTOR e 1 NEGOCIO_LOCAL. */
async function setupFixtures() {
  const now = nowIso();
  await prisma.organization.create({ data: { id: ORG_ID, name: `Org Teste ${RUN}`, slug: `org-test-${RUN}` } });
  await prisma.client.createMany({
    data: [
      {
        id: INFO_CLIENT_ID,
        organizationId: ORG_ID,
        name: "Cliente Teste Infoprodutor",
        slug: `info-${RUN}`,
        businessType: "INFOPRODUTOR",
        conversionTrackingEnabled: false,
        simulationMode: true,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: LOCAL_CLIENT_ID,
        organizationId: ORG_ID,
        name: "Cliente Teste Negócio Local",
        slug: `local-${RUN}`,
        businessType: "NEGOCIO_LOCAL",
        conversionTrackingEnabled: true,
        simulationMode: true, // Modo simulação: nada sai para a Meta
        wabaAccountId: "waba_test",
        wabaDatasetId: "dataset_test",
        createdAt: now,
        updatedAt: now,
      },
    ],
  });
}

/** Remove tudo o que o teste criou (best-effort, na ordem das dependências). */
async function cleanupFixtures() {
  const leads = await prisma.lead.findMany({ where: { clientId: { in: CLIENT_IDS } }, select: { id: true } });
  const leadIds = leads.map((l) => l.id);
  const steps: Array<() => Promise<unknown>> = [
    () => prisma.dispatchedRule.deleteMany({ where: { leadId: { in: leadIds } } }),
    () => prisma.conversionAuditLog.deleteMany({ where: { clientId: { in: CLIENT_IDS } } }),
    () => prisma.conversionReviewQueueItem.deleteMany({ where: { clientId: { in: CLIENT_IDS } } }),
    () => prisma.conversionRule.deleteMany({ where: { clientId: { in: CLIENT_IDS } } }),
    () => prisma.recoveryItem.deleteMany({ where: { clientId: { in: CLIENT_IDS } } }),
    () => prisma.order.deleteMany({ where: { clientId: { in: CLIENT_IDS } } }),
    () => prisma.lead.deleteMany({ where: { id: { in: leadIds } } }), // LeadIdentity cai em cascata
    () => prisma.client.deleteMany({ where: { id: { in: CLIENT_IDS } } }),
    () => prisma.organization.deleteMany({ where: { id: ORG_ID } }),
  ];
  for (const step of steps) {
    try {
      await step();
    } catch (err) {
      console.error("⚠ Falha na limpeza das fixtures de teste:", err);
    }
  }
}

/** Cria um lead de teste no banco (campos mínimos + overrides). */
async function createTestLead(data: Partial<Prisma.LeadUncheckedCreateInput> & { name: string; phone: string }): Promise<Lead> {
  return prisma.lead.create({
    data: {
      id: `lead_${RUN}_${Math.random().toString(36).substring(2, 8)}`,
      clientId: LOCAL_CLIENT_ID,
      email: `${data.phone.replace(/\D/g, "")}@teste.com`,
      temperature: "WARM",
      stage: "LEAD",
      rfmPoints: 10,
      totalSpentCents: BigInt(0),
      purchaseCount: 0,
      lastSeen: nowIso(),
      ...data,
    },
  });
}

async function runAcceptanceCriteriaTests() {
  console.log("==========================================================");
  console.log("▶ Iniciando Testes Automatizados dos 8 Critérios de Aceite");
  console.log("==========================================================\n");

  // -------------------------------------------------------------
  // CRITÉRIO 1: Payloads do fluxo de infoproduto idênticos aos de antes da mudança
  // -------------------------------------------------------------
  console.log("Testando Critério 1: Integridade dos Payloads de Infoproduto...");
  const externalOrderId = `ord_final_${RUN}`;
  const purchaseParams = {
    clientId: INFO_CLIENT_ID,
    customerName: "Aluno Verificacao Final",
    customerEmail: "aluno.final@teste.com",
    customerPhone: "+5511991234567",
    productName: "Treinamento Completo Growth",
    amountCents: BigInt(149700),
    platform: "KIWIFY" as const,
    externalOrderId,
    fbp: "fb.1.1710000000.555555",
    fbc: "fb.1.1710000000.IwAR_ABC",
    ip: "189.40.120.45",
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
    utms: { utm_source: "google_ads", utm_campaign: "campanha_escala" },
  };

  const purchaseResult = await identityService.processApprovedPurchase(purchaseParams);
  const webPayload = purchaseResult.capiPayload;

  assert.equal(webPayload.event_name, "Purchase");
  assert.equal(webPayload.event_id, `capi_pur_${externalOrderId}`);
  assert.equal(webPayload.custom_data.value, 1497);
  assert.equal(webPayload.custom_data.currency, "BRL");
  assert.deepEqual(webPayload.user_data.em, [identityService.sha256("aluno.final@teste.com")]);
  assert.deepEqual(webPayload.user_data.ph, [identityService.sha256("+5511991234567")]);
  assert.equal(webPayload.user_data.fbp, "fb.1.1710000000.555555");
  assert.equal(webPayload.user_data.fbc, "fb.1.1710000000.IwAR_ABC");
  console.log("  ✔ Critério 1 Aprovado: Payloads de infoproduto idênticos e preservados.");

  // -------------------------------------------------------------
  // CRITÉRIO 2: Cliente existente migrado continua INFOPRODUTOR, flag desligada e zero evento novo saindo
  // -------------------------------------------------------------
  console.log("\nTestando Critério 2: Clientes existentes INFOPRODUTOR com flag desligada...");
  const infoClient = (await prisma.client.findUnique({ where: { id: INFO_CLIENT_ID } }))!;

  assert.equal(infoClient.businessType, "INFOPRODUTOR");
  assert.equal(infoClient.conversionTrackingEnabled, false);

  // Tentativa de avaliação em cliente com flag desligada
  const dummyLead = await createTestLead({
    clientId: INFO_CLIENT_ID,
    name: "Lead Infoprodutor",
    phone: "+5511999990001",
  });

  const resultsInfo = await ruleEngineService.evaluateMessage({
    clientId: INFO_CLIENT_ID,
    lead: dummyLead,
    messageText: "Quero fazer um orçamento e fechar agora",
    sender: "LEAD",
  });

  assert.equal(resultsInfo.length, 0, "Nenhum evento deve ser gerado quando flag estiver desligada");
  console.log("  ✔ Critério 2 Aprovado: Cliente existente é INFOPRODUTOR e zero evento sai.");

  // -------------------------------------------------------------
  // SETUP PARA TESTES DE NEGÓCIO LOCAL
  // -------------------------------------------------------------
  const localClient = (await prisma.client.findUnique({ where: { id: LOCAL_CLIENT_ID } }))!;
  assert.equal(localClient.businessType, "NEGOCIO_LOCAL");
  assert.equal(localClient.conversionTrackingEnabled, true);
  assert.equal(await prisma.conversionRule.count({ where: { clientId: LOCAL_CLIENT_ID } }), 0);
  // As regras padrão de NEGOCIO_LOCAL são criadas sob demanda na primeira avaliação

  // -------------------------------------------------------------
  // CRITÉRIO 3: Mesma palavra-chave recebida três vezes do mesmo lead gera um único envio
  // -------------------------------------------------------------
  console.log("\nTestando Critério 3: Deduplicação de palavra-chave por ciclo...");
  const leadC3 = await createTestLead({
    name: "Lead Teste C3",
    phone: "+5511988880003",
    stage: "LEAD",
    currentCycle: 1,
    ctwaClid: "ctwa_clid_12345",
  });

  // Envio 1: Mensagem com palavra-chave "orçamento" (Regra: QualifiedLead)
  const eval1 = await ruleEngineService.evaluateMessage({
    clientId: localClient.id,
    lead: leadC3,
    messageText: "Gostaria de um orçamento detalhado para o tratamento",
    sender: "LEAD",
  });
  const qualTriggered1 = eval1.filter((r) => r.metaEvent === "QualifiedLead" && r.triggered);
  assert.equal(qualTriggered1.length, 1, "Primeiro envio da palavra-chave deve disparar QualifiedLead");

  // Envio 2: Mesma palavra-chave repetida
  const eval2 = await ruleEngineService.evaluateMessage({
    clientId: localClient.id,
    lead: leadC3,
    messageText: "Me passa o orçamento por favor",
    sender: "LEAD",
  });
  const qualTriggered2 = eval2.filter((r) => r.metaEvent === "QualifiedLead" && r.triggered);
  assert.equal(qualTriggered2.length, 0, "Segundo envio deve ser ignorado pela trava de unicidade");

  // Envio 3: Terceira repetição
  const eval3 = await ruleEngineService.evaluateMessage({
    clientId: localClient.id,
    lead: leadC3,
    messageText: "Ainda aguardo o orçamento",
    sender: "LEAD",
  });
  const qualTriggered3 = eval3.filter((r) => r.metaEvent === "QualifiedLead" && r.triggered);
  assert.equal(qualTriggered3.length, 0, "Terceiro envio deve ser ignorado pela trava de unicidade");
  console.log("  ✔ Critério 3 Aprovado: Mesma palavra-chave recebida 3x gerou exatamente 1 envio de QualifiedLead.");

  // -------------------------------------------------------------
  // CRITÉRIO 4: Lead movido para 'Proposta' gera um evento, não vários
  // -------------------------------------------------------------
  console.log("\nTestando Critério 4: Mover etapa dispara apenas evento principal...");
  const leadC4 = await createTestLead({
    name: "Lead Teste C4",
    phone: "+5511988880004",
    stage: "Qualificado",
    currentCycle: 1,
    ctwaClid: "ctwa_clid_proposta_99",
  });

  const stageResult = await ruleEngineService.handleStageChanged({
    clientId: localClient.id,
    lead: leadC4,
    newStage: "Proposta",
  });

  assert.ok(stageResult, "Deve retornar o resultado do evento disparado");
  assert.equal(stageResult.metaEvent, "InitiateCheckout", "Evento disparado deve ser o principal InitiateCheckout");
  assert.equal(stageResult.triggered, true);
  console.log("  ✔ Critério 4 Aprovado: Mover lead para Proposta gerou 1 único evento.");

  // -------------------------------------------------------------
  // CRITÉRIO 5: Purchase sem valor ou sem confirmação não sai e cai na fila de revisão
  // -------------------------------------------------------------
  console.log("\nTestando Critério 5: Trava de Purchase sem valor ou sem confirmação...");
  const leadC5 = await createTestLead({
    name: "Lead Teste C5",
    phone: "+5511988880005",
    stage: "Proposta",
    currentCycle: 1,
    ctwaClid: "ctwa_pur_11",
  });

  const prevQueueLength = await prisma.conversionReviewQueueItem.count({ where: { clientId: LOCAL_CLIENT_ID } });

  // Envia mensagem indicando fechamento com palavra-chave ("pago"), porém SEM valor explícito e SEM confirmação
  const evalPurchaseNoValue = await ruleEngineService.evaluateMessage({
    clientId: localClient.id,
    lead: leadC5,
    messageText: "Já está pago, obrigado!",
    sender: "LEAD",
    forceConfirmation: false,
  });

  const purResult = evalPurchaseNoValue.find((r) => r.metaEvent === "Purchase");
  assert.ok(purResult, "Regra de Purchase deve ter sido avaliada");
  assert.equal(purResult.triggered, false, "Purchase sem valor não pode disparar");
  assert.equal(purResult.sentToReviewQueue, true, "Deve ser encaminhado para a fila de revisão");
  assert.equal(
    await prisma.conversionReviewQueueItem.count({ where: { clientId: LOCAL_CLIENT_ID } }),
    prevQueueLength + 1,
    "Fila de revisão deve ter recebido 1 novo item");
  console.log("  ✔ Critério 5 Aprovado: Purchase sem valor/confirmação bloqueado e encaminhado à fila.");

  // -------------------------------------------------------------
  // CRITÉRIO 6: Decisão de Roteador por Lead (CTWA, Web fbc e Sem Identificador)
  // -------------------------------------------------------------
  console.log("\nTestando Critério 6: Roteamento por lead (CTWA vs Web vs Sem Identificador)...");
  const testRule: ConversionRule = {
    id: "rule_test_router",
    clientId: localClient.id,
    name: "Regra Roteador Teste",
    isActive: true,
    stage: "Proposta",
    metaEvent: "InitiateCheckout",
    keywords: [],
    allowedSender: "BOTH",
    defaultValueCents: BigInt(50000),
    extractValueFromMessage: false,
    dashboardMetric: "NONE",
    closesCycle: false,
    requiresConfirmation: false,
  };

  // 6A: Lead com ctwa_clid
  const leadCtwa = await createTestLead({
    name: "Lead CTWA",
    phone: "+5511977771111",
    stage: "Proposta",
    ctwaClid: "ctwa_clid_exemplo_777",
  });
  const resCtwa = await conversionRouterService.routeAndDispatch({
    client: localClient,
    lead: leadCtwa,
    rule: testRule,
    cycle: 1,
    amountCents: BigInt(50000),
  });
  assert.equal(resCtwa.rail, "BUSINESS_MESSAGING", "Lead com ctwa_clid deve ir para o trilho BUSINESS_MESSAGING");

  // 6B: Lead com fbc do clique no site
  const leadWeb = await createTestLead({
    name: "Lead Web",
    phone: "+5511977772222",
    stage: "Proposta",
    fbc: "fb.1.1710000000.IwAR_SITE_CLICK",
    fbp: "fb.1.1710000000.999888",
  });
  const resWeb = await conversionRouterService.routeAndDispatch({
    client: localClient,
    lead: leadWeb,
    rule: testRule,
    cycle: 1,
    amountCents: BigInt(50000),
  });
  assert.equal(resWeb.rail, "WEB_REUSED", "Lead com fbc deve ir para o trilho WEB_REUSED");

  // 6C: Lead sem nenhum identificador
  const leadUntracked = await createTestLead({
    name: "Lead Orgânico Direto",
    phone: "+5511977773333",
    stage: "Proposta",
  });
  const resUntracked = await conversionRouterService.routeAndDispatch({
    client: localClient,
    lead: leadUntracked,
    rule: testRule,
    cycle: 1,
    amountCents: BigInt(50000),
  });
  assert.equal(resUntracked.rail, "UNTRACKED");
  assert.equal(resUntracked.delivered, false, "Lead sem identificador não deve ser enviado para a Meta");

  const lastAuditLog = (await prisma.conversionAuditLog.findFirst({
    where: { clientId: LOCAL_CLIENT_ID, leadId: leadUntracked.id },
    orderBy: { timestamp: "desc" },
  }))!;
  assert.equal(lastAuditLog.status, "NOT_SENT");
  assert.match(lastAuditLog.reason || "", /Sem identificador/);
  console.log("  ✔ Critério 6 Aprovado: Roteador segmenta estritamente CTWA vs Web vs Não enviado.");

  // -------------------------------------------------------------
  // CRITÉRIO 7: Em modo simulação nada chega à Meta
  // -------------------------------------------------------------
  console.log("\nTestando Critério 7: Modo simulação ativado por padrão...");
  assert.equal(localClient.simulationMode, true, "Modo simulação deve estar ativado");

  const resSimulation = await conversionRouterService.routeAndDispatch({
    client: localClient,
    lead: leadCtwa,
    rule: testRule,
    cycle: 1,
    amountCents: BigInt(50000),
  });

  assert.equal(resSimulation.simulated, true, "Resultado deve ser marcado como simulado");
  assert.equal(resSimulation.delivered, false, "Nada deve ter sido entregue externamente à Meta");
  console.log("  ✔ Critério 7 Aprovado: Em modo simulação nada é transmitido externamente.");

  // -------------------------------------------------------------
  // CRITÉRIO 8: Mensagem do atendente não dispara regra marcada como 'apenas o lead'
  // -------------------------------------------------------------
  console.log("\nTestando Critério 8: Restrição de emissor permitido...");
  const leadRuleOnlyLead: ConversionRule = {
    id: `rule_lead_only_${RUN}`,
    clientId: localClient.id,
    name: "Dúvida do Cliente",
    isActive: true,
    stage: "Em Atendimento",
    metaEvent: "ViewContent",
    keywords: ["dúvida", "informação", "serviço"],
    allowedSender: "LEAD", // APENAS O LEAD
    defaultValueCents: BigInt(0),
    extractValueFromMessage: false,
    dashboardMetric: "NONE",
    closesCycle: false,
    requiresConfirmation: false,
  };
  await prisma.conversionRule.create({ data: conversionRuleToData(leadRuleOnlyLead) });

  const leadC8 = await createTestLead({
    name: "Lead Teste C8",
    phone: "+5511966660008",
    stage: "Em Atendimento",
    ctwaClid: "ctwa_c8",
  });

  // Atendente enviando mensagem contendo a palavra-chave
  const evalAttendant = await ruleEngineService.evaluateMessage({
    clientId: localClient.id,
    lead: leadC8,
    messageText: "Olá, tirei sua dúvida sobre o nosso serviço!",
    sender: "ATTENDANT", // Mensagem do atendente
  });

  const ruleEval = evalAttendant.find((r) => r.ruleId === leadRuleOnlyLead.id);
  assert.equal(ruleEval, undefined, "Mensagem do atendente NÃO deve disparar regra marcada como apenas lead");
  console.log("  ✔ Critério 8 Aprovado: Mensagem do atendente não disparou regra de lead.");

  console.log("\n==========================================================");
  console.log("🎉 TODOS OS 8 CRITÉRIOS DE ACEITE PASSARAM COM SUCESSO!");
  console.log("==========================================================\n");
}

async function main() {
  if (process.env.ALLOW_DB_TESTS !== "1") {
    console.log("⏭ conversion.test.ts é um teste de integração com Postgres — defina ALLOW_DB_TESTS=1 (e um DATABASE_URL de teste) para executar.");
    return;
  }
  let failed = false;
  try {
    await setupFixtures();
    await runAcceptanceCriteriaTests();
  } catch (err) {
    failed = true;
    console.error("❌ Falha na bateria de testes dos critérios de aceite:", err);
  } finally {
    await cleanupFixtures();
    await prisma.$disconnect();
  }
  if (failed) process.exit(1);
}

main();
