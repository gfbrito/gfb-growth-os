import { test } from "node:test";
import assert from "node:assert/strict";
import {
  META_ERRORS,
  META_ERROR_LIST,
  META_ERROR_MAP_SOURCE,
  META_ERROR_MAP_VERSION,
  UNKNOWN_META_ERROR_MOTIVO,
  UnknownMetaErrorCodeError,
  assertKnownMetaError,
  classifyMetaError,
  lookupMetaError,
  type MetaErrorTipo,
} from "./metaErrors.js";
import { metaFixtures } from "../../test-fixtures/meta/fixtures.js";

const VALID_TIPOS = new Set<MetaErrorTipo>(["temporario", "permanente", "conta", "cobranca"]);

test("mapa tem versão, fonte oficial da Meta, data de leitura e códigos sem duplicata", () => {
  assert.match(META_ERROR_MAP_VERSION, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(META_ERROR_MAP_SOURCE.version, META_ERROR_MAP_VERSION);
  assert.match(META_ERROR_MAP_SOURCE.readDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(META_ERROR_MAP_SOURCE.sourceUrl.startsWith("https://developers.facebook.com/"));
  assert.match(META_ERROR_MAP_SOURCE.graphApiVersion, /^v\d+\.\d+$/);

  const codes = META_ERROR_LIST.map((e) => e.code);
  assert.equal(new Set(codes).size, codes.length, "não pode haver código duplicado");
  assert.equal(Object.keys(META_ERRORS).length, codes.length);
});

test("cobre todos os códigos das fixtures e do plano (131048, 131051, 131052, 131053, 131026, 470, 131047, 190, 131042)", () => {
  // Todos os erros das fixtures da V3.12-p precisam existir no mapa
  for (const fx of Object.values(metaFixtures.apiErrors)) {
    const entry = assertKnownMetaError(fx.body.error.code);
    assert.equal(entry.code, fx.body.error.code);
  }

  // Regras críticas do plano
  const spam = assertKnownMetaError(131048);
  assert.equal(spam.tipo, "conta");
  assert.equal(spam.reenviar, false);
  assert.equal(spam.pausarConta, true);
  assert.equal(spam.abrirTarefa, true);

  const token = assertKnownMetaError(190);
  assert.equal(token.tipo, "conta");
  assert.equal(token.reenviar, false);
  assert.equal(token.pausarConta, true);

  const cobranca = assertKnownMetaError(131042);
  assert.equal(cobranca.tipo, "cobranca");
  assert.equal(cobranca.reenviar, false);
  assert.equal(cobranca.pausarConta, true);

  for (const code of [131051, 131052, 131053, 131026, 470, 131047]) {
    const e = assertKnownMetaError(code);
    assert.equal(e.tipo, "permanente", `tipo de ${code}`);
    assert.equal(e.reenviar, false, `reenviar de ${code}`);
  }

  for (const code of [2, 4, 80007, 130429, 131000, 131016, 131056]) {
    const e = assertKnownMetaError(code);
    assert.equal(e.tipo, "temporario", `tipo de ${code}`);
    assert.equal(e.reenviar, true, `reenviar de ${code}`);
  }
});

test("código desconhecido reprova (nunca cai em reenviar=true e assertKnownMetaError lança)", () => {
  for (const unknown of [999999, 131999, 0, -5, null, undefined, Number.NaN, 131048.5]) {
    assert.equal(lookupMetaError(unknown), null, `lookup de ${String(unknown)}`);
    const classified = classifyMetaError(unknown);
    assert.equal(classified.conhecido, false, `conhecido de ${String(unknown)}`);
    assert.equal(classified.reenviar, false, `desconhecido não pode reenviar (${String(unknown)})`);
    assert.equal(classified.tipo, "permanente");
    assert.equal(classified.abrirTarefa, true);
    assert.equal(classified.motivo, UNKNOWN_META_ERROR_MOTIVO);
    assert.throws(() => assertKnownMetaError(unknown), UnknownMetaErrorCodeError);
  }
});

test("todos os 4 tipos aparecem e todo motivo está em português simples (sem travessão, sem emoji, sem jargão em inglês)", () => {
  const tiposVistos = new Set<MetaErrorTipo>();
  const jargao = /\b(oauth|token|payload|template|webhook|rate limit|timeout)\b/i;

  for (const entry of META_ERROR_LIST) {
    assert.ok(VALID_TIPOS.has(entry.tipo), `tipo inválido em ${entry.code}: ${entry.tipo}`);
    tiposVistos.add(entry.tipo);
    assert.equal(typeof entry.reenviar, "boolean");
    assert.ok(entry.motivo.trim().length >= 15, `motivo curto demais em ${entry.code}`);
    assert.ok(!entry.motivo.includes("—"), `travessão em ${entry.code}`);
    assert.ok(!/\p{L} – \p{L}/u.test(entry.motivo), `en-dash com espaço em ${entry.code}`);
    assert.ok(!/[\u{1F300}-\u{1FAFF}⚠✅❌]/u.test(entry.motivo), `emoji em ${entry.code}`);
    assert.doesNotMatch(entry.motivo, jargao, `jargão em inglês em ${entry.code}: ${entry.motivo}`);
  }

  for (const tipo of VALID_TIPOS) {
    assert.ok(tiposVistos.has(tipo), `falta ao menos um código do tipo ${tipo}`);
  }
  assert.ok(!UNKNOWN_META_ERROR_MOTIVO.includes("—"));
  assert.doesNotMatch(UNKNOWN_META_ERROR_MOTIVO, jargao);
});
