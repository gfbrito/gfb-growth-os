/**
 * Criptografia de segredos (P1-14): ida e volta, texto puro legado, chave errada, adulteração.
 *   cd backend && node --import tsx --test src/utils/crypto.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import * as cryptoMod from "./crypto.js";
import { decryptSecret, encryptSecret, isEncrypted, parseEncryptionKey, SecretKeyError, ENC_PREFIX, ENC_PREFIX_V2, ENC_ANY_PREFIX } from "./crypto.js";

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

test("isEncrypted reconhece v1, v2 e v3 (V3.8-a); outro prefixo não", () => {
  assert.equal(isEncrypted("enc:v1:a:b:c"), true);
  assert.equal(isEncrypted("enc:v2:a"), true);
  assert.equal(isEncrypted("enc:v3:a"), true);
  assert.equal(isEncrypted("enc:v4:a"), false);
  assert.equal(isEncrypted(null), false);
  assert.equal(ENC_ANY_PREFIX, "enc:v");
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

// V3.8-a: chaveiro com kid, chave anterior só para leitura, formato v3.
const b64 = () => randomBytes(32).toString("base64");
const C = cryptoMod as any;
const ring = (cur: string | null, kid: string | null, prev?: string, prevKid?: string) =>
  C.parseKeyRing({ APP_ENCRYPTION_KEY: cur ?? "", APP_ENCRYPTION_KEY_ID: kid ?? "", APP_ENCRYPTION_KEY_PREVIOUS: prev ?? "", APP_ENCRYPTION_KEY_PREVIOUS_ID: prevKid ?? "" });

test("v3: grava com o kid da atual e abre com a mesma chave", () => {
  assert.equal(typeof C.parseKeyRing, "function");
  const r = ring(b64(), "k2026");
  const enc = encryptSecret("EAAG-tok", r, "Client.metaToken");
  assert.ok(enc.startsWith("enc:v3:k2026:"));
  assert.ok(!enc.includes("EAAG-tok"));
  const [, , kid, label] = enc.split(":");
  assert.equal(kid, "k2026");
  assert.equal(Buffer.from(label, "base64url").toString(), "Client.metaToken");
  assert.equal(decryptSecret(enc, r), "EAAG-tok");
  assert.equal(decryptSecret(enc, r, "Client.metaToken"), "EAAG-tok");
  assert.throws(() => decryptSecret(enc, r, "LaunchWebhook.secret"), SecretKeyError);
});

test("v3: trocar o kid ou o rótulo no texto não abre", () => {
  const A = b64();
  const B = b64();
  const r = ring(A, "nova", B, "velha");
  const enc = encryptSecret("tok", r, "Client.metaToken");
  const p = enc.split(":");
  // kid trocado para o da anterior: outra chave e outra AAD
  assert.throws(() => decryptSecret([...p.slice(0, 2), "velha", ...p.slice(3)].join(":"), r), SecretKeyError);
  // kid trocado para um que tem a MESMA chave: a AAD com o kid ainda recusa
  const same = ring(A, "nova", A, "copia");
  assert.throws(() => decryptSecret([...p.slice(0, 2), "copia", ...p.slice(3)].join(":"), same), SecretKeyError);
  const forged = [...p.slice(0, 3), Buffer.from("LaunchWebhook.secret").toString("base64url"), ...p.slice(4)].join(":");
  assert.throws(() => decryptSecret(forged, r, "secret"), SecretKeyError);
  assert.throws(() => decryptSecret(forged, r), SecretKeyError);
});

test("v3 com kid da anterior abre só com ela configurada; kid desconhecido diz só o kid", () => {
  const A = b64();
  const old = encryptSecret("tok", ring(A, "a1"), "Client.metaToken");
  const B = b64();
  assert.equal(decryptSecret(old, ring(B, "b1", A, "a1")), "tok");
  let msg = "";
  try {
    decryptSecret(old, ring(B, "b1"));
  } catch (err) {
    assert.ok(err instanceof SecretKeyError);
    msg = (err as Error).message;
  }
  assert.match(msg, /"a1"/);
  assert.ok(!msg.includes(A) && !msg.includes(B) && !msg.includes("tok"));
  // Grava sempre com a atual, nunca com a anterior
  assert.ok(encryptSecret("x", ring(B, "b1", A, "a1"), "Client.metaToken").startsWith("enc:v3:b1:"));
});

test("v1 e v2 gravados com A abrem depois de A virar anterior e B atual", () => {
  const A = b64();
  const v2 = encryptSecret("tok2", ring(A, null), "Client.metaToken");
  const v1 = encryptSecret("tok1", ring(A, null));
  const r = ring(b64(), "b1", A, "a1");
  assert.equal(decryptSecret(v2, r, "Client.metaToken"), "tok2");
  assert.equal(decryptSecret(v1, r), "tok1");
  assert.throws(() => decryptSecret(v2, ring(b64(), "b1")), SecretKeyError);
});

test("sem APP_ENCRYPTION_KEY_ID: grava enc:v2 como hoje (nada muda em produção)", () => {
  const A = b64();
  assert.ok(encryptSecret("x", ring(A, null), "Client.metaToken").startsWith(ENC_PREFIX_V2));
  assert.ok(encryptSecret("x", parseEncryptionKey(A), "Client.metaToken").startsWith(ENC_PREFIX_V2));
  try {
    C.setEncryptionKeyForTests(A);
    assert.ok(encryptSecret("x", undefined, "Client.metaToken").startsWith(ENC_PREFIX_V2));
    C.setEncryptionKeyForTests(A, { kid: "k1" });
    assert.ok(encryptSecret("x", undefined, "Client.metaToken").startsWith("enc:v3:k1:"));
    assert.equal(C.encryptionKey().toString("base64"), parseEncryptionKey(A)!.toString("base64"));
  } finally {
    C.setEncryptionKeyForTests(null);
  }
});

test("chaveiro: kid inválido, kid repetido ou anterior pela metade → erro sem mostrar a chave", () => {
  const A = b64();
  const B = b64();
  for (const bad of [
    () => ring(A, "Maiúsculo"),
    () => ring(A, "x".repeat(33)),
    () => ring(A, "k1", B, "k1"),
    () => ring(A, "k1", B),
    () => ring(A, "k1", undefined, "k0"),
    () => ring(null, "k1"),
  ]) {
    assert.throws(bad, (err: Error) => err instanceof SecretKeyError && !err.message.includes(A) && !err.message.includes(B));
  }
  assert.equal(ring(A, null).current.kid, null);
  assert.equal(ring(A, null).previous, null);
});
