import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { deriveIpHashKey, hashIpKeyed, keyedIpHash, resetIpHashKeyForTests } from "./ipHash.js";

const APP_KEY = Buffer.alloc(32, 7).toString("base64");

test("chave: TRACKING_HASH_KEY tem prioridade; senão HKDF da APP_ENCRYPTION_KEY; sem nada, null", () => {
  assert.deepEqual(deriveIpHashKey("segredo", APP_KEY), Buffer.from("segredo"));
  const derived = deriveIpHashKey("", APP_KEY)!;
  assert.equal(derived.length, 32);
  assert.notDeepEqual(derived, Buffer.from(APP_KEY, "base64"));
  assert.equal(deriveIpHashKey(undefined, undefined), null);
});

test("hash com chave difere do SHA-256 puro e depende da chave", () => {
  const plain = createHash("sha256").update("200.1.2.3").digest("hex");
  const a = keyedIpHash("200.1.2.3", Buffer.from("k1"));
  const b = keyedIpHash("200.1.2.3", Buffer.from("k2"));
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.notEqual(a, plain);
  assert.notEqual(a, b);
  assert.equal(keyedIpHash("200.1.2.3", null), plain);
});

test("hashIpKeyed: vazio → null; hash antigo fica como está; usa TRACKING_HASH_KEY", () => {
  const prev = process.env.TRACKING_HASH_KEY;
  process.env.TRACKING_HASH_KEY = "teste-chave";
  resetIpHashKeyForTests();
  try {
    assert.equal(hashIpKeyed(""), null);
    assert.equal(hashIpKeyed(null), null);
    const old = createHash("sha256").update("1.1.1.1").digest("hex");
    assert.equal(hashIpKeyed(old), old);
    assert.equal(hashIpKeyed(" 1.1.1.1 "), keyedIpHash("1.1.1.1", Buffer.from("teste-chave")));
  } finally {
    if (prev === undefined) delete process.env.TRACKING_HASH_KEY;
    else process.env.TRACKING_HASH_KEY = prev;
    resetIpHashKeyForTests();
  }
});
