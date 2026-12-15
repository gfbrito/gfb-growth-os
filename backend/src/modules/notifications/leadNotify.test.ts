/**
 * Funções puras do aviso de novo lead (sem banco, sem rede).
 *   cd backend && node --import tsx --test src/modules/notifications/leadNotify.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const {
  questionLines, normalizePhone, formatPhone, formatBrt, humanizeAnswer, humanizeKey, buildWhatsappText, buildEmail, splitList, parseFieldCfg,
  smtpReady, mailFrom, createPacer, notifySkip, notifyOutcome, MAX_AGE_MS, MAX_LAG_MS, leadNotifyHoursEnabled, alertasDoCiclo,
} = await import("./leadNotify.js");

// Lead no formato real do ads_leads (MP Incorporadora)
const lead = {
  name: "Sergio Humberto Martins", email: null, phone: "+5564996246234",
  createdTime: new Date("2026-08-23T10:38:00Z"),
  campaignName: "[GFBDIGITAL] [HOUSING] [INSTFORMS] 200826", adsetName: "[00] - ITUMBIARA ABERTO - PROFUNDO", adName: "AD017 - NA OBRA TELA DIVIDIDA",
  formName: "HOUSING PARANAÍBA - CONDICIONAL", platform: "ig", isOrganic: false,
  fieldData: [
    { name: "full_name", values: ["Sergio Humberto Martins"] },
    { name: "phone_number", values: ["+5564996246234"] },
    { name: "qual_é_a_sua_renda_familiar?", values: ["de_6_a_11_mil_reais_mensais"] },
    { name: "de_onde_vem_a_maior_parte_de_sua_renda?", values: ["autônomo"] },
    { name: "já_possui_outro_imóvel?", values: ["sim"] },
    { name: "qual_estado_civil?", values: ["casado"] },
    { name: "tem_dependentes?", values: ["não"] },
  ],
  formQuestions: ["qual_é_a_sua_renda_familiar?", "de_onde_vem_a_maior_parte_de_sua_renda?", "possui_mais_de_3_anos_de_carteira_assinada?", "já_possui_outro_imóvel?", "qual_estado_civil?", "tem_dependentes?"],
};
const cfg = [
  { key: "qual_é_a_sua_renda_familiar?", emoji: "💰", label: "Renda familiar" },
  { key: "qual_sua_renda_familiar?", emoji: "💰", label: "Renda familiar" },
  { key: "de_onde_vem_a_maior_parte_de_sua_renda?", emoji: "💼", label: "Origem da renda" },
  { key: "possui_mais_de_3_anos_de_carteira_assinada?", emoji: "📄", label: "3+ anos de carteira" },
  { key: "já_possui_outro_imóvel?", emoji: "🏠", label: "Já tem imóvel" },
  { key: "qual_estado_civil?", emoji: "💍", label: "Estado civil" },
  { key: "tem_dependentes?", emoji: "👨‍👩‍👧", label: "Dependentes" },
];

test("mensagem sem emoji (chave ligada)", () => {
  assert.equal(
    buildWhatsappText("MP Incorporadora", lead, cfg, true),
    [
      "*Novo lead: HOUSING PARANAÍBA - CONDICIONAL*",
      "Recebido em 23/08/2026 às 07:38 • Instagram",
      "",
      "Nome: *Sergio Humberto Martins*",
      "Telefone: +55 (64) 99624-6234",
      "",
      "Renda familiar: De 6 a 11 mil reais mensais",
      "Origem da renda: Autônomo",
      "3+ anos de carteira: Não informado",
      "Já tem imóvel: Sim",
      "Estado civil: Casado",
      "Dependentes: Não",
      "",
      "Chamar no WhatsApp: https://wa.me/5564996246234",
      "",
      "Campanha: [GFBDIGITAL] [HOUSING] [INSTFORMS] 200826",
      "Conjunto: [00] - ITUMBIARA ABERTO - PROFUNDO",
      "Anúncio: AD017 - NA OBRA TELA DIVIDIDA",
    ].join("\n")
  );
});

test("padrão: texto sem emoji; LEAD_NOTIFY_TEXT_SEM_EMOJI=0 volta ao antigo, igual ao e-mail", () => {
  const prev = process.env.LEAD_NOTIFY_TEXT_SEM_EMOJI;
  delete process.env.LEAD_NOTIFY_TEXT_SEM_EMOJI;
  try {
    assert.equal(buildWhatsappText("MP Incorporadora", lead, cfg), buildWhatsappText("MP Incorporadora", lead, cfg, true));
    process.env.LEAD_NOTIFY_TEXT_SEM_EMOJI = "0";
    const t = buildWhatsappText("MP Incorporadora", lead, cfg);
    assert.match(t, /^🔔 \*NOVO LEAD — HOUSING PARANAÍBA - CONDICIONAL\*\n🕒 /);
    assert.match(t, /💬 Falar agora: https:\/\/wa\.me\/5564996246234/);
    assert.equal(buildEmail("MP", lead, cfg).text, t.replace(/\*([^*\n]+)\*/g, "$1"));
  } finally {
    if (prev === undefined) delete process.env.LEAD_NOTIFY_TEXT_SEM_EMOJI; else process.env.LEAD_NOTIFY_TEXT_SEM_EMOJI = prev;
  }
});

test("sem configuração: emoji por palavra-chave e rótulo do nome da pergunta", () => {
  assert.deepEqual(questionLines([{ name: "qual_sua_renda_familiar?", values: ["acima_de_11_mil"] }, { name: "email", values: ["a@b.c"] }]), [
    "💰 Qual sua renda familiar: Acima de 11 mil",
  ]);
  // pergunta de outro formulário configurada não aparece como "Não informado"
  assert.equal(questionLines(lead.fieldData, cfg, lead.formQuestions).filter((l) => l.includes("Não informado")).length, 1);
  // escondida
  assert.equal(questionLines(lead.fieldData, [{ key: "tem_dependentes?", hidden: true }]).some((l) => l.includes("dependentes")), false);
});

test("formatação", () => {
  assert.equal(humanizeKey("já_possui_outro_imóvel?"), "Já possui outro imóvel");
  assert.equal(humanizeAnswer("carteira_assinada"), "Carteira assinada");
  assert.equal(humanizeAnswer("Moro em São Paulo_SP centro"), "Moro em São Paulo_SP centro");
  assert.equal(formatPhone("(11) 98888-7777"), "+55 (11) 98888-7777");
  assert.equal(normalizePhone("123"), null);
  assert.equal(formatBrt(new Date("2026-01-05T03:07:00Z")), "05/01/2026 às 00:07");
  assert.deepEqual(splitList("a@x.com, b@x.com;a@x.com\n"), ["a@x.com", "b@x.com"]);
  assert.deepEqual(parseFieldCfg([{ key: " k " }, { key: "" }, null]), [{ key: "k", emoji: "", label: "", hidden: false }]);
});

test("e-mail: formato antigo com emoji, HTML escapado", () => {
  const e = buildEmail("MP", { ...lead, name: "Zé <b>" }, cfg);
  assert.equal(e.subject, "Novo lead: Zé <b> (HOUSING PARANAÍBA - CONDICIONAL)");
  assert.equal(buildEmail("MP", { ...lead, name: null }, cfg).subject, "Novo lead (HOUSING PARANAÍBA - CONDICIONAL)");
  assert.match(e.html, /<strong>Zé &lt;b&gt;<\/strong>/);
  assert.match(e.text, /👤 Zé <b>/);
  assert.match(e.html, /<a href="https:\/\/wa\.me\/5564996246234">/);
});

test("telefone: decide o DDI pelo tamanho (DDD 55 do RS sem DDI ganha 55)", () => {
  assert.equal(normalizePhone("55999998888"), "5555999998888");
  assert.equal(normalizePhone("(55) 99999-8888"), "5555999998888");
  assert.equal(normalizePhone("5533334444"), "555533334444"); // fixo DDD 55
  assert.equal(normalizePhone("5564996246234"), "5564996246234"); // já com DDI
  assert.equal(normalizePhone("+5564996246234"), "5564996246234");
  assert.equal(normalizePhone("(11) 98888-7777"), "5511988887777");
  assert.equal(normalizePhone("+1 415 555 0100"), "14155550100"); // estrangeiro com +
  assert.equal(formatPhone("55999998888"), "+55 (55) 99999-8888");
});

test("SMTP: com usuário, a senha é obrigatória; remetente com nome", () => {
  const base = { host: "smtp.x.com", port: 587, secure: false, user: "", pass: "", from: "avisos@x.com" };
  assert.equal(smtpReady(base), true); // relay sem autenticação
  assert.equal(smtpReady({ ...base, user: "u@x.com" }), false);
  assert.equal(smtpReady({ ...base, user: "u@x.com", pass: "s" }), true);
  assert.equal(smtpReady({ ...base, from: "" }), false);
  assert.deepEqual(mailFrom(base), { name: "GFB Growth OS", address: "avisos@x.com" });
  assert.equal(mailFrom({ ...base, from: "Agência <avisos@x.com>" }), "Agência <avisos@x.com>");
});

test("idade do lead contada pelo synced_at; histórico e fila parada são registrados", () => {
  const now = Date.parse("2026-11-20T12:00:00Z");
  const on = { clientEnabled: true, formEnabled: true };
  // criado há 8 h, mas chegou agora (sync atrasado) → avisa
  assert.equal(notifySkip({ ...on, createdTime: new Date(now - 8 * 3600_000), syncedAt: new Date(now - 60_000) }, now), null);
  // 1ª carga: lead de 10 dias atrás → histórico, com motivo
  const hist = notifySkip({ ...on, createdTime: new Date(now - 10 * 86400_000), syncedAt: new Date(now) }, now);
  assert.match(hist?.error ?? "", /lead antigo/);
  assert.equal(notifySkip({ ...on, createdTime: new Date(now - MAX_LAG_MS + 60_000), syncedAt: new Date(now) }, now), null);
  // parado na fila mais que MAX_AGE_MS desde o sync
  assert.match(notifySkip({ ...on, createdTime: new Date(now - MAX_AGE_MS - 120_000), syncedAt: new Date(now - MAX_AGE_MS - 60_000) }, now)?.error ?? "", /na fila/);
  // aviso desligado: pula sem motivo registrado
  assert.deepEqual(notifySkip({ ...on, clientEnabled: false, createdTime: new Date(now), syncedAt: new Date(now) }, now), { error: null });
  assert.deepEqual(notifySkip({ ...on, formEnabled: false, createdTime: new Date(now), syncedAt: new Date(now) }, now), { error: null });
});

test("limite de 6 h com o horário 08h-21h: a noite não conta; desligado, igual a hoje", () => {
  const on = { clientEnabled: true, formEnabled: true };
  const synced = new Date("2026-11-21T01:00:00Z"); // 22:00 BRT
  const at = (iso: string) => Date.parse(iso);
  const p = { ...on, createdTime: synced, syncedAt: synced };
  // 08:05 BRT: 10 h desde o sync, mas só 5 min desde a abertura
  assert.match(notifySkip(p, at("2026-11-21T11:05:00Z"))?.error ?? "", /na fila/);
  assert.equal(notifySkip(p, at("2026-11-21T11:05:00Z"), true), null);
  // de madrugada não descarta
  assert.equal(notifySkip(p, at("2026-11-21T09:00:00Z"), true), null);
  // 14:01 BRT: 6 h desde as 08:00 → descarta
  assert.match(notifySkip(p, at("2026-11-21T17:01:00Z"), true)?.error ?? "", /na fila/);
  // lead do meio do dia: conta desde o sync, como hoje
  const noon = new Date("2026-11-21T15:00:00Z");
  const q = { ...on, createdTime: noon, syncedAt: noon };
  assert.equal(notifySkip(q, noon.getTime() + MAX_AGE_MS - 60_000, true), null);
  assert.equal(notifySkip(q, noon.getTime() + MAX_AGE_MS - 60_000), null);
});

test("LEAD_NOTIFY_HOURS_ENABLED: só \"1\" liga", () => {
  const saved = process.env.LEAD_NOTIFY_HOURS_ENABLED;
  try {
    delete process.env.LEAD_NOTIFY_HOURS_ENABLED;
    assert.equal(leadNotifyHoursEnabled(), false);
    process.env.LEAD_NOTIFY_HOURS_ENABLED = "true";
    assert.equal(leadNotifyHoursEnabled(), false);
    process.env.LEAD_NOTIFY_HOURS_ENABLED = "1";
    assert.equal(leadNotifyHoursEnabled(), true);
  } finally {
    if (saved === undefined) delete process.env.LEAD_NOTIFY_HOURS_ENABLED;
    else process.env.LEAD_NOTIFY_HOURS_ENABLED = saved;
  }
});

test("resultado: falha total reagenda em 1, 5 e 15 min e para na 4ª; parcial e pulado não reenviam", () => {
  const ch = (o: object = {}) => ({ sent: 0, failed: 0, skipped: null as string | null, ...o });
  const waFail = { app: true, whatsapp: ch({ failed: 1, error: "EvoGo 500: x" }), email: ch({ skipped: "cliente sem e-mail" }) };
  assert.deepEqual(notifyOutcome(waFail, 1), { status: "RETRY", error: "WhatsApp falhou: EvoGo 500: x", done: false, retryInMs: 60_000 });
  assert.equal(notifyOutcome(waFail, 2).retryInMs, 5 * 60_000);
  assert.equal(notifyOutcome(waFail, 3).retryInMs, 15 * 60_000);
  assert.deepEqual(notifyOutcome(waFail, 4), { status: "FAILED", error: "WhatsApp falhou: EvoGo 500: x", done: false, retryInMs: null });
  // e-mail saiu, WhatsApp falhou → parcial (não repete o e-mail)
  const p = notifyOutcome({ app: true, whatsapp: ch({ failed: 1, error: "timeout" }), email: ch({ sent: 2 }) }, 1);
  assert.equal(p.status, "PARTIAL");
  assert.equal(p.done, true);
  // tudo certo
  assert.deepEqual(notifyOutcome({ app: true, whatsapp: ch({ sent: 1 }), email: ch({ skipped: "canal desligado no formulário" }) }, 1), { status: "SENT", error: null, done: true, retryInMs: null });
  // canal sem configuração não é falha, mas fica registrado
  assert.equal(notifyOutcome({ app: true, whatsapp: ch({ skipped: "EvoGo não configurada" }), email: ch({ skipped: "SMTP não configurado" }) }, 1).error, "WhatsApp não enviado: EvoGo não configurada · E-mail não enviado: SMTP não configurado");
});

test("portão do WhatsApp: 10 envios simultâneos saem com ≥ 2 s entre eles", async () => {
  let t = 1_000_000;
  const pace = createPacer(3_000, { now: () => t, sleep: async (ms) => { t += ms; } });
  const at: number[] = [];
  await Promise.all(Array.from({ length: 10 }, () => pace().then(() => at.push(t))));
  assert.equal(at.length, 10);
  for (let i = 1; i < at.length; i++) assert.ok(at[i] - at[i - 1] >= 2_000, `intervalo ${at[i] - at[i - 1]} ms`);
  assert.equal(at[0], 1_000_000); // o primeiro não espera
});

test("avisoLogFields: email vira mail (o redact apagaria `email`) e whatsapp fica", async () => {
  const { avisoLogFields } = await import("./leadNotify.js");
  const r = { app: true, whatsapp: { sent: 1, failed: 0, skipped: null }, email: { sent: 0, failed: 1, skipped: null, error: "x" } };
  const out = avisoLogFields({ leadId: "l1" }, r) as Record<string, unknown>;
  assert.ok(!("email" in out));
  assert.deepEqual(out.mail, r.email);
  assert.deepEqual(out.whatsapp, r.whatsapp);
  assert.equal(out.leadId, "l1");
});

test("alertasDoCiclo: expirado só com a chave; falhou como hoje", () => {
  const zero = { sent: 0, partial: 0, retry: 0, failed: 0, skipped: 0, held: 0, expired: 0 };
  const on = alertasDoCiclo({ ...zero, expired: 2, skipped: 2 }, { expiradoLigado: true });
  assert.equal(on.length, 1);
  assert.equal(on[0].chave, "lead-notify-expired");
  assert.match(on[0].texto, /^2 lead\(s\) passaram de 6 h/);
  assert.deepEqual(alertasDoCiclo({ ...zero, expired: 2 }, { expiradoLigado: false }), []);
  assert.deepEqual(alertasDoCiclo({ ...zero, expired: 0 }, { expiradoLigado: true }), []);
  assert.deepEqual(alertasDoCiclo({ ...zero, failed: 1 }, { expiradoLigado: false }), [{
    chave: "lead-notify-failed",
    texto: "1 aviso(s) de novo lead falharam em todas as tentativas (status FAILED). Veja a tela Leads do Tráfego e os canais em Avisos de leads.",
  }]);
});

test("notifySkip: só o descarte de 6 h traz expired", () => {
  const now = Date.now();
  const on = { clientEnabled: true, formEnabled: true };
  const r = notifySkip({ ...on, createdTime: new Date(now - MAX_AGE_MS - 120_000), syncedAt: new Date(now - MAX_AGE_MS - 60_000) }, now);
  assert.equal(r?.expired, true);
  assert.equal(notifySkip({ ...on, createdTime: new Date(now - 10 * 86400_000), syncedAt: new Date(now) }, now)?.expired, undefined);
});
