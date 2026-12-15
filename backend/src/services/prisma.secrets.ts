/**
 * Extensão do Prisma Client que cifra segredos em repouso de forma transparente (P1-14).
 *
 * O resto do código continua lendo e gravando texto puro:
 * - escrita (create, update, upsert, createMany, updateMany e variantes *AndReturn): as colunas abaixo
 *   são cifradas antes de ir ao banco (utils/crypto.ts, "enc:v2:..." ou "enc:v3:...");
 * - leitura (qualquer operação de modelo): todo texto "enc:v..." no resultado é decifrado,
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
 *
 * Colunas "por linha" (ROW_BOUND_COLUMNS, V3.8-a): rótulo "<Model>.<campo>#<id>", só v3. Gravar exige
 * o id da linha e APP_ENCRYPTION_KEY_ID; ler exige o id no mesmo objeto e recusa texto puro, v1 e v2.
 * Hoje: WhatsAppCloudAccount.accessToken (V3.11a-s).
 */
import { Prisma } from "@prisma/client";
import { decryptSecret, encryptionKeyRing, encryptSecret, isEncrypted, secretHeader, SecretKeyError } from "../utils/crypto.js";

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

function encryptRowBound(model: string, col: string, v: unknown, rowId: unknown): unknown {
  const raw = isPlainObject(v) && "set" in v ? v.set : v;
  if (typeof raw !== "string" || raw === "") return v;
  if (typeof rowId !== "string" || !rowId) {
    throw new SecretKeyError(`${model}.${col} é presa à linha: a gravação precisa do id da linha em data ou no where`);
  }
  if (!encryptionKeyRing().current?.kid) {
    throw new SecretKeyError(`${model}.${col} é presa à linha e exige APP_ENCRYPTION_KEY_ID definida`);
  }
  if (isEncrypted(raw)) throw new SecretKeyError(`${model}.${col} não aceita valor já cifrado`);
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
  if (!isEncrypted(v)) return v;
  const h = secretHeader(v);
  const hash = h?.label?.lastIndexOf("#") ?? -1;
  if (hash >= 0) {
    // Valor preso à linha fora do lugar conhecido: só abre com o mesmo campo e o id da própria linha
    const base = h!.label!.slice(0, hash);
    const id = h!.label!.slice(hash + 1);
    // Com modelo conhecido, coluna por linha já foi tratada acima: aqui é lugar errado
    const sameField = !model && base.endsWith(`.${k}`);
    if (!sameField || typeof o.id !== "string" || o.id !== id) throw new SecretKeyError(`Segredo preso a outra linha ou coluna lido em ${k}`);
    return decryptSecret(v, undefined, h!.label!);
  }
  return decryptSecret(v, undefined, k); // v2/v3: confere que é desta coluna
}

/**
 * Decifra no lugar todo texto cifrado do resultado (objetos simples e arrays; Date, Decimal e
 * Buffer ficam como estão). O resultado é um objeto novo do Prisma, então mudar no lugar é seguro.
 * `model` (o da operação) liga as regras das colunas por linha, seguindo as relações pelo DMMF.
 */
export function decryptDeep<T>(value: T, model?: string): T {
  if (typeof value === "string") return (isEncrypted(value) ? decryptLoose(value) : value) as T;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const v = value[i];
      if (typeof v === "string") {
        if (isEncrypted(v)) value[i] = decryptLoose(v);
      } else if (v !== null && typeof v === "object") decryptDeep(v, model);
    }
    return value;
  }
  if (isPlainObject(value)) {
    const o: Record<string, unknown> = value;
    for (const k of Object.keys(o)) {
      const v = o[k];
      if (typeof v === "string") o[k] = decryptField(o, k, v, model);
      else if (v !== null && typeof v === "object") decryptDeep(v, relationTarget(model, k));
    }
  }
  return value;
}

/** Valor solto (sem objeto em volta): valor preso à linha não abre. */
function decryptLoose(v: string): string {
  if (secretHeader(v)?.label?.includes("#")) throw new SecretKeyError("Segredo preso à linha lido sem a linha");
  return decryptSecret(v);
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
