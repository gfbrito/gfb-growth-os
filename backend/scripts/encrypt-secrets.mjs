/**
 * Cifra os segredos que ainda estão em texto puro no banco (P1-14). Idempotente: valor já
 * cifrado ("enc:v1:") é pulado, e cada UPDATE só vale se o valor ainda for o lido (corrida segura).
 *
 * Campos: clients.meta_token · clients.sales_webhook_secret · clients.kiwify_webhook_token ·
 *         clients.hotmart_hottok · clients.eduzz_webhook_key · client_pixels.capi_token · launch_webhooks.secret ·
 *         app_settings.value → "token" (EvoGo), "pass" (SMTP) e "privateKey" (VAPID do Web Push)
 *
 * Uso (dentro do container do backend, com APP_ENCRYPTION_KEY definida):
 *   node scripts/encrypt-secrets.mjs --dry-run   # só conta
 *   node scripts/encrypt-secrets.mjs             # cifra
 *   node scripts/encrypt-secrets.mjs --verify    # confere se a chave decifra tudo o que está cifrado
 * Fora do container (dev): npx tsx scripts/encrypt-secrets.mjs ...
 *
 * Antes de rodar em produção: pg_dump, e a chave guardada também FORA do VPS.
 */
import { PrismaClient } from "@prisma/client";

// Mesma implementação da aplicação: dist/ na imagem; src/ com tsx no dev.
const crypto = await import("../dist/utils/crypto.js").catch(() => import("../src/utils/crypto.ts"));
const { encryptSecret, decryptSecret, isEncrypted, encryptionKey } = crypto;

const DRY = process.argv.includes("--dry-run");
const VERIFY = process.argv.includes("--verify");
const JSON_PROPS = ["token", "pass", "privateKey"];

const key = encryptionKey();
if (!key) {
  console.error("APP_ENCRYPTION_KEY não definida (gere com: openssl rand -base64 32).");
  process.exit(1);
}

const prisma = new PrismaClient();
const stats = { cifrados: 0, jaCifrados: 0, falhasVerify: 0, corrida: 0 };

/** Colunas texto: tabela por tabela, linha por linha (poucas linhas). */
async function columns() {
  const targets = [
    { model: prisma.client, idField: "id", col: "metaToken", aad: "Client.metaToken", label: "clients.meta_token" },
    { model: prisma.client, idField: "id", col: "salesWebhookSecret", aad: "Client.salesWebhookSecret", label: "clients.sales_webhook_secret" },
    { model: prisma.client, idField: "id", col: "kiwifyWebhookToken", aad: "Client.kiwifyWebhookToken", label: "clients.kiwify_webhook_token" },
    { model: prisma.client, idField: "id", col: "hotmartHottok", aad: "Client.hotmartHottok", label: "clients.hotmart_hottok" },
    { model: prisma.client, idField: "id", col: "eduzzWebhookKey", aad: "Client.eduzzWebhookKey", label: "clients.eduzz_webhook_key" },
    { model: prisma.clientPixel, idField: "id", col: "capiToken", aad: "ClientPixel.capiToken", label: "client_pixels.capi_token" },
    { model: prisma.launchWebhook, idField: "id", col: "secret", aad: "LaunchWebhook.secret", label: "launch_webhooks.secret" },
  ];
  for (const t of targets) {
    const rows = await t.model.findMany({ where: { [t.col]: { not: "" } }, select: { [t.idField]: true, [t.col]: true } });
    let n = 0;
    for (const r of rows) {
      const v = r[t.col];
      if (typeof v !== "string" || v === "") continue;
      if (isEncrypted(v)) {
        stats.jaCifrados++;
        if (VERIFY) verifyOne(v, `${t.label} ${r[t.idField]}`);
        continue;
      }
      if (VERIFY) continue;
      n++;
      if (DRY) continue;
      const res = await t.model.updateMany({ where: { [t.idField]: r[t.idField], [t.col]: v }, data: { [t.col]: encryptSecret(v, key, t.aad) } });
      if (res.count) stats.cifrados++;
      else stats.corrida++;
    }
    console.log(`${t.label}: ${n} em texto puro${DRY || VERIFY ? "" : " (cifrados)"}`);
  }
}

async function appSettings() {
  const rows = await prisma.appSetting.findMany();
  let n = 0;
  for (const r of rows) {
    const v = r.value;
    if (!v || typeof v !== "object" || Array.isArray(v)) continue;
    let changed = false;
    const next = { ...v };
    for (const p of JSON_PROPS) {
      const s = v[p];
      if (typeof s !== "string" || s === "") continue;
      if (isEncrypted(s)) {
        stats.jaCifrados++;
        if (VERIFY) verifyOne(s, `app_settings ${r.organizationId}/${r.key}.${p}`);
        continue;
      }
      next[p] = encryptSecret(s, key, `AppSetting.value.${p}`);
      changed = true;
    }
    if (!changed || VERIFY) continue;
    n++;
    if (DRY) continue;
    const res = await prisma.appSetting.updateMany({
      where: { organizationId: r.organizationId, key: r.key, value: { equals: v } },
      data: { value: next },
    });
    if (res.count) stats.cifrados++;
    else stats.corrida++;
  }
  console.log(`app_settings: ${n} linha(s) com token/senha em texto puro${DRY || VERIFY ? "" : " (cifradas)"}`);
}

function verifyOne(v, where) {
  try {
    decryptSecret(v, key);
  } catch {
    stats.falhasVerify++;
    console.error(`NÃO decifra: ${where}`);
  }
}

try {
  await columns();
  await appSettings();
  console.log(JSON.stringify({ modo: DRY ? "dry-run" : VERIFY ? "verify" : "cifrar", ...stats }));
  if (stats.corrida) console.log("Algumas linhas mudaram durante a execução: rode de novo.");
  if (stats.falhasVerify) process.exitCode = 2;
} catch (err) {
  console.error(err?.message ?? err);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
