/**
 * V3.15b (1B.5): envio por modelo de utilidade pela fila (whatsapp_outbox) com Meta simulada.
 *   cd backend && node --import tsx --test src/modules/whatsapp/utilityTemplateOutbox.test.ts
 *
 * Sem banco e sem rede: usa Prisma falso e sendTemplate/fetch simulados.
 */
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { inspect } from "node:util";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(32);
process.env.COOKIE_SECRET ||= "z".repeat(16);

const ex = await import("./outbox.executor.js");
const ut = await import("./utilityTemplateOutbox.js");
const { sendTemplate: realSendTemplate } = await import("../channels/cloudApiGateway.js");
const { deriveParameterSpec } = await import("../channels/templateParams.js");
const { metaFixtures } = await import("../../test-fixtures/meta/fixtures.js");

type OutboxDeps = import("./outbox.executor.js").OutboxDeps;
type TickContext = import("./tickContext.js").TickContext;
type SendTemplateInput = import("../channels/cloudApiGateway.js").SendTemplateInput;
type SendTemplateResult = import("../channels/cloudApiGateway.js").SendTemplateResult;
type CloudApiAccount = import("../channels/cloudApiGateway.js").CloudApiAccount;

const NOW = new Date("2026-12-16T15:00:00Z"); // 12h BRT (dentro de 08h-21h)
const NIGHT = new Date("2026-12-17T01:00:00Z"); // 22h BRT (fora de 08h-21h)
const FAKE_TOKEN = "EAAGFBfakeSecretTokenV315b99999999999";
const FAKE_PHONE = "5511998765432";
const SECRET_NAME = "Ana Segredo Confidencial";
const SECRET_EMAIL = "ana.segredo@exemplo.com";

const AVISO_LEAD_COMPONENTS = [
  {
    type: "BODY",
    text: "Novo lead: {{1}}\nRecebido em {{2}}\n\nNome: {{3}}\nTelefone: {{4}}\nE-mail: {{5}}\nRespostas: {{6}}\n\nChamar no WhatsApp: {{7}}\n\nFale com o lead o quanto antes.",
  },
  { type: "FOOTER", text: "Este número não lê respostas. Fale com a agência." },
];
const AVISO_TESTE_COMPONENTS = [
  { type: "BODY", text: "Teste do aviso de novo lead. GFB Growth OS" },
  { type: "FOOTER", text: "Este número não lê respostas. Fale com a agência." },
];
const RELATORIO_COMPONENTS = [
  {
    type: "BODY",
    text: "O relatório de {{1}} está pronto.\nMês: {{2}}\nVer o relatório completo: {{3}}\n\nAbra o link para ver os números e os destaques.",
  },
  { type: "FOOTER", text: "Este número não lê respostas. Fale com a agência." },
];

type Row = Record<string, unknown>;

function matches(row: Row, where: Row): boolean {
  for (const [k, cond] of Object.entries(where)) {
    const v = row[k];
    if (cond instanceof Date) {
      if (!(v instanceof Date) || v.getTime() !== cond.getTime()) return false;
    } else if (cond === null ? v != null : v !== cond) return false;
  }
  return true;
}

function apply(row: Row, data: Row) {
  for (const [k, v] of Object.entries(data)) {
    row[k] = v && typeof v === "object" && "increment" in v ? (row[k] as number) + (v as { increment: number }).increment : v;
  }
}

interface FakeTemplateRow {
  whatsappCloudAccountId: string;
  organizationId: string;
  clientId: string | null;
  name: string;
  language: string;
  category: string;
  status: string;
  missingSince: Date | null;
  parameterSpec: unknown;
}

interface FakeAccountRow {
  id: string;
  channelAccountId: string;
  wabaId: string | null;
  accessToken: string | null;
  status: string | null;
  channelAccount: {
    id: string;
    externalId: string;
    channel: string;
    status: string;
    scope: string;
    clientId: string | null;
    organizationId: string;
  } | null;
}

interface FakeContactRow {
  id: string;
  clientId: string;
  organizationId: string;
  channel: string;
  channelAccountId: string;
}

interface World {
  outbox: Row[];
  accounts: FakeAccountRow[];
  templates: FakeTemplateRow[];
  contacts: FakeContactRow[];
  clients: Array<{ id: string; organizationId: string; paused: boolean }>;
  sentTodayCount: number;
  optedOut: boolean;
  switchVerdict?: { ok: true } | { ok: false; motivo: "SENDS_ALL" | "CANAL" | "CLIENTE_PAUSADO" | "CONTA_PAUSADA" };
  sendResult?: SendTemplateResult;
  settleThrows?: boolean;
}

function makeAccount(over: Partial<FakeAccountRow> = {}, caOver: Partial<NonNullable<FakeAccountRow["channelAccount"]>> = {}): FakeAccountRow {
  return {
    id: "wca1",
    channelAccountId: "ca1",
    wabaId: "102290129340398",
    accessToken: FAKE_TOKEN,
    status: "CONNECTED",
    ...over,
    channelAccount: over.channelAccount === null ? null : {
      id: "ca1",
      externalId: "100000000000002",
      channel: "whatsapp",
      status: "active",
      scope: "CLIENT",
      clientId: "c1",
      organizationId: "o1",
      ...caOver,
    },
  };
}

function makeTemplate(over: Partial<FakeTemplateRow> = {}): FakeTemplateRow {
  return {
    whatsappCloudAccountId: "wca1",
    organizationId: "o1",
    clientId: "c1",
    name: "aviso_lead_novo",
    language: "pt_BR",
    category: "UTILITY",
    status: "APPROVED",
    missingSince: null,
    parameterSpec: deriveParameterSpec(AVISO_LEAD_COMPONENTS),
    ...over,
  };
}

function sampleAvisoPayload(extra: Record<string, unknown> = {}) {
  const tpl = ut.buildAvisoLeadNovoTemplate({
    formOrClient: "FORMULÁRIO\nEXEMPLO",
    receivedAtAndOrigin: "16/12/2026 às 12:00 • Instagram",
    leadName: SECRET_NAME,
    leadPhone: "(11) 99876-5432",
    leadEmail: SECRET_EMAIL,
    answers: "Cidade: Campinas | Interesse: orçamento",
    whatsappLink: `https://wa.me/${FAKE_PHONE}`,
  });
  return { ...tpl, ...extra };
}

function makeOutboxRow(over: Row = {}): Row {
  return {
    id: "ob-tpl-1",
    clientId: "c1",
    instanceKey: null,
    channelAccountId: "ca1",
    sourceType: ut.UTILITY_TEMPLATE_SOURCE,
    sourceId: "src-1",
    recipient: FAKE_PHONE,
    recipientKind: "CONTACT",
    recipientName: null,
    text: ut.serializeUtilityTemplatePayload(sampleAvisoPayload()),
    mediaUrl: null,
    mediaType: ut.UTILITY_TEMPLATE_MEDIA_TYPE,
    status: "PENDING",
    attempts: 0,
    expiresAt: new Date(NOW.getTime() + 6 * 3600_000),
    nextAttemptAt: NOW,
    statusReason: null,
    sentAt: null,
    providerMessageId: null,
    ...over,
  };
}

function setupWorld(over: Partial<World> = {}) {
  const w: World = {
    outbox: [makeOutboxRow()],
    accounts: [makeAccount()],
    templates: [makeTemplate()],
    contacts: [{ id: "ct1", clientId: "c1", organizationId: "o1", channel: "whatsapp", channelAccountId: "ca1" }],
    clients: [{ id: "c1", organizationId: "o1", paused: false }],
    sentTodayCount: 0,
    optedOut: false,
    ...over,
  };

  const sentCalls: Array<{ account: CloudApiAccount; input: SendTemplateInput }> = [];
  const logLines: Array<{ level: string; obj: Record<string, unknown>; msg: string }> = [];
  const tasks: Array<Record<string, unknown>> = [];
  const switchCalls: Array<Record<string, unknown>> = [];

  const log = {
    info: (obj: Record<string, unknown>, msg: string) => logLines.push({ level: "info", obj, msg }),
    warn: (obj: Record<string, unknown>, msg: string) => logLines.push({ level: "warn", obj, msg }),
    error: (obj: Record<string, unknown>, msg: string) => logLines.push({ level: "error", obj, msg }),
  };

  const db = {
    client: {
      findUnique: async (a: { where: { id: string } }) => {
        const c = w.clients.find((x) => x.id === a.where.id);
        return c ? { id: c.id, organizationId: c.organizationId, whatsappSendsPausedAt: c.paused ? NOW : null } : null;
      },
    },
    whatsAppOutbox: {
      updateMany: async (a: { where: Row; data: Row }) => {
        if (w.settleThrows && a.data.status === "SENT") throw new Error("falha ao gravar SENT");
        let count = 0;
        for (const r of w.outbox) {
          if (!matches(r, a.where)) continue;
          apply(r, a.data);
          count++;
        }
        return { count };
      },
      createMany: async (a: { data: Row[]; skipDuplicates?: boolean }) => {
        let count = 0;
        for (const item of a.data) {
          const dup = w.outbox.some(
            (r) => r.sourceType === item.sourceType && r.sourceId === item.sourceId && r.recipient === item.recipient,
          );
          if (dup && a.skipDuplicates) continue;
          w.outbox.push({ attempts: 0, statusReason: null, sentAt: null, providerMessageId: null, ...item });
          count++;
        }
        return { count };
      },
      count: async () => w.sentTodayCount,
      findMany: async () => [],
      findUnique: async (a: { where: { sourceType_sourceId_recipient: { sourceType: string; sourceId: string; recipient: string } } }) => {
        const k = a.where.sourceType_sourceId_recipient;
        const hit = w.outbox.find(
          (r) => r.sourceType === k.sourceType && r.sourceId === k.sourceId && r.recipient === k.recipient,
        );
        return hit ? { id: String(hit.id) } : null;
      },
    },
    adsLead: { findUnique: async () => null, updateMany: async () => ({ count: 0 }) },
    whatsAppCloudAccount: {
      findUnique: async (a: { where: { channelAccountId: string } }) =>
        w.accounts.find((x) => x.channelAccountId === a.where.channelAccountId) ?? null,
    },
    whatsAppTemplate: {
      findUnique: async (a: { where: { whatsappCloudAccountId_name_language: { whatsappCloudAccountId: string; name: string; language: string } } }) => {
        const k = a.where.whatsappCloudAccountId_name_language;
        return (
          w.templates.find(
            (t) => t.whatsappCloudAccountId === k.whatsappCloudAccountId && t.name === k.name && t.language === k.language,
          ) ?? null
        );
      },
    },
    channelContact: {
      findUnique: async (a: { where: { id: string } }) => w.contacts.find((c) => c.id === a.where.id) ?? null,
    },
    whatsAppInstance: { findUnique: async () => null },
    chatMessage: { updateMany: async () => ({ count: 0 }) },
    launchInboxMessage: { updateMany: async () => ({ count: 0 }) },
  };

  const ctx = {
    client: async (id: string) => {
      const c = w.clients.find((x) => x.id === id);
      return c ? { organizationId: c.organizationId, paused: c.paused } : null;
    },
    gateway: async () => {
      throw new Error("gateway EvoGo não deve ser carregado para linha de modelo de utilidade");
    },
  } as unknown as TickContext;

  const fakeSendTemplate = async (account: CloudApiAccount, input: SendTemplateInput): Promise<SendTemplateResult> => {
    sentCalls.push({ account, input });
    return (
      w.sendResult ?? {
        ok: true,
        httpStatus: 200,
        providerMessageId: "wamid.simulado-001",
        waId: input.to,
        messageStatus: "accepted",
      }
    );
  };

  const deps: OutboxDeps = {
    db: db as unknown as OutboxDeps["db"],
    gate: {
      reserveSlot: async () => {
        throw new Error("reserveSlot de chip EvoGo não deve ser chamado para modelo oficial");
      },
      recordInstanceResult: async () => {
        throw new Error("recordInstanceResult de chip EvoGo não deve ser chamado para modelo oficial");
      },
      isOptedOut: async () => w.optedOut,
    },
    sendAllowed: async (a: Record<string, unknown>) => {
      switchCalls.push(a);
      return w.switchVerdict ?? { ok: true };
    },
    ensureSystemTask: (async (p: Record<string, unknown>) => {
      tasks.push(p);
      return {};
    }) as unknown as OutboxDeps["ensureSystemTask"],
    utilityTemplate: {
      db: db as unknown as import("./utilityTemplateOutbox.js").UtilityTemplateDb,
      sendTemplate: fakeSendTemplate,
      log,
    },
  };

  return {
    w,
    db,
    ctx,
    deps,
    sentCalls,
    logLines,
    log,
    tasks,
    switchCalls,
    serializedLogs: () => inspect(logLines, { depth: 8 }),
  };
}

const SAVED_ENV = {
  flag: process.env.WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED,
  sends: process.env.WHATSAPP_SENDS_DISABLED,
  switches: process.env.SEND_SWITCHES_ENABLED,
  templates: process.env.WHATSAPP_TEMPLATES_ENABLED,
};

beforeEach(() => {
  delete process.env.WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED;
  delete process.env.WHATSAPP_SENDS_DISABLED;
  delete process.env.SEND_SWITCHES_ENABLED;
  delete process.env.WHATSAPP_TEMPLATES_ENABLED;
});

afterEach(() => {
  for (const [k, v] of [
    ["WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED", SAVED_ENV.flag],
    ["WHATSAPP_SENDS_DISABLED", SAVED_ENV.sends],
    ["SEND_SWITCHES_ENABLED", SAVED_ENV.switches],
    ["WHATSAPP_TEMPLATES_ENABLED", SAVED_ENV.templates],
  ] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

test("chave desligada por padrão: não enfileira e executor segura sem chamar sendTemplate nem EvoGo", async () => {
  assert.equal(ut.utilityTemplateSendEnabled(), false);

  const s = setupWorld({ outbox: [] });
  const enq = await ut.enqueueUtilityTemplate(
    {
      clientId: "c1",
      channelAccountId: "ca1",
      sourceId: "lead-1",
      recipient: FAKE_PHONE,
      ...sampleAvisoPayload(),
      now: NOW,
    },
    { db: s.db as never, log: s.log },
  );
  assert.equal(enq.ok, false);
  assert.equal(s.w.outbox.length, 0);

  // Mesmo com uma linha já na fila, o executor segura sem chamar Meta nem EvoGo
  const row = makeOutboxRow();
  s.w.outbox.push(row);
  const res = await ex.processOutboxRow({ ...row } as never, s.ctx, NOW, s.deps);
  assert.equal(res, "HOLD");
  assert.equal(s.sentCalls.length, 0);
  assert.equal(s.w.outbox[0].status, "PENDING");
  assert.match(String(s.w.outbox[0].statusReason), /desligado/);

  // Se expirar com a chave desligada, vira NOT_SENT sem chamar Meta
  const expired = makeOutboxRow({ id: "ob-exp", expiresAt: new Date(NOW.getTime() - 1000) });
  s.w.outbox.push(expired);
  const resExp = await ex.processOutboxRow({ ...expired } as never, s.ctx, NOW, s.deps);
  assert.equal(resExp, "NOT_SENT");
  assert.equal(s.sentCalls.length, 0);
});

test("caminho feliz com chave ligada: enfileira, confere modelo UTILITY aprovado e chama sendTemplate simulado (via fetch falso)", async () => {
  process.env.WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED = "1";
  const s = setupWorld({ outbox: [] });

  const enq = await ut.enqueueUtilityTemplate(
    {
      clientId: "c1",
      channelAccountId: "ca1",
      sourceId: "lead-42",
      recipient: "+55 (11) 99876-5432",
      channelContactId: "ct1",
      ...sampleAvisoPayload(),
      now: NOW,
    },
    { db: s.db as never, log: s.log },
  );
  assert.equal(enq.ok, true);
  assert.equal(s.w.outbox.length, 1);
  assert.equal(s.w.outbox[0].mediaType, "TEMPLATE");
  assert.equal(s.w.outbox[0].instanceKey, null);
  assert.equal(s.w.outbox[0].channelAccountId, "ca1");

  // Exercita cloudApiGateway.sendTemplate real com fetch simulado (nunca rede real)
  const capturedBodies: unknown[] = [];
  const fakeFetch: typeof fetch = async (_u, init) => {
    capturedBodies.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify(metaFixtures.sendTemplateOkResponse.body), {
      status: metaFixtures.sendTemplateOkResponse.status,
      headers: { "content-type": "application/json" },
    });
  };
  s.deps.utilityTemplate!.sendTemplate = (account, input) =>
    realSendTemplate(account, input, {
      fetch: fakeFetch,
      log: s.log,
      sendAllowed: async () => ({ ok: true }),
      templatesEnabled: () => false,
    });

  const out = await ex.processOutboxRow({ ...s.w.outbox[0] } as never, s.ctx, NOW, s.deps);
  assert.equal(out, "SENT");
  assert.equal(capturedBodies.length, 1);
  const body = capturedBodies[0] as { messaging_product: string; to: string; type: string; template: { name: string; language: { code: string }; components: Array<{ type: string; parameters: Array<{ text: string }> }> } };
  assert.equal(body.messaging_product, "whatsapp");
  assert.equal(body.to, FAKE_PHONE);
  assert.equal(body.type, "template");
  assert.equal(body.template.name, "aviso_lead_novo");
  assert.equal(body.template.language.code, "pt_BR");
  // Quebra de linha removida da variável pelo sanitizador da V3.15a
  assert.equal(body.template.components[0].parameters[0].text, "FORMULÁRIO EXEMPLO");
  assert.equal(body.template.components[0].parameters.length, 7);

  assert.equal(s.w.outbox[0].status, "SENT");
  assert.equal(s.w.outbox[0].providerMessageId, "wamid.example-template-ok-001");
  assert.ok(s.w.outbox[0].sentAt instanceof Date);

  // Nada de telefone, texto de parâmetro ou token nos logs
  const dump = s.serializedLogs();
  assert.ok(!dump.includes(FAKE_PHONE), "telefone não pode aparecer em log");
  assert.ok(!dump.includes(SECRET_NAME), "texto de parâmetro não pode aparecer em log");
  assert.ok(!dump.includes(SECRET_EMAIL), "e-mail de parâmetro não pode aparecer em log");
  assert.ok(!dump.includes(FAKE_TOKEN), "token não pode aparecer em log");
});

test("builders V3.15a (relatorio_mensal_pronto e aviso_teste) passam na validação e enviam", async () => {
  process.env.WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED = "1";
  const s = setupWorld({
    outbox: [],
    templates: [
      makeTemplate({ name: "relatorio_mensal_pronto", parameterSpec: deriveParameterSpec(RELATORIO_COMPONENTS) }),
      makeTemplate({ name: "aviso_teste", parameterSpec: deriveParameterSpec(AVISO_TESTE_COMPONENTS) }),
    ],
  });

  const rel = ut.buildRelatorioMensalProntoTemplate({
    clientName: "Cliente\tTeste     Extra",
    monthYear: "dezembro de 2026",
    reportUrl: "https://app.exemplo.com/r/tok123",
  });
  const e1 = await ut.enqueueUtilityTemplate(
    { clientId: "c1", channelAccountId: "ca1", sourceId: "rel-1", recipient: FAKE_PHONE, ...rel, now: NOW },
    { db: s.db as never, log: s.log },
  );
  assert.equal(e1.ok, true);

  const tst = ut.buildAvisoTesteTemplate();
  const e2 = await ut.enqueueUtilityTemplate(
    { clientId: "c1", channelAccountId: "ca1", sourceId: "tst-1", recipient: FAKE_PHONE, ...tst, now: NOW },
    { db: s.db as never, log: s.log },
  );
  assert.equal(e2.ok, true);

  assert.equal(await ex.processOutboxRow({ ...s.w.outbox[0] } as never, s.ctx, NOW, s.deps), "SENT");
  assert.equal(await ex.processOutboxRow({ ...s.w.outbox[1] } as never, s.ctx, NOW, s.deps), "SENT");
  assert.equal(s.sentCalls.length, 2);
  assert.equal(s.sentCalls[0].input.templateName, "relatorio_mensal_pronto");
  assert.equal((s.sentCalls[0].input.components?.[0].parameters?.[0] as { text: string }).text, "Cliente Teste Extra");
  assert.equal(s.sentCalls[1].input.templateName, "aviso_teste");
  assert.equal(s.sentCalls[1].input.components, undefined);
});

test("modelo não sincronizado, sumido, não aprovado, fora de UTILITY ou com parâmetros errados vira NOT_SENT sem chamar Meta", async () => {
  process.env.WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED = "1";

  const casos: Array<{ nome: string; world: Partial<World>; rowOver?: Row; match: RegExp }> = [
    { nome: "não sincronizado", world: { templates: [] }, match: /não sincronizado/ },
    { nome: "sumiu da Meta", world: { templates: [makeTemplate({ missingSince: NOW })] }, match: /sumiu da Meta/ },
    { nome: "PENDING", world: { templates: [makeTemplate({ status: "PENDING" })] }, match: /não aprovado.*PENDING/ },
    { nome: "REJECTED", world: { templates: [makeTemplate({ status: "REJECTED" })] }, match: /não aprovado.*REJECTED/ },
    { nome: "MARKETING recusado", world: { templates: [makeTemplate({ category: "MARKETING" })] }, match: /categoria de utilidade.*MARKETING/ },
    { nome: "AUTHENTICATION recusado", world: { templates: [makeTemplate({ category: "AUTHENTICATION" })] }, match: /categoria de utilidade.*AUTHENTICATION/ },
    {
      nome: "parâmetro faltando",
      world: {},
      rowOver: {
        text: ut.serializeUtilityTemplatePayload({
          templateName: "aviso_lead_novo",
          languageCode: "pt_BR",
          components: [{ type: "body", parameters: [{ type: "text", text: SECRET_NAME }] }],
        }),
      },
      match: /parâmetros do modelo inválidos.*esperado 7/,
    },
    { nome: "JSON inválido na fila", world: {}, rowOver: { text: "{quebrado" }, match: /dados do modelo na fila inválidos/ },
    { nome: "sem conta oficial", world: {}, rowOver: { channelAccountId: null }, match: /nenhuma conta oficial/ },
    { nome: "conta desconectada", world: { accounts: [makeAccount({ status: "NEEDS_PAYMENT" })] }, match: /não está conectada/ },
    { nome: "token ainda cifrado", world: { accounts: [makeAccount({ accessToken: "enc:v3:k:iv:tag:ct" })] }, match: /sem token de acesso válido/ },
  ];

  for (const c of casos) {
    const s = setupWorld({ ...c.world, outbox: [makeOutboxRow(c.rowOver)] });
    const out = await ex.processOutboxRow({ ...s.w.outbox[0] } as never, s.ctx, NOW, s.deps);
    assert.equal(out, "NOT_SENT", c.nome);
    assert.equal(s.sentCalls.length, 0, `${c.nome}: não pode chamar sendTemplate`);
    assert.equal(s.w.outbox[0].status, "NOT_SENT", c.nome);
    const reason = String(s.w.outbox[0].statusReason ?? "");
    assert.match(reason, c.match, `${c.nome}: motivo "${reason}"`);
    assert.ok(!reason.includes(SECRET_NAME), `${c.nome}: motivo vazou texto de parâmetro`);
    assert.ok(!reason.includes(FAKE_PHONE), `${c.nome}: motivo vazou telefone`);
    assert.ok(!reason.includes(FAKE_TOKEN), `${c.nome}: motivo vazou token`);
  }
});

test("isolamento: conta, modelo e contato de outro cliente ou organização viram NOT_SENT sem chamar Meta", async () => {
  process.env.WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED = "1";

  // 1. Conta de outra organização
  {
    const s = setupWorld({ accounts: [makeAccount({}, { organizationId: "o2", clientId: "c1" })] });
    assert.equal(await ex.processOutboxRow({ ...s.w.outbox[0] } as never, s.ctx, NOW, s.deps), "NOT_SENT");
    assert.equal(s.sentCalls.length, 0);
    assert.match(String(s.w.outbox[0].statusReason), /outra organização/);
  }

  // 2. Conta CLIENT de outro cliente na mesma organização
  {
    const s = setupWorld({ accounts: [makeAccount({}, { organizationId: "o1", clientId: "c2", scope: "CLIENT" })] });
    assert.equal(await ex.processOutboxRow({ ...s.w.outbox[0] } as never, s.ctx, NOW, s.deps), "NOT_SENT");
    assert.equal(s.sentCalls.length, 0);
    assert.match(String(s.w.outbox[0].statusReason), /outro cliente/);
  }

  // 3. Conta MASTER da MESMA organização pode enviar com modelo da conta MASTER (clientId null)
  {
    const s = setupWorld({
      accounts: [makeAccount({}, { organizationId: "o1", clientId: null, scope: "MASTER" })],
      templates: [makeTemplate({ organizationId: "o1", clientId: null })],
    });
    assert.equal(await ex.processOutboxRow({ ...s.w.outbox[0] } as never, s.ctx, NOW, s.deps), "SENT");
    assert.equal(s.sentCalls.length, 1);
  }

  // 4. Conta MASTER de OUTRA organização é recusada
  {
    const s = setupWorld({
      accounts: [makeAccount({}, { organizationId: "o2", clientId: null, scope: "MASTER" })],
      templates: [makeTemplate({ organizationId: "o2", clientId: null })],
    });
    assert.equal(await ex.processOutboxRow({ ...s.w.outbox[0] } as never, s.ctx, NOW, s.deps), "NOT_SENT");
    assert.equal(s.sentCalls.length, 0);
  }

  // 5. Modelo gravado com clientId de outro cliente (mesmo com conta certa)
  {
    const s = setupWorld({
      templates: [makeTemplate({ organizationId: "o1", clientId: "c2" })],
    });
    assert.equal(await ex.processOutboxRow({ ...s.w.outbox[0] } as never, s.ctx, NOW, s.deps), "NOT_SENT");
    assert.equal(s.sentCalls.length, 0);
    assert.match(String(s.w.outbox[0].statusReason), /não pertence ao cliente ou organização/);
  }

  // 6. Contato (channelContactId) de outro cliente
  {
    const s = setupWorld({
      contacts: [{ id: "ct-outro", clientId: "c2", organizationId: "o1", channel: "whatsapp", channelAccountId: "ca1" }],
      outbox: [makeOutboxRow({ text: ut.serializeUtilityTemplatePayload(sampleAvisoPayload({ channelContactId: "ct-outro" })) })],
    });
    assert.equal(await ex.processOutboxRow({ ...s.w.outbox[0] } as never, s.ctx, NOW, s.deps), "NOT_SENT");
    assert.equal(s.sentCalls.length, 0);
    assert.match(String(s.w.outbox[0].statusReason), /contato não pertence/);
  }

  // 7. Contato de outra conta no escopo CLIENT
  {
    const s = setupWorld({
      contacts: [{ id: "ct-ca2", clientId: "c1", organizationId: "o1", channel: "whatsapp", channelAccountId: "ca2" }],
      outbox: [makeOutboxRow({ text: ut.serializeUtilityTemplatePayload(sampleAvisoPayload({ channelContactId: "ct-ca2" })) })],
    });
    assert.equal(await ex.processOutboxRow({ ...s.w.outbox[0] } as never, s.ctx, NOW, s.deps), "NOT_SENT");
    assert.equal(s.sentCalls.length, 0);
  }
});

test("portão: opt-out pula, horário 08h-21h segura (exceto LEAD_NOTIFY), teto diário segura, chave de envio segura", async () => {
  process.env.WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED = "1";

  // Opt-out em CONTACT -> SKIPPED
  {
    const s = setupWorld({ optedOut: true });
    assert.equal(await ex.processOutboxRow({ ...s.w.outbox[0] } as never, s.ctx, NOW, s.deps), "SKIP");
    assert.equal(s.w.outbox[0].status, "SKIPPED");
    assert.equal(s.sentCalls.length, 0);
  }

  // Horário 22h BRT em UTILITY_TEMPLATE -> HOLD até 08:05 BRT
  {
    const s = setupWorld({
      outbox: [makeOutboxRow({ expiresAt: new Date(NIGHT.getTime() + 18 * 3600_000) })],
    });
    assert.equal(await ex.processOutboxRow({ ...s.w.outbox[0] } as never, s.ctx, NIGHT, s.deps), "HOLD");
    assert.equal(s.sentCalls.length, 0);
    assert.equal((s.w.outbox[0].nextAttemptAt as Date).toISOString(), "2026-12-17T11:05:00.000Z");
  }

  // Horário 22h BRT em LEAD_NOTIFY (sem_janela) -> envia
  {
    const s = setupWorld({
      outbox: [makeOutboxRow({ sourceType: "LEAD_NOTIFY", recipientKind: "TEAM", expiresAt: new Date(NIGHT.getTime() + 6 * 3600_000) })],
    });
    assert.equal(await ex.processOutboxRow({ ...s.w.outbox[0] } as never, s.ctx, NIGHT, s.deps), "SENT");
    assert.equal(s.sentCalls.length, 1);
  }

  // Teto diário do cliente atingido -> HOLD até meia-noite BRT (ou NOT_SENT se expirar antes)
  {
    const s = setupWorld({
      sentTodayCount: 1000,
      outbox: [makeOutboxRow({ expiresAt: new Date(NOW.getTime() + 24 * 3600_000) })],
    });
    assert.equal(await ex.processOutboxRow({ ...s.w.outbox[0] } as never, s.ctx, NOW, s.deps), "HOLD");
    assert.equal(s.sentCalls.length, 0);
    assert.match(String(s.w.outbox[0].statusReason), /limite diário do cliente/);
  }

  // SEND_SWITCHES_ENABLED=1 com master.send desligado -> HOLD na conta MASTER
  {
    process.env.SEND_SWITCHES_ENABLED = "1";
    const s = setupWorld({
      accounts: [makeAccount({}, { clientId: null, scope: "MASTER" })],
      templates: [makeTemplate({ clientId: null })],
      switchVerdict: { ok: false, motivo: "CANAL" },
    });
    assert.equal(await ex.processOutboxRow({ ...s.w.outbox[0] } as never, s.ctx, NOW, s.deps), "HOLD");
    assert.equal(s.sentCalls.length, 0);
    assert.equal(s.switchCalls[0].channel, "master");
  }
});

test("erros da Meta simulada: temporário vira RETRY, permanente e desconhecido viram NOT_SENT, ambíguo vira FAILED sem repetir", async () => {
  process.env.WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED = "1";

  // Erro temporário conhecido (130429) -> RETRY
  {
    const s = setupWorld({
      sendResult: {
        ok: false, httpStatus: 429, code: 130429, subcode: null, type: "OAuthException", fbtraceId: "t1",
        message: "Rate limit", isTimeout: false, isNetworkError: false, ambiguo: false,
      },
    });
    assert.equal(await ex.processOutboxRow({ ...s.w.outbox[0] } as never, s.ctx, NOW, s.deps), "RETRY");
    assert.equal(s.w.outbox[0].status, "RETRY");
    assert.equal(s.w.outbox[0].attempts, 1);
    // Usa o `now` recebido (não Date.now()) para calcular nextAttemptAt
    assert.equal((s.w.outbox[0].nextAttemptAt as Date).getTime(), NOW.getTime() + ex.RETRY_DELAYS_MS[0]);
  }

  // Erro permanente conhecido (132001) -> NOT_SENT e abre tarefa sem PII
  {
    const s = setupWorld({
      sendResult: {
        ok: false, httpStatus: 400, code: 132001, subcode: null, type: "OAuthException", fbtraceId: "t2",
        message: "Template name does not exist", isTimeout: false, isNetworkError: false, ambiguo: false,
      },
    });
    assert.equal(await ex.processOutboxRow({ ...s.w.outbox[0] } as never, s.ctx, NOW, s.deps), "NOT_SENT");
    assert.equal(s.w.outbox[0].status, "NOT_SENT");
    assert.equal(s.tasks.length, 1);
    const taskDump = inspect(s.tasks);
    assert.ok(!taskDump.includes(FAKE_PHONE));
    assert.ok(!taskDump.includes(SECRET_NAME));
  }

  // Código desconhecido da Meta (1B.1c) -> NOT_SENT (nunca RETRY)
  {
    const s = setupWorld({
      sendResult: {
        ok: false, httpStatus: 400, code: 999999, subcode: null, type: "OAuthException", fbtraceId: "t3",
        message: "Unknown", isTimeout: false, isNetworkError: false, ambiguo: false,
      },
    });
    assert.equal(await ex.processOutboxRow({ ...s.w.outbox[0] } as never, s.ctx, NOW, s.deps), "NOT_SENT");
    assert.equal(s.w.outbox[0].status, "NOT_SENT");
  }

  // Resultado ambíguo (timeout na rede) -> FAILED sem reenviar às cegas (D22)
  {
    const s = setupWorld({
      sendResult: {
        ok: false, httpStatus: null, code: null, subcode: null, type: null, fbtraceId: null,
        message: "tempo esgotado", isTimeout: true, isNetworkError: false, ambiguo: true,
      },
    });
    assert.equal(await ex.processOutboxRow({ ...s.w.outbox[0] } as never, s.ctx, NOW, s.deps), "FAILED");
    assert.equal(s.w.outbox[0].status, "FAILED");
    assert.match(String(s.w.outbox[0].statusReason), /ambíguo/);
  }

  // Enviou na Meta, falhou ao gravar SENT -> SENT_UNSAVED com log SENT_NAO_GRAVADO sem PII
  {
    const s = setupWorld({ settleThrows: true });
    assert.equal(await ex.processOutboxRow({ ...s.w.outbox[0] } as never, s.ctx, NOW, s.deps), "SENT_UNSAVED");
    const dump = s.serializedLogs();
    assert.ok(dump.includes("SENT_NAO_GRAVADO"));
    assert.ok(!dump.includes(FAKE_PHONE));
    assert.ok(!dump.includes(SECRET_NAME));
    assert.ok(!dump.includes(FAKE_TOKEN));
  }
});

test("revisão: linha de modelo em SENDING (aluguel vencido / SENT_NAO_GRAVADO) vai direto para FAILED sem reenviar à Meta", async () => {
  // Com chave ligada (attempts = 1 e attempts = MAX_ATTEMPTS)
  process.env.WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED = "1";
  for (const attempts of [1, ex.MAX_ATTEMPTS]) {
    const s = setupWorld({ outbox: [makeOutboxRow({ status: "SENDING", attempts })] });
    const res = await ex.processOutboxRow({ ...s.w.outbox[0] } as never, s.ctx, NOW, s.deps);
    assert.equal(res, "FAILED", `attempts=${attempts}`);
    assert.equal(s.sentCalls.length, 0, "nunca pode reenviar linha de modelo em SENDING");
    assert.equal(s.w.outbox[0].status, "FAILED");
    assert.equal(s.w.outbox[0].statusReason, ut.AMBIGUOUS_SEND_REASON);
  }

  // Mesmo com a chave desligada, linha já em SENDING encerra como FAILED sem ficar presa
  delete process.env.WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED;
  const sOff = setupWorld({ outbox: [makeOutboxRow({ status: "SENDING", attempts: 1 })] });
  assert.equal(await ex.processOutboxRow({ ...sOff.w.outbox[0] } as never, sOff.ctx, NOW, sOff.deps), "FAILED");
  assert.equal(sOff.sentCalls.length, 0);
  assert.equal(sOff.w.outbox[0].status, "FAILED");
  assert.equal(sOff.w.outbox[0].statusReason, ut.AMBIGUOUS_SEND_REASON);
});

test("revisão: enqueueUtilityTemplate duplicado devolve o id da linha existente", async () => {
  process.env.WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED = "1";
  const s = setupWorld({ outbox: [] });

  const first = await ut.enqueueUtilityTemplate(
    {
      clientId: "c1",
      channelAccountId: "ca1",
      sourceId: "dup-src-1",
      recipient: FAKE_PHONE,
      ...sampleAvisoPayload(),
      now: NOW,
    },
    { db: s.db as never, log: s.log },
  );
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.equal(first.duplicada, false);

  const second = await ut.enqueueUtilityTemplate(
    {
      clientId: "c1",
      channelAccountId: "ca1",
      sourceId: "dup-src-1",
      recipient: FAKE_PHONE,
      ...sampleAvisoPayload(),
      now: NOW,
    },
    { db: s.db as never, log: s.log },
  );
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.equal(second.duplicada, true);
  assert.equal(second.outboxId, first.outboxId);
  assert.equal(s.w.outbox.length, 1);
});

test("4.10: modelo de MARKETING só passa na linha AUTOMATION com a chave do motor; prova de permissão vale com WHATSAPP_MARKETING_PROOF_ENABLED=1", async () => {
  process.env.WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED = "1";
  const guard = { m: process.env.AUTOMATION_WHATSAPP_TEMPLATES_ENABLED, p: process.env.WHATSAPP_MARKETING_PROOF_ENABLED };
  try {
    const mkt = { templates: [makeTemplate({ category: "MARKETING" })] };
    // Chave desligada: AUTOMATION com marketing continua recusada (como antes).
    let s = setupWorld({ ...mkt, outbox: [makeOutboxRow({ sourceType: "AUTOMATION" })] });
    assert.equal(await ex.processOutboxRow({ ...s.w.outbox[0] } as never, s.ctx, NOW, s.deps), "NOT_SENT");
    assert.match(String(s.w.outbox[0].statusReason), /categoria de utilidade.*MARKETING/);

    process.env.AUTOMATION_WHATSAPP_TEMPLATES_ENABLED = "1";
    // Ligada: outra origem (CHAT, UTILITY_TEMPLATE) segue só utilidade.
    s = setupWorld({ ...mkt, outbox: [makeOutboxRow({ sourceType: "CHAT" })] });
    assert.equal(await ex.processOutboxRow({ ...s.w.outbox[0] } as never, s.ctx, NOW, s.deps), "NOT_SENT");

    // Ligada, AUTOMATION, prova desligada: sai.
    s = setupWorld({ ...mkt, outbox: [makeOutboxRow({ sourceType: "AUTOMATION" })] });
    assert.equal(await ex.processOutboxRow({ ...s.w.outbox[0] } as never, s.ctx, NOW, s.deps), "SENT");
    assert.equal(s.sentCalls.length, 1);

    // Prova ligada: sem prova pula sem chamar a Meta; com prova sai.
    process.env.WHATSAPP_MARKETING_PROOF_ENABLED = "1";
    for (const [tem, esperado] of [[false, "SKIP"], [true, "SENT"]] as const) {
      s = setupWorld({ ...mkt, outbox: [makeOutboxRow({ sourceType: "AUTOMATION" })] });
      const perguntas: string[] = [];
      s.deps.gate.temProvaDeMarketing = async (clientId: string) => { perguntas.push(clientId); return tem; };
      assert.equal(await ex.processOutboxRow({ ...s.w.outbox[0] } as never, s.ctx, NOW, s.deps), esperado);
      assert.deepEqual(perguntas, ["c1"]);
      assert.equal(s.sentCalls.length, tem ? 1 : 0);
      if (!tem) {
        assert.equal(s.w.outbox[0].status, "SKIPPED");
        assert.match(String(s.w.outbox[0].statusReason), /permissão/);
      }
    }
    // Utilidade não pede prova de marketing.
    s = setupWorld({ outbox: [makeOutboxRow({ sourceType: "AUTOMATION" })] });
    s.deps.gate.temProvaDeMarketing = async () => { throw new Error("não deveria perguntar"); };
    assert.equal(await ex.processOutboxRow({ ...s.w.outbox[0] } as never, s.ctx, NOW, s.deps), "SENT");
  } finally {
    for (const [k, v] of [["AUTOMATION_WHATSAPP_TEMPLATES_ENABLED", guard.m], ["WHATSAPP_MARKETING_PROOF_ENABLED", guard.p]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

// 6.8/3: resposta da IA fora da janela, como linha de modelo (AI_REPLY + TEMPLATE). Mesmas regras da 6.8/2: portão de
// novo antes do claim, fronteira sob trava logo antes da Meta e uma vez só.
const IA_COMPONENTS = [{ type: "BODY", text: "Olá! Retomando a sua mensagem: {{1}}" }];
const iaTemplate = () => makeTemplate({ name: "resposta_ia", parameterSpec: deriveParameterSpec(IA_COMPONENTS) });
const iaRow = (over: Row = {}) => makeOutboxRow({
  id: "ob-ia-1",
  sourceType: "AI_REPLY",
  sourceId: "ia:sug1",
  expiresAt: new Date(NOW.getTime() + 15 * 60_000),
  text: ut.serializeUtilityTemplatePayload({ templateName: "resposta_ia", languageCode: "pt_BR", components: [{ type: "body", parameters: [{ type: "text", text: "A consulta custa R$ 200." }] }] }),
  ...over,
});
function mundoIa(row: Row = iaRow()) {
  const s = setupWorld({ outbox: [row], templates: [iaTemplate()] });
  const ordem: string[] = [];
  const syncs: Row[] = [];
  (s.db.chatMessage as { updateMany: (a: Row) => Promise<{ count: number }> }).updateMany = async (a: Row) => (syncs.push(a), { count: 1 });
  const enviar = s.deps.utilityTemplate!.sendTemplate!;
  s.deps.utilityTemplate!.sendTemplate = async (acc, inp) => (ordem.push("meta"), enviar(acc, inp));
  return { ...s, ordem, syncs };
}

test("6.8/3 AI_REPLY por modelo: reconferência recusa antes do claim, a linha vira SKIPPED e a Meta não é chamada", async () => {
  process.env.WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED = "1";
  const s = mundoIa();
  const vistos: Row[] = [];
  s.deps.reconferirIa = async (r) => (vistos.push(r as unknown as Row), "O contato pediu para sair e o pedido ainda não foi resolvido.");
  s.deps.despacharIa = async () => { throw new Error("não devia chegar à fronteira"); };
  assert.equal(await ex.processOutboxRow({ ...s.w.outbox[0] } as never, s.ctx, NOW, s.deps), "SKIPPED");
  assert.equal(s.sentCalls.length, 0);
  assert.deepEqual([s.w.outbox[0].status, s.w.outbox[0].attempts], ["SKIPPED", 0]);
  assert.match(String(s.w.outbox[0].statusReason), /^não enviado: O contato pediu para sair/);
  // A reconferência recebe a linha de modelo inteira (tipo e conta), para conferir a conta da conversa e o modelo.
  assert.deepEqual([vistos[0].mediaType, vistos[0].channelAccountId], ["TEMPLATE", "ca1"]);
});

test("6.8/3 AI_REPLY por modelo: liberada, a fronteira roda com a linha em SENDING e antes da Meta; sai uma vez", async () => {
  process.env.WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED = "1";
  const s = mundoIa();
  s.deps.reconferirIa = async () => (s.ordem.push("reconferir"), null);
  s.deps.despacharIa = async (r, attempt) => {
    s.ordem.push(`fronteira:${s.w.outbox[0].status}:${attempt}`);
    assert.equal(r.id, "ob-ia-1");
    return { acao: "enviar" };
  };
  assert.equal(await ex.processOutboxRow({ ...s.w.outbox[0] } as never, s.ctx, NOW, s.deps), "SENT");
  assert.deepEqual(s.ordem, ["reconferir", "fronteira:SENDING:1", "meta"]);
  assert.equal(s.sentCalls.length, 1);
  assert.equal(s.sentCalls[0].input.templateName, "resposta_ia");
  assert.deepEqual(s.sentCalls[0].input.components, [{ type: "body", parameters: [{ type: "text", text: "A consulta custa R$ 200." }] }]);
  assert.equal(s.w.outbox[0].status, "SENT");
});

test("6.8/3 AI_REPLY por modelo: a fronteira cancela (SAIR ou janela no meio): nada sai e a mensagem da conversa recebe o motivo", async () => {
  process.env.WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED = "1";
  const s = mundoIa();
  s.deps.reconferirIa = async () => null;
  s.deps.despacharIa = async () => {
    // a real (marcarDespachoIa) grava CANCELED sob a trava do contato
    s.w.outbox[0].status = "CANCELED";
    s.w.outbox[0].statusReason = "não enviado: o contato pediu para sair";
    return { acao: "cancelada", motivo: "não enviado: o contato pediu para sair" };
  };
  assert.equal(await ex.processOutboxRow({ ...s.w.outbox[0] } as never, s.ctx, NOW, s.deps), "CANCELED");
  assert.equal(s.sentCalls.length, 0);
  assert.equal(s.w.outbox[0].status, "CANCELED");
  assert.deepEqual(s.syncs.map((a) => (a.data as Row).status), ["CANCELED"]);
  // "sumiu" (o descadastro cancelou antes): também não sai
  const s2 = mundoIa();
  s2.deps.reconferirIa = async () => null;
  s2.deps.despacharIa = async () => ({ acao: "sumiu" });
  assert.equal(await ex.processOutboxRow({ ...s2.w.outbox[0] } as never, s2.ctx, NOW, s2.deps), "CANCELED");
  assert.equal(s2.sentCalls.length, 0);
});

test("6.8/3 AI_REPLY por modelo: em SENDING ou com tentativa gasta não volta à Meta (envio incerto)", async () => {
  process.env.WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED = "1";
  for (const over of [{ status: "SENDING", attempts: 1 }, { status: "RETRY", attempts: 1 }]) {
    const s = mundoIa(iaRow(over));
    s.deps.reconferirIa = async () => null;
    s.deps.despacharIa = async () => ({ acao: "enviar" });
    assert.equal(await ex.processOutboxRow({ ...s.w.outbox[0] } as never, s.ctx, NOW, s.deps), "FAILED");
    assert.equal(s.sentCalls.length, 0, JSON.stringify(over));
    assert.match(String(s.w.outbox[0].statusReason), /^envio incerto:/);
  }
});

test("6.8/3 AI_REPLY por modelo: a Meta pede nova tentativa, a linha falha sem reenvio; sem resposta clara, envio incerto", async () => {
  process.env.WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED = "1";
  const falha = (o: Partial<SendTemplateResult>) => ({ ok: false, httpStatus: 400, code: null, subcode: null, type: null, fbtraceId: null, message: "erro", isTimeout: false, isNetworkError: false, ambiguo: false, ...o }) as SendTemplateResult;
  const s = mundoIa();
  s.w.sendResult = falha({ code: 130429, message: "limite" });
  s.deps.reconferirIa = async () => null;
  s.deps.despacharIa = async () => ({ acao: "enviar" });
  assert.equal(await ex.processOutboxRow({ ...s.w.outbox[0] } as never, s.ctx, NOW, s.deps), "FAILED");
  assert.equal(s.w.outbox[0].status, "FAILED");
  assert.doesNotMatch(String(s.w.outbox[0].statusReason), /tentativa/);
  // A mesma resposta numa linha que não é da IA continua com nova tentativa (nada mudou fora da IA).
  const s0 = setupWorld();
  s0.w.sendResult = falha({ code: 130429, message: "limite" });
  assert.equal(await ex.processOutboxRow({ ...s0.w.outbox[0] } as never, s0.ctx, NOW, s0.deps), "RETRY");

  const s2 = mundoIa();
  s2.w.sendResult = falha({ httpStatus: null, isTimeout: true, ambiguo: true, message: "timeout" });
  s2.deps.reconferirIa = async () => null;
  s2.deps.despacharIa = async () => ({ acao: "enviar" });
  assert.equal(await ex.processOutboxRow({ ...s2.w.outbox[0] } as never, s2.ctx, NOW, s2.deps), "FAILED");
  assert.match(String(s2.w.outbox[0].statusReason), /^envio incerto:/);
});

test("V4-2c: modelo oficial de aviso de lead: retenção que confirma depois da entrada não chega à Meta (CANCELED)", async () => {
  process.env.WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED = "1";
  const s = setupWorld({ outbox: [makeOutboxRow({ sourceType: "LEAD_NOTIFY", sourceId: "L1" })] });
  let calls = 0;
  // 1ª conferência (entrada) ainda vê o dono; a retenção confirma antes do envio
  const deps = { ...s.deps, leadOwner: async () => (calls++ === 0 ? null : "não enviado: retido pelo roteamento (o anúncio do lead pertence a outro cliente)") };
  const out = await ex.processOutboxRow({ ...s.w.outbox[0] } as never, s.ctx, NOW, deps);
  assert.equal(s.sentCalls.length, 0, "o modelo da cópia bloqueada foi enviado à Meta");
  assert.equal(out, "CANCELED");
  assert.equal(s.w.outbox[0].status, "CANCELED");
});

test("V5-2: modelo oficial pelo adaptador real: retenção que confirma durante as consultas do adaptador não chega à Meta", async () => {
  process.env.WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED = "1";
  const s = setupWorld({ outbox: [makeOutboxRow({ sourceType: "LEAD_NOTIFY", sourceId: "L1" })] });
  delete (s.deps.utilityTemplate as { sendTemplate?: unknown }).sendTemplate;
  let retido = false;
  let chaves = 0;
  const realFetch = globalThis.fetch;
  let posts = 0;
  globalThis.fetch = (async () => (posts++, new Response(JSON.stringify(metaFixtures.sendTemplateOkResponse.body), { status: 200, headers: { "content-type": "application/json" } }))) as typeof fetch;
  // a retenção confirma enquanto o adaptador lê as chaves (sendAllowed), depois das conferências do executor
  const deps = {
    ...s.deps,
    sendAllowed: async () => ({ ok: true }),
    // 1ª conferência: entrada do executor; 2ª: antes do adaptador; a retenção confirma durante as consultas do
    // adaptador (chaves), e só a conferência dentro dele, logo antes do POST, ainda pode ver
    leadOwner: async () => (++chaves > 2 || retido ? "não enviado: retido pelo roteamento (o anúncio do lead pertence a outro cliente)" : null),
  };
  try {
    const out = await ex.processOutboxRow({ ...s.w.outbox[0] } as never, s.ctx, NOW, deps as never);
    assert.equal(posts, 0, "o modelo da cópia bloqueada foi enviado à Meta");
    assert.equal(out, "CANCELED");
    assert.equal(s.w.outbox[0].status, "CANCELED");
  } finally {
    globalThis.fetch = realFetch;
  }
});
