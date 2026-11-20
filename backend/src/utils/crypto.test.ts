/**
 * Criptografia de segredos (P1-14): ida e volta, texto puro legado, chave errada, adulteração.
 *   cd backend && node --import tsx --test src/utils/crypto.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { decryptSecret, encryptSecret, isEncrypted, parseEncryptionKey, SecretKeyError, ENC_PREFIX, ENC_PREFIX_V2 } from "./crypto.js";

const KEY = parseEncryptionKey(randomBytes(32).toString("base64"))!;
const OTHER = parseEncryptionKey(randomBytes(32).toString("base64"))!;

test("ida e volta: cifra com prefixo versionado e decifra o mesmo texto", () => {
  for (const plain of ["EAAG-token-da-meta-123", "senha com espaço e acentuação ç", "x".repeat(2000)]) {
    const enc = encryptSecret(plain, KEY);
    assert.ok(enc.startsWith(ENC_PREFIX));
    assert.ok(!enc.includes(plain));
    assert.equal(decryptSecret(enc, KEY), plain);
  }
});

test("IV aleatório: o mesmo texto cifra diferente a cada vez", () => {
  assert.notEqual(encryptSecret("abc", KEY), encryptSecret("abc", KEY));
});

test("texto puro antigo é lido como está; vazio e já cifrado não são recifrados", () => {
  assert.equal(decryptSecret("token-legado", KEY), "token-legado");
  assert.equal(decryptSecret("token-legado", null), "token-legado");
  assert.equal(encryptSecret("", KEY), "");
  const enc = encryptSecret("abc", KEY);
  assert.equal(encryptSecret(enc, KEY), enc);
});

test("sem chave: grava texto puro e recusa ler valor cifrado", () => {
  assert.equal(encryptSecret("abc", null), "abc");
  const enc = encryptSecret("abc", KEY);
  assert.throws(() => decryptSecret(enc, null), SecretKeyError);
});

test("chave errada ou valor adulterado → SecretKeyError", () => {
  const enc = encryptSecret("abc", KEY);
  assert.throws(() => decryptSecret(enc, OTHER), SecretKeyError);
  const [iv, tag, ct] = enc.slice(ENC_PREFIX.length).split(":");
  const flipped = Buffer.from(ct, "base64url");
  flipped[0] ^= 1;
  assert.throws(() => decryptSecret(`${ENC_PREFIX}${iv}:${tag}:${flipped.toString("base64url")}`, KEY), SecretKeyError);
  assert.throws(() => decryptSecret(`${ENC_PREFIX}lixo`, KEY), SecretKeyError);
});

test("chave: 32 bytes em base64; vazio = sem chave; outro tamanho ou formato → erro", () => {
  assert.equal(parseEncryptionKey(undefined), null);
  assert.equal(parseEncryptionKey("  "), null);
  assert.equal(parseEncryptionKey(randomBytes(32).toString("base64"))!.length, 32);
  assert.equal(parseEncryptionKey(randomBytes(32).toString("base64url"))!.length, 32);
  assert.throws(() => parseEncryptionKey(randomBytes(16).toString("base64")), SecretKeyError);
  assert.throws(() => parseEncryptionKey("não é base64!"), SecretKeyError);
});

test("isEncrypted só reconhece os prefixos v1 e v2", () => {
  assert.equal(isEncrypted("enc:v1:a:b:c"), true);
  assert.equal(isEncrypted("enc:v2:a"), true);
  assert.equal(isEncrypted("enc:v3:a"), false);
  assert.equal(isEncrypted(null), false);
});

test("v2: AAD com a coluna; outra coluna ou rótulo adulterado → recusa", () => {
  const enc = encryptSecret("EAAG-tok", KEY, "Client.metaToken");
  assert.ok(enc.startsWith(ENC_PREFIX_V2));
  assert.equal(decryptSecret(enc, KEY), "EAAG-tok");
  assert.equal(decryptSecret(enc, KEY, "Client.metaToken"), "EAAG-tok");
  assert.equal(decryptSecret(enc, KEY, "metaToken"), "EAAG-tok");
  assert.throws(() => decryptSecret(enc, KEY, "secret"), SecretKeyError);
  assert.throws(() => decryptSecret(enc, KEY, "LaunchWebhook.secret"), SecretKeyError);
  // Trocar o rótulo embutido quebra a tag do GCM
  const [label, ...rest] = enc.slice(ENC_PREFIX_V2.length).split(":");
  assert.equal(Buffer.from(label, "base64url").toString(), "Client.metaToken");
  const forged = `${ENC_PREFIX_V2}${Buffer.from("LaunchWebhook.secret").toString("base64url")}:${rest.join(":")}`;
  assert.throws(() => decryptSecret(forged, KEY, "secret"), SecretKeyError);
  assert.throws(() => decryptSecret(`${ENC_PREFIX_V2}a:b:c`, KEY), SecretKeyError);
});

test("v1 legado (sem AAD) continua sendo lido, inclusive com coluna esperada", () => {
  const v1 = encryptSecret("antigo", KEY);
  assert.ok(v1.startsWith(ENC_PREFIX));
  assert.equal(decryptSecret(v1, KEY, "Client.metaToken"), "antigo");
});
