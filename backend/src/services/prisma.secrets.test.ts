/**
 * Extensão de segredos do Prisma (P1-14) com um `query` falso no lugar do banco:
 * o que vai ao banco sai cifrado, o que volta sai decifrado, e o objeto do chamador não muda.
 *   cd backend && node --import tsx --test src/services/prisma.secrets.test.ts
 */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { setEncryptionKeyForTests, isEncrypted, decryptSecret, encryptSecret, EncryptedInputError, SecretKeyError } from "../utils/crypto.js";
import { decryptDeep, encryptWriteArgs, secretsQueryHook } from "./prisma.secrets.js";

beforeEach(() => setEncryptionKeyForTests(randomBytes(32).toString("base64")));

/** "Banco" falso: guarda o que recebeu e devolve uma cópia (como o Prisma devolve linhas novas). */
function fakeDb() {
  const stored: unknown[] = [];
  return {
    stored,
    query: async (args: any) => {
      stored.push(structuredClone(args));
      return structuredClone(args.data ?? args.create ?? {});
    },
  };
}

test("ida e volta: Client.metaToken vai cifrado e volta em texto puro; o data do chamador fica intacto", async () => {
  const db = fakeDb();
  const data = { name: "Pasuri", metaToken: "EAAG-segredo" };
  const out = (await secretsQueryHook({ model: "Client", operation: "create", args: { data }, query: db.query })) as any;
  const sent = (db.stored[0] as any).data;
  assert.ok(isEncrypted(sent.metaToken));
  assert.equal(sent.name, "Pasuri");
  assert.equal(out.metaToken, "EAAG-segredo");
  assert.equal(data.metaToken, "EAAG-segredo");
});

test("update com { set }, upsert, createMany e updateMany também cifram", () => {
  const u = encryptWriteArgs("ClientPixel", "update", { where: { id: "1" }, data: { capiToken: { set: "capi" } } }) as any;
  assert.ok(isEncrypted(u.data.capiToken.set));
  const up = encryptWriteArgs("LaunchWebhook", "upsert", { where: { id: "1" }, create: { secret: "a" }, update: { secret: "b" } }) as any;
  assert.equal(decryptSecret(up.create.secret), "a");
  assert.equal(decryptSecret(up.update.secret), "b");
  const many = encryptWriteArgs("Client", "createMany", { data: [{ metaToken: "x" }, { metaToken: null }] }) as any;
  assert.ok(isEncrypted(many.data[0].metaToken));
  assert.equal(many.data[1].metaToken, null);
  const um = encryptWriteArgs("Client", "updateMany", { where: {}, data: { metaToken: "y" } }) as any;
  assert.ok(isEncrypted(um.data.metaToken));
});

test("AppSetting: só token e pass do Json são cifrados; o resto do objeto fica legível", () => {
  const a = encryptWriteArgs("AppSetting", "upsert", {
    where: {},
    create: { key: "leadNotify.smtp", value: { host: "smtp.x", user: "u", pass: "p@ss" } },
    update: { value: { url: "http://evogo", token: "tok" } },
  }) as any;
  assert.equal(a.create.value.host, "smtp.x");
  assert.ok(isEncrypted(a.create.value.pass));
  assert.equal(a.update.value.url, "http://evogo");
  assert.ok(isEncrypted(a.update.value.token));
});

test("campos e modelos fora da lista, vazio e null não mudam", () => {
  const args = { data: { name: "x", metaTokenValid: true } };
  assert.equal(encryptWriteArgs("Client", "update", args), args);
  const other = { data: { metaToken: "não é segredo aqui" } };
  assert.equal(encryptWriteArgs("Task", "create", other), other);
  assert.equal((encryptWriteArgs("Client", "update", { data: { metaToken: "" } }) as any).data.metaToken, "");
  assert.equal((encryptWriteArgs("Client", "findMany", { where: { metaToken: "x" } }) as any).where.metaToken, "x");
});

test("leitura: relações reais, arrays e Json declarado; Date fica Date", async () => {
  const when = new Date();
  const row = { at: when, metaToken: encryptSecret("tok-aninhado", undefined, "Client.metaToken"),
    pixels: [{ capiToken: encryptSecret("capi-1", undefined, "ClientPixel.capiToken") }, { capiToken: "legado" }] };
  const out = (await secretsQueryHook({ model: "Client", operation: "findMany", args: {}, query: async () => [row] })) as any[];
  assert.equal(out[0].metaToken, "tok-aninhado");
  assert.deepEqual(out[0].pixels.map((p: any) => p.capiToken), ["capi-1", "legado"]);
  assert.equal(out[0].at, when);
  const setting = decryptDeep({ value: { token: encryptSecret("evo", undefined, "AppSetting.value.token"), url: "http://x" } }, "AppSetting");
  assert.equal(setting.value.token, "evo");
});

test("sem chave: grava texto puro (produção ainda não migrada)", () => {
  setEncryptionKeyForTests(null);
  const a = encryptWriteArgs("Client", "update", { data: { metaToken: "abc" } }) as any;
  assert.equal(a.data.metaToken, "abc");
  assert.equal(decryptDeep({ metaToken: "abc" }).metaToken, "abc");
});

test("count/aggregate não passam pelo decifrador", async () => {
  const r = await secretsQueryHook({ model: "Client", operation: "count", args: {}, query: async () => 3 });
  assert.equal(r, 3);
});

test("v2: gravação leva AAD <Model>.<campo>; valor copiado de outra coluna não é lido", async () => {
  const a = encryptWriteArgs("Client", "create", { data: { metaToken: "tok-a" } }) as any;
  assert.ok(a.data.metaToken.startsWith("enc:v2:"));
  assert.equal(decryptSecret(a.data.metaToken, undefined, "Client.metaToken"), "tok-a");
  const j = encryptWriteArgs("AppSetting", "create", { data: { value: { token: "evo" } } }) as any;
  assert.equal(decryptSecret(j.data.value.token, undefined, "AppSetting.value.token"), "evo");
  const w = encryptWriteArgs("LaunchWebhook", "create", { data: { secret: "whsec" } }) as any;
  // Segredo do webhook colado no metaToken de um cliente: leitura recusa
  assert.throws(() => decryptDeep({ metaToken: w.data.secret }, "Client"));
  assert.equal(decryptDeep({ secret: w.data.secret }, "LaunchWebhook").secret, "whsec");
});

test("segredos de webhook de venda (Client) vão cifrados e voltam em texto puro para o safeEqual", async () => {
  const db = fakeDb();
  const data = { salesWebhookSecret: "seg-url", kiwifyWebhookToken: "tok-k", hotmartHottok: "hot", eduzzWebhookKey: "edz", name: "X" };
  const out = (await secretsQueryHook({ model: "Client", operation: "update", args: { where: { id: "c1" }, data }, query: db.query })) as any;
  const sent = (db.stored[0] as any).data;
  for (const k of ["salesWebhookSecret", "kiwifyWebhookToken", "hotmartHottok", "eduzzWebhookKey"]) {
    assert.ok(isEncrypted(sent[k]), k);
    assert.equal(out[k], (data as any)[k]);
  }
  assert.equal(sent.name, "X");
  process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
  process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
  process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
  process.env.COOKIE_SECRET ||= "z".repeat(20);
  const { decideWebhookAuth } = await import("../modules/webhooks/webhookAuth.js");
  const client = { id: "c1", isActive: true, ...out };
  assert.equal(decideWebhookAuth("HOTMART", client, { key: "seg-url", body: {}, hottokHeader: "hot" }).ok, true);
  // Valor ainda cifrado (sem passar pela extensão) nunca autentica
  assert.equal(decideWebhookAuth("HOTMART", { ...client, salesWebhookSecret: sent.salesWebhookSecret }, { key: "seg-url", body: {}, hottokHeader: "hot" }).ok, false);
  // null apaga sem cifrar
  const cleared = encryptWriteArgs("Client", "update", { where: { id: "c1" }, data: { hotmartHottok: null } }) as any;
  assert.equal(cleared.data.hotmartHottok, null);
});

// V3.8-a: colunas presas à linha (modelo de teste registrado só aqui).
import * as secretsMod from "./prisma.secrets.js";
import * as cryptoMod from "../utils/crypto.js";
const S = secretsMod as any;
const REGISTRO = S.ROW_BOUND_COLUMNS; // o real; os testes com ContaTeste devolvem ele no fim
const withRowBound = (map: Record<string, string[]>, kid: string | null = "k1") => {
  (cryptoMod as any).setEncryptionKeyForTests(randomBytes(32).toString("base64"), { kid });
  S.setRowBoundColumnsForTests(map);
};

test("por linha: grava v3 com rótulo <Model>.<campo>#<id> e lê de volta na mesma linha", async () => {
  assert.equal(typeof S.setRowBoundColumnsForTests, "function");
  withRowBound({ ContaTeste: ["token"] });
  try {
    const c = encryptWriteArgs("ContaTeste", "create", { data: { id: "l1", token: "EAA-1" } }) as any;
    assert.ok(c.data.token.startsWith("enc:v3:k1:"));
    assert.equal(Buffer.from(c.data.token.split(":")[3], "base64url").toString(), "ContaTeste.token#l1");
    const u = encryptWriteArgs("ContaTeste", "update", { where: { id: "l2" }, data: { token: { set: "EAA-2" } } }) as any;
    assert.equal(Buffer.from(u.data.token.set.split(":")[3], "base64url").toString(), "ContaTeste.token#l2");
    const out = (await secretsQueryHook({ model: "ContaTeste", operation: "findMany", args: {}, query: async () => [{ id: "l1", token: c.data.token }, { id: "l2", token: u.data.token.set }] })) as any[];
    assert.deepEqual(out.map((r) => r.token), ["EAA-1", "EAA-2"]);
  } finally {
    S.setRowBoundColumnsForTests(REGISTRO);
  }
});

test("por linha: valor da linha 1 colado na linha 2 é recusado; sem id no objeto também", async () => {
  withRowBound({ ContaTeste: ["token"] });
  try {
    const c = encryptWriteArgs("ContaTeste", "create", { data: { id: "l1", token: "EAA-1" } }) as any;
    await assert.rejects(secretsQueryHook({ model: "ContaTeste", operation: "findFirst", args: {}, query: async () => ({ id: "l2", token: c.data.token }) }));
    await assert.rejects(secretsQueryHook({ model: "ContaTeste", operation: "findFirst", args: {}, query: async () => ({ token: c.data.token }) }));
    // Colado em outra coluna ou em modelo sem registro: também recusa
    assert.equal(decryptDeep({ id: "l1", outro: c.data.token }, "ContaTeste").outro, c.data.token);
    assert.throws(() => decryptDeep({ id: "l1", metaToken: c.data.token }, "Client"));
    assert.equal(decryptDeep({ id: "l1", token: c.data.token }, "OutroModelo").token, c.data.token);
    assert.equal(decryptDeep(c.data.token), c.data.token);
  } finally {
    S.setRowBoundColumnsForTests(REGISTRO);
  }
});

test("por linha: texto puro, v1 e v2 nessa coluna são recusados na leitura", async () => {
  withRowBound({ ContaTeste: ["token"] });
  try {
    const v3Col = encryptSecret("EAA", undefined, "ContaTeste.token");
    const v2Row = cryptoMod.encryptSecret("EAA", cryptoMod.encryptionKey(), "ContaTeste.token#l1");
    assert.ok(v2Row.startsWith("enc:v2:"));
    for (const token of ["EAA-texto-puro", encryptSecret("EAA"), v3Col, v2Row]) {
      await assert.rejects(
        secretsQueryHook({ model: "ContaTeste", operation: "findFirst", args: {}, query: async () => ({ id: "l1", token }) }),
        token,
      );
    }
    // null e vazio passam (coluna sem valor)
    const out = (await secretsQueryHook({ model: "ContaTeste", operation: "findMany", args: {}, query: async () => [{ id: "l1", token: null }, { id: "l2", token: "" }] })) as any[];
    assert.deepEqual(out.map((r) => r.token), [null, ""]);
  } finally {
    S.setRowBoundColumnsForTests(REGISTRO);
  }
});

test("por linha: create sem id, update sem id no where e escrita sem kid lançam antes do banco", async () => {
  withRowBound({ ContaTeste: ["token"] });
  try {
    let called = false;
    const query = async () => {
      called = true;
      return {};
    };
    await assert.rejects(secretsQueryHook({ model: "ContaTeste", operation: "create", args: { data: { token: "EAA" } }, query }));
    await assert.rejects(secretsQueryHook({ model: "ContaTeste", operation: "update", args: { where: { accountId: "a" }, data: { token: "EAA" } }, query }));
    await assert.rejects(secretsQueryHook({ model: "ContaTeste", operation: "updateMany", args: { where: { id: { in: ["a"] } }, data: { token: "EAA" } }, query }));
    await assert.rejects(secretsQueryHook({ model: "ContaTeste", operation: "createMany", args: { data: [{ id: "a", token: "x" }, { token: "y" }] }, query }));
    await assert.rejects(secretsQueryHook({ model: "ContaTeste", operation: "upsert", args: { where: { id: "a" }, create: { token: "x" }, update: {} }, query }));
    assert.equal(called, false);
    // Sem APP_ENCRYPTION_KEY_ID não grava (nem v2 nem texto puro)
    withRowBound({ ContaTeste: ["token"] }, null);
    assert.throws(() => encryptWriteArgs("ContaTeste", "create", { data: { id: "a", token: "EAA" } }));
    // null apaga sem cifrar
    assert.equal((encryptWriteArgs("ContaTeste", "update", { where: { id: "a" }, data: { token: null } }) as any).data.token, null);
  } finally {
    S.setRowBoundColumnsForTests(REGISTRO);
  }
});

test("por linha em relação aninhada: segue o modelo pelo DMMF (Client.pixels → ClientPixel)", async () => {
  withRowBound({ ClientPixel: ["pixelId"] });
  try {
    const px = encryptWriteArgs("ClientPixel", "create", { data: { id: "p1", pixelId: "123" } }) as any;
    const ok = (await secretsQueryHook({ model: "Client", operation: "findFirst", args: {}, query: async () => ({ id: "c1", pixels: [{ id: "p1", pixelId: px.data.pixelId }] }) })) as any;
    assert.equal(ok.pixels[0].pixelId, "123");
    await assert.rejects(secretsQueryHook({ model: "Client", operation: "findFirst", args: {}, query: async () => ({ id: "c1", pixels: [{ id: "p2", pixelId: px.data.pixelId }] }) }));
    await assert.rejects(secretsQueryHook({ model: "Client", operation: "findFirst", args: {}, query: async () => ({ id: "c1", pixels: [{ id: "p1", pixelId: "texto-puro" }] }) }));
  } finally {
    S.setRowBoundColumnsForTests(REGISTRO);
  }
});

test("colunas de hoje continuam com rótulo de coluna (v3 com kid, v2 sem)", async () => {
  withRowBound({}, "k1");
  try {
    const a = encryptWriteArgs("Client", "create", { data: { metaToken: "tok" } }) as any;
    assert.ok(a.data.metaToken.startsWith("enc:v3:k1:"));
    assert.equal(Buffer.from(a.data.metaToken.split(":")[3], "base64url").toString(), "Client.metaToken");
    assert.equal(decryptDeep({ metaToken: a.data.metaToken }, "Client").metaToken, "tok");
    assert.equal(decryptDeep({ metaToken: a.data.metaToken }).metaToken, a.data.metaToken);
    assert.throws(() => decryptDeep({ secret: a.data.metaToken }, "LaunchWebhook"));
  } finally {
    S.setRowBoundColumnsForTests(REGISTRO);
  }
});

test("registro tem só WhatsAppCloudAccount.accessToken", () => {
  assert.deepEqual(S.ROW_BOUND_COLUMNS, { WhatsAppCloudAccount: ["accessToken"] });
});

test("WhatsAppCloudAccount.accessToken: update grava v3 com rótulo da linha; create sem id e sem kid lançam sem mostrar o token", async () => {
  setEncryptionKeyForTests(randomBytes(32).toString("base64"), { kid: "k1" });
  const tok = `EAA${randomBytes(12).toString("hex")}`;
  const u = encryptWriteArgs("WhatsAppCloudAccount", "update", { where: { id: "c1" }, data: { accessToken: tok } }) as any;
  assert.ok(u.data.accessToken.startsWith("enc:v3:k1:"));
  assert.equal(Buffer.from(u.data.accessToken.split(":")[3], "base64url").toString(), "WhatsAppCloudAccount.accessToken#c1");
  assert.equal(decryptDeep({ id: "c1", accessToken: u.data.accessToken }, "WhatsAppCloudAccount").accessToken, tok);
  assert.throws(() => decryptDeep({ id: "c2", accessToken: u.data.accessToken }, "WhatsAppCloudAccount"));
  const semToken = (e: unknown) => e instanceof Error && !e.message.includes(tok);
  assert.throws(() => encryptWriteArgs("WhatsAppCloudAccount", "create", { data: { channelAccountId: "ca1", accessToken: tok } }), semToken);
  setEncryptionKeyForTests(randomBytes(32).toString("base64"));
  assert.throws(() => encryptWriteArgs("WhatsAppCloudAccount", "update", { where: { id: "c1" }, data: { accessToken: tok } }), semToken);
});

test("JSON comum e resultados sem modelo preservam textos cifrados", () => {
  const key = randomBytes(32);
  setEncryptionKeyForTests(key.toString("base64"), { kid: "k1" });
  const row = (encryptWriteArgs("WhatsAppCloudAccount", "create", { data: { id: "c1", accessToken: "token" } }) as any).data.accessToken;
  const v3 = encryptSecret("segredo", undefined, "Client.metaToken");
  const v2 = encryptSecret("outro", key, "Client.metaToken");
  const services = [{ id: "c1", accessToken: row }, [v2, v3]];
  const result = decryptDeep({ services: structuredClone(services) }, "Client");
  assert.deepEqual(result.services, services);
  assert.equal(decryptDeep({ metaToken: v2 }).metaToken, v2);
});

test("escrita pela extensão recusa valor já cifrado com EncryptedInputError (SecretKeyError) e cifra valor normal", async () => {
  const db = fakeDb();
  const v1 = "enc:v1:abc:def:ghi";
  const v2 = encryptSecret("segredo", undefined, "Client.metaToken");
  const v3 = "enc:v3:k1:Q2xpZW50Lm1ldGFUb2tlbg:iv:tag:ct";
  const semValor = (valor: string) => (e: unknown) =>
    e instanceof EncryptedInputError && e instanceof SecretKeyError && !e.message.includes(valor);

  for (const enc of [v1, v2, v3]) {
    await assert.rejects(
      secretsQueryHook({ model: "Client", operation: "create", args: { data: { name: "X", metaToken: enc } }, query: db.query }),
      semValor(enc),
    );
    await assert.rejects(
      secretsQueryHook({ model: "Client", operation: "update", args: { where: { id: "c1" }, data: { metaToken: { set: enc } } }, query: db.query }),
      semValor(enc),
    );
  }
  assert.equal(db.stored.length, 0);

  // Valor normal cifra normalmente
  const out = (await secretsQueryHook({ model: "Client", operation: "create", args: { data: { name: "X", metaToken: "tok-normal" } }, query: db.query })) as any;
  assert.equal(db.stored.length, 1);
  assert.ok(isEncrypted((db.stored[0] as any).data.metaToken));
  assert.equal(out.metaToken, "tok-normal");
});

test("AppSetting.value: escrita recusa propriedade secreta já cifrada (direto e { set }) e cifra valor normal", async () => {
  const db = fakeDb();
  const enc = "enc:v1:abc:def:ghi";
  const semValor = (e: unknown) =>
    e instanceof EncryptedInputError && e instanceof SecretKeyError && !e.message.includes(enc);

  for (const prop of ["token", "pass", "privateKey"] as const) {
    await assert.rejects(
      secretsQueryHook({ model: "AppSetting", operation: "upsert", args: { where: {}, create: { value: { [prop]: enc } }, update: {} }, query: db.query }),
      semValor,
    );
    await assert.rejects(
      secretsQueryHook({ model: "AppSetting", operation: "update", args: { where: {}, data: { value: { set: { [prop]: enc } } } }, query: db.query }),
      semValor,
    );
  }
  assert.equal(db.stored.length, 0);

  const out = (await secretsQueryHook({
    model: "AppSetting",
    operation: "create",
    args: { data: { key: "smtp", value: { host: "smtp.x", pass: "senha-normal" } } },
    query: db.query,
  })) as any;
  assert.equal(db.stored.length, 1);
  assert.ok(isEncrypted((db.stored[0] as any).data.value.pass));
  assert.equal(out.value.pass, "senha-normal");
});

test("sem chave: escrita ainda recusa valor já cifrado em coluna secreta e em Json secreto", () => {
  setEncryptionKeyForTests(null);
  assert.throws(() => encryptWriteArgs("Client", "update", { data: { metaToken: "enc:v1:abc" } }), EncryptedInputError);
  assert.throws(() => encryptWriteArgs("AppSetting", "create", { data: { value: { token: "enc:v2:abc" } } }), EncryptedInputError);
});

test("erro de decifragem continua SecretKeyError comum (não EncryptedInputError)", () => {
  const w = encryptWriteArgs("LaunchWebhook", "create", { data: { secret: "whsec" } }) as any;
  assert.throws(
    () => decryptDeep({ metaToken: w.data.secret }, "Client"),
    (e: unknown) => e instanceof SecretKeyError && !(e instanceof EncryptedInputError),
  );
});
