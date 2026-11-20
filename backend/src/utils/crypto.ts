/**
 * Criptografia de segredos em repouso (P1-14): AES-256-GCM com APP_ENCRYPTION_KEY.
 *
 * Formato versionado: "enc:v1:<iv>:<tag>:<cifrado>" (base64url; IV de 12 bytes aleatório por valor).
 * - Sem chave, encryptSecret devolve o texto como está (dev, ou produção ainda não migrada).
 * - decryptSecret aceita texto puro antigo (devolve igual) e só exige a chave para valores "enc:v1:".
 * - Gere a chave com `openssl rand -base64 32` e guarde uma cópia FORA do VPS: sem ela os
 *   tokens cifrados no banco (e nos dumps) não voltam.
 *
 * A aplicação nos campos do banco é transparente: ver services/prisma.secrets.ts.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export const ENC_PREFIX = "enc:v1:";

/** Erro de chave ausente/errada ou de valor adulterado. */
export class SecretKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretKeyError";
  }
}

/** Lê a chave (32 bytes em base64). Vazio → null. Formato inválido → lança. */
export function parseEncryptionKey(raw: string | undefined): Buffer | null {
  const v = (raw ?? "").trim();
  if (!v) return null;
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(v)) throw new SecretKeyError("APP_ENCRYPTION_KEY deve estar em base64 (gere com: openssl rand -base64 32)");
  const key = Buffer.from(v.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  if (key.length !== 32) throw new SecretKeyError(`APP_ENCRYPTION_KEY deve ter 32 bytes (tem ${key.length}); gere com: openssl rand -base64 32`);
  return key;
}

let cachedKey: Buffer | null | undefined;
let cachedKeyError: SecretKeyError | null = null;

/** Chave do processo (lida uma vez de APP_ENCRYPTION_KEY). Formato inválido → lança sempre. */
export function encryptionKey(): Buffer | null {
  if (cachedKey === undefined && !cachedKeyError) {
    try {
      cachedKey = parseEncryptionKey(process.env.APP_ENCRYPTION_KEY);
    } catch (err) {
      cachedKeyError = err as SecretKeyError;
    }
  }
  if (cachedKeyError) throw cachedKeyError;
  return cachedKey ?? null;
}

/** Só para testes e scripts: troca a chave sem reiniciar o processo (undefined = reler o ambiente). */
export function setEncryptionKeyForTests(raw: string | undefined | null): void {
  cachedKeyError = null;
  cachedKey = raw === undefined ? undefined : parseEncryptionKey(raw ?? "");
}

export const isEncrypted = (v: unknown): v is string => typeof v === "string" && v.startsWith(ENC_PREFIX);

/** Cifra. Sem chave, vazio ou já cifrado → devolve igual. */
export function encryptSecret(plain: string, key: Buffer | null = encryptionKey()): string {
  if (!key || plain === "" || isEncrypted(plain)) return plain;
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return `${ENC_PREFIX}${iv.toString("base64url")}:${c.getAuthTag().toString("base64url")}:${ct.toString("base64url")}`;
}

/** Decifra. Texto puro (legado) → devolve igual. Valor cifrado sem chave, com chave errada ou adulterado → lança. */
export function decryptSecret(value: string, key: Buffer | null = encryptionKey()): string {
  if (!isEncrypted(value)) return value;
  if (!key) throw new SecretKeyError("Há segredo cifrado no banco e APP_ENCRYPTION_KEY não está definida");
  const parts = value.slice(ENC_PREFIX.length).split(":");
  if (parts.length !== 3) throw new SecretKeyError("Segredo cifrado em formato inválido");
  const [iv, tag, ct] = parts.map((p) => Buffer.from(p, "base64url"));
  if (iv.length !== 12 || tag.length !== 16) throw new SecretKeyError("Segredo cifrado em formato inválido");
  try {
    const d = createDecipheriv("aes-256-gcm", key, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(ct), d.final()]).toString("utf8");
  } catch {
    throw new SecretKeyError("Não foi possível decifrar um segredo (APP_ENCRYPTION_KEY errada ou valor adulterado)");
  }
}
