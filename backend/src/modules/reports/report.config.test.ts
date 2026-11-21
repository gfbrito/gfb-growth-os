/**
 * Configuração do relatório: seções, envio e layout do construtor; modelos.
 *   cd backend && node --import tsx --test src/modules/reports/report.config.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
process.env.NODE_ENV ||= "test";

const { defaultConfig, validateConfigInput, validateEnvio, configFromRow, parseLayout, validateTemplateInput, defaultTemplates, secoesDoLayout, notasDoLayout, MAX_BLOCOS, DEFAULT_ENVIO } = await import("./report.config.js");
const { SECOES } = await import("./report.types.js");

test("padrão: todas as seções, sem layout, envio desligado", () => {
  const c = defaultConfig();
  assert.deepEqual(c.secoes_visiveis, SECOES);
  assert.equal(c.layout, null);
  assert.equal(c.envio.ativo, false);
  assert.deepEqual(configFromRow(null), c);
});

test("seções: só conhecidas, ordem canônica, sem repetição", () => {
  const r = validateConfigInput({ secoes_visiveis: ["trafego", "resumo", "trafego"] }, defaultConfig());
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual(r.value.secoes_visiveis, ["resumo", "trafego"]);
  assert.equal(validateConfigInput({ secoes_visiveis: ["xpto"] }, defaultConfig()).ok, false);
  assert.equal(validateConfigInput({ secoes_visiveis: "resumo" }, defaultConfig()).ok, false);
  assert.equal(validateConfigInput(null, defaultConfig()).ok, false);
});

test("envio: dia 1-28, hora 0-23, inteiros", () => {
  const base = defaultConfig().envio;
  for (const dia of [0, 29, 31, 1.5, "5"]) assert.equal(validateEnvio({ dia }, base).ok, false, String(dia));
  for (const hora of [-1, 24, 9.5, "9"]) assert.equal(validateEnvio({ hora }, base).ok, false, String(hora));
  const ok = validateEnvio({ dia: 28, hora: 0 }, base);
  assert.ok(ok.ok);
  if (ok.ok) assert.deepEqual([ok.value.dia, ok.value.hora], [28, 0]);
});

test("envio: telefones normalizados (DDI 55), inválidos e excesso recusados", () => {
  const base = defaultConfig().envio;
  const r = validateEnvio({ whatsapp: ["(64) 99624-6234", "+55 64 99624-6234", "+1 415 555 0100"] }, base);
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual(r.value.whatsapp, ["5564996246234", "14155550100"]);
  assert.equal(validateEnvio({ whatsapp: ["123"] }, base).ok, false);
  assert.equal(validateEnvio({ whatsapp: [5564996246234] }, base).ok, false);
  assert.equal(validateEnvio({ whatsapp: Array.from({ length: 6 }, (_, i) => `649962462${30 + i}`) }, base).ok, false);
});

test("envio: e-mails válidos (minúsculos, sem repetir); inválidos e excesso recusados", () => {
  const base = defaultConfig().envio;
  const r = validateEnvio({ emails: ["Ana@Cliente.com.br", "ana@cliente.com.br"] }, base);
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual(r.value.emails, ["ana@cliente.com.br"]);
  for (const e of ["semarroba", "a@b", "a b@c.com", "x@y.com, z@w.com", "<a@b.com>"]) assert.equal(validateEnvio({ emails: [e] }, base).ok, false, e);
  assert.equal(validateEnvio({ emails: Array.from({ length: 11 }, (_, i) => `a${i}@x.com`) }, base).ok, false);
});

test("envio: ligar exige canal e destino do canal", () => {
  const base = defaultConfig().envio;
  assert.equal(validateEnvio({ ativo: true }, base).ok, false);
  assert.equal(validateEnvio({ ativo: true, canais: ["whatsapp"] }, base).ok, false);
  assert.equal(validateEnvio({ ativo: true, canais: ["email"], emails: ["a@x.com"] }, base).ok, true);
  assert.equal(validateEnvio({ canais: ["sms"] }, base).ok, false);
  assert.equal(validateEnvio({ ativo: "sim" }, base).ok, false);
});

test("PUT parcial mantém o resto e não aceita ultimo_envio_mes de fora", () => {
  const atual = { ...defaultConfig(), envio: { ...DEFAULT_ENVIO, ultimo_envio_mes: "2026-09" } };
  const r = validateConfigInput({ envio: { hora: 7, ultimo_envio_mes: "2030-01" } }, atual);
  assert.ok(r.ok);
  if (r.ok) {
    assert.equal(r.value.envio.hora, 7);
    assert.equal(r.value.envio.dia, DEFAULT_ENVIO.dia);
    assert.equal(r.value.envio.ultimo_envio_mes, "2026-09");
    assert.deepEqual(r.value.secoes_visiveis, SECOES);
  }
});

test("dado gravado ruim vira padrão sem lançar", () => {
  const c = configFromRow({ secoesVisiveis: ["trafego", "lixo"], layout: { versao: 9 }, envio: { ativo: true, dia: 99, hora: "x", canais: ["email", "pombo"] }, ultimoEnvioMes: "2026-10" });
  assert.deepEqual(c.secoes_visiveis, ["trafego"]);
  assert.equal(c.layout, null);
  assert.equal(c.envio.dia, DEFAULT_ENVIO.dia);
  assert.equal(c.envio.hora, DEFAULT_ENVIO.hora);
  assert.deepEqual(c.envio.canais, ["email"]);
  assert.equal(c.envio.ultimo_envio_mes, "2026-10");
});

const bloco = (o: Record<string, unknown>) => ({ id: "a", largura: 4, ...o });

test("layout: blocos válidos são reconstruídos sem campos extras", () => {
  const r = parseLayout({ versao: 1, blocos: [bloco({ tipo: "secao", ref: "trafego", extra: 1 }), bloco({ id: "b", tipo: "texto", texto: "  Olá\r\nmundo ", largura: 2 })] });
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual(r.value.blocos, [{ id: "a", tipo: "secao", ref: "trafego", largura: 4 }, { id: "b", tipo: "texto", texto: "Olá\nmundo", largura: 2 }]);
});

test("layout: refs, tipos, larguras, ids e limites", () => {
  const bad = [
    { versao: 2, blocos: [] },
    { versao: 1 },
    { versao: 1, blocos: [bloco({ tipo: "xpto" })] },
    { versao: 1, blocos: [bloco({ tipo: "secao", ref: "nada" })] },
    { versao: 1, blocos: [bloco({ tipo: "secao", ref: "trafego", largura: 5 })] },
    { versao: 1, blocos: [bloco({ tipo: "metrica", ref: "instagram.x" })] },
    { versao: 1, blocos: [bloco({ tipo: "grafico", ref: "trafego.pizza" })] },
    { versao: 1, blocos: [bloco({ tipo: "tabela", ref: "vendas.diario" })] },
    { versao: 1, blocos: [bloco({ tipo: "nota" })] },
    { versao: 1, blocos: [bloco({ tipo: "funil", ref: "x" })] },
    { versao: 1, blocos: [bloco({ tipo: "titulo" })] },
    { versao: 1, blocos: [bloco({ tipo: "funil", texto: "x" })] },
    { versao: 1, blocos: [bloco({ tipo: "texto", texto: "a".repeat(2001) })] },
    { versao: 1, blocos: [bloco({ tipo: "funil", titulo: "t".repeat(201) })] },
    { versao: 1, blocos: [bloco({ tipo: "funil" }), bloco({ tipo: "metas" })] }, // id repetido
    { versao: 1, blocos: [bloco({ id: "a b", tipo: "funil" })] },
    { versao: 1, blocos: Array.from({ length: MAX_BLOCOS + 1 }, (_, i) => bloco({ id: `b${i}`, tipo: "funil" })) },
  ];
  for (const [i, l] of bad.entries()) assert.equal(parseLayout(l).ok, false, `caso ${i}`);
  const good = [
    bloco({ tipo: "metrica", ref: "trafego.cpl" }),
    bloco({ id: "b", tipo: "nota", ref: "geral" }),
    bloco({ id: "c", tipo: "instagram" }),
    bloco({ id: "d", tipo: "instagram", ref: "17841400000000000" }),
    bloco({ id: "e", tipo: "grafico", ref: "instagram.seguidores" }),
  ];
  assert.equal(parseLayout({ versao: 1, blocos: good }).ok, true);
  assert.equal(parseLayout({ versao: 1, blocos: Array.from({ length: MAX_BLOCOS }, (_, i) => bloco({ id: `b${i}`, tipo: "funil" })) }).ok, true);
});

test("layout → seções e notas que ele usa", () => {
  const r = parseLayout({
    versao: 1,
    blocos: [
      bloco({ tipo: "metrica", ref: "vendas.faturamento" }),
      bloco({ id: "b", tipo: "destaques" }),
      bloco({ id: "c", tipo: "nota", ref: "trafego" }),
      bloco({ id: "d", tipo: "secao", ref: "funil" }),
      bloco({ id: "e", tipo: "titulo", texto: "Oi" }),
    ],
  });
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual([...secoesDoLayout(r.value)].sort(), ["funil", "resumo", "vendas"]);
  assert.deepEqual([...notasDoLayout(r.value)].sort(), ["funil", "trafego"]);
});

test("modelos: nome obrigatório e limitado, layout com bloco; PUT parcial", () => {
  const layout = { versao: 1, blocos: [bloco({ tipo: "funil" })] };
  assert.equal(validateTemplateInput({ nome: "  ", layout }).ok, false);
  assert.equal(validateTemplateInput({ nome: "x".repeat(81), layout }).ok, false);
  assert.equal(validateTemplateInput({ nome: "A", layout: { versao: 1, blocos: [] } }).ok, false);
  assert.equal(validateTemplateInput({ nome: "A", descricao: "d".repeat(301), layout }).ok, false);
  const ok = validateTemplateInput({ nome: "  Meu   modelo ", layout });
  assert.ok(ok.ok);
  if (!ok.ok) return;
  assert.equal(ok.value.nome, "Meu modelo");
  assert.equal(ok.value.descricao, null);
  const up = validateTemplateInput({ descricao: "nova" }, ok.value);
  assert.ok(up.ok);
  if (up.ok) assert.deepEqual([up.value.nome, up.value.descricao, up.value.layout.blocos.length], ["Meu modelo", "nova", 1]);
});

test("modelos iniciais são válidos", () => {
  const ts = defaultTemplates();
  assert.deepEqual(ts.map((t) => t.nome), ["Completo", "Tráfego", "Social", "E-commerce"]);
  for (const t of ts) assert.equal(validateTemplateInput(t).ok, true, t.nome);
});
