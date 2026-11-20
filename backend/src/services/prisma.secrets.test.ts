/**
 * Extensão de segredos do Prisma (P1-14) com um `query` falso no lugar do banco:
 * o que vai ao banco sai cifrado, o que volta sai decifrado, e o objeto do chamador não muda.
 *   cd backend && node --import tsx --test src/services/prisma.secrets.test.ts
 */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { setEncryptionKeyForTests, isEncrypted, decryptSecret, encryptSecret } from "../utils/crypto.js";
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

test("leitura: decifra em relações aninhadas, arrays e Json; texto puro legado passa igual; Date fica Date", async () => {
  const when = new Date();
  const row = {
    id: "s1",
    at: when,
    client: { metaToken: encryptSecret("tok-aninhado", undefined, "Client.metaToken") },
    pixels: [{ capiToken: encryptSecret("capi-1", undefined, "ClientPixel.capiToken") }, { capiToken: "legado" }],
    value: { token: encryptSecret("evo"), url: "http://x" },
  };
  const out = (await secretsQueryHook({ model: "OrganicStore", operation: "findMany", args: {}, query: async () => [row] })) as any[];
  assert.equal(out[0].client.metaToken, "tok-aninhado");
  assert.deepEqual(out[0].pixels.map((p: any) => p.capiToken), ["capi-1", "legado"]);
  assert.equal(out[0].value.token, "evo");
  assert.equal(out[0].at, when);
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
  assert.throws(() => decryptDeep({ metaToken: w.data.secret }));
  assert.equal(decryptDeep({ secret: w.data.secret }).secret, "whsec");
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
