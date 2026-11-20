/**
 * Hash do IP do visitante para guardar no banco (tracking e retenção): HMAC-SHA256 com chave.
 *
 * SHA-256 puro de um IPv4 se desfaz por força bruta (2^32 tentativas). Com chave, o hash só é
 * reproduzível por quem tem o segredo. Chave:
 * - TRACKING_HASH_KEY, se definida (qualquer texto longo; recomendado `openssl rand -base64 32`);
 * - senão, derivada de APP_ENCRYPTION_KEY por HKDF-SHA256 (info "growthos:tracking-ip-hash");
 * - sem nenhuma das duas (só em dev): SHA-256 puro, como antes.
 * Hashes antigos (SHA-256 puro) ficam como estão: valor que já é hex de 64 caracteres não é refeito.
 */
import { createHash, createHmac, hkdfSync } from "node:crypto";
import { parseEncryptionKey } from "./crypto.js";

const HKDF_INFO = "growthos:tracking-ip-hash";
const HEX64 = /^[0-9a-f]{64}$/;

/** Chave do hash a partir das variáveis (pura, para teste). null = sem chave. */
export function deriveIpHashKey(trackingHashKey: string | undefined, appEncryptionKey: string | undefined): Buffer | null {
  const own = (trackingHashKey ?? "").trim();
  if (own) return Buffer.from(own, "utf8");
  const master = parseEncryptionKey(appEncryptionKey);
  if (!master) return null;
  return Buffer.from(hkdfSync("sha256", master, Buffer.alloc(0), HKDF_INFO, 32));
}

let cached: Buffer | null | undefined;

function key(): Buffer | null {
  if (cached === undefined) cached = deriveIpHashKey(process.env.TRACKING_HASH_KEY, process.env.APP_ENCRYPTION_KEY);
  return cached;
}

/** Só para testes: força a releitura do ambiente. */
export function resetIpHashKeyForTests(): void {
  cached = undefined;
}

/** Hash de um texto com a chave dada (null = SHA-256 puro). Pura. */
export function keyedIpHash(value: string, k: Buffer | null): string {
  return k ? createHmac("sha256", k).update(value, "utf8").digest("hex") : createHash("sha256").update(value, "utf8").digest("hex");
}

/** IP para guardar no banco: hash com chave (nunca o IP em claro). Já em hash → devolve igual. */
export function hashIpKeyed(ip: string | null | undefined): string | null {
  const s = typeof ip === "string" ? ip.trim() : "";
  if (!s) return null;
  return HEX64.test(s) ? s : keyedIpHash(s, key());
}
