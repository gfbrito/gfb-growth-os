/**
 * Extensão do Prisma Client que cifra segredos em repouso de forma transparente (P1-14).
 *
 * O resto do código continua lendo e gravando texto puro:
 * - escrita (create, update, upsert, createMany, updateMany e variantes *AndReturn): as colunas abaixo
 *   são cifradas antes de ir ao banco (utils/crypto.ts, "enc:v2:..." ou "enc:v3:...");
 * - leitura: apenas segredos declarados são decifrados, inclusive em relações aninhadas.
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
 *
 * Colunas "por linha" (ROW_BOUND_COLUMNS, V3.8-a): rótulo "<Model>.<campo>#<id>", só v3. Gravar exige
 * o id da linha e APP_ENCRYPTION_KEY_ID; ler exige o id no mesmo objeto e recusa texto puro, v1 e v2.
 * Hoje: WhatsAppCloudAccount.accessToken (V3.11a-s).
 */
import { Prisma } from "@prisma/client";
import { decryptSecret, EncryptedInputError, encryptionKeyRing, encryptSecret, isEncrypted, secretHeader, SecretKeyError } from "../utils/crypto.js";
export { EncryptedInputError };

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

/** Colunas texto presas à linha, por modelo. Sem APP_ENCRYPTION_KEY_ID a gravação lança. */
export let ROW_BOUND_COLUMNS: Readonly<Record<string, readonly string[]>> = { WhatsAppCloudAccount: ["accessToken"] };

/** Só para testes: troca o registro de colunas por linha. */
export function setRowBoundColumnsForTests(map: Readonly<Record<string, readonly string[]>>): void {
  ROW_BOUND_COLUMNS = map;
}

const rowLabel = (model: string, col: string, id: string) => `${model}.${col}#${id}`;

const WRITE_OPS = new Set(["create", "update", "upsert", "createMany", "createManyAndReturn", "updateMany", "updateManyAndReturn"]);
/** Operações que devolvem números, não linhas. */
const NO_ROWS_OPS = new Set(["count", "aggregate", "groupBy", "deleteMany", "createMany", "updateMany"]);

const isPlainObject = (v: unknown): v is Record<string, unknown> => {
  if (v === null || typeof v !== "object") return false;
  const p = Object.getPrototypeOf(v);
  return p === Object.prototype || p === null;
};

function encryptValue(v: unknown, aad: string): unknown {
  if (typeof v === "string") {
    if (isEncrypted(v)) throw new EncryptedInputError(`${aad} não aceita valor já cifrado`);
    return encryptSecret(v, undefined, aad);
  }
  // Forma { set: "..." } do Prisma
  if (isPlainObject(v) && typeof v.set === "string") {
    if (isEncrypted(v.set)) throw new EncryptedInputError(`${aad} não aceita valor já cifrado`);
    return { ...v, set: encryptSecret(v.set, undefined, aad) };
  }
  return v;
}

function encryptJsonProps(v: unknown, props: readonly string[], aad: string): unknown {
  if (!isPlainObject(v)) return v;
  let out: Record<string, unknown> | null = null;
  for (const p of props) {
    if (typeof v[p] !== "string" || v[p] === "") continue;
    if (isEncrypted(v[p])) throw new EncryptedInputError(`${aad}.${p} não aceita valor já cifrado`);
    out ??= { ...v };
    out[p] = encryptSecret(v[p] as string, undefined, `${aad}.${p}`);
  }
  return out ?? v;
}

function encryptRowBound(model: string, col: string, v: unknown, rowId: unknown): unknown {
  const raw = isPlainObject(v) && "set" in v ? v.set : v;
  if (typeof raw !== "string" || raw === "") return v;
  if (typeof rowId !== "string" || !rowId) {
    throw new SecretKeyError(`${model}.${col} é presa à linha: a gravação precisa do id da linha em data ou no where`);
  }
  if (!encryptionKeyRing().current?.kid) {
    throw new SecretKeyError(`${model}.${col} é presa à linha e exige APP_ENCRYPTION_KEY_ID definida`);
  }
  if (isEncrypted(raw)) throw new EncryptedInputError(`${model}.${col} não aceita valor já cifrado`);
  const enc = encryptSecret(raw, undefined, rowLabel(model, col, rowId));
  return isPlainObject(v) && "set" in v ? { ...v, set: enc } : enc;
}

/**
 * Cifra os segredos de um objeto `data` do modelo. Nunca altera o objeto recebido (o chamador pode reusá-lo).
 * `whereId`: id do `where` (update), usado nas colunas por linha quando `data` não traz `id`.
 */
export function encryptData(model: string, data: unknown, whereId?: unknown): unknown {
  if (!isPlainObject(data)) return data;
  const cols = SECRET_COLUMNS[model];
  const json = SECRET_JSON_PROPS[model];
  const rowCols = ROW_BOUND_COLUMNS[model];
  if (!cols && !json && !rowCols) return data;
  let out: Record<string, unknown> | null = null;
  for (const c of rowCols ?? []) {
    if (data[c] === undefined) continue;
    const next = encryptRowBound(model, c, data[c], typeof data.id === "string" ? data.id : whereId);
    if (next !== data[c]) (out ??= { ...data })[c] = next;
  }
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
  if (!SECRET_COLUMNS[model] && !SECRET_JSON_PROPS[model] && !ROW_BOUND_COLUMNS[model]) return args;
  const whereId = isPlainObject(args.where) ? args.where.id : undefined;
  if (operation === "upsert") {
    const create = encryptData(model, args.create);
    const update = encryptData(model, args.update, whereId);
    return create === args.create && update === args.update ? args : { ...args, create, update };
  }
  const data = args.data;
  if (Array.isArray(data)) {
    const next = data.map((d) => encryptData(model, d));
    return next.every((d, i) => d === data[i]) ? args : { ...args, data: next };
  }
  const next = encryptData(model, data, whereId);
  return next === data ? args : { ...args, data: next };
}

let relations: Map<string, Map<string, string>> | undefined;

/** Modelo do outro lado de um campo de relação (pelo DMMF do cliente gerado). */
function relationTarget(model: string | undefined, field: string): string | undefined {
  if (!model) return undefined;
  if (!relations) {
    relations = new Map();
    for (const m of Prisma.dmmf.datamodel.models) {
      relations.set(m.name, new Map(m.fields.filter((f) => f.kind === "object").map((f) => [f.name, f.type])));
    }
  }
  return relations.get(model)?.get(field);
}

/** Decifra o texto `v` do campo `k` do objeto `o` (modelo `model`, se conhecido). */
function decryptField(o: Record<string, unknown>, k: string, v: string, model: string | undefined): string {
  if (model && ROW_BOUND_COLUMNS[model]?.includes(k)) {
    if (v === "") return v;
    const h = secretHeader(v);
    if (!h || h.version !== 3) throw new SecretKeyError(`${model}.${k} é presa à linha e só aceita valor cifrado v3`);
    if (typeof o.id !== "string" || !o.id) throw new SecretKeyError(`${model}.${k} é presa à linha: selecione o id junto`);
    if (h.label !== rowLabel(model, k, o.id)) throw new SecretKeyError(`${model}.${k}: valor de outra linha ou coluna`);
    return decryptSecret(v, undefined, h.label);
  }
  return isEncrypted(v) ? decryptSecret(v, undefined, `${model}.${k}`) : v;
}

/** Decifra somente campos declarados e percorre relações reais do DMMF. */
export function decryptDeep<T>(value: T, model?: string): T {
  if (!model) return value;
  if (Array.isArray(value)) {
    for (const item of value) decryptDeep(item, model);
  } else if (isPlainObject(value)) {
    const row: Record<string, unknown> = value;
    for (const [k, v] of Object.entries(row)) {
      if (typeof v === "string" && (SECRET_COLUMNS[model]?.includes(k) || ROW_BOUND_COLUMNS[model]?.includes(k))) {
        row[k] = decryptField(row, k, v, model);
      } else if (isPlainObject(v) && SECRET_JSON_PROPS[model]?.[k]) {
        for (const prop of SECRET_JSON_PROPS[model][k]) {
          const secret = v[prop];
          if (typeof secret === "string" && isEncrypted(secret)) v[prop] = decryptSecret(secret, undefined, `${model}.${k}.${prop}`);
        }
      } else {
        const target = relationTarget(model, k);
        if (target) decryptDeep(v, target);
      }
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
  return decryptDeep(result, p.model);
}
