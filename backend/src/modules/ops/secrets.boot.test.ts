/**
 * Decisão de boot da criptografia de segredos (P1-14).
 *   cd backend && node --import tsx --test src/modules/ops/secrets.boot.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
process.env.NODE_ENV ||= "test";

const { secretsBootDecision } = await import("./secrets.boot.js");

const inv = (encrypted: number, plaintext: number) => ({ encrypted, plaintext, samples: encrypted ? [{ value: "enc:v1:x", label: null }] : [] });

test("produção sem chave e com valor cifrado no banco → não sobe", () => {
  assert.equal(secretsBootDecision({ production: true, keyError: null, hasKey: false, inv: inv(2, 0), sampleOk: null }).level, "fatal");
});

test("produção sem chave, mesmo sem nada cifrado → não sobe", () => {
  assert.equal(secretsBootDecision({ production: true, keyError: null, hasKey: false, inv: inv(0, 4), sampleOk: null }).level, "fatal");
  assert.equal(secretsBootDecision({ production: true, keyError: null, hasKey: false, inv: inv(0, 0), sampleOk: null }).level, "fatal");
  // Banco fora no boot não transforma a falta da chave em aviso
  assert.equal(secretsBootDecision({ production: true, keyError: null, hasKey: false, inv: null, sampleOk: null }).level, "fatal");
});

test("dev sem chave → não derruba", () => {
  assert.equal(secretsBootDecision({ production: false, keyError: null, hasKey: false, inv: inv(1, 0), sampleOk: null }).level, "warn");
  assert.equal(secretsBootDecision({ production: false, keyError: null, hasKey: false, inv: inv(0, 0), sampleOk: null }).level, "ok");
});

test("chave inválida ou que não decifra → não sobe", () => {
  assert.equal(secretsBootDecision({ production: true, keyError: "formato", hasKey: false, inv: null, sampleOk: null }).level, "fatal");
  assert.equal(secretsBootDecision({ production: true, keyError: null, hasKey: true, inv: inv(1, 0), sampleOk: false }).level, "fatal");
});

test("com chave: texto puro restante → aviso; tudo cifrado → ok; banco fora → aviso", () => {
  assert.equal(secretsBootDecision({ production: true, keyError: null, hasKey: true, inv: inv(1, 3), sampleOk: true }).level, "warn");
  assert.equal(secretsBootDecision({ production: true, keyError: null, hasKey: true, inv: inv(4, 0), sampleOk: true }).level, "ok");
  assert.equal(secretsBootDecision({ production: true, keyError: null, hasKey: true, inv: null, sampleOk: null }).level, "warn");
});

// V3.8-a: configuração das chaves novas.
const bootMod = (await import("./secrets.boot.js")) as any;
const { randomBytes } = await import("node:crypto");

test("kid errado, kid atual igual ao anterior ou anterior pela metade → não sobe, sem mostrar a chave", () => {
  assert.equal(typeof bootMod.keyRingBootError, "function");
  const A = randomBytes(32).toString("base64");
  const B = randomBytes(32).toString("base64");
  const cases = [
    { APP_ENCRYPTION_KEY: A, APP_ENCRYPTION_KEY_ID: "Kid Errado!" },
    { APP_ENCRYPTION_KEY: A, APP_ENCRYPTION_KEY_ID: A },
    { APP_ENCRYPTION_KEY: A, APP_ENCRYPTION_KEY_ID: "k1", APP_ENCRYPTION_KEY_PREVIOUS: B, APP_ENCRYPTION_KEY_PREVIOUS_ID: "k1" },
    { APP_ENCRYPTION_KEY: A, APP_ENCRYPTION_KEY_ID: "k2", APP_ENCRYPTION_KEY_PREVIOUS: B },
    { APP_ENCRYPTION_KEY: A, APP_ENCRYPTION_KEY_ID: "k2", APP_ENCRYPTION_KEY_PREVIOUS_ID: "k1" },
  ];
  for (const env of cases) {
    const msg = bootMod.keyRingBootError(env);
    assert.ok(msg, JSON.stringify(Object.keys(env)));
    assert.ok(!msg.includes(A) && !msg.includes(B), "mensagem não mostra chave");
    assert.equal(secretsBootDecision({ production: true, keyError: msg, hasKey: false, inv: null, sampleOk: null }).level, "fatal");
  }
});

test("sem nenhuma variável nova o boot é o de hoje; com as quatro certas também sobe", () => {
  const A = randomBytes(32).toString("base64");
  assert.equal(bootMod.keyRingBootError({ APP_ENCRYPTION_KEY: A }), null);
  assert.equal(bootMod.keyRingBootError({}), null);
  const B = randomBytes(32).toString("base64");
  assert.equal(bootMod.keyRingBootError({ APP_ENCRYPTION_KEY: A, APP_ENCRYPTION_KEY_ID: "k2", APP_ENCRYPTION_KEY_PREVIOUS: B, APP_ENCRYPTION_KEY_PREVIOUS_ID: "k1" }), null);
});


test("todas as amostras precisam abrir, inclusive token preso à linha", async () => {
  const { encryptSecret, parseKeyRing } = await import("../../utils/crypto.js");
  const a = randomBytes(32).toString("base64"), b = randomBytes(32).toString("base64");
  const old = parseKeyRing({ APP_ENCRYPTION_KEY: a, APP_ENCRYPTION_KEY_ID: "antiga" });
  const current = parseKeyRing({ APP_ENCRYPTION_KEY: b, APP_ENCRYPTION_KEY_ID: "nova" });
  const both = parseKeyRing({ APP_ENCRYPTION_KEY: b, APP_ENCRYPTION_KEY_ID: "nova", APP_ENCRYPTION_KEY_PREVIOUS: a, APP_ENCRYPTION_KEY_PREVIOUS_ID: "antiga" });
  const label = "WhatsAppCloudAccount.accessToken#conta";
  const samples = [{ value: encryptSecret("a", current, "Client.metaToken"), label: null }, { value: encryptSecret("b", old, label), label }];
  assert.equal(bootMod.samplesDecrypt(samples, current), false);
  assert.equal(bootMod.samplesDecrypt(samples, both), true);
  assert.equal(bootMod.samplesDecrypt([{ ...samples[1], label: label + "-outra" }], both), false);
});
