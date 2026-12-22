/**
 * 6.8/1: portão da sugestão da IA no WhatsApp, sem banco. Cada motivo, a janela no limite, número protegido,
 * aprovação humana no envio e o único escritor de sender AI.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  JANELA_MS, MARGEM_JANELA_MS, TIPO_WHATSAPP, janelaAberta, numeroProtegido, podeEnviarSugestaoWhatsapp, podeSugerirWhatsapp,
  whatsappSuggestEnabled, whatsappSuggestPrereqsFaltando, type FatosPortao,
} from "./whatsappPortao.js";

const AGORA = new Date("2026-12-18T15:00:00.000Z");
const H = 3600_000;

function fatos(o: Partial<FatosPortao> = {}): FatosPortao {
  return {
    agora: AGORA,
    chaveLigada: true,
    prereqsFaltando: [],
    clienteStatus: "ATIVO",
    temBase: true,
    telefoneContato: "5511987654321",
    telefoneChip: "5511912340000",
    descadastrado: false,
    sairPendente: false,
    freio: { geral: false, chaveEnvios: false, ia: false, cliente: false, numero: "ok" },
    ultimaDoContatoEm: new Date(AGORA.getTime() - H),
    ...o,
  };
}

const APROVADA = { status: "APPROVED", reviewedById: "u1", type: TIPO_WHATSAPP };

test("tudo certo: pode sugerir e pode enviar a aprovada (ou editada)", () => {
  assert.deepEqual(podeSugerirWhatsapp(fatos()), { ok: true });
  assert.deepEqual(podeEnviarSugestaoWhatsapp(fatos(), APROVADA), { ok: true });
  assert.deepEqual(podeEnviarSugestaoWhatsapp(fatos(), { ...APROVADA, status: "EDITED" }), { ok: true });
});

test("cada motivo recusa com código e texto", () => {
  const casos: Array<[Partial<FatosPortao>, string]> = [
    [{ chaveLigada: false }, "DISABLED"],
    [{ prereqsFaltando: ["AI_CLIENT_ENABLED"] }, "NOT_READY"],
    [{ clienteStatus: null }, "NOT_FOUND"],
    [{ clienteStatus: "CANCELADO" }, "CANCELADO"],
    [{ telefoneContato: null }, "SEM_CONTATO"],
    [{ telefoneContato: "123" }, "SEM_CONTATO"],
    [{ telefoneContato: "5564992933763" }, "NUMERO_PROTEGIDO"],
    [{ telefoneContato: "+55 11 99999-8640" }, "NUMERO_PROTEGIDO"],
    [{ telefoneChip: "556492933763" }, "NUMERO_PROTEGIDO"],
    [{ telefoneContatoAlt: "6492933763" }, "NUMERO_PROTEGIDO"],
    [{ descadastrado: true }, "DESCADASTRADO"],
    [{ sairPendente: true }, "SAIR_PENDENTE"],
    [{ freio: { geral: true, chaveEnvios: false, ia: false, cliente: false, numero: "ok" } }, "FREIO"],
    [{ freio: { geral: false, chaveEnvios: true, ia: false, cliente: false, numero: "ok" } }, "FREIO"],
    [{ freio: { geral: false, chaveEnvios: false, ia: true, cliente: false, numero: "ok" } }, "FREIO"],
    [{ freio: { geral: false, chaveEnvios: false, ia: false, cliente: true, numero: "ok" } }, "FREIO"],
    [{ freio: { geral: false, chaveEnvios: false, ia: false, cliente: false, numero: "quarentena" } }, "FREIO"],
    [{ freio: { geral: false, chaveEnvios: false, ia: false, cliente: false, numero: "liberado" } }, "FREIO"],
    [{ temBase: false }, "NO_KNOWLEDGE"],
    [{ ultimaDoContatoEm: null }, "FORA_DA_JANELA"],
    [{ ultimaDoContatoEm: new Date(AGORA.getTime() - 30 * H) }, "FORA_DA_JANELA"],
  ];
  const textos = new Set<string>();
  for (const [o, code] of casos) {
    for (const v of [podeSugerirWhatsapp(fatos(o)), podeEnviarSugestaoWhatsapp(fatos(o), APROVADA)]) {
      assert.equal(v.ok, false, code);
      if (v.ok) continue;
      assert.equal(v.code, code);
      assert.ok(v.motivo.length > 10);
      assert.doesNotMatch(v.motivo, /\u2014/, "sem travessão");
      textos.add(v.motivo);
    }
  }
  // freio: cada camada tem texto próprio
  assert.ok(textos.size >= 16);
});

test("fora da janela: soModelo só quando é o único motivo; a lista traz todos na ordem", () => {
  const fora = { ultimaDoContatoEm: new Date(AGORA.getTime() - 25 * H) };
  const so = podeSugerirWhatsapp(fatos(fora));
  assert.equal(so.ok, false);
  if (!so.ok) {
    assert.equal(so.soModelo, true);
    assert.match(so.motivo, /só modelo aprovado/);
  }
  const varios = podeSugerirWhatsapp(fatos({ ...fora, descadastrado: true, chaveLigada: false }));
  assert.equal(varios.ok, false);
  if (!varios.ok) {
    assert.equal(varios.soModelo, false);
    assert.deepEqual(varios.recusas.map((r) => r.code), ["DISABLED", "DESCADASTRADO", "FORA_DA_JANELA"]);
  }
});

test("janela no limite: aberta até 1 ms antes de 24 h menos a margem, fechada no ponto exato", () => {
  const ult = new Date(AGORA.getTime() - (JANELA_MS - MARGEM_JANELA_MS) + 1);
  assert.equal(janelaAberta(ult, AGORA), true);
  assert.equal(janelaAberta(new Date(AGORA.getTime() - (JANELA_MS - MARGEM_JANELA_MS)), AGORA), false);
  assert.equal(janelaAberta(new Date(AGORA.getTime() - JANELA_MS), AGORA), false);
  assert.equal(janelaAberta(AGORA, AGORA), true);
  // hora no futuro (relógio do provedor) não abre janela
  assert.equal(janelaAberta(new Date(AGORA.getTime() + 1), AGORA), false);
  assert.equal(janelaAberta(new Date(Number.NaN), AGORA), false);
  assert.equal(janelaAberta(null, AGORA), false);
  assert.equal(MARGEM_JANELA_MS, 10 * 60_000);
});

test("envio exige aprovação humana do tipo WhatsApp", () => {
  for (const s of [
    { ...APROVADA, status: "PENDING" },
    { ...APROVADA, status: "REJECTED" },
    { ...APROVADA, reviewedById: null },
    { ...APROVADA, type: "INSTAGRAM_COMMENT_REPLY" },
  ]) {
    const v = podeEnviarSugestaoWhatsapp(fatos(), s);
    assert.equal(v.ok, false);
    if (!v.ok) assert.equal(v.code, "NAO_APROVADA");
  }
  // aprovada, mas o contato saiu entre aprovar e enviar
  const v = podeEnviarSugestaoWhatsapp(fatos({ descadastrado: true }), APROVADA);
  assert.equal(v.ok, false);
  if (!v.ok) assert.equal(v.code, "DESCADASTRADO");
});

test("número protegido: finais fixos e lista inteira do ambiente", () => {
  assert.equal(numeroProtegido("556492933763", {}), true);
  assert.equal(numeroProtegido("+55 (64) 9 9999-8640", {}), true);
  assert.equal(numeroProtegido("5511987654321", {}), false);
  assert.equal(numeroProtegido(null, {}), false);
  assert.equal(numeroProtegido("", {}), false);
  const env = { WHATSAPP_NUMEROS_PROTEGIDOS: "5511 98765-4321, 551130001111" };
  assert.equal(numeroProtegido("+5511987654321", env), true);
  // celular gravado sem o nono dígito casa pela chave do contato
  assert.equal(numeroProtegido("551187654321", env), true);
  assert.equal(numeroProtegido("551130001111", env), true);
  assert.equal(numeroProtegido("5511987650000", env), false);
});

test("6.8/3 (B2 das revisões): emissor protegido pelo telefone da conta (oficial sem chip)", () => {
  for (const t of ["5564992933763", "5511912348640"]) {
    const v = podeSugerirWhatsapp(fatos({ telefoneChip: null, telefonesConta: [t] }));
    assert.equal(!v.ok && v.code, "NUMERO_PROTEGIDO", t);
    const fora = podeSugerirWhatsapp(fatos({ telefoneChip: null, telefonesConta: [t], ultimaDoContatoEm: new Date(AGORA.getTime() - 25 * H) }));
    assert.equal(!fora.ok && fora.soModelo, false, "com o emissor protegido, não é só a janela");
  }
  assert.deepEqual(podeSugerirWhatsapp(fatos({ telefoneChip: null, telefonesConta: ["5511955550000"] })), { ok: true });
});

test("chave desligada por padrão e lista de pré-requisitos", () => {
  assert.equal(whatsappSuggestEnabled({}), false);
  assert.equal(whatsappSuggestEnabled({ AI_WHATSAPP_SUGGEST_ENABLED: "true" }), false);
  assert.equal(whatsappSuggestEnabled({ AI_WHATSAPP_SUGGEST_ENABLED: "1" }), true);
  assert.deepEqual(whatsappSuggestPrereqsFaltando({}), [
    "AI_CLIENT_ENABLED", "AI_CONTEXT_ENABLED", "AI_BUDGET_ENABLED", "AI_KNOWLEDGE_CONTEXT_ENABLED", "AI_SUGGESTIONS_REVIEW_ENABLED",
  ]);
  const todas = { AI_CLIENT_ENABLED: "1", AI_CONTEXT_ENABLED: "1", AI_BUDGET_ENABLED: "1", AI_KNOWLEDGE_CONTEXT_ENABLED: "1", AI_SUGGESTIONS_REVIEW_ENABLED: "1" };
  assert.deepEqual(whatsappSuggestPrereqsFaltando(todas), []);
});

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function listTs(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return listTs(p);
    return e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") ? [p] : [];
  });
}

test("só gravarMensagemIa grava sender AI", () => {
  const re = /sender\s*:\s*["'`]AI["'`]|sender\s*=\s*'AI'|'AI'\s*(?:,|\))/g;
  const achados: string[] = [];
  for (const abs of listTs(SRC)) {
    const rel = path.relative(SRC, abs).split(path.sep).join("/");
    for (const _ of fs.readFileSync(abs, "utf8").matchAll(re)) achados.push(rel);
  }
  assert.deepEqual([...new Set(achados)], ["modules/ai/whatsappPortao.store.ts"]);
});

test("chaves documentadas em flags.ts e na RECONSTRUCAO (pula sem docs/)", async (t) => {
  const { OTHER_ENV } = await import("../../config/flags.js");
  assert.ok("AI_WHATSAPP_SUGGEST_ENABLED" in OTHER_ENV);
  assert.ok("WHATSAPP_NUMEROS_PROTEGIDOS" in OTHER_ENV);
  const doc = path.resolve(SRC, "../../docs/RECONSTRUCAO.md");
  const manual = path.resolve(SRC, "../../docs/SQL_MANUAL.md");
  if (!fs.existsSync(doc) || !fs.existsSync(manual)) {
    t.skip("docs/ fora do build");
    return;
  }
  const r = fs.readFileSync(doc, "utf8");
  assert.match(r, /\| `AI_WHATSAPP_SUGGEST_ENABLED` \| não \|/);
  assert.match(r, /\| `WHATSAPP_NUMEROS_PROTEGIDOS` \| não \|/);
  assert.match(fs.readFileSync(manual, "utf8"), /\| chat_messages \| chat_messages_ia_aprovada_chk \| CHECK \|/);
});
