/**
 * GT.1: apoio dos testes da matriz (permissions.test.ts). Só teste importa este arquivo.
 *
 * Monta a pilha real (buildApp) atrás de um express que injeta req.user, com um prisma falso em globalThis.prismaGlobal
 * (precisa ser importado ANTES de qualquer módulo que carregue services/prisma, e depois de montar o ambiente).
 *
 * Banco falso (acha o que o where aceita; nada é gravado):
 *   - recursos conhecidos: clientes cli-A, cli-B, cli-1, cli-2, cli-X e recursos r<L>-* (o dono é o cliente da letra;
 *     X é de OUTRA organização, "org-OUTRA"; Z não existe). Toda leitura/escrita genérica (findUnique/First/Many,
 *     count, create, update, upsert, delete, updateMany/deleteMany, aggregate, groupBy, $transaction) AVALIA o where
 *     sobre a linha (igualdade, null, operadores, AND/OR/NOT, relação achatada); campo que a linha não tem com valor
 *     não nulo = não casa (404 = recusa: falha fechada). update/delete sem linha = P2025;
 *   - linha-base: campos de dono (CAMPOS_DE_DONO) = usuário da sessão, visibility "CLIENT", status "vivo" do modelo,
 *     conta do Instagram IG vinculada. VARIANTES do mesmo cliente/organização pelo sufixo do id: r<L>-interna
 *     (visibility INTERNAL), r<L>-alheio (dono u-OUTRO), r<L>-status (status terminal);
 *   - usuários u-<PAPEL> (e u-OUTRO) e o vínculo deles com a organização "org" (papel = sufixo; senha SENHA);
 *   - dados por usuário (prova de "proprio"): aparelhos de push e mensagens push de cada u-<PAPEL>, de u-OUTRO e de
 *     outra organização, mais as mensagens r<L>-* do pedido sintético;
 *   - $queryRaw: dono de recurso (select client_id), situação do cliente (HUB.20) e aceite de termos; o resto, []. Outra operação: BANCO_FALSO (500).
 * Rede: fetch para fora do servidor de teste e https.request falham (nada sai do processo).
 * Resultado de um pedido (classificar): "passa" = SÓ 2xx; "recusa" = 401/403/404; "inconclusivo" = o resto (400/415/
 * 422 de formato, 409/410 de estado, 429, 5xx, fluxo sem status). Inconclusivo nunca conta como passagem.
 * Corpo sintético: JSON { clientId } ou o da rota (CORPO_DA_ROTA: octet-stream no pedaço de envio, corpos válidos).
 */
import http from "node:http";
import bcrypt from "bcryptjs";
import type { AddressInfo } from "node:net";
import { Prisma, type UserRole } from "@prisma/client";

// O ambiente (segredos de teste e todas as chaves *_ENABLED ligadas) é montado por permissions.test.ts antes deste import.

let tocouNoBanco = false;
/** Pedido saiu para a rede (fetch/https para fora do servidor de teste): bloqueado e marcado. */
let saiuParaRede = false;
export const dono = (id: string): string | null => {
  const m = /^(?:cli-([AB12X])|r([AB12X])-.+)$/.exec(id);
  return m ? `cli-${m[1] ?? m[2]}` : null;
};
/** Organização do cliente: cli-X (e os recursos rX-*) é de OUTRA organização; os demais, da organização "org". */
export const orgDoCliente = (cliente: string | null): string => (cliente === "cli-X" ? "org-OUTRA" : "org");

// ---------------------------------------------------------------------------
// Linhas do banco falso e variantes de recurso
// ---------------------------------------------------------------------------

/** Campos de dono (quem criou/enviou/é responsável). Na linha-base, o usuário da sessão; na variante "alheio", u-OUTRO. */
export const CAMPOS_DE_DONO = ["userId", "createdBy", "createdByUserId", "authorId", "assignedUserId", "requestedByUserId", "publishedByUserId", "ownerId", "uploadedBy"] as const;
/**
 * Variantes de recurso (mesmo cliente e organização do recurso-base): o sufixo do id escolhe a variante.
 *   - interna: visibility "INTERNAL" (a base é "CLIENT");
 *   - alheio: todos os campos de dono = u-OUTRO (a base é o usuário da sessão);
 *   - status: status terminal do modelo (a base é o status "vivo": TODO, UPLOADING, ATIVO).
 */
export const VARIANTES = ["interna", "alheio", "status"] as const;
export type Variante = (typeof VARIANTES)[number];
export const idDaVariante = (lado: string, v: Variante) => `r${lado}-${v}`;
const varianteDe = (id: string): Variante | undefined => VARIANTES.find((v) => id.endsWith(`-${v}`));
const QUANDO = new Date("2026-01-01T00:00:00Z");
const FUTURO = new Date("2099-01-01T00:00:00Z");
/** PNG de 8 bytes (assinatura): o pedaço único de um envio de mídia da linha-base. */
export const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Campos próprios de cada modelo (o mínimo para o handler chegar à resposta) e o status da base/variante. */
const DO_MODELO: Record<string, { status: [string, string]; extra?: Record<string, unknown> }> = {
  task: { status: ["AWAITING_APPROVAL", "DONE"], extra: { priority: "NORMAL", kind: null, area: null, seriesId: null, dueDate: null, source: "MANUAL", descriptionMarkdown: null } },
  mediaUpload: {
    status: ["UPLOADING", "FAILED"],
    extra: { nextChunk: 0, totalChunks: 1, totalBytes: BigInt(PNG.length), receivedBytes: 0n, chunkBytes: PNG.length, expiresAt: FUTURO, originalName: "a.png", mimeType: "image/png" },
  },
};
/** Conta do Instagram vinculada a todo cliente conhecido (consulta ?ig= do pedido sintético). */
export const IG = "17841400000000000";
/** Senha atual de todo usuário do banco falso (troca de senha). */
export const SENHA = "SenhaAtual123!";
const SENHA_HASH = bcrypt.hashSync(SENHA, 4);
/** Usuário da sessão do pedido em curso (dono da linha-base). */
let sessao = "u-OUTRO";
const linha = (id: string, modelo = ""): Record<string, unknown> => {
  const v = varianteDe(id);
  const cfg = DO_MODELO[modelo];
  const donoDaLinha = v === "alheio" ? "u-OUTRO" : sessao;
  const [vivo, terminal] = cfg?.status ?? ["ATIVO", "INATIVO"];
  return {
    id, clientId: dono(id), launchId: id, organizationId: orgDoCliente(dono(id)), name: id, title: id,
    status: v === "status" ? terminal : vivo, visibility: v === "interna" ? "INTERNAL" : "CLIENT", deletedAt: null,
    createdAt: QUANDO, updatedAt: QUANDO,
    selectedAdAccountIds: ["act_123"], selectedAdAccounts: [], metaToken: null, metaTokenValid: false,
    selectedInstagramAccounts: [{ id: IG, username: "conta" }],
    ...Object.fromEntries(CAMPOS_DE_DONO.map((c) => [c, donoDaLinha])),
    ...(cfg?.extra ?? {}),
  };
};

/** Operação fora do roteiro: marca o pedido e devolve uma promessa rejeitada já tratada (quem aguarda vê o erro;
 * promessa montada e nunca aguardada, como o array de um $transaction, não vira unhandledRejection). */
const BANCO = (): Promise<never> => {
  tocouNoBanco = true;
  return rejeitada(Object.assign(new Error("BANCO_FALSO"), { code: "BANCO_FALSO" }));
};
const rejeitada = (e: unknown): Promise<never> => {
  const p = Promise.reject(e);
  p.catch(() => {});
  return p;
};
const naoAchou = () => new Prisma.PrismaClientKnownRequestError("registro não encontrado (banco falso)", { code: "P2025", clientVersion: "falso" });

// ---------------------------------------------------------------------------
// where do Prisma avaliado sobre a linha
// ---------------------------------------------------------------------------

const OPERADORES = new Set(["equals", "in", "notIn", "not", "lt", "lte", "gt", "gte", "contains", "startsWith", "endsWith", "mode"]);
const valorComparavel = (x: unknown) => (x instanceof Date ? x.getTime() : typeof x === "bigint" ? Number(x) : x);
/**
 * where do Prisma sobre uma linha: AND/OR/NOT, igualdade, null, operadores escalares, relação (`cliente: {...}`,
 * `is`, `some`) avaliada na mesma linha (achatada), chave composta como objeto. Campo que a linha não tem, com valor
 * não nulo = não casa (falha fechada: o pedido acaba em 404 = recusa, nunca em passagem inventada).
 */
export function casaWhere(l: Record<string, unknown>, where: unknown): boolean {
  if (!where || typeof where !== "object") return true;
  return Object.entries(where as Record<string, unknown>).every(([k, v]) => {
    if (v === undefined) return true;
    if (k === "AND") return (Array.isArray(v) ? v : [v]).every((w) => casaWhere(l, w));
    if (k === "OR") return (v as unknown[]).some((w) => casaWhere(l, w));
    if (k === "NOT") return !(Array.isArray(v) ? v : [v]).some((w) => casaWhere(l, w));
    return casaCampo(l, k, v);
  });
}
function casaCampo(l: Record<string, unknown>, k: string, v: unknown): boolean {
  const tem = Object.hasOwn(l, k);
  const atualV = valorComparavel(l[k] ?? null);
  if (v === null) return l[k] == null;
  if (typeof v !== "object" || v instanceof Date || typeof v === "bigint") return tem && atualV === valorComparavel(v);
  const o = v as Record<string, unknown>;
  const chaves = Object.keys(o);
  if (chaves.length && chaves.every((c) => OPERADORES.has(c))) {
    return chaves.every((op) => {
      const x = o[op];
      if (x === undefined || op === "mode") return true;
      const cmp = valorComparavel(x);
      switch (op) {
        case "equals": return casaCampo(l, k, x);
        case "not": return !casaCampo(l, k, x);
        case "in": return tem && (x as unknown[]).map(valorComparavel).includes(atualV);
        case "notIn": return !(tem && (x as unknown[]).map(valorComparavel).includes(atualV));
        case "lt": return tem && atualV !== null && (atualV as number) < (cmp as number);
        case "lte": return tem && atualV !== null && (atualV as number) <= (cmp as number);
        case "gt": return tem && atualV !== null && (atualV as number) > (cmp as number);
        case "gte": return tem && atualV !== null && (atualV as number) >= (cmp as number);
        case "contains": return tem && String(atualV).includes(String(x));
        case "startsWith": return tem && String(atualV).startsWith(String(x));
        case "endsWith": return tem && String(atualV).endsWith(String(x));
        default: return false;
      }
    });
  }
  // relação (ou chave composta): avaliada na mesma linha
  if (chaves.length === 1 && (chaves[0] === "is" || chaves[0] === "some")) return casaWhere(l, o[chaves[0]]);
  if (chaves.length === 1 && chaves[0] === "isNot") return !casaWhere(l, o.isNot);
  if (chaves.length === 1 && chaves[0] === "none") return !casaWhere(l, o.none);
  if (chaves.some((c) => c === "every")) return false;
  return casaWhere(l, o);
}
/** Ids conhecidos (clientes e recursos) nas chaves id/instanceKey do where, em qualquer nível (inclusive `in`). */
function idsDe(where: unknown, out: Set<string> = new Set()): Set<string> {
  if (!where || typeof where !== "object") return out;
  for (const [k, v] of Object.entries(where as Record<string, unknown>)) {
    if ((k === "id" || k === "instanceKey") && typeof v === "string") out.add(v);
    else if ((k === "id" || k === "instanceKey") && v && typeof v === "object" && Array.isArray((v as { in?: unknown }).in)) {
      for (const x of (v as { in: unknown[] }).in) if (typeof x === "string") out.add(x);
    } else if (Array.isArray(v)) v.forEach((w) => idsDe(w, out));
    else if (v && typeof v === "object" && !(v instanceof Date)) idsDe(v, out);
  }
  return out;
}
/** Valores string de uma chave em qualquer nível do where. */
function valoresDe(where: unknown, chave: string, out: Set<string> = new Set()): Set<string> {
  if (!where || typeof where !== "object") return out;
  for (const [k, v] of Object.entries(where as Record<string, unknown>)) {
    if (k === chave && typeof v === "string") out.add(v);
    else if (Array.isArray(v)) v.forEach((w) => valoresDe(w, chave, out));
    else if (v && typeof v === "object" && !(v instanceof Date)) valoresDe(v, chave, out);
  }
  return out;
}
/** Usuário u-<PAPEL> (ou u-OUTRO) da organização "org": papel = sufixo, ativo, senha SENHA. */
const usuarioLinha = (id: string): Record<string, unknown> => ({
  id, email: `${id}@t.co`, name: id, role: id.slice(2), passwordHash: SENHA_HASH, isActive: true, organizationId: "org", sessionVersion: 0,
  memberships: [], clientMembers: [], createdAt: QUANDO, updatedAt: QUANDO,
});
/** Vínculo do usuário u-<PAPEL> com a organização "org" (papel = sufixo). */
const vinculoLinha = (userId: string): Record<string, unknown> => ({ organizationId: "org", userId, role: userId.slice(2), user: { isActive: true } });
/** Linhas conhecidas que o where pede e casa: recursos de cliente, usuários u-* e vínculos de organização deles. */
function achadas(modelo: string, where: unknown): Array<Record<string, unknown>> {
  const linhas = [...idsDe(where)].filter((id) => dono(id)).map((id) => linha(id, modelo));
  if (modelo === "user") linhas.push(...[...idsDe(where)].filter((id) => /^u-[A-Z_]+$/.test(id)).map(usuarioLinha));
  if (modelo === "organizationMember") linhas.push(...[...valoresDe(where, "userId")].filter((id) => /^u-[A-Z_]+$/.test(id)).map(vinculoLinha));
  return linhas.filter((l) => casaWhere(l, where));
}
/** Dados escalares de um create/update (operações aninhadas e incrementos ficam de fora). */
function escalares(data: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries((data ?? {}) as Record<string, unknown>)) {
    if (v === undefined) continue;
    if (v === null || typeof v !== "object" || v instanceof Date || typeof v === "bigint" || Buffer.isBuffer(v) || Array.isArray(v)) out[k] = v;
    else if ("set" in (v as object)) out[k] = (v as { set: unknown }).set;
  }
  return out;
}
let novos = 0;

// ---------------------------------------------------------------------------
// Dados por usuário (prova de "proprio")
// ---------------------------------------------------------------------------

/** Donos dos dados por usuário: o usuário de cada papel (u-<PAPEL>) e um terceiro (u-OUTRO). */
export const DONOS = ["u-SUPER_ADMIN", "u-OWNER", "u-ADMIN", "u-GESTOR", "u-COLLABORATOR", "u-CLIENT", "u-OUTRO"] as const;
export const aparelhoDe = (u: string) => ({ id: `ps-${u}`, userId: u, endpoint: `https://push.exemplo/${u}`, deviceLabel: `aparelho ${u}`, createdAt: QUANDO, lastSuccessAt: null });
export const mensagemDe = (u: string) => ({
  id: `pc-${u}`, organizationId: "org", createdBy: u, title: `mensagem ${u}`, body: "corpo", url: "/", audience: { tipo: "equipe" },
  sendAt: QUANDO, status: "agendada", sentCount: 0, failedCount: 0, recipientsCount: 0, error: null, createdAt: QUANDO, sentAt: null,
});
/** Mensagem push com id de recurso do pedido sintético (r<L>-1 da sessão; variantes "alheio" e "status"). */
const mensagemDoRecurso = (lado: string): Array<Record<string, unknown>> => {
  const org = orgDoCliente(`cli-${lado}`);
  return [
    { ...mensagemDe(sessao), id: `r${lado}-1`, organizationId: org },
    { ...mensagemDe(sessao), id: `r${lado}-interna`, organizationId: org },
    { ...mensagemDe("u-OUTRO"), id: `r${lado}-alheio`, organizationId: org },
    { ...mensagemDe(sessao), id: `r${lado}-status`, organizationId: org, status: "cancelada" },
  ];
};
const TABELAS: Record<string, () => Array<Record<string, unknown>>> = {
  pushSubscription: () => DONOS.map(aparelhoDe),
  // mais uma mensagem agendada de OUTRA organização (prova de que o SUPER_ADMIN não a alcança por essas rotas)
  pushCampaign: () => [...DONOS.map(mensagemDe), { ...mensagemDe("u-EXTERNO"), organizationId: "org-OUTRA" }, ...["A", "B", "X"].flatMap(mensagemDoRecurso)],
};
/** Operação sobre uma tabela por usuário (não altera a tabela: devolve o que seria lido/alterado). */
function tabela(nome: string, op: string, args: { where?: unknown } | undefined): Promise<unknown> | undefined {
  const t = TABELAS[nome]?.();
  if (!t) return undefined;
  tocouNoBanco = true;
  const lidas = t.filter((l) => casaWhere(l, args?.where));
  if (op === "findMany") return Promise.resolve(lidas.map((l) => ({ ...l })));
  if (op === "findFirst" || op === "findUnique") return Promise.resolve(lidas[0] ? { ...lidas[0] } : null);
  if (op === "deleteMany" || op === "updateMany") return Promise.resolve({ count: lidas.length });
  if (op === "count") return Promise.resolve(lidas.length);
  if (op === "upsert" || op === "create") return Promise.resolve({ id: `novo-${++novos}`, ...(lidas[0] ?? {}) });
  return BANCO();
}

type Args = { where?: unknown; data?: unknown; create?: unknown; update?: unknown } | undefined;
/** Leituras/escritas genéricas sobre os recursos conhecidos (where avaliado; nada é gravado). */
function generico(nome: string, op: string, args: Args): Promise<unknown> | undefined {
  const where = args?.where;
  switch (op) {
    case "findUnique": case "findFirst": case "findUniqueOrThrow": case "findFirstOrThrow": {
      const l = achadas(nome, where)[0];
      if (l) return Promise.resolve(l);
      return op.endsWith("OrThrow") ? rejeitada(naoAchou()) : Promise.resolve(null);
    }
    case "findMany": return Promise.resolve(achadas(nome, where));
    case "count": return Promise.resolve(achadas(nome, where).length);
    case "aggregate": return Promise.resolve({ _count: { _all: 0 }, _sum: {}, _avg: {}, _min: {}, _max: {} });
    case "groupBy": return Promise.resolve([]);
    case "create": return Promise.resolve({ id: `novo-${++novos}`, createdAt: QUANDO, updatedAt: QUANDO, ...escalares(args?.data) });
    case "createMany": case "createManyAndReturn": {
      const n = Array.isArray(args?.data) ? args.data.length : 1;
      return Promise.resolve(op === "createMany" ? { count: n } : []);
    }
    case "update": case "delete": {
      const l = achadas(nome, where)[0];
      if (!l) return rejeitada(naoAchou());
      return Promise.resolve(op === "update" ? { ...l, ...escalares(args?.data) } : l);
    }
    case "upsert": {
      const l = achadas(nome, where)[0];
      return Promise.resolve(l ? { ...l, ...escalares(args?.update) } : { id: `novo-${++novos}`, createdAt: QUANDO, updatedAt: QUANDO, ...escalares(args?.create) });
    }
    case "updateMany": case "deleteMany": return Promise.resolve({ count: achadas(nome, where).length });
    default: return undefined;
  }
}

const modelo = (nome: string) =>
  new Proxy({}, {
    get: (_, op) => (args: Args): Promise<unknown> => {
      if (typeof op !== "string") return BANCO();
      const t = tabela(nome, op, args);
      if (t) return t;
      tocouNoBanco = true;
      // nomes de quem criou as mensagens push (GET /api/push/campaigns)
      if (nome === "user" && op === "findMany") {
        const ids = ((args?.where as { id?: { in?: unknown[] } } | undefined)?.id?.in ?? []) as unknown[];
        if (ids.length && ids.every((i) => typeof i === "string" && i.startsWith("u-"))) return Promise.resolve(ids.map((id) => ({ id, name: id })));
      }
      // a organização do usuário (u.organizationId = "org"): existe
      if (/^find(Unique|First)(OrThrow)?$/.test(op) && nome === "organization" && [...idsDe(args?.where)][0] === "org") {
        return Promise.resolve({ id: "org", name: "Organização", timeTrackingEnabled: false });
      }
      if (nome === "client" && op === "findMany") {
        // filtros de escopo: os cinco clientes conhecidos, com o where avaliado
        return Promise.resolve(["cli-A", "cli-B", "cli-1", "cli-2", "cli-X"].map((id) => linha(id, nome)).filter((l) => casaWhere(l, args?.where)));
      }
      if (nome === "organizationMember" && op === "findMany") return Promise.resolve([]);
      // id literal da URL (ex.: "import-csv"), id desconhecido, where sem id: no banco real, não acha
      return generico(nome, op, args) ?? BANCO();
    },
  });
const queryRaw = (strings: TemplateStringsArray | unknown, ...vals: unknown[]): Promise<unknown> => {
  tocouNoBanco = true;
  const sql = Array.isArray(strings) ? strings.join("?") : String(strings);
  const id = vals.find((v): v is string => typeof v === "string" && !!dono(v));
  if (id && /select\s+client_id/i.test(sql)) return Promise.resolve([{ client_id: dono(id) }]);
  // HUB.20: a trava do cliente antes de gravar o episódio (cliente conhecido e da organização pedida)
  if (/select\s+status\s+from\s+clients/i.test(sql)) {
    const [cliente, org] = vals as string[];
    return Promise.resolve(dono(cliente!) && orgDoCliente(dono(cliente!)) === org ? [{ status: "ATIVO" }] : []);
  }
  // aceite de termos: a linha gravada/achada
  if (/select\s+accepted_at/i.test(sql)) return Promise.resolve([{ accepted_at: QUANDO }]);
  return Promise.resolve([]);
};
const prismaFalso: any = new Proxy({}, {
  get: (_, k) => {
    if (k === "$extends") return () => prismaFalso;
    if (k === "then" || typeof k === "symbol") return undefined;
    if (k === "$queryRaw" || k === "$queryRawUnsafe") return queryRaw;
    if (k === "$executeRaw" || k === "$executeRawUnsafe") return () => ((tocouNoBanco = true), Promise.resolve(0));
    if (k === "$transaction") {
      return (x: unknown) => {
        tocouNoBanco = true;
        if (typeof x === "function") return (x as (tx: unknown) => Promise<unknown>)(prismaFalso);
        return Promise.all(x as Promise<unknown>[]);
      };
    }
    if (String(k).startsWith("$")) return () => BANCO();
    return modelo(String(k));
  },
});
(globalThis as any).prismaGlobal = prismaFalso;

// Rede: nada sai do processo. fetch para fora do servidor de teste e https.request falham (e marcam o pedido).
const fetchReal = globalThis.fetch;
globalThis.fetch = ((u: string | URL | Request, init?: RequestInit) => {
  const url = typeof u === "string" ? u : u instanceof URL ? u.href : u.url;
  if (base && url.startsWith(base)) return fetchReal(u, init);
  saiuParaRede = true;
  return rejeitada(Object.assign(new TypeError("fetch failed (rede bloqueada no teste)"), { code: "REDE_FALSA" }));
}) as typeof fetch;
const httpsMod = (await import("node:https")).default;
httpsMod.request = (() => {
  saiuParaRede = true;
  throw Object.assign(new Error("https bloqueado no teste"), { code: "REDE_FALSA" });
}) as unknown as typeof httpsMod.request;

const { isUnrestrictedRole, MODULE_KEYS } = await import("../../middlewares/access.js");
const { toGrowthRole } = await import("../../middlewares/auth.js");
const { buildApp } = await import("../../app.js");
const { TERMS_VERSION } = await import("../terms/terms.service.js");
const express = (await import("express")).default;

/** `bruto`: corpo binário em base64 (enviado como application/octet-stream, ex.: pedaço de envio de mídia). */
export type Pedido = { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string; body?: Record<string, unknown>; bruto?: string };
/** A, B, 1, 2: clientes da organização "org"; X: cliente de outra organização; Z: cliente que não existe. */
export type Lado = "A" | "B" | "1" | "2" | "X" | "Z";
export type Saida = { resultado: "passa" | "recusa" | "inconclusivo"; status: number; code?: string; corpo?: unknown; tocou?: boolean; rede?: boolean };

/** Usuário do papel. Restrito: vínculo com `cliente` e todos os módulos; irrestrito: access null. */
export function usuario(papel: string, cliente = "cli-A"): any {
  const base = { id: `u-${papel}`, email: `${papel}@t.co`, name: papel, role: papel, growthRole: toGrowthRole(papel as UserRole), organizationId: "org" };
  return isUnrestrictedRole(papel as UserRole) ? { ...base, access: null } : { ...base, clientId: cliente, access: { [cliente]: [...MODULE_KEYS] } };
}

const app: any = buildApp();
let atual: any = null;
let base = "";
let server: http.Server | null = null;

export async function iniciar(): Promise<void> {
  const outer = express();
  outer.use((req, _res, next) => {
    (req as any).user = atual ? structuredClone(atual) : undefined;
    next();
  });
  outer.use(app);
  server = http.createServer(outer);
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}
export const parar = () => new Promise<void>((r) => (server ? server.close(() => r()) : r()));

export const preencher = (s: string, lado: Lado) => s.replaceAll("{c}", `cli-${lado}`).replaceAll("{r}", `r${lado}-1`);
export const txt = (p: Pedido) => `${p.method} ${p.path}`;

export async function pedir(user: any, p: Pedido, lado: Lado = "A"): Promise<Saida> {
  atual = user;
  sessao = user?.id ?? "u-OUTRO";
  tocouNoBanco = false;
  saiuParaRede = false;
  const bruto = p.bruto !== undefined ? Buffer.from(p.bruto, "base64") : undefined;
  const body = bruto ?? (p.body ? preencher(JSON.stringify(p.body), lado) : p.method === "GET" || p.method === "DELETE" ? undefined : "{}");
  const headers = { "content-type": bruto ? "application/octet-stream" : "application/json" };
  let r: globalThis.Response;
  const enviar = () => fetchReal(base + preencher(p.path, lado), { method: p.method, headers, body, signal: AbortSignal.timeout(8000) });
  const extra = () => ({ tocou: tocouNoBanco, ...(saiuParaRede ? { rede: true } : {}) });
  try {
    try {
      r = await enviar();
    } catch (e) {
      // conexão reaproveitada que o servidor já fechou (keep-alive vencido entre testes): repete uma vez
      if ((e as Error).name === "TimeoutError" || tocouNoBanco) throw e;
      r = await enviar();
    }
  } catch (e) {
    // fluxo aberto sem cabeçalho ou resposta em fluxo quebrada: sem status, não é medição
    if ((e as Error).name === "TimeoutError") return { resultado: "inconclusivo", status: 0, code: "FLUXO_ABERTO", ...extra() };
    if (tocouNoBanco) return { resultado: "inconclusivo", status: 0, code: "FLUXO", ...extra() };
    throw new Error(`${txt(p)} como ${user?.role}: ${(e as Error).message}`);
  }
  const ct = r.headers.get("content-type") ?? "";
  if (ct.includes("text/event-stream")) {
    await r.body?.cancel().catch(() => {});
    return { resultado: classificar(r.status), status: r.status, code: "SSE", ...extra() };
  }
  const texto = await r.text().catch(() => "");
  let json: { code?: string } = {};
  try {
    json = JSON.parse(texto) as { code?: string };
  } catch {
    /* corpo não JSON (CSV, script): sem code */
  }
  return { resultado: classificar(r.status), status: r.status, code: typeof json?.code === "string" ? json.code : undefined, corpo: json, ...extra() };
}

/**
 * Classificação de uma resposta. "passa" = SÓ 2xx (o handler respondeu com sucesso). "recusa" = 401/403 (papel,
 * portão) ou 404 (escopo, dono, recurso que o where/handler não deixa ver: o banco falso acha toda linha conhecida
 * que o where aceita). O resto (400/415/422 de formato, 409/410 de estado, 429, 5xx, rede) é "inconclusivo": o
 * pedido não chegou a uma decisão de acesso e nunca conta como passagem nem como recusa provada.
 */
export function classificar(status: number): Saida["resultado"] {
  if (status >= 200 && status < 300) return "passa";
  if (status === 401 || status === 403 || status === 404) return "recusa";
  return "inconclusivo";
}

// ---------------------------------------------------------------------------
// Rotas da pilha real
// ---------------------------------------------------------------------------

/** caixa "exata": o router diferencia maiúsculas (Router({ caseSensitive: true }) ou app); "livre": não diferencia. */
export type Rota = { method: string; path: string; caixa: "exata" | "livre" };
function prefixo(layer: any): string {
  if (layer.regexp?.fast_slash) return "";
  const m = String(layer.regexp?.source ?? "").match(/^\^\\(\/.*?)\\\/\?\(\?=\\\/\|\$\)/);
  if (!m) throw new Error(`prefixo ilegível: ${layer.regexp}`);
  return m[1].replace(/\\\//g, "/");
}
function ler(stack: any[], pre: string, livres: boolean[], out: Rota[]): void {
  for (const layer of stack) {
    if (layer.route) {
      const metodos = Object.keys(layer.route.methods).filter((m) => m !== "_all");
      const cadeia = [...livres, String(layer.regexp?.flags ?? "").includes("i")];
      // prefixo e rota com caixas diferentes não acontece hoje; se acontecer, a matriz precisa representar
      if (new Set(cadeia).size > 1) throw new Error(`caixa mista em ${pre}${layer.route.path}`);
      for (const m of metodos.length > 8 ? ["all"] : metodos) {
        out.push({ method: m.toUpperCase(), path: pre + layer.route.path, caixa: cadeia[0] ? "livre" : "exata" });
      }
    } else if (layer.name === "router") {
      const raiz = !!layer.regexp?.fast_slash;
      ler(layer.handle.stack, pre + prefixo(layer), raiz ? livres : [...livres, String(layer.regexp?.flags ?? "").includes("i")], out);
    }
  }
}
export const ROTAS: Rota[] = [];
ler(app._router.stack, "", [], ROTAS);

/** Regex de um caminho express simples (":p", ":p?"). */
export function regexDe(pattern: string): RegExp {
  const src = pattern
    .split("/")
    .map((seg, i) => {
      if (i === 0) return "";
      const m = /^:(\w+)(\?)?$/.exec(seg);
      if (m) return m[2] ? "(?:/[^/]+)?" : "/[^/]+";
      return "/" + seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    })
    .join("");
  return new RegExp(`^${src}/?$`);
}
const ROTAS_RE = ROTAS.map((r) => ({ ...r, re: regexDe(r.path) }));

/** A rota "MÉTODO padrão" existe na pilha (padrão exatamente igual). */
export const rotaRegistrada = (chave: string) => ROTAS.some((r) => `${r.method} ${r.path}` === chave);
/** Um pedido concreto casa com alguma rota registrada (método igual ou app.all). */
export function rotaExiste(p: Pedido): boolean {
  const caminho = preencher(p.path, "A").split("?")[0];
  return ROTAS_RE.some((r) => (r.method === p.method || r.method === "ALL") && r.re.test(caminho));
}

/**
 * Pedido sintético para uma rota "MÉTODO padrão": cliente no lugar de :clientId; nos outros parâmetros, um recurso do
 * cliente (forma "recurso") ou o próprio cliente (forma "cliente": /api/clients/:id, onde o :id É o cliente).
 * A varredura usa as duas formas: uma rota só é "recusada" se as duas forem recusadas.
 */
export const FORMAS = ["recurso", "cliente"] as const;
export type Forma = (typeof FORMAS)[number];
export function sintetico(chave: string, forma: Forma = "recurso"): Pedido {
  const [method, pattern] = chave.split(" ") as [Pedido["method"], string];
  const path = pattern.replace(/:(\w+)\??/g, (_, n: string) =>
    /clientId$/i.test(n) ? "{c}" : n === "mes" ? "2026-11" : n === "format" ? "csv" : n === "index" ? "0" : forma === "cliente" ? "{c}" : "{r}",
  );
  const q = `${path.includes("?") ? "&" : "?"}clientId={c}&conta=act_123&ig=${IG}`;
  const { caminho, ...corpo } = CORPO_DA_ROTA[chave] ?? (method === "GET" || method === "DELETE" ? {} : { body: { clientId: "{c}" } });
  return { method, path: (caminho ?? path) + q, ...corpo };
}
/** Corpo sintético próprio da rota (o padrão é JSON { clientId }), para o pedido chegar à decisão do handler. */
export const CORPO_DA_ROTA: Record<string, Pick<Pedido, "body" | "bruto"> & { caminho?: string }> = {
  // o pedaço vai como application/octet-stream (JSON dá 415 antes de carregar o envio): o PNG de 8 bytes do envio-base
  "PUT /api/media/uploads/:id/chunks/:index": { bruto: PNG.toString("base64") },
  "POST /api/tasks/:id/comments": { body: { body: "Comentário válido" } },
  "POST /api/hub/registry/numero": { body: { clientId: "{c}", numero: "(71) 99999-0000" } },
  "POST /api/tasks/:id/request-changes": { body: { comment: "Ajuste pedido" } },
  "POST /api/auth/change-password": { body: { currentPassword: SENHA, newPassword: "SenhaNova12345!" } },
  "POST /api/push/subscriptions": { body: { subscription: { endpoint: "https://fcm.googleapis.com/fcm/gt1-novo", keys: { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" } } } },
  "DELETE /api/push/subscriptions": { body: { endpoint: "https://push.exemplo/u-OUTRO" } },
  "POST /api/usage/tab-open": { body: { tab: "dashboard" } },
  "POST /api/hub/episodes": { body: { clientId: "{c}", categoria: "SALDO_PAGAMENTO", comoDescobri: "CLIENTE", corrigido: false } },
  "POST /api/hub/episodes/weekly": { body: { answer: "NADA" } },
  "PUT /api/push/preferences": { body: { events: {} } },
  "POST /api/traffic/:clientId/campanhas/status": { body: { nivel: "campanha", id: "120200000000000", status: "PAUSED" } },
  "POST /api/reports/templates": { body: { nome: "Modelo", layout: { versao: 1, blocos: [{ id: "b1", tipo: "nota", largura: 4, ref: "geral" }] } } },
  "POST /api/terms/accept": { body: { versao: TERMS_VERSION } },
  // usuários: o :id é um usuário (u-<PAPEL>), não um recurso de cliente; corpo válido
  "POST /api/admin/users": { body: { name: "Fulano Teste", email: "fulano@teste.co", password: "senha-forte-123", role: "GESTOR" } },
  "PATCH /api/admin/users/:id": { caminho: "/api/admin/users/u-GESTOR", body: { name: "Outro Nome" } },
  "POST /api/admin/users/:id/access-link": { caminho: "/api/admin/users/u-CLIENT/access-link", body: { kind: "reset" } },
};
