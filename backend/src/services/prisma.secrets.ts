/**
 * Extensão do Prisma Client que cifra segredos em repouso de forma transparente (P1-14).
 *
 * O resto do código continua lendo e gravando texto puro:
 * - escrita (create, update, upsert, createMany, updateMany e variantes *AndReturn): as colunas abaixo
 *   são cifradas antes de ir ao banco (utils/crypto.ts, "enc:v1:...");
 * - leitura (qualquer operação de modelo): todo texto "enc:v1:..." no resultado é decifrado,
 *   inclusive em relações aninhadas (include/select de outro modelo) e dentro de colunas Json.
 *
 * Campos cifrados:
 *   Client.metaToken · Client.salesWebhookSecret · Client.kiwifyWebhookToken · Client.hotmartHottok ·
 *   Client.eduzzWebhookKey · ClientPixel.capiToken · LaunchWebhook.secret
 *   AppSetting.value → propriedades "token" (EvoGo), "pass" (SMTP) e "privateKey" (VAPID do Web Push) do objeto
 *
 * Limites conhecidos:
 * - Escrita aninhada vinda de OUTRO modelo (ex.: organization.create({ data: { clients: { create: ... } } }))
 *   não é cifrada na hora; fica em texto puro até o próximo scripts/encrypt-secrets.mjs. Leitura funciona.
 * - $queryRaw/$executeRaw não passam por aqui: não selecione nem grave essas colunas por SQL cru.
 * - Filtro por igualdade nessas colunas não funciona (IV aleatório). "not null" e "não vazio" funcionam
 *   (vazio não é cifrado).
 */
import { decryptSecret, encryptSecret, isEncrypted } from "../utils/crypto.js";

/** Colunas texto cifradas, por modelo (nome do model no schema.prisma). */
export const SECRET_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  // Segredos de webhook de venda: comparados só depois de decifrados (webhookAuth.safeEqual, timingSafeEqual)
  Client: ["metaToken", "salesWebhookSecret", "kiwifyWebhookToken", "hotmartHottok", "eduzzWebhookKey"],
  ClientPixel: ["capiToken"],
  LaunchWebhook: ["secret"],
};

/** Colunas Json com propriedades secretas, por modelo. */
export const SECRET_JSON_PROPS: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  AppSetting: { value: ["token", "pass", "privateKey"] },
};

const WRITE_OPS = new Set(["create", "update", "upsert", "createMany", "createManyAndReturn", "updateMany", "updateManyAndReturn"]);
/** Operações que devolvem números, não linhas. */
const NO_ROWS_OPS = new Set(["count", "aggregate", "groupBy", "deleteMany", "createMany", "updateMany"]);

const isPlainObject = (v: unknown): v is Record<string, unknown> => {
  if (v === null || typeof v !== "object") return false;
  const p = Object.getPrototypeOf(v);
  return p === Object.prototype || p === null;
};

function encryptValue(v: unknown, aad: string): unknown {
  if (typeof v === "string") return encryptSecret(v, undefined, aad);
  // Forma { set: "..." } do Prisma
  if (isPlainObject(v) && typeof v.set === "string") return { ...v, set: encryptSecret(v.set, undefined, aad) };
  return v;
}

function encryptJsonProps(v: unknown, props: readonly string[], aad: string): unknown {
  if (!isPlainObject(v)) return v;
  let out: Record<string, unknown> | null = null;
  for (const p of props) {
    if (typeof v[p] === "string" && v[p] !== "" && !isEncrypted(v[p])) {
      out ??= { ...v };
      out[p] = encryptSecret(v[p] as string, undefined, `${aad}.${p}`);
    }
  }
  return out ?? v;
}

/** Cifra os segredos de um objeto `data` do modelo. Nunca altera o objeto recebido (o chamador pode reusá-lo). */
export function encryptData(model: string, data: unknown): unknown {
  if (!isPlainObject(data)) return data;
  const cols = SECRET_COLUMNS[model];
  const json = SECRET_JSON_PROPS[model];
  if (!cols && !json) return data;
  let out: Record<string, unknown> | null = null;
  for (const c of cols ?? []) {
    if (data[c] === undefined) continue;
    const next = encryptValue(data[c], `${model}.${c}`); // AAD: texto cifrado ligado à coluna
    if (next !== data[c]) (out ??= { ...data })[c] = next;
  }
  for (const [col, props] of Object.entries(json ?? {})) {
    if (data[col] === undefined) continue;
    const raw = data[col];
    const aad = `${model}.${col}`;
    const next = isPlainObject(raw) && "set" in raw ? { ...raw, set: encryptJsonProps(raw.set, props, aad) } : encryptJsonProps(raw, props, aad);
    if (next !== raw) (out ??= { ...data })[col] = next;
  }
  return out ?? data;
}

/** Devolve os args da operação com os segredos cifrados (cópia rasa; o original fica intacto). */
export function encryptWriteArgs(model: string | undefined, operation: string, args: unknown): unknown {
  if (!model || !WRITE_OPS.has(operation) || !isPlainObject(args)) return args;
  if (!SECRET_COLUMNS[model] && !SECRET_JSON_PROPS[model]) return args;
  if (operation === "upsert") {
    const create = encryptData(model, args.create);
    const update = encryptData(model, args.update);
    return create === args.create && update === args.update ? args : { ...args, create, update };
  }
  const data = args.data;
  if (Array.isArray(data)) {
    const next = data.map((d) => encryptData(model, d));
    return next.every((d, i) => d === data[i]) ? args : { ...args, data: next };
  }
  const next = encryptData(model, data);
  return next === data ? args : { ...args, data: next };
}

/**
 * Decifra no lugar todo texto "enc:v1:" do resultado (objetos simples e arrays; Date, Decimal e
 * Buffer ficam como estão). O resultado é um objeto novo do Prisma, então mudar no lugar é seguro.
 */
export function decryptDeep<T>(value: T): T {
  if (typeof value === "string") return (isEncrypted(value) ? decryptSecret(value) : value) as T;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const v = value[i];
      if (typeof v === "string") {
        if (isEncrypted(v)) value[i] = decryptSecret(v);
      } else if (v !== null && typeof v === "object") decryptDeep(v);
    }
    return value;
  }
  if (isPlainObject(value)) {
    const o: Record<string, unknown> = value;
    for (const k of Object.keys(o)) {
      const v = o[k];
      if (typeof v === "string") {
        if (isEncrypted(v)) o[k] = decryptSecret(v, undefined, k); // v2: confere que é desta coluna
      } else if (v !== null && typeof v === "object") decryptDeep(v);
    }
  }
  return value;
}

/** O gancho de $allOperations, exportado para teste com um `query` falso. */
export async function secretsQueryHook(p: {
  model?: string;
  operation: string;
  args: unknown;
  query: (args: any) => Promise<unknown>; // eslint-disable-line @typescript-eslint/no-explicit-any
}): Promise<unknown> {
  const result = await p.query(encryptWriteArgs(p.model, p.operation, p.args));
  if (NO_ROWS_OPS.has(p.operation)) return result;
  return decryptDeep(result);
}
