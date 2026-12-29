/**
 * GT.6a: registrarEvento() e a redaction por allowlist (governance/eventos.ts). Sem banco: o `tx` é falso e
 * guarda os valores que iriam para o INSERT.
 *   cd backend && node --import tsx --test src/modules/governance/eventos.test.ts
 */
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { EventoSensivel, TrilhaDb } from "./eventos.js";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
process.env.NODE_ENV ||= "test";
const { redigir, registrarEvento, trilhaPersistenteLigada, alvoMeta, alvoStatus, TrilhaInvalidaError, redigirTexto, motivoGravavel, MOTIVOS } = await import("./eventos.js");

const ORIGINAL = process.env.GOV_AUDIT_PERSIST_ENABLED;
afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.GOV_AUDIT_PERSIST_ENABLED;
  else process.env.GOV_AUDIT_PERSIST_ENABLED = ORIGINAL;
});

/** Padrões que nunca podem aparecer gravados (mesma ideia do T-04-4). */
const SEGREDOS = [
  /EAA[A-Za-z0-9]{10,}/, // token da Meta
  /access_token/i,
  /[\w.+-]+@[\w-]+\.[\w.]+/, // e-mail
  /\+?55\s?\(?\d{2}\)?\s?9?\d{4}-?\d{4}/, // telefone BR
  /senha|password|secret|segredo/i,
  /Campanha da Maria/, // nome livre
];

function fakeTx() {
  const chamadas: Array<{ sql: string; valores: unknown[] }> = [];
  const tx = {
    $queryRaw: (q: TemplateStringsArray, ...valores: unknown[]) => {
      chamadas.push({ sql: q.join("?"), valores });
      return Promise.resolve([{ id: 42n }]);
    },
  } as unknown as TrilhaDb;
  return { tx, chamadas };
}

const SUJO = {
  conta: "act_123456",
  nivel: "campanha",
  id: "1203",
  de: "ACTIVE",
  para: "PAUSED",
  efetivo: "PAUSED",
  nome: "Campanha da Maria",
  token: "EAABsbCS1iHgBAKZCZBabcdefghijkl",
  access_token: "EAAxyz1234567890",
  email: "maria@exemplo.com.br",
  telefone: "+55 11 98765-4321",
  senha: "segredo123",
  custoMeta: 12.5,
};

const evento = (o: Partial<EventoSensivel> = {}): EventoSensivel => ({
  kind: "campanha_status",
  organizationId: "org1",
  clientId: "cli1",
  actorUserId: "u1",
  actorRole: "GESTOR",
  target: alvoStatus("campanha", "1203"),
  before: SUJO,
  after: SUJO,
  result: "solicitado",
  requestId: "abc123",
  ...o,
});

test("chave desligada por padrão; só \"1\" liga", () => {
  delete process.env.GOV_AUDIT_PERSIST_ENABLED;
  assert.equal(trilhaPersistenteLigada(), false);
  process.env.GOV_AUDIT_PERSIST_ENABLED = "true";
  assert.equal(trilhaPersistenteLigada(), false);
  process.env.GOV_AUDIT_PERSIST_ENABLED = "1";
  assert.equal(trilhaPersistenteLigada(), true);
});

test("redaction campanha_status: só nivel, id, de, para, efetivo, conta (allowlist)", () => {
  assert.deepEqual(redigir("campanha_status", SUJO), { conta: "act_123456", nivel: "campanha", id: "1203", de: "ACTIVE", para: "PAUSED", efetivo: "PAUSED" });
});

test("redaction meta: só os números da meta, o tipo, o reset e a conta", () => {
  const r = redigir("meta", { ...SUJO, tipoResultado: "leads", verbaMes: 3000, metaResultadosMes: null, reset: true, outro: { token: "EAAx" } });
  assert.deepEqual(r, { conta: "act_123456", reset: true, tipoResultado: "leads", custoMeta: 12.5, verbaMes: 3000, metaResultadosMes: null });
});

test("redaction descarta valor fora do formato mesmo em chave permitida", () => {
  const r = redigir("campanha_status", { id: "maria@exemplo.com", de: "EAAB token", para: "paused", nivel: "outro", conta: "act_1; DROP" });
  assert.deepEqual(r, {});
  assert.deepEqual(redigir("meta", { tipoResultado: "Leads da Maria 11987654321", custoMeta: "EAA123", verbaMes: Infinity }), {});
  assert.equal(redigir("meta", null), null);
  assert.equal(redigir("meta", ["x"] as unknown as Record<string, unknown>), null);
});

test("desligada: não grava e devolve null", async () => {
  delete process.env.GOV_AUDIT_PERSIST_ENABLED;
  const { tx, chamadas } = fakeTx();
  assert.equal(await registrarEvento(tx, evento()), null);
  assert.equal(chamadas.length, 0);
});

test("ligada: grava colunas da GT.5 e before/after redigidos; nenhum segredo nem dado pessoal em claro", async () => {
  process.env.GOV_AUDIT_PERSIST_ENABLED = "1";
  const { tx, chamadas } = fakeTx();
  assert.equal(await registrarEvento(tx, evento()), 42n);
  assert.equal(chamadas.length, 1);
  assert.match(chamadas[0].sql, /INSERT INTO governance_events/);
  assert.match(chamadas[0].sql, /result, request_id, actor_role/);
  const [org, cli, ator, kind, target, before, after, motivo, result, reqId, papel] = chamadas[0].valores;
  assert.deepEqual([org, cli, ator, kind, target, motivo, result, reqId, papel], ["org1", "cli1", "u1", "campanha_status", "trafego_status:campanha:1203", null, "solicitado", "abc123", "GESTOR"]);
  const gravado = JSON.stringify(chamadas[0].valores);
  for (const re of SEGREDOS) assert.doesNotMatch(gravado, re, `vazou ${re}`);
  assert.deepEqual(JSON.parse(String(before)), JSON.parse(String(after)));
});

test("ligada: recusa evento sem organização, kind fora, result fora e target fora do padrão", async () => {
  process.env.GOV_AUDIT_PERSIST_ENABLED = "1";
  const { tx, chamadas } = fakeTx();
  await assert.rejects(registrarEvento(tx, evento({ organizationId: null })), TrilhaInvalidaError);
  await assert.rejects(registrarEvento(tx, evento({ kind: "pausa" as never })), TrilhaInvalidaError);
  await assert.rejects(registrarEvento(tx, evento({ result: "talvez" as never })), TrilhaInvalidaError);
  // target sem prefixo próprio colidiria com leitores que filtram só por target (igConnection, descadastro)
  await assert.rejects(registrarEvento(tx, evento({ target: "contact_suppression:x" })), TrilhaInvalidaError);
  await assert.rejects(registrarEvento(tx, evento({ target: "clxyz123flow" })), TrilhaInvalidaError);
  assert.equal(chamadas.length, 0);
});

test("ligada: request_id e papel fora do formato viram null; motivo vazio vira null", async () => {
  process.env.GOV_AUDIT_PERSIST_ENABLED = "1";
  const { tx, chamadas } = fakeTx();
  await registrarEvento(tx, evento({ requestId: "a\nb", actorRole: "gestor; drop", motivo: "   " }));
  const v = chamadas[0].valores;
  assert.equal(v[7], null);
  assert.equal(v[9], null);
  assert.equal(v[10], null);
  await registrarEvento(tx, evento({ actorRole: "GESTOR:SUBSTITUTO", motivo: " pausa_manual " }));
  assert.equal(chamadas[1].valores[10], "GESTOR:SUBSTITUTO");
  assert.equal(chamadas[1].valores[7], "pausa_manual");
});

test("targets novos não colidem com os padrões lidos por igConnection e descadastroConfirmacao", () => {
  for (const t of [alvoMeta("act_123"), alvoStatus("conjunto", "999")]) {
    assert.ok(!t.startsWith("contact_suppression:"));
    assert.ok(!t.startsWith("qr_risco:"));
    assert.ok(!t.startsWith("whatsapp_conexao:"));
    assert.match(t, /^trafego_(meta|status):/);
  }
});

// ---------------------------------------------------------------------------
// rev1: motivo em lista fechada nos kinds novos e redaction de texto livre
// ---------------------------------------------------------------------------
const MOTIVO_REVISOR = "Campanha da Maria; maria@exemplo.invalid; +55 11 98765-4321; access_token=EAABEXEMPLO1234567890";

test("rev1: motivo livre do revisor não entra em meta nem em campanha_status (vira null)", async () => {
  process.env.GOV_AUDIT_PERSIST_ENABLED = "1";
  const { tx, chamadas } = fakeTx();
  await registrarEvento(tx, evento({
    kind: "meta", target: alvoMeta("act_123456"),
    before: { email: "maria@exemplo.invalid" }, after: { token: "EAABEXEMPLO1234567890" }, motivo: MOTIVO_REVISOR,
  }));
  await registrarEvento(tx, evento({ motivo: MOTIVO_REVISOR }));
  for (const c of chamadas) {
    assert.equal(c.valores[7], null);
    const gravado = JSON.stringify(c.valores);
    assert.doesNotMatch(gravado, /Maria|exemplo\.invalid|98765|EAAB|access_token/);
  }
});

test("rev1: motivos da lista fechada passam; fora da lista (mesmo parecido) não", () => {
  assert.equal(motivoGravavel("meta", "reset"), "reset");
  assert.equal(motivoGravavel("meta", " ajuste_meta "), "ajuste_meta");
  assert.equal(motivoGravavel("campanha_status", "pausa_manual"), "pausa_manual");
  assert.equal(motivoGravavel("campanha_status", "ativacao_manual"), "ativacao_manual");
  assert.equal(motivoGravavel("campanha_status", "reset"), null);
  assert.equal(motivoGravavel("meta", "pausa_manual"), null);
  assert.equal(motivoGravavel("meta", "reset da Maria"), null);
  assert.equal(motivoGravavel("meta", "RESET"), null);
  assert.equal(motivoGravavel("meta", null), null);
  assert.equal(motivoGravavel("meta", "   "), null);
  assert.deepEqual(Object.keys(MOTIVOS).sort(), ["atribuicao", "campanha_status", "meta"]);
});

test("rev1: redigirTexto remove e-mail, telefone BR/E.164, token, Bearer, JWT e URL com query", () => {
  const casos: Array<[string, RegExp]> = [
    [MOTIVO_REVISOR, /maria@|98765|EAAB|access_token=/],
    ["contato: Joao.Silva+x@empresa.com.br", /@/],
    ["ligar 11987654321 hoje", /11987654321/],
    ["fixo (11) 3456-7890", /3456/],
    ["cel +55 (21) 9 8765-4321", /8765/],
    ["us +14155552671", /4155552671/],
    ["tel 21.98765.4321", /98765/],
    ["token EAAGm0PX4ZCpsBAJZBxyz123", /EAAG/],
    ["Authorization: Bearer abc.def-123_xyz", /abc\.def/],
    ["jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJh", /eyJ/],
    ["veja https://graph.facebook.com/v19.0/me?access_token=abc&x=1", /graph\.facebook|abc/],
    ["senha=hunter2 e secret: s3cr3t", /hunter2|s3cr3t/],
    ["TOKEN = qwerty123", /qwerty/],
  ];
  for (const [entrada, proibido] of casos) {
    const r = redigirTexto(entrada);
    assert.doesNotMatch(r, proibido, `${entrada} -> ${r}`);
    assert.match(r, /\[removido\]/, entrada);
  }
  // texto sem dado sensível fica como está
  assert.equal(redigirTexto("pedido do cliente na reunião de segunda"), "pedido do cliente na reunião de segunda");
  assert.equal(redigirTexto("https://exemplo.com/pagina"), "https://exemplo.com/pagina");
});

test("rev1: kind futuro sem lista fechada passa pela redaction de texto (contrato de motivoGravavel)", () => {
  const r = motivoGravavel("politica", MOTIVO_REVISOR);
  assert.ok(r);
  assert.doesNotMatch(r!, /maria@|98765|EAAB|access_token=/);
  assert.match(r!, /\[removido\]/);
  assert.ok(motivoGravavel("politica", "x".repeat(900))!.length <= 500);
});

test("rev1: os 5 kinds antigos continuam fora do helper (seus escritores gravam por SQL próprio)", async () => {
  process.env.GOV_AUDIT_PERSIST_ENABLED = "1";
  const { tx, chamadas } = fakeTx();
  for (const kind of ["switch", "teto", "fluxo", "pausa", "aprovacao"]) {
    await assert.rejects(registrarEvento(tx, evento({ kind: kind as never, motivo: "motivo antigo" })), TrilhaInvalidaError);
  }
  assert.equal(chamadas.length, 0);
});

// GT.8: kind atribuicao (motivo em lista fechada, alvo `atribuicao:<cliente>`, allowlist de ids/papel/vigência/módulos)
test("GT.8: atribuicao grava só ids, papel, vigência e módulos; motivo da lista fechada; alvo próprio", async () => {
  process.env.GOV_AUDIT_PERSIST_ENABLED = "1";
  const { alvoAtribuicao } = await import("./eventos.js");
  const { tx, chamadas } = fakeTx();
  await registrarEvento(tx, evento({
    kind: "atribuicao",
    target: alvoAtribuicao("cli-abc_1"),
    motivo: "transferencia_carteira",
    result: "ok",
    before: { assignmentId: "ga_1", role: "TITULAR", userId: "u-1", validFrom: "2027-01-04T11:00:00.000Z", validUntil: null },
    after: {
      operacao: "transferir", assignmentId: "ga_2", encerradaId: "ga_1", role: "TITULAR", userId: "u-2",
      validFrom: "2027-01-06T11:00:00.000Z", validUntil: null, modules: ["traffic", "organic:reels"],
      nome: "Maria da Silva", email: "maria@exemplo.com.br", motivoLivre: "ligar 11987654321", role2: "x",
    },
  }));
  const v = chamadas[0].valores;
  assert.equal(v[3], "atribuicao");
  assert.equal(v[4], "atribuicao:cli-abc_1");
  assert.equal(v[7], "transferencia_carteira");
  assert.deepEqual(JSON.parse(String(v[6])), {
    operacao: "transferir", assignmentId: "ga_2", encerradaId: "ga_1", role: "TITULAR", userId: "u-2",
    validFrom: "2027-01-06T11:00:00.000Z", validUntil: null, modules: ["traffic", "organic:reels"],
  });
  const gravado = JSON.stringify(v);
  for (const re of SEGREDOS) assert.doesNotMatch(gravado, re, `vazou ${re}`);
  assert.doesNotMatch(gravado, /Maria|11987654321/);
});

test("GT.8: atribuicao recusa motivo fora da lista (obrigatório) e alvo fora do padrão", async () => {
  process.env.GOV_AUDIT_PERSIST_ENABLED = "1";
  const { tx, chamadas } = fakeTx();
  const base = evento({ kind: "atribuicao", target: "atribuicao:cli1", result: "ok", before: null, after: {} });
  await assert.rejects(registrarEvento(tx, { ...base, motivo: "troquei porque a Maria pediu" }), /motivo obrigatório/);
  await assert.rejects(registrarEvento(tx, { ...base, motivo: null }), /motivo obrigatório/);
  await assert.rejects(registrarEvento(tx, { ...base, motivo: "ferias", target: "atribuicao:cli 1" }), /target fora do padrão/);
  await assert.rejects(registrarEvento(tx, { ...base, motivo: "ferias", target: "trafego_meta:a-b" }), /target fora do padrão/);
  assert.equal(chamadas.length, 0);
  assert.equal(motivoGravavel("atribuicao", "ferias"), "ferias");
  assert.equal(motivoGravavel("atribuicao", "reset"), null);
  assert.equal(motivoGravavel("meta", "ferias"), null);
});
