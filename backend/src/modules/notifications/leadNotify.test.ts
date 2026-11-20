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

const { questionLines, normalizePhone, formatPhone, formatBrt, humanizeAnswer, humanizeKey, buildWhatsappText, buildEmail, splitList, parseFieldCfg } =
  await import("./leadNotify.js");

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

test("mensagem igual ao modelo do usuário", () => {
  assert.equal(
    buildWhatsappText("MP Incorporadora", lead, cfg),
    [
      "🔔 *NOVO LEAD — HOUSING PARANAÍBA - CONDICIONAL*",
      "🕒 23/08/2026 às 07:38 • Instagram",
      "",
      "👤 *Sergio Humberto Martins*",
      "📱 +55 (64) 99624-6234",
      "",
      "💰 Renda familiar: De 6 a 11 mil reais mensais",
      "💼 Origem da renda: Autônomo",
      "📄 3+ anos de carteira: Não informado",
      "🏠 Já tem imóvel: Sim",
      "💍 Estado civil: Casado",
      "👨‍👩‍👧 Dependentes: Não",
      "",
      "💬 Falar agora: https://wa.me/5564996246234",
      "━━━━━━━━━━━━━━━",
      "🎯 [GFBDIGITAL] [HOUSING] [INSTFORMS] 200826",
      "👥 [00] - ITUMBIARA ABERTO - PROFUNDO",
      "📣 AD017 - NA OBRA TELA DIVIDIDA",
    ].join("\n")
  );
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

test("e-mail: mesmo conteúdo, HTML escapado", () => {
  const e = buildEmail("MP", { ...lead, name: "Zé <b>" }, cfg);
  assert.equal(e.subject, "Novo lead — HOUSING PARANAÍBA - CONDICIONAL: Zé <b>");
  assert.match(e.html, /<strong>Zé &lt;b&gt;<\/strong>/);
  assert.match(e.text, /👤 Zé <b>/);
  assert.match(e.html, /<a href="https:\/\/wa\.me\/5564996246234">/);
});
