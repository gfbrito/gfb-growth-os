/**
 * Criptografia de segredos em repouso (P1-14): AES-256-GCM com APP_ENCRYPTION_KEY.
 *
 * Formato versionado (base64url; IV de 12 bytes aleatório por valor):
 * - "enc:v2:<rótulo>:<iv>:<tag>:<cifrado>": o rótulo é "<Model>.<campo>" (ex.: "Client.metaToken")
 *   e entra como AAD do GCM. O texto cifrado fica ligado à coluna: copiado para outra coluna,
 *   a leitura recusa (decryptSecret com `expected`). É o que se grava agora.
 * - "enc:v1:<iv>:<tag>:<cifrado>": legado, sem AAD; continua sendo lido.
 * - "enc:v3:<kid>:<rótulo>:<iv>:<tag>:<cifrado>" (V3.8-a): diz com qual chave foi cifrado; AAD =
 *   "v3|<kid>|<rótulo>". Só é gravado com APP_ENCRYPTION_KEY_ID definida; sem ela grava v2 como antes.
 * - APP_ENCRYPTION_KEY_PREVIOUS (+ _PREVIOUS_ID) só lê: abre v3 do seu kid e v1/v2 que a atual não abre.
 * - Sem chave, encryptSecret devolve o texto como está (dev). Em produção o boot não sobe sem a
 *   chave (ops/secrets.boot.ts).
 * - decryptSecret aceita texto puro antigo (devolve igual) e só exige a chave para valores "enc:".
 * - Gere a chave com `openssl rand -base64 32` e guarde uma cópia FORA do VPS: sem ela os
 *   tokens cifrados no banco (e nos dumps) não voltam.
 *
 * A aplicação nos campos do banco é transparente: ver services/prisma.secrets.ts.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export const ENC_PREFIX = "enc:v1:";
export const ENC_PREFIX_V2 = "enc:v2:";
export const ENC_PREFIX_V3 = "enc:v3:";
/** Prefixo comum às versões (para LIKE no SQL). */
export const ENC_ANY_PREFIX = "enc:v";

const KID_RE = /^[a-z0-9-]{1,32}$/;

/** Erro de chave ausente/errada ou de valor adulterado. */
export class SecretKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretKeyError";
  }
}

/** Valor que já chega cifrado na escrita (entrada inválida do chamador). */
export class EncryptedInputError extends SecretKeyError {
  constructor(message: string) {
    super(message);
    this.name = "EncryptedInputError";
  }
}

/** Lê a chave (32 bytes em base64). Vazio → null. Formato inválido → lança (sem mostrar o valor). */
export function parseEncryptionKey(raw: string | undefined, name = "APP_ENCRYPTION_KEY"): Buffer | null {
  const v = (raw ?? "").trim();
  if (!v) return null;
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(v)) throw new SecretKeyError(`${name} deve estar em base64 (gere com: openssl rand -base64 32)`);
  const key = Buffer.from(v.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  if (key.length !== 32) throw new SecretKeyError(`${name} deve ter 32 bytes (tem ${key.length}); gere com: openssl rand -base64 32`);
  return key;
}

/** Identificador de chave: a-z, 0-9 e hífen, até 32. Vazio → null. */
export function parseKeyId(raw: string | undefined, name = "APP_ENCRYPTION_KEY_ID"): string | null {
  const v = (raw ?? "").trim();
  if (!v) return null;
  if (!KID_RE.test(v)) throw new SecretKeyError(`${name} em formato inválido: use só a-z, 0-9 e hífen, até 32 caracteres`);
  return v;
}

export interface KeyEntry {
  key: Buffer;
  kid: string | null;
}
/** Chave atual (grava e lê) e anterior (só lê). */
export interface KeyRing {
  current: KeyEntry | null;
  previous: KeyEntry | null;
}

export interface KeyRingEnv {
  APP_ENCRYPTION_KEY?: string;
  APP_ENCRYPTION_KEY_ID?: string;
  APP_ENCRYPTION_KEY_PREVIOUS?: string;
  APP_ENCRYPTION_KEY_PREVIOUS_ID?: string;
}

/** Monta e confere o chaveiro. Combinação inválida → lança, sem mostrar chave. */
export function parseKeyRing(e: KeyRingEnv): KeyRing {
  const key = parseEncryptionKey(e.APP_ENCRYPTION_KEY);
  const kid = parseKeyId(e.APP_ENCRYPTION_KEY_ID);
  const prev = parseEncryptionKey(e.APP_ENCRYPTION_KEY_PREVIOUS, "APP_ENCRYPTION_KEY_PREVIOUS");
  const prevKid = parseKeyId(e.APP_ENCRYPTION_KEY_PREVIOUS_ID, "APP_ENCRYPTION_KEY_PREVIOUS_ID");
  if (kid && !key) throw new SecretKeyError("APP_ENCRYPTION_KEY_ID definida sem APP_ENCRYPTION_KEY");
  if (!!prev !== !!prevKid) {
    throw new SecretKeyError("APP_ENCRYPTION_KEY_PREVIOUS e APP_ENCRYPTION_KEY_PREVIOUS_ID vão juntas: defina as duas ou nenhuma");
  }
  if (prev && !key) throw new SecretKeyError("APP_ENCRYPTION_KEY_PREVIOUS definida sem APP_ENCRYPTION_KEY (a atual)");
  if (prevKid && kid === prevKid) {
    throw new SecretKeyError("APP_ENCRYPTION_KEY_ID igual a APP_ENCRYPTION_KEY_PREVIOUS_ID: a chave nova precisa de outro identificador");
  }
  return { current: key ? { key, kid } : null, previous: prev ? { key: prev, kid: prevKid } : null };
}

let cachedRing: KeyRing | undefined;
let cachedKeyError: SecretKeyError | null = null;

/** Chaveiro do processo (lido uma vez do ambiente). Configuração inválida → lança sempre. */
export function encryptionKeyRing(): KeyRing {
  if (cachedRing === undefined && !cachedKeyError) {
    try {
      cachedRing = parseKeyRing(process.env);
    } catch (err) {
      cachedKeyError = err as SecretKeyError;
    }
  }
  if (cachedKeyError) throw cachedKeyError;
  return cachedRing!;
}

/** Chave atual do processo (APP_ENCRYPTION_KEY). Configuração inválida → lança sempre. */
export function encryptionKey(): Buffer | null {
  return encryptionKeyRing().current?.key ?? null;
}

/**
 * Só para testes e scripts: troca as chaves sem reiniciar o processo (undefined = reler o ambiente).
 * `opts` acrescenta kid da atual e a chave anterior com seu kid, nas mesmas regras do ambiente.
 */
export function setEncryptionKeyForTests(
  raw: string | undefined | null,
  opts: { kid?: string | null; previous?: string | null; previousKid?: string | null } = {},
): void {
  cachedKeyError = null;
  cachedRing =
    raw === undefined
      ? undefined
      : parseKeyRing({
          APP_ENCRYPTION_KEY: raw ?? "",
          APP_ENCRYPTION_KEY_ID: opts.kid ?? "",
          APP_ENCRYPTION_KEY_PREVIOUS: opts.previous ?? "",
          APP_ENCRYPTION_KEY_PREVIOUS_ID: opts.previousKid ?? "",
        });
}

export const isEncrypted = (v: unknown): v is string =>
  typeof v === "string" && (v.startsWith(ENC_PREFIX) || v.startsWith(ENC_PREFIX_V2) || v.startsWith(ENC_PREFIX_V3));

/** Buffer avulso = só essa chave, sem kid (scripts antigos). */
function toRing(k: Buffer | KeyRing | null): KeyRing {
  if (k === null) return { current: null, previous: null };
  if (Buffer.isBuffer(k)) return { current: { key: k, kid: null }, previous: null };
  return k;
}

const v3Aad = (kid: string, label: string) => Buffer.from(`v3|${kid}|${label}`, "utf8");

/**
 * Cifra com a chave atual. Sem chave, vazio ou já cifrado → devolve igual. Com `aad`
 * ("<Model>.<campo>"): v3 se a chave atual tem kid, senão v2 (como antes). Sem `aad`: v1.
 */
export function encryptSecret(plain: string, key: Buffer | KeyRing | null = encryptionKeyRing(), aad?: string): string {
  const cur = toRing(key).current;
  if (!cur || plain === "" || isEncrypted(plain)) return plain;
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", cur.key, iv);
  const v3 = !!aad && !!cur.kid;
  if (v3) c.setAAD(v3Aad(cur.kid!, aad!));
  else if (aad) c.setAAD(Buffer.from(aad, "utf8"));
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  const body = `${iv.toString("base64url")}:${c.getAuthTag().toString("base64url")}:${ct.toString("base64url")}`;
  const label64 = aad ? Buffer.from(aad, "utf8").toString("base64url") : "";
  if (v3) return `${ENC_PREFIX_V3}${cur.kid}:${label64}:${body}`;
  return aad ? `${ENC_PREFIX_V2}${label64}:${body}` : `${ENC_PREFIX}${body}`;
}

export interface SecretHeader {
  version: 1 | 2 | 3;
  kid: string | null;
  label: string | null;
}

interface ParsedSecret extends SecretHeader {
  iv: Buffer;
  tag: Buffer;
  ct: Buffer;
}

function parseSecret(value: string): ParsedSecret {
  const bad = () => new SecretKeyError("Segredo cifrado em formato inválido");
  const version = value.startsWith(ENC_PREFIX_V3) ? 3 : value.startsWith(ENC_PREFIX_V2) ? 2 : 1;
  const parts = value.slice(ENC_PREFIX.length).split(":");
  if (parts.length !== version + 2) throw bad();
  const kid = version === 3 ? parts.shift()! : null;
  if (kid !== null && !KID_RE.test(kid)) throw bad();
  const label = version >= 2 ? Buffer.from(parts.shift()!, "base64url").toString("utf8") : null;
  if (version >= 2 && !label) throw bad();
  const [iv, tag, ct] = parts.map((p) => Buffer.from(p, "base64url"));
  if (iv.length !== 12 || tag.length !== 16) throw bad();
  return { version, kid, label, iv, tag, ct };
}

/** Versão, kid e rótulo de um valor cifrado, sem decifrar. Não cifrado → null. Formato ruim → lança. */
export function secretHeader(value: string): SecretHeader | null {
  if (!isEncrypted(value)) return null;
  const { version, kid, label } = parseSecret(value);
  return { version, kid, label };
}

/** O rótulo confere com o esperado: igual ("Client.metaToken") ou o mesmo campo ("metaToken"). */
function labelMatches(label: string, expected: string): boolean {
  return label === expected || label.endsWith(`.${expected}`);
}

function openWith(p: ParsedSecret, key: Buffer): string {
  const d = createDecipheriv("aes-256-gcm", key, p.iv);
  if (p.version === 3) d.setAAD(v3Aad(p.kid!, p.label!));
  else if (p.label) d.setAAD(Buffer.from(p.label, "utf8"));
  d.setAuthTag(p.tag);
  return Buffer.concat([d.update(p.ct), d.final()]).toString("utf8");
}

/**
 * Decifra. Texto puro (legado) → devolve igual. Valor cifrado sem chave, com chave errada ou
 * adulterado → lança. Para v2/v3, `expected` ("<Model>.<campo>" ou só "<campo>") confere que o
 * valor foi cifrado para essa coluna; v1 (sem AAD) é aceito como legado. v3 abre só com a chave
 * do seu kid; v1/v2 tentam a atual e depois a anterior.
 */
export function decryptSecret(value: string, key: Buffer | KeyRing | null = encryptionKeyRing(), expected?: string): string {
  if (!isEncrypted(value)) return value;
  const ring = toRing(key);
  if (!ring.current) throw new SecretKeyError("Há segredo cifrado no banco e APP_ENCRYPTION_KEY não está definida");
  const p = parseSecret(value);
  if (p.label && expected && !labelMatches(p.label, expected)) {
    throw new SecretKeyError(`Segredo cifrado de outra coluna (${p.label}) lido em ${expected}`);
  }
  let keys: Buffer[];
  if (p.version === 3) {
    const entry = [ring.current, ring.previous].find((e) => e?.kid === p.kid);
    if (!entry) throw new SecretKeyError(`Segredo cifrado com a chave "${p.kid}", que não está configurada`);
    keys = [entry.key];
  } else {
    keys = ring.previous ? [ring.current.key, ring.previous.key] : [ring.current.key];
  }
  for (const k of keys) {
    try {
      return openWith(p, k);
    } catch {
      // tenta a próxima chave
    }
  }
  throw new SecretKeyError("Não foi possível decifrar um segredo (APP_ENCRYPTION_KEY errada ou valor adulterado)");
}
