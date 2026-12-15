/**
 * Checagem de boot da criptografia de segredos (P1-14).
 *
 * - Chave com formato inválido → não sobe.
 * - Produção sem APP_ENCRYPTION_KEY e com valor cifrado no banco → não sobe (nada funcionaria).
 * - Produção sem APP_ENCRYPTION_KEY, mesmo sem nada cifrado → não sobe (sem a chave os tokens
 *   novos seriam gravados em texto puro sem ninguém perceber).
 * - Chave presente mas não decifra um valor do banco (chave trocada) → não sobe.
 * - Chave presente e ainda há texto puro → aviso para rodar scripts/encrypt-secrets.mjs.
 * - V3.8-a: kid em formato errado, kid atual igual ao anterior ou chave anterior sem kid (e vice-versa)
 *   → não sobe. A amostra é aberta com o chaveiro (atual e anterior).
 */
import { prismaBase } from "../../services/prisma.js";
import { decryptSecret, encryptionKeyRing, ENC_ANY_PREFIX, parseKeyRing, SecretKeyError, type KeyRing, type KeyRingEnv } from "../../utils/crypto.js";
import { logger } from "../../utils/logger.js";

export interface SecretsInventory {
  encrypted: number;
  plaintext: number;
  /** Uma amostra por versão e kid, inclusive colunas presas à linha. */
  samples: Array<{ value: string; label: string | null }>;
}

export type BootDecision = { level: "ok" | "warn" | "fatal"; message: string };

/** Decisão pura (testada em secrets.boot.test.ts). */
export function secretsBootDecision(p: {
  production: boolean;
  keyError: string | null;
  hasKey: boolean;
  inv: SecretsInventory | null;
  sampleOk: boolean | null;
}): BootDecision {
  if (p.keyError) return { level: "fatal", message: p.keyError };
  // Produção sem chave não sobe, nem com o banco fora (não depende do inventário)
  if (p.production && !p.hasKey) {
    return { level: "fatal", message: "APP_ENCRYPTION_KEY não definida em produção: tokens e senhas iriam para o banco em texto puro (P1-14)" };
  }
  if (!p.inv) {
    return { level: "warn", message: "Não foi possível conferir os segredos no banco no boot (banco indisponível?)" };
  }
  if (!p.hasKey) {
    if (p.inv.encrypted > 0) {
      return { level: "warn", message: `Há ${p.inv.encrypted} segredo(s) cifrado(s) no banco e APP_ENCRYPTION_KEY não está definida` };
    }
    return { level: "ok", message: "Sem APP_ENCRYPTION_KEY (dev): segredos em texto puro" };
  }
  if (p.sampleOk === false) return { level: "fatal", message: "APP_ENCRYPTION_KEY não decifra os segredos do banco (chave trocada?)" };
  if (p.inv.plaintext > 0) {
    return { level: "warn", message: `${p.inv.plaintext} segredo(s) ainda em texto puro: rode node scripts/encrypt-secrets.mjs` };
  }
  return { level: "ok", message: "Segredos cifrados em repouso" };
}

/** Erro de configuração das chaves (mensagem sem a chave) ou null se está tudo certo. */
export function keyRingBootError(e: KeyRingEnv): string | null {
  try {
    parseKeyRing(e);
    return null;
  } catch (err) {
    if (!(err instanceof SecretKeyError)) throw err;
    return err.message;
  }
}

/** Conta valores cifrados e em texto puro nas colunas de segredo (SQL cru: lê o que está gravado). */
export async function secretsInventory(): Promise<SecretsInventory> {
  const like = `${ENC_ANY_PREFIX}%`;
  const rows = await prismaBase.$queryRaw<Array<{ enc: bigint; plain: bigint; samples: Array<{ value: string; label: string | null }> }>>`
    WITH v AS (
      SELECT meta_token AS s, NULL::text AS label FROM clients WHERE meta_token IS NOT NULL AND meta_token <> ''
      UNION ALL SELECT sales_webhook_secret, NULL::text FROM clients WHERE coalesce(sales_webhook_secret, '') <> ''
      UNION ALL SELECT kiwify_webhook_token, NULL::text FROM clients WHERE coalesce(kiwify_webhook_token, '') <> ''
      UNION ALL SELECT hotmart_hottok, NULL::text FROM clients WHERE coalesce(hotmart_hottok, '') <> ''
      UNION ALL SELECT eduzz_webhook_key, NULL::text FROM clients WHERE coalesce(eduzz_webhook_key, '') <> ''
      UNION ALL SELECT capi_token, NULL::text FROM client_pixels WHERE capi_token <> ''
      UNION ALL SELECT secret, NULL::text FROM launch_webhooks WHERE secret <> ''
      UNION ALL SELECT value->>'token', NULL::text FROM app_settings WHERE coalesce(value->>'token', '') <> ''
      UNION ALL SELECT value->>'pass', NULL::text FROM app_settings WHERE coalesce(value->>'pass', '') <> ''
      UNION ALL SELECT value->>'privateKey', NULL::text FROM app_settings WHERE coalesce(value->>'privateKey', '') <> ''
      UNION ALL SELECT access_token, 'WhatsAppCloudAccount.accessToken#' || id FROM whatsapp_cloud_accounts WHERE coalesce(access_token, '') <> ''
    ), samples AS (
      SELECT DISTINCT ON (split_part(s, ':', 2), CASE WHEN s LIKE 'enc:v3:%' THEN split_part(s, ':', 3) ELSE '' END, label IS NOT NULL) s, label
      FROM v WHERE s LIKE ${like}
      ORDER BY split_part(s, ':', 2), CASE WHEN s LIKE 'enc:v3:%' THEN split_part(s, ':', 3) ELSE '' END, label IS NOT NULL
    )
    SELECT count(*) FILTER (WHERE s LIKE ${like}) AS enc,
           count(*) FILTER (WHERE s NOT LIKE ${like}) AS plain,
           (SELECT coalesce(json_agg(json_build_object('value', s, 'label', label)), '[]'::json) FROM samples) AS samples
    FROM v`;
  const r = rows[0];
  return { encrypted: Number(r?.enc ?? 0), plaintext: Number(r?.plain ?? 0), samples: r?.samples ?? [] };
}

/** Confere todas as amostras sem expor seus valores. */
export function samplesDecrypt(samples: SecretsInventory["samples"], ring: KeyRing): boolean | null {
  if (!samples.length) return null;
  try {
    for (const sample of samples) decryptSecret(sample.value, ring, sample.label ?? undefined);
    return true;
  } catch (err) {
    if (!(err instanceof SecretKeyError)) throw err;
    return false;
  }
}

/** Roda no boot (server.ts). Devolve false se o processo NÃO deve subir. */
export async function checkSecretsAtBoot(): Promise<boolean> {
  let keyError: string | null = null;
  let ring: KeyRing | null = null;
  try {
    ring = encryptionKeyRing();
  } catch (err) {
    keyError = (err as Error).message;
  }
  const key = ring?.current?.key ?? null;
  let inv: SecretsInventory | null = null;
  if (!keyError) {
    try {
      inv = await secretsInventory();
    } catch (err) {
      logger.warn({ err: (err as Error)?.message }, "Segredos: falha ao inventariar no boot");
    }
  }
  const sampleOk = key && inv ? samplesDecrypt(inv.samples, ring!) : null;
  const d = secretsBootDecision({ production: process.env.NODE_ENV === "production", keyError, hasKey: !!key, inv, sampleOk });
  const info = { encrypted: inv?.encrypted, plaintext: inv?.plaintext };
  if (d.level === "fatal") logger.fatal(info, `Segredos: ${d.message}. Encerrando.`);
  else if (d.level === "warn") logger.warn(info, `Segredos: ${d.message}`);
  else logger.info(info, `Segredos: ${d.message}`);
  return d.level !== "fatal";
}
