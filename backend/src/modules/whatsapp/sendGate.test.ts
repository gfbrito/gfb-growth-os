/**
 * SendGate, gateway e executor: funções puras (sem banco, sem rede).
 *   cd backend && node --import tsx --test src/modules/whatsapp/sendGate.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const {
  gateDecision, isWithinSendingHours, nextSendingWindow, nextBrtMidnight, brtDayStart, jitterSeconds, renderText,
  MIN_INTERVAL_S, NOT_CONFIGURED, SENDING_HOURS_BY_SOURCE, respectsSendingHours, NOT_SENT_WHY, notSentText,
} = await import("./sendGate.js");

const { phoneVariants } = await import("../../utils/phone.js");
const { isOptedOut, optedOutSet } = await import("./sendGate.js");
const { prisma } = await import("../../services/db.js");
const { createGateway, resolveGatewayConfig, parseGatewayConfig, gatewayNumber, GatewayUnsupportedError } = await import("./gateway.js");
const { failureOutcome, MAX_ATTEMPTS } = await import("./outbox.executor.js");

const at = (iso: string) => new Date(iso);
const base = {
  now: at("2026-11-20T15:00:00Z"), // 12:00 BRT
  expiresAt: at("2026-11-20T21:00:00Z"),
  globalDisabled: false,
  clientPaused: false,
  gatewayReady: true,
  instance: { status: "CONNECTED" },
  instanceKey: "chip1",
  optedOut: false,
  automatic: true,
};

test("gateDecision: caminho feliz envia", () => {
  assert.deepEqual(gateDecision(base), { action: "SEND" });
});

test("gateDecision: sem gateway nunca envia (NOT_SENT com o motivo)", () => {
  const v = gateDecision({ ...base, gatewayReady: false });
  assert.equal(v.action, "NOT_SENT");
  assert.equal((v as { reason: string }).reason, NOT_CONFIGURED);
});

test("motivo em duas partes: código com o motivo solto e notSentText para a tela", () => {
  assert.equal(NOT_SENT_WHY.NOT_CONFIGURED, "WhatsApp não configurado");
  assert.equal(notSentText(NOT_SENT_WHY.NOT_CONFIGURED), NOT_CONFIGURED);
  assert.equal(notSentText("chip sumiu"), "não enviado: chip sumiu");
});

test("gateDecision: freio global e pausa do cliente seguram sem gastar", () => {
  assert.equal(gateDecision({ ...base, globalDisabled: true }).action, "HOLD");
  assert.equal(gateDecision({ ...base, clientPaused: true }).action, "HOLD");
  // freio vale mesmo sem gateway (não vira NOT_SENT antes de soltar)
  assert.equal(gateDecision({ ...base, clientPaused: true, gatewayReady: false }).action, "HOLD");
});

test("gateDecision: opt-out pula, quarentena e desconectado seguram, chip ausente para", () => {
  assert.equal(gateDecision({ ...base, optedOut: true }).action, "SKIP");
  assert.equal(gateDecision({ ...base, instance: { status: "QUARANTINED" } }).action, "HOLD");
  assert.equal(gateDecision({ ...base, instance: { status: "DISCONNECTED" } }).action, "HOLD");
  assert.equal(gateDecision({ ...base, instance: null }).action, "NOT_SENT");
  assert.equal(gateDecision({ ...base, instanceKey: null, instance: null }).action, "NOT_SENT");
});

test("gateDecision: janela 08h–21h só para envio automático; segurar além da validade vira NOT_SENT", () => {
  const night = { ...base, now: at("2026-11-21T01:00:00Z"), expiresAt: at("2026-11-21T20:00:00Z") }; // 22h BRT
  const v = gateDecision(night);
  assert.equal(v.action, "HOLD");
  assert.equal((v as { until: Date }).until.toISOString(), "2026-11-21T11:05:00.000Z"); // 08:05 BRT
  assert.equal(gateDecision({ ...night, automatic: false }).action, "SEND");
  assert.equal(gateDecision({ ...night, expiresAt: at("2026-11-21T03:00:00Z") }).action, "NOT_SENT");
  assert.equal(gateDecision({ ...base, now: at("2026-11-21T00:00:00Z") }).action, "NOT_SENT"); // já expirou
});

test("horário BRT: janela, próxima abertura, meia-noite e início do dia", () => {
  assert.equal(isWithinSendingHours(at("2026-11-20T10:59:00Z")), false); // 07:59
  assert.equal(isWithinSendingHours(at("2026-11-20T11:00:00Z")), true); // 08:00
  assert.equal(isWithinSendingHours(at("2026-11-20T23:59:00Z")), true); // 20:59
  assert.equal(isWithinSendingHours(at("2026-11-21T00:00:00Z")), false); // 21:00
  assert.equal(nextSendingWindow(at("2026-11-20T09:00:00Z")).toISOString(), "2026-11-20T11:05:00.000Z"); // 06h → hoje
  assert.equal(nextBrtMidnight(at("2026-11-21T01:00:00Z")).toISOString(), "2026-11-21T03:00:00.000Z"); // 22h BRT do dia 20
  assert.equal(brtDayStart(at("2026-11-21T01:00:00Z")).toISOString(), "2026-11-20T03:00:00.000Z");
});

test("jitter nunca fica abaixo do mínimo de 15 s", () => {
  assert.ok(MIN_INTERVAL_S >= 15);
  for (let i = 0; i < 200; i++) {
    const j = jitterSeconds();
    assert.ok(j >= 15 && j <= 45, String(j));
  }
  const seq = [1e-9, 0.5]; // z muito negativo → trava no mínimo
  assert.equal(jitterSeconds(15, 45, () => seq.shift()!), 15);
});

test("renderText: {nome} e spintax", () => {
  assert.equal(renderText("Oi {nome}!", "Maria Souza"), "Oi Maria!");
  assert.equal(renderText("{Olá|Oi}, tudo?", null, () => 0), "Olá, tudo?");
  assert.equal(renderText("{Olá|Oi}, tudo?", null, () => 0.99), "Oi, tudo?");
  assert.equal(renderText("sem {chaves} de spintax"), "sem {chaves} de spintax");
});

test("phoneVariants cobre E.164, só dígitos e sem DDI", () => {
  const v = phoneVariants("+55 (64) 99624-6234");
  for (const x of ["5564996246234", "+5564996246234", "64996246234", "+64996246234"]) assert.ok(v.includes(x), x);
  assert.ok(phoneVariants("64996246234").includes("+5564996246234"));
  assert.deepEqual(phoneVariants("123"), []);
});

test("config do gateway: painel tem prioridade; sem painel, Evolution do ambiente; senão nada", () => {
  assert.equal(resolveGatewayConfig(undefined, {}), null);
  assert.equal(resolveGatewayConfig({ provider: "evogo", url: "http://grupos_evogo:8080", token: "" }, {}), null);
  assert.deepEqual(resolveGatewayConfig({ provider: "evogo", url: "http://grupos_evogo:8080/", token: "t" }, { url: "http://evo", key: "k" }), {
    provider: "evogo", url: "http://grupos_evogo:8080", token: "t",
  });
  assert.deepEqual(resolveGatewayConfig(undefined, { url: "http://evo:8080", key: "k" }), { provider: "evolution", url: "http://evo:8080", token: "k" });
  assert.equal(parseGatewayConfig({ provider: "x" }).provider, "evogo");
  assert.equal(gatewayNumber("+55 (11) 99999-0000"), "5511999990000");
  assert.equal(gatewayNumber("120363012345678901@g.us"), "120363012345678901@g.us");
});

test("adaptador EvoGo: POST /send/text com apikey; grupos não suportados", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fake = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ data: { key: { id: "ABC" } } }), { status: 200 });
  }) as unknown as typeof fetch;
  const gw = createGateway({ provider: "evogo", url: "http://evogo", token: "tok" }, fake);
  const r = await gw.sendText("chip", "+55 11 99999-0000", "oi");
  assert.equal(r.providerMessageId, "ABC");
  assert.equal(calls[0].url, "http://evogo/send/text");
  assert.equal((calls[0].init.headers as Record<string, string>).apikey, "tok");
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), { number: "5511999990000", text: "oi" });
  await assert.rejects(gw.createGroup("chip", "G", ""), GatewayUnsupportedError);
});

test("adaptador Evolution: envio por instância e erro HTTP vira exceção", async () => {
  const fake = (async (url: string) =>
    url.includes("sendText") ? new Response("{\"key\":{\"id\":\"X1\"}}", { status: 201 }) : new Response("boom", { status: 500 })) as unknown as typeof fetch;
  const gw = createGateway({ provider: "evolution", url: "http://evo", token: "k" }, fake);
  assert.equal((await gw.sendText("inst 1", "5511999990000", "oi")).providerMessageId, "X1");
  await assert.rejects(gw.updateGroup("inst", "1203630123456789@g.us", { kind: "announce", value: true }), /Evolution 500/);
});

test("failureOutcome: espera 1, 5, 15 min; depois FAILED; sem suporte = NOT_SENT", () => {
  assert.equal(failureOutcome(1, new Error("x")).retryInMs, 60_000);
  assert.equal(failureOutcome(3, new Error("x")).retryInMs, 15 * 60_000);
  assert.equal(failureOutcome(MAX_ATTEMPTS, new Error("x")).status, "FAILED");
  assert.equal(failureOutcome(1, new GatewayUnsupportedError("não")).status, "NOT_SENT");
});

test("opt-out acha o lead gravado sem o 9 (e com o 9) pelo número escrito do outro jeito", async () => {
  const gravados = ["+551199998888"];
  const antes = Object.getOwnPropertyDescriptor(prisma, "lead");
  const falso = {
    findFirst: async (a: any) => (a.where.phone.in.some((p: string) => gravados.includes(p)) ? { id: "l1" } : null),
    findMany: async (a: any) => a.where.phone.in.filter((p: string) => gravados.includes(p)).map((phone: string) => ({ phone })),
  };
  Object.defineProperty(prisma, "lead", { value: falso, configurable: true });
  try {
    assert.equal(await isOptedOut("c1", "+55 11 99999-8888"), true);
    assert.equal(await isOptedOut("c1", "551199998888"), true);
    assert.equal(await isOptedOut("c1", "+55 11 98888-0000"), false);
    assert.deepEqual([...(await optedOutSet("c1", ["+55 11 99999-8888", "11 98888-0000"]))], ["5511999998888"]);
  } finally {
    if (antes) Object.defineProperty(prisma, "lead", antes);
    else delete (prisma as any).lead;
  }
});

test("descadastro em contact_suppressions: chave desligada não consulta; ligada segura com e sem o 9", async () => {
  const { contactHash } = await import("../channels/suppressions.js");
  const antesKey = process.env.APP_ENCRYPTION_KEY;
  const antesChave = process.env.WHATSAPP_SUPPRESSIONS_ENABLED;
  process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
  const suprimido = contactHash("whatsapp", "5511999998888");
  let raw = 0;
  const falsos: Record<string, unknown> = {
    lead: { findFirst: async () => null, findMany: async () => [] },
    $queryRaw: async (q: TemplateStringsArray, ...v: unknown[]) => {
      raw++;
      const sql = q.join("?");
      if (sql.includes("FROM clients")) return [{ organization_id: "o1" }];
      const hashes = v.find(Array.isArray) as string[];
      return hashes.filter((h) => h === suprimido).map((contact_hash) => ({ contact_hash }));
    },
  };
  const antes = Object.fromEntries(Object.keys(falsos).map((k) => [k, Object.getOwnPropertyDescriptor(prisma, k)]));
  for (const [k, value] of Object.entries(falsos)) Object.defineProperty(prisma, k, { value, configurable: true });
  try {
    delete process.env.WHATSAPP_SUPPRESSIONS_ENABLED;
    assert.equal(await isOptedOut("c1", "+55 11 99999-8888"), false);
    assert.equal((await optedOutSet("c1", ["+55 11 99999-8888"])).size, 0);
    assert.equal(raw, 0);

    process.env.WHATSAPP_SUPPRESSIONS_ENABLED = "1";
    assert.equal(await isOptedOut("c1", "+55 11 99999-8888"), true);
    assert.equal(await isOptedOut("c1", "551199998888"), true);
    assert.equal(await isOptedOut("c1", "+55 11 98888-0000"), false);
    assert.deepEqual([...(await optedOutSet("c1", ["551199998888", "11 98888-0000"]))], ["551199998888"]);

    delete process.env.APP_ENCRYPTION_KEY;
    await assert.rejects(isOptedOut("c1", "+55 11 99999-8888"), /APP_ENCRYPTION_KEY ausente/);
  } finally {
    for (const [k, d] of Object.entries(antes)) {
      if (d) Object.defineProperty(prisma, k, d);
      else delete (prisma as any)[k];
    }
    if (antesKey === undefined) delete process.env.APP_ENCRYPTION_KEY;
    else process.env.APP_ENCRYPTION_KEY = antesKey;
    if (antesChave === undefined) delete process.env.WHATSAPP_SUPPRESSIONS_ENABLED;
    else process.env.WHATSAPP_SUPPRESSIONS_ENABLED = antesChave;
  }
});

test("respectsSendingHours: só CHAT, LAUNCH_INBOX e LEAD_NOTIFY ficam sem janela; tipo desconhecido tem janela", () => {
  assert.equal(respectsSendingHours("CHAT"), false);
  assert.equal(respectsSendingHours("LEAD_NOTIFY"), false);
  assert.equal(respectsSendingHours("LAUNCH_INBOX"), false);
  assert.equal(respectsSendingHours("LAUNCH_MESSAGE"), true);
  assert.equal(respectsSendingHours("CRM_BROADCAST"), true);
  assert.equal(respectsSendingHours("TIPO_NOVO"), true);
});

test("varredura: todo sourceType gravado no código está na tabela, e a tabela não tem tipo que ninguém grava", async () => {
  const { readdirSync, readFileSync } = await import("node:fs");
  const { join, dirname } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const files: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".ts") && !e.name.endsWith(".test.ts")) files.push(p);
    }
  };
  walk(srcDir);
  const found = new Set<string>();
  for (const f of files) {
    const txt = readFileSync(f, "utf8");
    for (const m of txt.matchAll(/sourceType:\s*"([A-Z_]+)"/g)) found.add(m[1]);
  }
  const bc = readFileSync(join(srcDir, "modules", "crm", "crm.broadcasts.ts"), "utf8").match(/BROADCAST_SOURCE\s*=\s*"([A-Z_]+)"/);
  assert.ok(bc, "BROADCAST_SOURCE não encontrado");
  found.add(bc[1]);
  const ln = readFileSync(join(srcDir, "modules", "notifications", "leadNotify.outbox.ts"), "utf8").match(/LEAD_NOTIFY_SOURCE\s*=\s*"([A-Z_]+)"/);
  assert.ok(ln, "LEAD_NOTIFY_SOURCE não encontrado");
  found.add(ln[1]);
  const ut = readFileSync(join(srcDir, "modules", "whatsapp", "utilityTemplateOutbox.ts"), "utf8").match(/UTILITY_TEMPLATE_SOURCE\s*=\s*"([A-Z_]+)"/);
  assert.ok(ut, "UTILITY_TEMPLATE_SOURCE não encontrado");
  found.add(ut[1]);
  // 1.10b-1: pergunta e confirmação do descadastro gravam por SQL cru
  const dc = readFileSync(join(srcDir, "modules", "whatsapp", "descadastroConfirmacao.ts"), "utf8");
  for (const nome of ["SOURCE_PERGUNTA", "SOURCE_PRONTO"]) {
    const m = dc.match(new RegExp(`${nome}\\s*=\\s*"([A-Z_]+)"`));
    assert.ok(m, `${nome} não encontrado`);
    found.add(m[1]);
  }
  // 6.8/2: resposta da IA aprovada grava pela constante SOURCE_IA
  const ia = readFileSync(join(srcDir, "modules", "ai", "whatsappReply.ts"), "utf8").match(/SOURCE_IA\s*=\s*"([A-Z_]+)"/);
  assert.ok(ia, "SOURCE_IA não encontrado");
  found.add(ia[1]);
  const table = Object.keys(SENDING_HOURS_BY_SOURCE).sort();
  assert.deepEqual([...found].sort(), table);
});

test("1B.10 janela oficial fecha dez minutos antes das 24 horas", async () => {
  const { gateDecision } = await import("./sendGate.js");
  const inbound = new Date("2026-12-10T12:00:00Z");
  const base = { expiresAt: new Date("2026-12-13T00:00:00Z"), globalDisabled: false, clientPaused: false, gatewayReady: true, instance: { status: "CONNECTED" }, instanceKey: "x", optedOut: false, automatic: false };
  for (const [minutes, expected] of [[1429, "SEND"], [1430, "NOT_SENT"], [1439, "NOT_SENT"], [1440, "NOT_SENT"], [1450, "NOT_SENT"]] as const) {
    assert.equal(gateDecision({ ...base, now: new Date(inbound.getTime() + minutes * 60_000), officialWindow: { lastInboundAt: inbound } }).action, expected);
  }
  assert.equal(gateDecision({ ...base, now: inbound, officialWindow: { lastInboundAt: null } }).action, "NOT_SENT");
  assert.equal(gateDecision({ ...base, now: new Date(inbound.getTime() + 25 * 3600_000) }).action, "SEND");
});
