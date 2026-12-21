/**
 * V3.8-b: script de troca de chave. Roda o script como processo filho, com env e chaves geradas aqui.
 * Sem ALLOW_DB_TESTS=1 pula. Dados com o prefixo da fábrica, apagados no fim.
 */
import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import { assertTestDatabase } from "./dbGuard.js";
import { novaFabrica } from "./factory.js";
import { guardarSistema, restaurarSistema, type LinhaSistema } from "./sistemaGuard.js";
import { decryptSecret, encryptSecret, parseKeyRing, secretHeader } from "../utils/crypto.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";

const BACKEND = fileURLToPath(new URL("../..", import.meta.url));
const SCRIPT = fileURLToPath(new URL("../../scripts/rotate-encryption-key.mjs", import.meta.url));

const A = randomBytes(32).toString("base64");
const B = randomBytes(32).toString("base64");
const KID_A = "teste-a";
const KID_B = "teste-b";
const ENV_TROCA = {
  APP_ENCRYPTION_KEY: B,
  APP_ENCRYPTION_KEY_ID: KID_B,
  APP_ENCRYPTION_KEY_PREVIOUS: A,
  APP_ENCRYPTION_KEY_PREVIOUS_ID: KID_A,
};
const ringTroca = () => parseKeyRing(ENV_TROCA);
const keyA = Buffer.from(A, "base64");
const ringA = parseKeyRing({ APP_ENCRYPTION_KEY: A, APP_ENCRYPTION_KEY_ID: KID_A });

const META = `EAA${randomBytes(12).toString("hex")}`;
const CAPI = `EAAcapi${randomBytes(12).toString("hex")}`;
const KIWI = `kiwi-puro-${randomBytes(8).toString("hex")}`;
const EVO = `evo-token-${randomBytes(8).toString("hex")}`;
const OFICIAL = `EAAoficial${randomBytes(12).toString("hex")}`;
const SEMEADOS = [META, CAPI, KIWI, EVO, OFICIAL];
const rotuloConta = (id: string) => `WhatsAppCloudAccount.accessToken#${id}`;

function rodar(args: string[], env: Record<string, string> = ENV_TROCA) {
  const r = spawnSync(process.execPath, ["--import", "tsx", SCRIPT, ...args], {
    cwd: BACKEND,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", DATABASE_URL: process.env.DATABASE_URL ?? "", NODE_ENV: "test", ...env },
  });
  const saida = `${r.stdout}\n${r.stderr}`;
  const i = r.stdout.indexOf("{");
  const json = i >= 0 ? JSON.parse(r.stdout.slice(i, r.stdout.lastIndexOf("}") + 1)) : null;
  return { code: r.status, saida, json };
}

let db: PrismaClient;
/** Linhas _system pré-existentes (de outros testes ou do banco reaproveitado): o script recifra tudo, então saem de cena e voltam intactas. */
let sistemaAntes: LinhaSistema[] = [];
let f: ReturnType<typeof novaFabrica>;
const ids = { cli1: "", cli2: "", org: "", pixel: "", chave: "", wa1: "", wa2: "" };

/** Conta oficial: canal + cadastro, por SQL cru. */
async function contaOficial(n: number, token: string | null): Promise<string> {
  const ca = `${f.prefixo}-ca${n}`;
  const wa = `${f.prefixo}-wa${n}`;
  await db.$executeRawUnsafe(
    `INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
     VALUES ($1, 'whatsapp', $2, $3, $4, 'CLIENT', 'whatsapp_cloud', 'whatsapp')`,
    ca,
    `${f.prefixo}-num${n}`,
    ids.cli1,
    ids.org,
  );
  await db.$executeRawUnsafe(`INSERT INTO whatsapp_cloud_accounts (id, channel_account_id, access_token, updated_at) VALUES ($1, $2, $3, now())`, wa, ca, token);
  return wa;
}
const tokenConta = async (id: string) =>
  (await db.$queryRawUnsafe<Array<{ access_token: string | null }>>(`SELECT access_token FROM whatsapp_cloud_accounts WHERE id = $1`, id))[0].access_token;

async function valores() {
  const c = await db.$queryRawUnsafe<Array<{ id: string; meta_token: string | null; kiwify_webhook_token: string | null }>>(
    `SELECT id, meta_token, kiwify_webhook_token FROM clients WHERE id IN ($1, $2) ORDER BY id`,
    ids.cli1,
    ids.cli2,
  );
  const p = await db.$queryRawUnsafe<Array<{ capi_token: string }>>(`SELECT capi_token FROM client_pixels WHERE id = $1`, ids.pixel);
  const s = await db.$queryRawUnsafe<Array<{ value: Record<string, string> }>>(
    `SELECT value FROM app_settings WHERE organization_id = $1 AND key = $2`,
    ids.org,
    ids.chave,
  );
  const porId = new Map(c.map((l) => [l.id, l]));
  return { meta: porId.get(ids.cli1)!.meta_token!, kiwi: porId.get(ids.cli2)!.kiwify_webhook_token!, capi: p[0].capi_token, settings: s[0].value };
}

before(async () => {
  if (!enabled) return;
  assertTestDatabase(process.env.DATABASE_URL);
  db = new PrismaClient();
  sistemaAntes = await guardarSistema(db);
  try {
    await db.$executeRawUnsafe(`DELETE FROM app_settings WHERE organization_id = '_system'`);
    await preparar();
  } catch (e) {
    // before falhou depois de apagar: devolve o que existia (o after pode não rodar)
    await restaurarSistema(db, sistemaAntes);
    throw e;
  }
});

async function preparar() {
  f = novaFabrica(db);
  const org = await f.organizacao();
  const cli1 = await f.cliente(org);
  const cli2 = await f.cliente(org);
  Object.assign(ids, { org: org.id, cli1: cli1.id, cli2: cli2.id, pixel: `${f.prefixo}-px`, chave: `${f.prefixo}-evogo` });
  await db.$executeRawUnsafe(`UPDATE clients SET meta_token = $1 WHERE id = $2`, encryptSecret(META, keyA, "Client.metaToken"), ids.cli1);
  await db.$executeRawUnsafe(`UPDATE clients SET kiwify_webhook_token = $1 WHERE id = $2`, KIWI, ids.cli2);
  await db.$executeRawUnsafe(
    `INSERT INTO client_pixels (id, client_id, pixel_id, pixel_key, capi_token) VALUES ($1, $2, '123', $3, $4)`,
    ids.pixel,
    ids.cli1,
    `${f.prefixo}-pk`,
    encryptSecret(CAPI, keyA),
  );
  const value = { url: "http://evogo.local", token: encryptSecret(EVO, keyA, "AppSetting.value.token") };
  await db.$executeRawUnsafe(
    `INSERT INTO app_settings (organization_id, key, value, updated_at) VALUES ($1, $2, $3::jsonb, now())`,
    ids.org,
    ids.chave,
    JSON.stringify(value),
  );
  ids.wa1 = await contaOficial(1, null);
  await db.$executeRawUnsafe(`UPDATE whatsapp_cloud_accounts SET access_token = $1 WHERE id = $2`, encryptSecret(OFICIAL, ringA, rotuloConta(ids.wa1)), ids.wa1);
  ids.wa2 = await contaOficial(2, null);
}

after(async () => {
  if (!enabled) return;
  try {
    await db.$executeRawUnsafe(`DELETE FROM app_settings WHERE organization_id = $1`, ids.org);
    await db.$executeRawUnsafe(`DELETE FROM client_pixels WHERE id = $1`, ids.pixel);
    await db.$executeRawUnsafe(`DELETE FROM whatsapp_cloud_accounts WHERE id LIKE $1`, `${f.prefixo}-wa%`);
    await db.$executeRawUnsafe(`DELETE FROM channel_accounts WHERE id LIKE $1`, `${f.prefixo}-ca%`);
    await f.limpar();
  } finally {
    try {
      await restaurarSistema(db, sistemaAntes);
    } finally {
      await db.$disconnect();
    }
  }
});

test("sem APP_ENCRYPTION_KEY_ID ou sem APP_ENCRYPTION_KEY: sai 1 com mensagem curta", { skip }, () => {
  const semKid = rodar([], { APP_ENCRYPTION_KEY: B });
  assert.equal(semKid.code, 1);
  assert.match(semKid.saida, /APP_ENCRYPTION_KEY_ID não definida/);
  assert.ok(!semKid.saida.includes(B));
  const semChave = rodar(["--aplicar"], { APP_ENCRYPTION_KEY_ID: KID_B });
  assert.equal(semChave.code, 1);
  assert.match(semChave.saida, /APP_ENCRYPTION_KEY não definida/);
});

test("sem opção só conta: nada muda no banco", { skip }, async () => {
  const antes = await valores();
  const r = rodar([]);
  assert.equal(r.code, 0, r.saida);
  assert.equal(r.json.modo, "contar");
  assert.ok(r.json.colunas["clients.meta_token"].aRecifrar >= 1);
  assert.ok(r.json.colunas["app_settings.value.token"].aRecifrar >= 1);
  assert.ok(r.json.colunas["whatsapp_cloud_accounts.access_token"].aRecifrar >= 1);
  assert.deepEqual(await valores(), antes);
});

test("--aplicar recifra tudo em v3 com o kid atual; a segunda rodada não recifra nada; --verify sai 0", { skip }, async () => {
  const r = rodar(["--aplicar"]);
  assert.equal(r.code, 0, r.saida);
  assert.ok(r.json.total.recifrados >= 4);
  for (const s of SEMEADOS) assert.ok(!r.saida.includes(s));

  const v = await valores();
  const ring = ringTroca();
  const pre = `enc:v3:${KID_B}:`;
  for (const x of [v.meta, v.kiwi, v.capi, v.settings.token]) assert.ok(x.startsWith(pre), "não ficou em v3 com o kid atual");
  assert.equal(decryptSecret(v.meta, ring, "Client.metaToken"), META);
  assert.equal(decryptSecret(v.kiwi, ring, "Client.kiwifyWebhookToken"), KIWI);
  assert.equal(decryptSecret(v.capi, ring, "ClientPixel.capiToken"), CAPI);
  assert.equal(decryptSecret(v.settings.token, ring, "AppSetting.value.token"), EVO);
  assert.equal(v.settings.url, "http://evogo.local");
  // Só com a chave nova (a anterior já fora) tudo abre
  const soB = parseKeyRing({ APP_ENCRYPTION_KEY: B, APP_ENCRYPTION_KEY_ID: KID_B });
  assert.equal(decryptSecret(v.capi, soB, "ClientPixel.capiToken"), CAPI);

  // Conta oficial: kid novo, mesmo rótulo da linha
  const oficial = (await tokenConta(ids.wa1))!;
  assert.ok(oficial.startsWith(pre));
  assert.equal(secretHeader(oficial)!.label, rotuloConta(ids.wa1));
  assert.equal(decryptSecret(oficial, soB, rotuloConta(ids.wa1)), OFICIAL);

  const deNovo = rodar(["--aplicar"]);
  assert.equal(deNovo.code, 0, deNovo.saida);
  assert.equal(deNovo.json.total.recifrados, 0);
  assert.deepEqual(await valores(), v);

  const ver = rodar(["--verify"]);
  assert.equal(ver.code, 0, ver.saida);
  assert.equal(ver.json.total.falhas, 0);
  assert.equal(ver.json.total.pendentes, 0);
});

test("token da conta oficial colado em outra conta: falha, saída 2, não é tocado e não aparece", { skip }, async () => {
  const doUm = (await tokenConta(ids.wa1))!;
  await db.$executeRawUnsafe(`UPDATE whatsapp_cloud_accounts SET access_token = $1 WHERE id = $2`, doUm, ids.wa2);
  try {
    for (const modo of [[], ["--aplicar"], ["--verify"]]) {
      const r = rodar(modo);
      assert.equal(r.code, 2, r.saida);
      assert.equal(r.json.colunas["whatsapp_cloud_accounts.access_token"].falhas, 1);
      for (const s of SEMEADOS) assert.ok(!r.saida.includes(s), "segredo semeado apareceu na saída");
      assert.ok(!r.saida.includes(doUm));
    }
    assert.equal(await tokenConta(ids.wa2), doUm);
    assert.equal(await tokenConta(ids.wa1), doUm);
  } finally {
    await db.$executeRawUnsafe(`UPDATE whatsapp_cloud_accounts SET access_token = NULL WHERE id = $1`, ids.wa2);
  }
});

test("valor que não abre: não muda, saída 2 e nada dos segredos na saída", { skip }, async () => {
  const bom = encryptSecret(META, keyA, "Client.metaToken");
  const partes = bom.split(":");
  const ult = partes[partes.length - 1];
  partes[partes.length - 1] = (ult[0] === "A" ? "B" : "A") + ult.slice(1);
  const ruim = partes.join(":");
  await db.$executeRawUnsafe(`UPDATE clients SET meta_token = $1 WHERE id = $2`, ruim, ids.cli1);
  // Valor de outra coluna colado aqui também não abre
  await db.$executeRawUnsafe(`UPDATE clients SET kiwify_webhook_token = $1 WHERE id = $2`, encryptSecret(KIWI, keyA, "Client.metaToken"), ids.cli2);
  const colado = (await valores()).kiwi;

  for (const modo of [[], ["--aplicar"], ["--verify"]]) {
    const r = rodar(modo);
    assert.equal(r.code, 2, r.saida);
    assert.ok(r.json.colunas["clients.meta_token"].falhas >= 1);
    assert.ok(r.json.colunas["clients.kiwify_webhook_token"].falhas >= 1);
    for (const s of SEMEADOS) assert.ok(!r.saida.includes(s), "segredo semeado apareceu na saída");
    assert.ok(!r.saida.includes("EAA"), "EAA apareceu na saída");
    assert.ok(!r.saida.includes(ruim) && !r.saida.includes(A) && !r.saida.includes(B));
  }
  const v = await valores();
  assert.equal(v.meta, ruim);
  assert.equal(v.kiwi, colado);
});

test("corrida: valor mudado entre a leitura e o UPDATE não é sobrescrito e conta em corrida", { skip }, async () => {
  const caminho = new URL("../../scripts/rotate-encryption-key.mjs", import.meta.url).href;
  const { rotacionar } = await import(caminho);
  await db.$executeRawUnsafe(`UPDATE client_pixels SET capi_token = $1 WHERE id = $2`, encryptSecret(CAPI, keyA), ids.pixel);
  const novo = encryptSecret("valor-novo-da-app", keyA, "ClientPixel.capiToken");
  let mexeu = false;
  const espiao = new Proxy(db, {
    get(alvo, prop, rec) {
      if (prop !== "$executeRawUnsafe") return Reflect.get(alvo, prop, rec);
      return async (sql: string, ...params: unknown[]) => {
        if (!mexeu && sql.includes("client_pixels") && params.includes(ids.pixel)) {
          mexeu = true;
          await alvo.$executeRawUnsafe(`UPDATE client_pixels SET capi_token = $1 WHERE id = $2`, novo, ids.pixel);
        }
        return alvo.$executeRawUnsafe(sql, ...params);
      };
    },
  });
  const r = await rotacionar(espiao, ringTroca(), "aplicar");
  assert.ok(mexeu);
  assert.ok(r.colunas["client_pixels.capi_token"].corrida >= 1);
  assert.equal((await valores()).capi, novo);
});

test("inventário inclui conta oficial e amostras de cada kid", { skip }, async () => {
  const { secretsInventory } = await import("../modules/ops/secrets.boot.js");
  await db.$executeRawUnsafe(`UPDATE whatsapp_cloud_accounts SET access_token = $1 WHERE id = $2`, encryptSecret(OFICIAL, ringA, rotuloConta(ids.wa1)), ids.wa1);
  const novo = encryptSecret("novo", ringTroca(), "Client.metaToken");
  await db.$executeRawUnsafe(`UPDATE clients SET meta_token = $1 WHERE id = $2`, novo, ids.cli2);
  try {
    const inv = await secretsInventory();
    assert.ok(inv.samples.some(s => s.label === rotuloConta(ids.wa1) && secretHeader(s.value)?.kid === KID_A));
    assert.ok(inv.samples.some(s => secretHeader(s.value)?.kid === KID_B));
  } finally {
    await db.$executeRawUnsafe(`UPDATE clients SET meta_token = NULL WHERE id = $1`, ids.cli2);
  }
});
