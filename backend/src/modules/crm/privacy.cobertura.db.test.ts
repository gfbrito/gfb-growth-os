/**
 * Exclusão LGPD contra o Postgres (0.1-db, L696).
 * 1. Toda tabela com client_id está em ERASE_COVERED, ERASE_EXEMPT ou ERASE_PENDENTE.
 * 2. eraseClientData zera o cliente X nas tabelas cobertas e não toca no cliente Y.
 * 3. eraseSubject apaga conversa, mensagens e fila do titular; o mesmo telefone em outro cliente fica.
 * 4. Carga: 50.000 mensagens em 50 conversas saem dentro do prazo da transação (120 s).
 * Sem ALLOW_DB_TESTS=1 pula; com ele, banco fora do padrão (_test, host local) fica vermelho.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { assertTestDatabase } from "../../test/dbGuard.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";

/** Apagada por eraseClientData; valor = chave da contagem no retorno. */
export const ERASE_COVERED: Readonly<Record<string, string>> = {
  capi_outbox: "capiOutbox",
  orders: "orders",
  recovery_items: "recoveryItems",
  subscriptions: "subscriptions",
  chat_conversations: "chats",
  chat_conversation_notes: "chatNotes",
  whatsapp_outbox: "outboxItems",
  ads_leads: "adsLeads",
  media_assets: "mediaAssets",
  media_uploads: "mediaUploads",
  crm_broadcasts: "broadcasts",
  conversion_review_queue: "reviewQueue",
  conversion_audit_logs: "auditLogs",
  operational_notifications: "notifications",
  leads: "leads",
  channel_contacts: "channels.contacts",
  instagram_outbox: "channels.outbox",
  ig_dm_conversations: "channels.dmConversations",
  ig_dm_messages: "channels.dmMessages",
  automation_runs: "automations.runs",
  automation_run_steps: "automations.steps",
  automation_run_replies: "automations.replies",
  automation_link_clicks: "automations.clicks",
  inbound_items: "channels.items",
  inbound_media_jobs: "inboundMediaJobs",
  ai_suggestions: "aiSuggestions",
  hub_retro_account_hour: "hubRetroHoras",
  hub_backfill_progress: "hubBackfillProgresso",
  hub_store_units: "hubLojas",
  hub_identities: "hubIdentidades",
  hub_field_claims: "hubAfirmacoes",
  hub_budget_targets: "hubMetas",
  hub_economic_group_members: "hubGrupoMembros",
  hub_episode_ledger: "hubEpisodios",
};

/** Fica de propósito: sem dado de titular (contato do cliente). */
export const ERASE_EXEMPT: Readonly<Record<string, string>> = {
  ads_accounts: "conta de anúncio do cliente, sem dado de pessoa",
  ads_campaigns: "estrutura de campanha, sem dado de pessoa",
  ads_adsets: "estrutura de conjunto de anúncios, sem dado de pessoa",
  ads_ads: "estrutura de anúncio, sem dado de pessoa",
  ads_creatives: "texto e mídia do anúncio do próprio cliente",
  ads_creative_unique: "criativo do próprio cliente agrupado, sem dado de pessoa",
  ads_insights_daily: "métrica de anúncio por dia, só números",
  ads_insight_cache: "INFERÊNCIA: cache de métricas agregadas da Meta, sem dado de pessoa",
  ads_lead_forms: "configuração do formulário de anúncio (nome e página), sem respostas",
  lead_routing_links: "FIX-lead-cliente: foto do vínculo do cliente (contas selecionadas e se está vigente), sem dado de pessoa",
  ads_markers: "anotação da equipe no gráfico de anúncios",
  ads_sync_log: "registro técnico da sincronização, só contagens",
  usage_tab_daily: "contagem por aba e papel, sem dado de pessoa (V0, L996)",
  ai_usage: "6.10: custo e tokens por cliente e mês, só números; sem lead, contato nem texto; fica como prova de gasto",
  privacy_requests: "registro do pedido do titular: só ids e contagens, fica como prova de atendimento (L809, L441)",
  contact_suppressions: "hash do contato, sem dado legível; o descadastro sobrevive à exclusão (L1020)",
  automation_rules: "configuração da régua (modelo de texto), sem contato",
  automation_flows: "configuração do fluxo do cliente, sem contato",
  automation_flow_versions: "configuração do fluxo do cliente, sem contato",
  automation_triggers: "configuração do fluxo do cliente, sem contato",
  automation_links: "destino do link do fluxo (IG.7a), sem contato",
  client_members: "vínculo de usuário da agência com o cliente, não é titular do CRM",
  client_pixels: "configuração do pixel do cliente; capi_token é segredo do cliente, não dado de pessoa",
  client_report_configs: "INFERÊNCIA: configuração do relatório mensal; envio aponta para contatos do cliente, não do CRM",
  client_report_links: "link do relatório (hash do token) e contagem de visitas",
  client_report_notes: "INFERÊNCIA: nota da equipe no relatório mensal, sem contato do CRM",
  client_routine_subscriptions: "configuração de rotina da agência",
  conversion_config_audits: "auditoria de configuração feita pela equipe",
  conversion_rules: "configuração de regra de conversão",
  crm_settings: "configuração do CRM do cliente",
  whatsapp_connection_codes: "1C.3: código de uso único da conexão do WhatsApp; só o SHA-256 do código, ids internos e datas, sem dado de titular; fica enquanto o cliente existir (FK RESTRICT)",
  governance_events: "prova de quem mudou teto, chave e fluxo; sem dado do titular (L384)",
  gov_assignments: "GT.7: quem é titular, substituto ou apoio da agência no cliente e quando (ids de usuários internos, módulos e motivo); sem contato do CRM; só-inserção (gatilho recusa DELETE) e FK RESTRICT: fica enquanto o cliente existir, como prova",
  gov_checkin_obligations: "GT.19: o que é devido por dia (cliente, data, responsável interno, vencimento, versões de política); sem contato do CRM; DELETE e TRUNCATE recusados (gatilho) e FK RESTRICT: fica enquanto o cliente existir, como prova",
  gov_checkins: "GT.19: o que o gestor afirmou (resultado, nota, pré-preenchimento congelado com números do anúncio, ids internos); sem contato do CRM; só-inserção (gatilho) e FK RESTRICT: fica enquanto o cliente existir, como prova. A nota é texto livre: a tela (GT.21) pede para não pôr dado de contato",
  gov_notifications: "GT.19: caixa de saída de avisos à equipe da agência; payload só com ids e textos de interface, sem dado de lead; não é prova (a guarda pode apagar os entregues, 05 §8.3); FK RESTRICT barra o DELETE físico do cliente enquanto houver aviso",
  knowledge_items: "6.6-e: conhecimento institucional, sem dado de titular; autoria por IDs internos; fica enquanto o cliente existir, FK RESTRICT barra o DELETE físico do cliente; 6.6/1: escrita só pela agência, mascarada antes da IA, ai_suggestions guarda só ids e versões",
  launches: "configuração do lançamento; participantes e mensagens saem pelo launch_id",
  lead_notify_forms: "configuração de aviso por formulário, sem respostas",
  organic_daily_metrics: "métrica diária do Instagram do cliente, só números",
  organic_stores: "INFERÊNCIA: perfil e estado de sincronização do Instagram do próprio cliente",
  organic_stories: "story do próprio cliente e métricas",
  products: "catálogo de produtos do cliente",
  push_rules: "INFERÊNCIA: regra de alerta; destinatários são usuários da agência",
  tasks: "INFERÊNCIA: tarefa interna da agência, sem contato do CRM",
  whatsapp_instances: "INFERÊNCIA: chip do próprio cliente (nome e número do cliente, não de contato)",
  ai_qualification_jobs: "6.5/1: fila técnica da qualificação, só ids, estado e contadores; sai junto com o lead (FK ON DELETE CASCADE) no eraseClientData e no eraseSubject",
  whatsapp_templates: "modelo de mensagem da conta oficial (nome, idioma, categoria, situação e componentes), sem contato (V3.14a)",
};

/** Tem dado de pessoa e eraseClientData não apaga. Não reprova; vai para o dono no handoff. */
export const ERASE_PENDENTE: Readonly<Record<string, string>> = {
  terms_acceptances: "1.23-c: definir retenção e tratamento dos registros de aceite antes de gravá-los",
  channel_accounts: "0.1d: eraseClientData apaga as linhas released do cliente, L572",
  ads_lead_stage_events: "lead_id (id do lead na Meta), note, value e reason: o histórico de etapa do lead de anúncio fica sem o lead",
  organic_comments: "username, user_id e text de quem comentou no Instagram (fica para a 0.1d); 6.7: ai_suggestions do comentário saem junto (FK CASCADE) e não guardam o texto dele",
};

/** Apagada pela conversa, inclusive quando client_id ainda é nulo. */
export const ERASE_POR_CONVERSA = { chat_messages: "chatMessages" } as const;

/** Mensagem de reprovação de cada tabela com client_id fora das listas. */
export function tabelasForaDasListas(tabelas: readonly string[]): string[] {
  return tabelas
    .filter((t) => !(t in ERASE_COVERED) && !(t in ERASE_EXEMPT) && !(t in ERASE_PENDENTE) && !(t in ERASE_POR_CONVERSA))
    .map((t) => `tabela ${t} tem client_id e não está em ERASE_COVERED, ERASE_EXEMPT nem ERASE_PENDENTE`);
}

const RUN = `t01db${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
const ORG = `${RUN}-org`;
const CX = `${RUN}-cx`;
const CY = `${RUN}-cy`;
const SA = `${RUN}-sa`;
const SB = `${RUN}-sb`;
const CZ = `${RUN}-cz`;
const RA = `${RUN}-ra`;
const RB = `${RUN}-rb`;
const CLIENTES = [CX, CY, SA, SB, CZ, RA, RB];

// 1.21: provas gravadas devem desaparecer com a linha; nunca ficam em privacy_requests.
const PROVA_WHATSAPP = {
  whatsappOptInAt: new Date("2026-12-01T12:00:00.000Z"),
  whatsappOptInSource: "formulario_site",
  whatsappOptInTextVersion: "permissao-v1",
  whatsappOptInCategory: "marketing",
};
const PROVA_NULA = {
  whatsappOptInAt: null, whatsappOptInSource: null,
  whatsappOptInTextVersion: null, whatsappOptInCategory: null,
};
const selectProva = {
  whatsappOptInAt: true, whatsappOptInSource: true,
  whatsappOptInTextVersion: true, whatsappOptInCategory: true,
} as const;

const eventos: bigint[] = [];

type Prisma = (typeof import("../../services/db.js"))["prisma"];
let db: Prisma | null = null;
async function getDb(): Promise<Prisma> {
  if (!db) {
    assertTestDatabase(process.env.DATABASE_URL);
    db = (await import("../../services/db.js")).prisma;
    (await import("../../boot/modules.js")).bootModules();
  }
  return db;
}

async function tabelasComClientId(p: Prisma): Promise<string[]> {
  const rows = await p.$queryRaw<{ table_name: string }[]>`SELECT DISTINCT table_name::text AS table_name FROM information_schema.columns
    WHERE column_name = 'client_id' AND table_schema = 'public' ORDER BY 1`;
  return rows.map((r) => r.table_name);
}

async function contar(p: Prisma, tabela: string, coluna: string, valor: string): Promise<number> {
  const [r] = await p.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM "${tabela}" WHERE "${coluna}" = $1`, valor);
  return r.n;
}

async function criarClientes(p: Prisma, ids: string[]): Promise<void> {
  await p.organization.upsert({ where: { id: ORG }, create: { id: ORG, name: `Org ${RUN}`, slug: ORG }, update: {} });
  const agora = new Date();
  await p.client.createMany({
    data: ids.map((id) => ({
      id, organizationId: ORG, name: `Cliente ${id}`, slug: id, createdAt: agora, updatedAt: agora,
      salesWebhookSecret: `seg-${id}`, metaToken: `tok-${id}`, kiwifyWebhookToken: `kw-${id}`,
    })),
  });
}

/** Uma linha por tabela coberta (e as que saem pelo lançamento ou pelo lead). Devolve ids das linhas sem client_id. */
async function semearCliente(p: Prisma, cid: string) {
  const agora = new Date();
  const lead = await p.lead.create({ data: { ...PROVA_WHATSAPP, id: `${cid}-lead`, clientId: cid, name: "Ana Teste", email: `${cid}@ex.com`, phone: "+5564999990001", lastSeen: agora } });
  const conv = await p.chatConversation.create({
    data: { id: `${cid}-conv`, clientId: cid, leadId: lead.id, phone: "5564999990001", contactName: "Ana", contactPhone: "5564999990001", chipKey: "chip", stage: "NOVO" },
  });
  await p.chatMessage.create({ data: { id: `${cid}-msg`, conversationId: conv.id, sender: "CONTACT", text: "oi", status: "RECEIVED" } });
  const launch = await p.launch.create({ data: { id: `${cid}-launch`, clientId: cid, name: "L", slug: `${cid}-launch`, groupNamePattern: "G", createdAt: agora } });
  await p.launchParticipant.create({ data: { id: `${cid}-part`, launchId: launch.id, phone: "5564999990001", joinedAt: agora } });
  await p.launchInboxMessage.create({
    data: { id: `${cid}-inbox`, launchId: launch.id, participantPhone: "5564999990001", origin: "PRIVATE", messageText: "oi", receivedAt: agora },
  });
  await p.dispatchedRule.create({ data: { leadId: lead.id, ruleId: `${cid}-rule` } });

  const semeadores: Record<string, () => Promise<unknown>> = {
    capi_outbox: () => p.capiOutbox.create({
      data: { clientId: cid, kind: "PURCHASE", source: "ORDER", sourceId: `${cid}-o`, eventId: `${cid}-ev`, eventName: "Purchase", payload: {}, eventTime: agora },
    }),
    orders: () => p.order.create({
      data: { clientId: cid, leadId: lead.id, leadName: "Ana", leadEmail: lead.email, productName: "P", grossAmountCents: 100n, status: "CONFIRMED", platform: "GENERIC", createdAt: agora, platformOrderId: `${cid}-po` },
    }),
    recovery_items: () => p.recoveryItem.create({
      data: { clientId: cid, customerName: "Ana", customerPhone: "5564999990001", customerEmail: lead.email, productName: "P", amountCents: 100n, type: "ABANDONED_CART", platform: "GENERIC", createdAt: agora },
    }),
    subscriptions: () => p.subscriptionItem.create({
      data: { clientId: cid, customerName: "Ana", customerPhone: "5564999990001", customerEmail: lead.email, planName: "P", amountCents: 100n, status: "ACTIVE", currentPeriodEnd: "2027-01-01" },
    }),
    chat_conversations: async () => undefined,
    chat_conversation_notes: () => p.chatConversationNote.create({
      data: { id: `${cid}-note`, clientId: cid, organizationId: ORG, conversationId: conv.id, text: "nota interna da Ana" },
    }),
    whatsapp_outbox: () => p.whatsAppOutbox.create({
      data: { clientId: cid, sourceType: "CHAT", sourceId: `${cid}-w`, recipient: "5564999990001", recipientKind: "CONTACT", text: "oi", expiresAt: agora },
    }),
    ads_leads: () => p.adsLead.create({ data: { clientId: cid, id: `${cid}-al`, formId: "f", createdTime: agora, name: "Ana", email: lead.email, phone: "5564999990001" } }),
    media_assets: () => p.mediaAsset.create({
      data: { id: `${cid}-ma`, clientId: cid, originalName: "a.png", storagePath: `${cid}/a.png`, mimeType: "image/png", kind: "IMAGE", sizeBytes: 1n },
    }),
    media_uploads: () => p.mediaUpload.create({
      data: { clientId: cid, userId: "u", originalName: "a.mp4", totalBytes: 1n, chunkBytes: 1, totalChunks: 1, expiresAt: agora },
    }),
    crm_broadcasts: () => p.crmBroadcast.create({ data: { clientId: cid, message: "oi", filters: {}, totalRecipients: 1, matchedCount: 1 } }),
    conversion_review_queue: () => p.conversionReviewQueueItem.create({
      data: { clientId: cid, leadId: lead.id, leadName: "Ana", ruleId: "r", ruleName: "r", detectedText: "comprei", proposedEvent: "Purchase", confidenceScore: 0.9, createdAt: agora },
    }),
    conversion_audit_logs: () => p.conversionAuditLog.create({
      data: { clientId: cid, leadId: lead.id, timestamp: agora, event: "Purchase", rail: "UNTRACKED", status: "NOT_SENT", eventId: `${cid}-ae` },
    }),
    operational_notifications: () => p.operationalNotification.create({
      data: { clientId: cid, leadId: lead.id, title: "t", message: "m", severity: "INFO", createdAt: agora },
    }),
    leads: async () => undefined,
    channel_contacts: async () => {
      await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
        VALUES (${`${cid}-ca`}, 'instagram', ${`${cid}-ext`}, ${cid}, ${ORG}, 'CLIENT', 'instagram', 'instagram')`;
      await p.channelContact.create({ data: {
        ...PROVA_WHATSAPP, id: `${cid}-cc`, channelAccountId: `${cid}-ca`, clientId: cid,
        organizationId: ORG, channel: "instagram", externalId: "17841400000009",
      } });
    },
    // IG.dm: conversa e mensagem da caixa de Direct (o texto é dado do titular).
    ig_dm_conversations: () => p.$executeRaw`INSERT INTO ig_dm_conversations (id, organization_id, client_id, channel_account_id, channel_contact_id, last_message_preview)
      VALUES (${`${cid}-igc`}, ${ORG}, ${cid}, ${`${cid}-ca`}, ${`${cid}-cc`}, 'Oi, quero saber o horário')`,
    ig_dm_messages: () => p.$executeRaw`INSERT INTO ig_dm_messages (id, conversation_id, client_id, channel_account_id, mid, direction, origin, kind, text, status, via, provider_at)
      VALUES (${`${cid}-igm`}, ${`${cid}-igc`}, ${cid}, ${`${cid}-ca`}, ${`${cid}-mid`}, 'in', 'contato', 'texto', 'Oi, quero saber o horário', 'recebida', 'webhook', now())`,
    instagram_outbox: () => p.$executeRaw`INSERT INTO instagram_outbox (id, client_id, channel_account_id, channel_contact_id, source_type, source_id, comment_id, text, expires_at)
      VALUES (${`${cid}-igo`}, ${cid}, ${`${cid}-ca`}, ${`${cid}-cc`}, 'AUTOMATION', ${`${cid}:r:n:1`}, '1789000001', 'oi', ${agora})`,
    automation_runs: async () => {
      await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, name, status, updated_at)
        VALUES (${`${cid}-fl`}, ${cid}, ${ORG}, 'Fluxo', 'no_ar', now())`;
      await p.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash)
        VALUES (${`${cid}-fv`}, ${`${cid}-fl`}, ${cid}, ${ORG}, 1, 1, '{"nodes":[]}'::jsonb, 'h')`;
      await p.$executeRaw`INSERT INTO automation_runs (id, client_id, organization_id, flow_id, flow_version_id, channel_account_id, channel_contact_id, status, updated_at)
        VALUES (${`${cid}-run`}, ${cid}, ${ORG}, ${`${cid}-fl`}, ${`${cid}-fv`}, ${`${cid}-ca`}, ${`${cid}-cc`}, 'esperando', now())`;
    },
    automation_run_steps: () => p.$executeRaw`INSERT INTO automation_run_steps (run_id, client_id, organization_id, node_id, passagem, idempotency_key, updated_at)
      VALUES (${`${cid}-run`}, ${cid}, ${ORG}, 'n1', 1, ${`${cid}-k`}, now())`,
    automation_run_replies: () => p.$executeRaw`INSERT INTO automation_run_replies (id, run_id, client_id, organization_id, channel_account_id, event_key, node_id, passagem, texto, responded_at)
      VALUES (${`${cid}-arr`}, ${`${cid}-run`}, ${cid}, ${ORG}, ${`${cid}-ca`}, ${`${cid}-mid`}, 'n1', 1, 'ana@exemplo.com', now())`,
    automation_link_clicks: async () => {
      await p.$executeRaw`INSERT INTO automation_links (id, client_id, organization_id, flow_id, flow_version_id, node_id, token, destination_url)
        VALUES (${`${cid}-lk`}, ${cid}, ${ORG}, ${`${cid}-fl`}, ${`${cid}-fv`}, 'n1', ${`tok${cid}`.replace(/[^A-Za-z0-9_-]/g, "").padEnd(32, "x").slice(0, 64)}, 'https://loja.exemplo.com.br/p')`;
      await p.$executeRaw`INSERT INTO automation_link_clicks (id, link_id, run_id, channel_contact_id, client_id, organization_id)
        VALUES (${`${cid}-alc`}, ${`${cid}-lk`}, ${`${cid}-run`}, ${`${cid}-cc`}, ${cid}, ${ORG})`;
    },
    inbound_items: async () => {
      const [ev] = await p.$queryRaw<Array<{ id: bigint }>>`INSERT INTO inbound_events (channel, body, body_bytes)
        VALUES ('instagram', '{"texto":"oi"}'::jsonb, 14) RETURNING id`;
      eventos.push(ev.id);
      await p.$executeRaw`INSERT INTO inbound_items (event_id, channel, channel_account_id, external_account_id, sender_external_id, client_id, organization_id, scope, kind, dedupe_key)
        VALUES (${ev.id}, 'instagram', ${`${cid}-ca`}, ${`${cid}-ext`}, '17841400000009', ${cid}, ${ORG}, 'CLIENT', 'dm', ${`${cid}-d`})`;
    },
    ai_suggestions: () => p.aiSuggestion.create({
      data: { id: `${cid}-ais`, organizationId: ORG, clientId: cid, leadId: lead.id, type: "LEAD_QUALIFICATION", inputSummary: "Ana pediu preço", output: "sugestão para Ana", model: "m", inputTokens: 1, outputTokens: 1, costUsd: "0.0001", status: "EDITED", editedOutput: "texto editado de Ana" },
    }),
    // HUB.6: retro horário da conta de anúncio e progresso do backfill (só números); saem no offboarding.
    hub_retro_account_hour: () => p.hubRetroAccountHour.create({
      data: { adAccountId: `act_${cid}`, date: new Date("2025-11-28T00:00:00.000Z"), hour: 20, clientId: cid, spend: "12.34", impressions: 100, clicks: 3, inlineLinkClicks: 2, attributionWindows: "7d_click,1d_view", apiVersion: "v0", job: "hub6_teste" },
    }),
    hub_backfill_progress: () => p.hubBackfillProgress.create({
      data: { job: "hub6_teste", adAccountId: `act_${cid}`, clientId: cid, status: "ok", since: new Date("2025-11-10T00:00:00.000Z"), until: new Date("2026-01-10T00:00:00.000Z") },
    }),
    // HUB.10: cadastro do hub. A ordem das chaves respeita as FKs (unidade, afirmação, meta).
    hub_store_units: () => p.hubStoreUnit.create({ data: { id: `${cid}-hu`, organizationId: ORG, clientId: cid, name: "Centro" } }),
    hub_identities: () => p.hubIdentity.create({
      data: { id: `${cid}-hi`, organizationId: ORG, clientId: cid, unitId: `${cid}-hu`, kind: "WHATSAPP", valueNorm: "M556499990001", displayValue: "+5564999990001", trust: 20, bestSource: "MIGRADO_CLIENT" },
    }),
    hub_field_claims: () => p.hubFieldClaim.create({
      data: { id: `${cid}-hc`, organizationId: ORG, clientId: cid, unitId: `${cid}-hu`, field: "identity.WHATSAPP", valueNorm: "M556499990001", valueHash: "h", source: "MIGRADO_CLIENT", sourceDetail: "client.whatsapp", trust: 20 },
    }),
    hub_budget_targets: () => p.hubBudgetTarget.create({
      data: { id: `${cid}-hb`, organizationId: ORG, clientId: cid, unitId: `${cid}-hu`, platform: "META", month: "2027-01", budgetCents: 450000n, trust: 20, source: "MIGRADO_CLIENT", claimId: `${cid}-hc` },
    }),
    hub_economic_group_members: () => p.hubEconomicGroup.create({
      data: { id: `${cid}-hg`, organizationId: ORG, name: "Grupo", members: { create: { clientId: cid } } },
    }),
    hub_episode_ledger: () => p.hubEpisodeLedger.create({
      data: { organizationId: ORG, clientId: cid, category: "OUTRO", source: "GESTOR", confidence: "MEDIA", startedAtPrecision: "DESCONHECIDO", phase: "H0", note: "teste", reportedBy: "usuario" },
    }),
    inbound_media_jobs: () => p.$executeRaw`INSERT INTO inbound_media_jobs (client_id, organization_id, channel_account_id, message_id, provider_message_id, provider, media_ref)
      VALUES (${cid}, ${ORG}, ${`${cid}-ca`}, ${`${cid}-msg`}, ${`${cid}-wamid`}, 'meta', '{"id":"1"}')`,
  };
  assert.deepEqual(Object.keys(semeadores).sort(), Object.keys(ERASE_COVERED).sort(), "tabela em ERASE_COVERED sem semeador no teste");
  for (const fn of Object.values(semeadores)) await fn();
  return { leadId: lead.id, convId: conv.id, launchId: launch.id };
}

/** Linhas por client_id em cada tabela coberta, mais as que saem pelo lançamento ou pelo lead. */
async function retrato(p: Prisma, cid: string, ids: { leadId: string; convId: string; launchId: string }) {
  const r: Record<string, number> = {};
  for (const t of Object.keys(ERASE_COVERED)) r[t] = await contar(p, t, "client_id", cid);
  r.chat_messages = await contar(p, "chat_messages", "conversation_id", ids.convId);
  r.launch_participants = await contar(p, "launch_participants", "launch_id", ids.launchId);
  r.launch_inbox_messages = await contar(p, "launch_inbox_messages", "launch_id", ids.launchId);
  r.dispatched_rules = await contar(p, "dispatched_rules", "lead_id", ids.leadId);
  return r;
}

async function limpar(p: Prisma): Promise<void> {
  const convs = (await p.chatConversation.findMany({ where: { clientId: { in: CLIENTES } }, select: { id: true } })).map((c) => c.id);
  for (let i = 0; i < convs.length; i += 1000) await p.chatMessage.deleteMany({ where: { conversationId: { in: convs.slice(i, i + 1000) } } });
  await p.chatMessage.deleteMany({ where: { id: { startsWith: RUN } } });
  await p.chatConversationNote.deleteMany({ where: { OR: [{ clientId: { in: CLIENTES } }, { conversationId: { in: convs } }] } });
  const launches = (await p.launch.findMany({ where: { clientId: { in: CLIENTES } }, select: { id: true } })).map((l) => l.id);
  await p.launchParticipant.deleteMany({ where: { launchId: { in: launches } } });
  await p.launchInboxMessage.deleteMany({ where: { launchId: { in: launches } } });
  await p.dispatchedRule.deleteMany({ where: { leadId: { startsWith: RUN } } });
  // Filhas antes das mães (FK RESTRICT): execução, fila IG, fluxo, contato, item, conta.
  for (const t of ["inbound_media_jobs", "automation_link_clicks", "automation_links", "automation_runs", "instagram_outbox", "automation_flow_versions", "automation_flows", "ig_dm_messages", "ig_dm_conversations", "channel_contacts", "inbound_items", "channel_accounts"]) {
    await p.$executeRawUnsafe(`DELETE FROM "${t}" WHERE client_id = ANY($1::text[])`, CLIENTES);
  }
  await p.$executeRaw`DELETE FROM inbound_events WHERE id = ANY(${eventos}::bigint[])`;
  for (const t of await tabelasComClientId(p)) {
    await p.$executeRawUnsafe(`DELETE FROM "${t}" WHERE client_id = ANY($1::text[])`, CLIENTES);
  }
  await p.client.deleteMany({ where: { id: { in: CLIENTES } } });
  await p.hubEconomicGroup.deleteMany({ where: { organizationId: ORG } }); // HUB.10: sem client_id
  await p.organization.deleteMany({ where: { id: ORG } });
}

after(async () => {
  if (!db) return;
  await limpar(db);
  await db.$disconnect();
});

test("item 1: toda tabela com client_id está numa das três listas", { skip }, async () => {
  const p = await getDb();
  const tabelas = await tabelasComClientId(p);
  assert.ok(tabelas.length > 0, "information_schema sem tabela com client_id: banco sem migração?");
  const listas = [ERASE_COVERED, ERASE_EXEMPT, ERASE_PENDENTE, ERASE_POR_CONVERSA].flatMap((l) => Object.keys(l));
  assert.deepEqual(listas.filter((t, i) => listas.indexOf(t) !== i), [], "tabela em mais de uma lista");
  assert.deepEqual(listas.filter((t) => !tabelas.includes(t)), [], "tabela listada que não existe mais com client_id: tire da lista");
  const fora = tabelasForaDasListas(tabelas);
  assert.deepEqual(fora, [], fora.join("\n"));
  console.log(`client_id em ${tabelas.length} tabelas: ${Object.keys(ERASE_COVERED).length} cobertas, ${Object.keys(ERASE_EXEMPT).length} isentas, ${Object.keys(ERASE_PENDENTE).length} pendentes`);
});

test("item 1: tabela nova com client_id fora das listas reprova", { skip }, async () => {
  const p = await getDb();
  const tmp = `tmp_${RUN}`;
  await p.$executeRawUnsafe(`CREATE TABLE "${tmp}" (client_id text)`);
  try {
    assert.deepEqual(tabelasForaDasListas(await tabelasComClientId(p)), [
      `tabela ${tmp} tem client_id e não está em ERASE_COVERED, ERASE_EXEMPT nem ERASE_PENDENTE`,
    ]);
  } finally {
    await p.$executeRawUnsafe(`DROP TABLE IF EXISTS "${tmp}"`);
  }
});

test("1.21: prova WhatsApp anulável e sem valor automático em leads e contatos", { skip }, async () => {
  const p = await getDb();
  const colunas = await p.$queryRaw<Array<{
    table_name: string; column_name: string; data_type: string; is_nullable: string; column_default: string | null;
  }>>`SELECT table_name, column_name, data_type, is_nullable, column_default
    FROM information_schema.columns WHERE table_schema = 'public'
      AND table_name IN ('leads', 'channel_contacts')
      AND column_name IN ('whatsapp_opt_in_at', 'whatsapp_opt_in_source', 'whatsapp_opt_in_text_version', 'whatsapp_opt_in_category')`;
  assert.equal(colunas.length, 8);
  for (const c of colunas) {
    assert.equal(c.is_nullable, "YES", `${c.table_name}.${c.column_name}`);
    assert.equal(c.column_default, null, `${c.table_name}.${c.column_name}: não pode inferir permissão`);
    assert.equal(c.data_type, c.column_name === "whatsapp_opt_in_at" ? "timestamp with time zone" : "text");
  }
});

test("item 2: eraseClientData zera o cliente X em cada tabela coberta e não toca no Y", { skip }, async () => {
  const p = await getDb();
  const { eraseClientData } = await import("./privacy.service.js");
  await criarClientes(p, [CX, CY]);
  const ix = await semearCliente(p, CX);
  const iy = await semearCliente(p, CY);
  const antesX = await retrato(p, CX, ix);
  const antesY = await retrato(p, CY, iy);
  for (const [t, n] of Object.entries(antesX)) assert.ok(n >= 1, `semeadura sem linha de X em ${t}`);

  assert.deepEqual(await p.lead.findUniqueOrThrow({ where: { id: ix.leadId }, select: selectProva }), PROVA_WHATSAPP);
  assert.deepEqual(await p.channelContact.findUniqueOrThrow({ where: { id: `${CX}-cc` }, select: selectProva }), PROVA_WHATSAPP);
  await assert.rejects(p.lead.update({ where: { id: ix.leadId }, data: { whatsappOptInCategory: "promotional" } }), /leads_whatsapp_opt_in_category_chk/);
  await assert.rejects(p.channelContact.update({ where: { id: `${CX}-cc` }, data: { whatsappOptInCategory: "MARKETING" } }), /channel_contacts_whatsapp_opt_in_category_chk/);
  // 1.21: com o CHECK todos-ou-nenhum, nulo só com os 4 campos nulos
  for (const source of [null, "formulario_site", "meta_lead_ads", "whatsapp_contato", "instagram_dm", "checkout", "importacao", "cadastro_manual"]) {
    const data = source === null ? PROVA_NULA : { ...PROVA_WHATSAPP, whatsappOptInSource: source };
    await p.lead.update({ where: { id: ix.leadId }, data });
    await p.channelContact.update({ where: { id: `${CX}-cc` }, data });
  }
  await assert.rejects(p.lead.update({ where: { id: ix.leadId }, data: { whatsappOptInSource: null } }), /leads_whatsapp_opt_in_todos_chk/);
  await assert.rejects(p.channelContact.update({ where: { id: `${CX}-cc` }, data: { whatsappOptInAt: null } }), /channel_contacts_whatsapp_opt_in_todos_chk/);
  for (const source of ["", "FORMULARIO_SITE", "origem_desconhecida"]) {
    await assert.rejects(p.lead.update({ where: { id: ix.leadId }, data: { whatsappOptInSource: source } }), /leads_whatsapp_opt_in_source_chk/);
    await assert.rejects(p.channelContact.update({ where: { id: `${CX}-cc` }, data: { whatsappOptInSource: source } }), /channel_contacts_whatsapp_opt_in_source_chk/);
  }
  const c = await eraseClientData(CX);

  const depoisX = await retrato(p, CX, ix);
  const sobrou = Object.entries(depoisX).filter(([, n]) => n !== 0).map(([t, n]) => `${t}: ${n}`);
  assert.deepEqual(sobrou, [], `linhas do cliente X que ficaram: ${sobrou.join(", ")}`);
  for (const [t, chave] of Object.entries(ERASE_COVERED)) assert.ok((c[chave] ?? 0) >= 1, `contagem ${chave} (${t}) não veio no retorno`);
  assert.ok(c.chatMessages >= 1 && c.launchParticipants >= 1 && c.launchInbox >= 1 && c.dispatchedRules >= 1, "contagens das tabelas sem client_id");
  assert.deepEqual(await retrato(p, CY, iy), antesY, "cliente Y mudou");
  assert.deepEqual(await p.lead.findUniqueOrThrow({ where: { id: iy.leadId }, select: selectProva }), PROVA_WHATSAPP);
  assert.deepEqual(await p.channelContact.findUniqueOrThrow({ where: { id: `${CY}-cc` }, select: selectProva }), PROVA_WHATSAPP);

  const x = await p.client.findUniqueOrThrow({ where: { id: CX } });
  assert.equal(x.salesWebhookSecret, null);
  assert.equal(x.kiwifyWebhookToken, null);
  assert.equal(x.metaToken, null);
  const y = await p.client.findUniqueOrThrow({ where: { id: CY } });
  assert.equal(y.salesWebhookSecret, `seg-${CY}`);
});

test("item 3: eraseSubject apaga conversa, mensagens e fila do titular; o mesmo telefone em outro cliente fica", { skip }, async () => {
  const p = await getDb();
  const { eraseSubject } = await import("./privacy.service.js");
  const { phoneVariants } = await import("../../utils/phone.js");
  const PHONE = "+5564999990001";
  const DIG = PHONE.replace(/\D/g, "");
  const SEM55 = DIG.slice(2);
  assert.ok(phoneVariants(PHONE).includes(SEM55), "variantes do telefone sem a forma sem o 55");
  await criarClientes(p, [SA, SB]);
  const agora = new Date();
  for (const cid of [SA, SB]) {
    await p.lead.create({ data: { ...PROVA_WHATSAPP, id: `${cid}-lead`, clientId: cid, name: "Ana", email: `${cid}@ex.com`, phone: PHONE, lastSeen: agora } });
    await p.lead.create({ data: { id: `${cid}-outro`, clientId: cid, name: "Beto", email: `${cid}-b@ex.com`, phone: "+5511988887777", lastSeen: agora } });
    const convs = [
      { id: `${cid}-cv1`, leadId: `${cid}-lead`, phone: DIG },
      { id: `${cid}-cv2`, leadId: null, phone: SEM55 },
      { id: `${cid}-cv3`, leadId: `${cid}-outro`, phone: "5511988887777" },
    ];
    for (const cv of convs) {
      await p.chatConversation.create({ data: { ...cv, clientId: cid, contactName: "x", contactPhone: cv.phone, chipKey: "chip", stage: "NOVO" } });
      await p.chatMessage.createMany({ data: [1, 2].map((i) => ({ id: `${cv.id}-m${i}`, conversationId: cv.id, sender: "CONTACT", text: `oi ${i}`, status: "RECEIVED" })) });
      await p.chatConversationNote.create({ data: { id: `${cv.id}-n`, clientId: cid, organizationId: ORG, conversationId: cv.id, text: "nota" } });
    }
    const fila = [
      { sourceType: "CHAT", recipient: DIG },
      { sourceType: "CRM_BROADCAST", recipient: DIG },
      { sourceType: "LAUNCH_INBOX", recipient: SEM55 },
      { sourceType: "CHAT", recipient: "5511988887777" },
    ];
    await p.whatsAppOutbox.createMany({
      data: fila.map((f, i) => ({ ...f, clientId: cid, sourceId: `${cid}-w${i}`, recipientKind: "CONTACT", text: "oi", expiresAt: agora })),
    });
  }
  const contarTitular = async (cid: string) => ({
    msgs: await p.chatMessage.count({ where: { conversationId: { in: [`${cid}-cv1`, `${cid}-cv2`] } } }),
    convs: await p.chatConversation.count({ where: { id: { in: [`${cid}-cv1`, `${cid}-cv2`] } } }),
    notas: await p.chatConversationNote.count({ where: { conversationId: { in: [`${cid}-cv1`, `${cid}-cv2`] } } }),
    fila: await p.whatsAppOutbox.count({ where: { clientId: cid, recipient: { in: [DIG, SEM55] } } }),
  });
  assert.deepEqual(await contarTitular(SA), { msgs: 4, convs: 2, notas: 2, fila: 3 });

  // Contato do canal ligado ao Lead: a exclusão por titular também deve apagar sua prova.
  for (const cid of [SA, SB]) {
    await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
      VALUES (${`${cid}-ca`}, 'whatsapp', ${`${cid}-ext`}, ${cid}, ${ORG}, 'CLIENT', 'evolution', 'evolution')`;
    await p.channelContact.create({ data: {
      ...PROVA_WHATSAPP, id: `${cid}-cc`, channelAccountId: `${cid}-ca`, clientId: cid,
      organizationId: ORG, channel: "whatsapp", externalId: DIG, leadRef: `${cid}-lead`,
    } });
    assert.deepEqual(await p.lead.findUniqueOrThrow({ where: { id: `${cid}-outro` }, select: selectProva }), PROVA_NULA);
  }
  const c = await eraseSubject(SA, `${SA}-lead`);
  assert.ok(c);

  assert.deepEqual(await contarTitular(SA), { msgs: 0, convs: 0, notas: 0, fila: 0 });
  assert.equal(await p.lead.count({ where: { id: `${SA}-lead` } }), 0);
  assert.equal(await p.channelContact.count({ where: { id: `${SA}-cc` } }), 0);
  assert.deepEqual(await p.lead.findUniqueOrThrow({ where: { id: `${SB}-lead` }, select: selectProva }), PROVA_WHATSAPP);
  assert.deepEqual(await p.channelContact.findUniqueOrThrow({ where: { id: `${SB}-cc` }, select: selectProva }), PROVA_WHATSAPP);
  assert.deepEqual(await contarTitular(SB), { msgs: 4, convs: 2, notas: 2, fila: 3 }, "o mesmo telefone no outro cliente foi apagado");
  assert.equal(await p.chatConversationNote.count({ where: { conversationId: `${SA}-cv3` } }), 1, "nota de outro contato foi apagada");
  assert.equal(await p.lead.count({ where: { id: `${SB}-lead` } }), 1);
  assert.equal(await p.chatMessage.count({ where: { conversationId: `${SA}-cv3` } }), 2, "conversa de outro contato foi apagada");
  assert.equal(await p.whatsAppOutbox.count({ where: { clientId: SA, recipient: "5511988887777" } }), 1, "fila de outro contato foi apagada");
});

test("1.21 (R3): eraseSubject apaga o contato do WhatsApp sem lead_ref, com a prova; o do outro cliente fica", { skip }, async () => {
  const p = await getDb();
  const { eraseSubject } = await import("./privacy.service.js");
  const { contactKey } = await import("../../utils/phone.js");
  const PHONE = "+5562988887001";
  const CHAVE = contactKey(PHONE)!;
  await criarClientes(p, [RA, RB]);
  const agora = new Date();
  for (const cid of [RA, RB]) {
    await p.lead.create({ data: { ...PROVA_WHATSAPP, id: `${cid}-lead`, clientId: cid, name: "Ana", email: `${cid}@ex.com`, phone: PHONE, lastSeen: agora } });
    await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
      VALUES (${`${cid}-ca`}, 'whatsapp', ${`${cid}-ext`}, ${cid}, ${ORG}, 'CLIENT', 'evolution', 'evolution')`;
    // Sem lead_ref: antes da 1.21 só saía na exclusão do cliente
    await p.channelContact.create({ data: {
      ...PROVA_WHATSAPP, id: `${cid}-semref`, channelAccountId: `${cid}-ca`, clientId: cid,
      organizationId: ORG, channel: "whatsapp", externalId: CHAVE, leadRef: null,
    } });
    // Contato de outra pessoa no mesmo cliente não sai
    await p.channelContact.create({ data: {
      ...PROVA_WHATSAPP, id: `${cid}-outro`, channelAccountId: `${cid}-ca`, clientId: cid,
      organizationId: ORG, channel: "whatsapp", externalId: "5511988880000", leadRef: null,
    } });
  }
  const c = await eraseSubject(RA, `${RA}-lead`);
  assert.ok(c);
  assert.equal(c["channels.contacts"], 1, "a contagem do contato sem lead_ref entra no registro");
  assert.equal(await p.channelContact.count({ where: { id: `${RA}-semref` } }), 0, "contato sem lead_ref do titular ficou (com a prova)");
  assert.equal(await p.lead.count({ where: { id: `${RA}-lead` } }), 0);
  assert.deepEqual(await p.channelContact.findUniqueOrThrow({ where: { id: `${RA}-outro` }, select: selectProva }), PROVA_WHATSAPP, "outro contato do mesmo cliente");
  assert.deepEqual(await p.channelContact.findUniqueOrThrow({ where: { id: `${RB}-semref` }, select: selectProva }), PROVA_WHATSAPP, "mesmo telefone no outro cliente");
  assert.deepEqual(await p.lead.findUniqueOrThrow({ where: { id: `${RB}-lead` }, select: selectProva }), PROVA_WHATSAPP);
  const [pedido] = await p.$queryRaw<Array<{ t: string }>>`SELECT row_to_json(r)::text AS t FROM privacy_requests r WHERE client_id = ${RA}`;
  assert.ok(pedido && !pedido.t.includes(PROVA_WHATSAPP.whatsappOptInTextVersion) && !pedido.t.includes(CHAVE), "prova e chave não vão para o registro do pedido");
});

const CARGA_MSGS = 50_000;
const CARGA_CONVS = 50;
const LOTE = 5_000;
const PRAZO_TX_MS = 120_000;

test(`item 4: eraseClientData com ${CARGA_MSGS} mensagens termina em menos de 120 s`, { skip, timeout: 600_000 }, async () => {
  const p = await getDb();
  const { eraseClientData } = await import("./privacy.service.js");
  await criarClientes(p, [CZ]);
  const t0 = Date.now();
  const convs = Array.from({ length: CARGA_CONVS }, (_, i) => `${CZ}-cv${i}`);
  await p.chatConversation.createMany({
    data: convs.map((id, i) => ({ id, clientId: CZ, phone: `55640000${String(i).padStart(4, "0")}`, contactName: "x", contactPhone: "x", chipKey: "chip", stage: "NOVO" })),
  });
  const porConv = CARGA_MSGS / CARGA_CONVS;
  for (let i = 0; i < CARGA_MSGS; i += LOTE) {
    await p.chatMessage.createMany({
      data: Array.from({ length: Math.min(LOTE, CARGA_MSGS - i) }, (_, j) => {
        const n = i + j;
        return { id: `${CZ}-m${n}`, conversationId: convs[Math.floor(n / porConv)], sender: "CONTACT", text: `mensagem ${n}`, status: "RECEIVED" };
      }),
    });
  }
  const semeadura = Date.now() - t0;
  assert.equal(await p.chatMessage.count({ where: { conversationId: { in: convs } } }), CARGA_MSGS);

  const t1 = Date.now();
  const c = await eraseClientData(CZ);
  const exclusao = Date.now() - t1;
  console.log(`carga: semeadura ${CARGA_MSGS} mensagens em ${semeadura} ms; eraseClientData em ${exclusao} ms`);

  assert.equal(c.chatMessages, CARGA_MSGS);
  assert.equal(c.chats, CARGA_CONVS);
  assert.equal(await p.chatMessage.count({ where: { conversationId: { in: convs } } }), 0);
  assert.ok(exclusao < PRAZO_TX_MS, `eraseClientData levou ${exclusao} ms (prazo da transação: ${PRAZO_TX_MS} ms)`);
});

test("item 5: limpeza não deixa linha com o prefixo do teste", { skip }, async () => {
  const p = await getDb();
  await limpar(p);
  const restos: string[] = [];
  for (const t of await tabelasComClientId(p)) {
    const [r] = await p.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM "${t}" WHERE client_id LIKE $1`, `${RUN}%`);
    if (r.n) restos.push(`${t}: ${r.n}`);
  }
  for (const [t, col] of [["chat_messages", "id"], ["launch_participants", "id"], ["launch_inbox_messages", "id"], ["dispatched_rules", "lead_id"], ["clients", "id"], ["organizations", "id"]]) {
    const [r] = await p.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM "${t}" WHERE "${col}" LIKE $1`, `${RUN}%`);
    if (r.n) restos.push(`${t}: ${r.n}`);
  }
  assert.deepEqual(restos, [], `sobrou linha do teste: ${restos.join(", ")}`);
});
