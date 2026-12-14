// Testes dos cenários de carga. Sem rede e sem servidor.
// Rodar: node --test scripts/carga/cenarios.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";

const ARQ = fileURLToPath(new URL("./cenarios/meta-instagram.mjs", import.meta.url));
const SEGREDO = "segredo-de-teste-carga";

async function carregar() {
  return import(pathToFileURL(ARQ).href);
}

function comEnv(vars, fn) {
  const antes = {};
  for (const k of Object.keys(vars)) antes[k] = process.env[k];
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(antes)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test("montar(0): POST no caminho do Instagram, 1000 mudanças e assinatura que confere", async () => {
  const { montar } = await carregar();
  const r = comEnv({ CARGA_META_SECRET: SEGREDO, CARGA_MUDANCAS: undefined }, () => montar(0));
  assert.equal(r.method, "POST");
  assert.equal(r.path, "/api/webhooks/meta/instagram");
  assert.equal(r.headers["content-type"], "application/json");
  const corpo = JSON.parse(r.body);
  assert.equal(corpo.object, "instagram");
  assert.equal(corpo.entry.flatMap((e) => e.changes).length, 1000);
  const esperado = "sha256=" + crypto.createHmac("sha256", SEGREDO).update(r.body).digest("hex");
  assert.equal(r.headers["x-hub-signature-256"], esperado);
});

test("CARGA_MUDANCAS muda o tamanho; valor inválido lança", async () => {
  const { montar } = await carregar();
  const r = comEnv({ CARGA_META_SECRET: SEGREDO, CARGA_MUDANCAS: "7" }, () => montar(0));
  assert.equal(JSON.parse(r.body).entry[0].changes.length, 7);
  for (const ruim of ["0", "abc", "-3", "50001"]) {
    assert.throws(() => comEnv({ CARGA_META_SECRET: SEGREDO, CARGA_MUDANCAS: ruim }, () => montar(0)), /CARGA_MUDANCAS/);
  }
});

test("sem CARGA_META_SECRET, lança", async () => {
  const { montar } = await carregar();
  assert.throws(() => comEnv({ CARGA_META_SECRET: undefined }, () => montar(0)), /CARGA_META_SECRET/);
  assert.throws(() => comEnv({ CARGA_META_SECRET: "" }, () => montar(0)), /CARGA_META_SECRET/);
});

test("dois montar seguidos dão ids diferentes, também com o mesmo i", async () => {
  const { montar } = await carregar();
  const ids = (r) => JSON.parse(r.body).entry.flatMap((e) => e.changes.map((c) => c.value.id));
  const [a, b, c] = comEnv({ CARGA_META_SECRET: SEGREDO, CARGA_MUDANCAS: "50" }, () => [montar(0), montar(1), montar(1)]);
  const todos = [...ids(a), ...ids(b), ...ids(c)];
  assert.equal(new Set(todos).size, todos.length);
});

test("o corpo tem o formato que o webhook aceita e não usa conta real", async () => {
  const { montar } = await carregar();
  const r = comEnv({ CARGA_META_SECRET: SEGREDO, CARGA_MUDANCAS: "20" }, () => montar(3));
  const corpo = JSON.parse(r.body);
  assert.equal(corpo.object, "instagram");
  assert.ok(Array.isArray(corpo.entry) && corpo.entry.length > 0);
  for (const e of corpo.entry) {
    assert.match(String(e.id), /^\d{1,30}$/);
    assert.ok(!String(e.id).startsWith("17841"), "id parecido com conta real do Instagram");
    assert.ok(Number.isFinite(e.time));
    assert.ok(Array.isArray(e.changes) && e.changes.length > 0);
    for (const ch of e.changes) {
      assert.equal(ch.field, "comments");
      assert.match(ch.value.id, /^[\x21-\x7e]{1,512}$/);
      assert.match(String(ch.value.from.id), /^\d{1,30}$/);
    }
  }
});

test("o máximo de mudanças ainda cabe nos 2 MB do webhook", async () => {
  const { montar } = await carregar();
  const r = comEnv({ CARGA_META_SECRET: SEGREDO, CARGA_MUDANCAS: "10000" }, () => montar(0));
  assert.ok(Buffer.byteLength(r.body) < 2 * 1024 * 1024);
  assert.throws(() => comEnv({ CARGA_META_SECRET: SEGREDO, CARGA_MUDANCAS: "10001" }, () => montar(0)), /1 a 10000/);
});

test("1000 mudanças ficam bem abaixo do limite de 2 MB do corpo", async () => {
  const { montar } = await carregar();
  const r = comEnv({ CARGA_META_SECRET: SEGREDO, CARGA_MUDANCAS: undefined }, () => montar(0));
  assert.ok(Buffer.byteLength(r.body) < 2 * 1024 * 1024 * 0.5);
});
