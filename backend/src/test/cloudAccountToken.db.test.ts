/**
 * V3.11a-s: token da conta oficial preso à linha, pela extensão real (services/prisma.ts).
 * Chave gerada aqui, token falso, contas criadas por SQL cru e apagadas no fim.
 * Console e logger ficam capturados: o token não pode aparecer em nada. Sem ALLOW_DB_TESTS=1 pula.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { inspect } from "node:util";
import { assertTestDatabase } from "./dbGuard.js";
import { novaFabrica } from "./factory.js";
import { SecretKeyError, secretHeader, setEncryptionKeyForTests } from "../utils/crypto.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const RUN = `v311as${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
const TOKEN = `EAA${randomBytes(16).toString("hex")}`;
const ROTULO = (id: string) => `WhatsAppCloudAccount.accessToken#${id}`;

type Prisma = (typeof import("../services/db.js"))["prisma"];
let p: Prisma;
const f = enabled ? novaFabrica() : null;
const contas: string[] = [];

/** Tudo que sai por console.*, stdout, stderr e logger durante o teste. */
const saida: string[] = [];
const restaurar: Array<() => void> = [];
function capturar(alvo: any, metodos: string[]) {
  for (const m of metodos) {
    const orig = alvo[m];
    alvo[m] = function (...a: unknown[]) {
      saida.push(a.map((x) => (typeof x === "string" ? x : inspect(x, { depth: 6 }))).join(" "));
      return orig.apply(this, a);
    };
    restaurar.push(() => (alvo[m] = orig));
  }
}

async function novaConta(): Promise<string> {
  const cli = await f!.cliente();
  const i = contas.length + 1;
  const ca = `${RUN}-ca-${i}`;
  const id = `${RUN}-wa-${i}`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${ca}, 'whatsapp', ${`${RUN}-num-${i}`}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'whatsapp_cloud', 'whatsapp')`;
  await p.$executeRaw`INSERT INTO whatsapp_cloud_accounts (id, channel_account_id, updated_at) VALUES (${id}, ${ca}, now())`;
  contas.push(id);
  return id;
}
const caDe = (id: string) => id.replace("-wa-", "-ca-");
const cru = async (id: string) =>
  (await p.$queryRaw<Array<{ access_token: string | null }>>`SELECT access_token FROM whatsapp_cloud_accounts WHERE id = ${id}`)[0].access_token;
const semToken = (e: unknown) => e instanceof SecretKeyError && !e.message.includes(TOKEN);
const comKid = () => setEncryptionKeyForTests(randomBytes(32).toString("base64"), { kid: "teste-s" });

before(async () => {
  if (!enabled) return;
  assertTestDatabase(process.env.DATABASE_URL);
  p = (await import("../services/db.js")).prisma;
  const { logger } = await import("../utils/logger.js");
  capturar(console, ["log", "info", "warn", "error", "debug"]);
  capturar(process.stdout, ["write"]);
  capturar(process.stderr, ["write"]);
  capturar(logger, ["trace", "debug", "info", "warn", "error", "fatal"]);
});

after(async () => {
  if (!enabled) return;
  for (const r of restaurar.reverse()) r();
  await p.$executeRaw`DELETE FROM whatsapp_cloud_accounts WHERE id LIKE ${`${RUN}%`}`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE id LIKE ${`${RUN}%`}`;
  await f!.limpar();
  setEncryptionKeyForTests(undefined);
  await p.$disconnect();
});

test("update pela extensão grava enc:v3 com rótulo da linha e lê de volta", { skip }, async () => {
  comKid();
  const id = await novaConta();
  await p.whatsAppCloudAccount.update({ where: { id }, data: { accessToken: TOKEN } });
  const v = (await cru(id))!;
  assert.ok(v.startsWith("enc:v3:teste-s:"));
  assert.ok(!v.includes(TOKEN));
  assert.equal(secretHeader(v)!.label, ROTULO(id));
  assert.equal((await p.whatsAppCloudAccount.findUnique({ where: { id } }))!.accessToken, TOKEN);
});

test("create pela extensão com id em data grava enc:v3 da própria linha", { skip }, async () => {
  comKid();
  const base = await novaConta();
  const ca = caDe(base);
  await p.$executeRaw`DELETE FROM whatsapp_cloud_accounts WHERE id = ${base}`;
  const id = `${RUN}-wa-criada`;
  const r = await p.whatsAppCloudAccount.create({ data: { id, channelAccountId: ca, accessToken: TOKEN } });
  assert.equal(r.accessToken, TOKEN);
  const v = (await cru(id))!;
  assert.ok(v.startsWith("enc:v3:teste-s:") && !v.includes(TOKEN));
  assert.equal(secretHeader(v)!.label, ROTULO(id));
});

test("sem id ou sem APP_ENCRYPTION_KEY_ID: lança SecretKeyError antes do banco e sem o token", { skip }, async () => {
  comKid();
  const id = await novaConta();
  const ca = caDe(id);
  await p.$executeRaw`DELETE FROM whatsapp_cloud_accounts WHERE id = ${id}`;
  await assert.rejects(p.whatsAppCloudAccount.create({ data: { channelAccountId: ca, accessToken: TOKEN } }), semToken);
  assert.equal(await p.whatsAppCloudAccount.count({ where: { channelAccountId: ca } }), 0);

  const outra = await novaConta();
  await assert.rejects(p.whatsAppCloudAccount.update({ where: { channelAccountId: caDe(outra) }, data: { accessToken: TOKEN } }), semToken);
  setEncryptionKeyForTests(randomBytes(32).toString("base64"));
  await assert.rejects(p.whatsAppCloudAccount.update({ where: { id: outra }, data: { accessToken: TOKEN } }), semToken);
  assert.equal(await cru(outra), null);
});

test("token colado por SQL cru em outra conta é recusado na leitura", { skip }, async () => {
  comKid();
  const a = await novaConta();
  const b = await novaConta();
  await p.whatsAppCloudAccount.update({ where: { id: a }, data: { accessToken: TOKEN } });
  await p.$executeRaw`UPDATE whatsapp_cloud_accounts SET access_token = (SELECT access_token FROM whatsapp_cloud_accounts WHERE id = ${a}) WHERE id = ${b}`;
  await assert.rejects(p.whatsAppCloudAccount.findUnique({ where: { id: b } }), semToken);
  await assert.rejects(p.whatsAppCloudAccount.findMany({ where: { id: { in: [a, b] } } }), semToken);
  // Sem o id junto também não abre
  await assert.rejects(p.whatsAppCloudAccount.findUnique({ where: { id: a }, select: { accessToken: true } }), semToken);
  assert.equal((await p.whatsAppCloudAccount.findUnique({ where: { id: a } }))!.accessToken, TOKEN);
});

test("sem APP_ENCRYPTION_KEY_ID: colunas de hoje seguem em enc:v2 e conta com token nulo lê sem erro", { skip }, async () => {
  setEncryptionKeyForTests(randomBytes(32).toString("base64"));
  const id = await novaConta();
  const cli = await f!.cliente();
  await p.client.update({ where: { id: cli.id }, data: { metaToken: TOKEN } });
  const v = (await p.$queryRaw<Array<{ meta_token: string }>>`SELECT meta_token FROM clients WHERE id = ${cli.id}`)[0].meta_token;
  assert.ok(v.startsWith("enc:v2:") && !v.includes(TOKEN));
  assert.equal((await p.client.findUnique({ where: { id: cli.id } }))!.metaToken, TOKEN);
  const lidas = await p.whatsAppCloudAccount.findMany({ where: { id } });
  assert.equal(lidas.length, 1);
  assert.equal(lidas[0].accessToken, null);
});

test("o token não apareceu em console, stdout, stderr nem no logger", { skip }, () => {
  assert.ok(!saida.join("\n").includes(TOKEN));
});
