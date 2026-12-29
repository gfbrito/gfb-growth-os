import { clientWhere, requireOrganization, scopedClient } from "../../middlewares/orgScope.js";
import { Router, Request, Response, NextFunction, RequestHandler } from "express";
import { Prisma, Client, UserRole } from "@prisma/client";
import { triggerClientSync } from "../organic/organic.sync.js";
import { redact } from "../organic/organic.graph.js";
import { graphGetWithToken, graphGetAllWithToken } from "../traffic/traffic.graph.js";
import { prisma, genId, toJson } from "../../services/db.js";
import { rateLimit } from "../../middlewares/rateLimit.js";
import { isScopedUser, isUnrestrictedRole } from "../../middlewares/access.js";
import { resolveMetaTarget } from "../capi/metaTarget.js";
import { SCOPED_CLIENT_FIELDS, SCOPED_CLIENT_LIST_FIELDS, pickFields } from "./clientFields.js";
import { parseMainResultType, parseGoalProducts } from "./clientGoals.js";
import { requireRole } from "../../middlewares/scope.js";
import { validarPedido, encerrarCliente } from "./encerrarCliente.js";
import { contatosCsv, fluxosCsv } from "./exportCsv.js";
import { diagnosticoConexaoIg, igDiagnosticLigado } from "../instagram/igDiagnostic.js";
import { recusaTitularLegado } from "../governance/atribuicao.js";
import { applyLinkChange, kickLeadRouting, linkSnapOf, lockClientLink, ROUTING_LOCK_WAIT_MS, routingLock } from "../traffic/leadRouting.estado.js";

// caseSensitive: "/API/clients" não deve casar com "/api/clients" (o portão de auth olha o prefixo)
const router = Router({ caseSensitive: true });

/**
 * Cadastro de clientes — persistido em Postgres (model Client do Prisma).
 * Antes ficava em data/clients.json; o JSON devolvido ao frontend é mantido
 * (chaves com null são omitidas, como acontecia com `undefined` no arquivo).
 */

// Encaminha erros de handlers async para o error handler do Express (Express 4).
const asyncHandler =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    fn(req, res, next).catch(next);
  };

interface ClientScope {
  orgId: string;
  req: Request;
  /** Usuário restrito (GESTOR/CLIENT/COLLABORATOR): não cadastra nem edita clientes. */
  isClientUser: boolean;
}

/** Resolve o escopo multi-tenant do request. Responde 401 se não houver organização. */
function resolveScope(req: Request, res: Response): ClientScope | null {
  const orgId = req.user?.organizationId;
  if (!requireOrganization(req, res)) return null;
  const scoped = isScopedUser(req.user);
  return {
    orgId: orgId || "",
    req,
    isClientUser: scoped,
  };
}

/** Busca um cliente respeitando organização e restrição de usuário-cliente. */
async function findScopedClient(scope: ClientScope, id: string): Promise<Client | null> {
  return scopedClient(scope.req, id);
}

/**
 * Campos do Client que saem por /api/clients para usuário irrestrito. Lista branca:
 * coluna nova não sai até entrar aqui. Os segredos (SECRET_COLUMNS.Client) ficam fora;
 * do metaToken saem só hasMetaToken e metaTokenLast4.
 */
export const CLIENT_RESPONSE_FIELDS = [
  "id", "organizationId",
  "name", "tradeName", "slug", "documentType", "document", "contactName", "contactRole",
  "whatsapp", "email", "phone",
  "addressStreet", "addressNumber", "addressComplement", "addressNeighborhood", "addressCity", "addressState", "addressZip",
  "segment", "website", "instagramHandle", "businessType", "status", "managerId", "origin", "relationshipStartDate",
  "contractTotalCents", "billingType", "billingDueDay", "paymentMethod", "billingEmail", "billingNotes",
  "contractStartDate", "contractEndDate", "contractDurationMonths", "autoRenew", "adjustmentIndex", "adjustmentDate",
  "contractFileUrl", "contractSignatureStatus", "cancellationReason",
  "adBudgetCents", "adBudgetPayer",
  "metaTokenValid", "metaBusinessId", "metaPageId", "metaPageName", "metaIgAccountId",
  "selectedAdAccountIds", "selectedAdAccounts", "selectedInstagramIds", "selectedInstagramAccounts", "leadsDatasetId",
  "mainObjective", "monthlyLeadsGoal", "monthlyFollowersGoal", "targetCplCents", "mainResultType", "goalProducts",
  "targetRoas", "monthlyRevenueGoalCents", "ltvCents", "reportFrequency", "reportChannel", "internalNotes",
  "leadNotifyEnabled", "leadNotifyWhatsapp", "leadNotifyEmail", "whatsappSendsPausedAt", "whatsappSendsPausedBy", "services",
  "revenueGoalCents", "currentRevenueCents", "todayRevenueCents", "assignedGestorId", "pixelKey", "pixelId",
  "conversionTrackingEnabled", "simulationMode", "wabaAccountId", "wabaDatasetId", "stages",
  "isActive", "createdAt", "updatedAt",
] as const;

/** Campos calculados da listagem GET /api/clients (não são colunas). */
const CLIENT_LIST_EXTRA_FIELDS = ["selectedAdAccountsCount", "selectedInstagramCount"] as const;

/**
 * Copia só CLIENT_RESPONSE_FIELDS (e os extras pedidos), sem chaves null.
 * Se o objeto traz metaToken, devolve hasMetaToken e metaTokenLast4 no lugar.
 */
export function serializeClient(client: Record<string, unknown>, extra: readonly string[] = []): Record<string, unknown> {
  const out = pickFields(client, extra.length ? [...CLIENT_RESPONSE_FIELDS, ...extra] : CLIENT_RESPONSE_FIELDS);
  if ("metaToken" in client) {
    const metaToken = client.metaToken;
    const hasMetaToken = typeof metaToken === "string" && metaToken.length > 0;
    out.hasMetaToken = hasMetaToken;
    out.metaTokenLast4 = hasMetaToken && metaToken.length >= 8 ? metaToken.slice(-4) : null;
  }
  return out;
}

/** Item da listagem: completo para irrestrito, lista branca para restrito. */
function serializeListItem(scope: ClientScope, item: Record<string, unknown>): Record<string, unknown> {
  return scope.isClientUser ? pickFields(item, SCOPED_CLIENT_LIST_FIELDS) : serializeClient(item, CLIENT_LIST_EXTRA_FIELDS);
}

function forbidClientUser(res: Response): void {
  res.status(403).json({ error: "Acesso negado", code: "ACESSO_NEGADO" });
}

/** Token novo só quando vier string não vazia; vazio/ausente/null = manter o atual. */
function newMetaToken(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  return t ? t : undefined;
}

/** Chave canônica (ids ordenados) do conjunto de contas do Instagram salvo. */
function igIdSet(v: unknown): string {
  if (!Array.isArray(v)) return "";
  return v
    .map((a) => (a && typeof a === "object" ? String((a as { id?: unknown }).id ?? "") : ""))
    .filter(Boolean)
    .sort()
    .join(",");
}

const IG_ID_RE = /^\d{5,20}$/;

/** Valida ids de Instagram (entram no caminho das chamadas à Graph API). Devolve a mensagem de erro ou null. */
function invalidInstagramIds(body: Record<string, any>): string | null {
  const accounts = body.selectedInstagramAccounts;
  if (accounts !== undefined && accounts !== null) {
    if (!Array.isArray(accounts)) return "selectedInstagramAccounts deve ser uma lista";
    for (const a of accounts) {
      const id = a && typeof a === "object" ? (a as { id?: unknown }).id : undefined;
      if (typeof id !== "string" || !IG_ID_RE.test(id)) return "ID de conta do Instagram inválido";
    }
  }
  const ids = body.selectedInstagramIds;
  if (ids !== undefined && ids !== null) {
    if (!Array.isArray(ids)) return "selectedInstagramIds deve ser uma lista";
    for (const id of ids) if (typeof id !== "string" || !IG_ID_RE.test(id)) return "ID de conta do Instagram inválido";
  }
  return null;
}

/**
 * Valida os campos da métrica principal (mainResultType, goalProducts) presentes no body.
 * Devolve o erro (400) ou os valores normalizados para gravar (só as chaves enviadas).
 */
function parseGoalFields(body: Record<string, any>): { error: string } | { data: { mainResultType?: string | null; goalProducts?: Prisma.InputJsonValue } } {
  const data: { mainResultType?: string | null; goalProducts?: Prisma.InputJsonValue } = {};
  const has = (k: string) => Object.prototype.hasOwnProperty.call(body, k) && body[k] !== undefined;
  if (has("mainResultType")) {
    const r = parseMainResultType(body.mainResultType);
    if (!r.ok) return { error: r.error };
    data.mainResultType = r.value;
  }
  if (has("goalProducts")) {
    const r = parseGoalProducts(body.goalProducts);
    if (!r.ok) return { error: r.error };
    data.goalProducts = toJson(r.value);
  }
  return { data };
}

function generateSlug(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Gera um slug único na organização (respeita @@unique([organizationId, slug])), sufixando se preciso. */
async function uniqueSlug(orgId: string, name: string): Promise<string> {
  const base = generateSlug(name) || "cliente";
  const taken = await prisma.client.findMany({
    where: { organizationId: orgId, slug: { startsWith: base } },
    select: { slug: true },
  });
  const takenSet = new Set(taken.map((t) => t.slug));
  if (!takenSet.has(base)) return base;
  for (let i = 2; ; i++) {
    const candidate = `${base}-${i}`;
    if (!takenSet.has(candidate)) return candidate;
  }
}

// ---------- Conversores de tipo (body do frontend → colunas do Prisma) ----------

function toNum(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
const toBigOpt = (v: unknown): bigint | null => {
  const n = toNum(v);
  return n === null ? null : BigInt(Math.round(n));
};
const toBig = (v: unknown): bigint => toBigOpt(v) ?? BigInt(0);
const toIntOpt = (v: unknown): number | null => {
  const n = toNum(v);
  return n === null ? null : Math.trunc(n);
};
const toStrArr = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => String(x)) : []);

// Campos editáveis via PUT, agrupados pelo tipo da coluna
const STR_REQ = [
  "name", "documentType", "businessType", "status", "billingType", "paymentMethod",
  "contractSignatureStatus", "adBudgetPayer", "reportFrequency", "reportChannel",
] as const;
const STR_OPT = [
  "tradeName", "document", "contactName", "contactRole", "whatsapp", "email", "phone",
  "addressStreet", "addressNumber", "addressComplement", "addressNeighborhood", "addressCity",
  "addressState", "addressZip", "segment", "website", "instagramHandle", "managerId", "origin",
  "relationshipStartDate", "billingEmail", "billingNotes", "contractStartDate", "contractEndDate",
  "adjustmentIndex", "adjustmentDate", "contractFileUrl", "cancellationReason",
  "metaBusinessId", "metaPageId", "metaPageName", "metaIgAccountId", "mainObjective", "internalNotes",
  "assignedGestorId", "pixelKey", "pixelId", "wabaAccountId", "wabaDatasetId",
] as const;
const BIG_REQ = [
  "contractTotalCents", "adBudgetCents", "monthlyRevenueGoalCents",
  "revenueGoalCents", "currentRevenueCents", "todayRevenueCents",
] as const;
const BIG_OPT = ["targetCplCents", "ltvCents"] as const;
const INT_REQ = ["billingDueDay"] as const;
const INT_OPT = ["contractDurationMonths", "monthlyLeadsGoal", "monthlyFollowersGoal"] as const;
const FLOAT_OPT = ["targetRoas"] as const;
const BOOL = ["autoRenew", "metaTokenValid", "isActive", "conversionTrackingEnabled", "simulationMode"] as const;
const STR_ARR = ["selectedAdAccountIds", "selectedInstagramIds", "stages"] as const;
const JSON_ARR = ["selectedAdAccounts", "selectedInstagramAccounts", "services"] as const;

/**
 * Converte um body parcial (PUT) em data de update do Prisma.
 * Ignora chaves desconhecidas e as imutáveis (id, organizationId, slug, createdAt).
 */
function buildUpdateData(body: Record<string, any>): Prisma.ClientUncheckedUpdateInput {
  const data: Record<string, unknown> = {};
  const has = (k: string) => Object.prototype.hasOwnProperty.call(body, k) && body[k] !== undefined;

  for (const k of STR_REQ) if (has(k) && body[k] !== null) data[k] = String(body[k]);
  for (const k of STR_OPT) if (has(k)) data[k] = body[k] === null ? null : String(body[k]);
  for (const k of BIG_REQ) if (has(k)) data[k] = toBig(body[k]);
  for (const k of BIG_OPT) if (has(k)) data[k] = toBigOpt(body[k]);
  for (const k of INT_REQ) if (has(k)) { const n = toIntOpt(body[k]); if (n !== null) data[k] = n; }
  for (const k of INT_OPT) if (has(k)) data[k] = toIntOpt(body[k]);
  for (const k of FLOAT_OPT) if (has(k)) data[k] = toNum(body[k]);
  for (const k of BOOL) if (has(k) && body[k] !== null) data[k] = !!body[k];
  for (const k of STR_ARR) if (has(k)) data[k] = toStrArr(body[k]);
  for (const k of JSON_ARR) if (has(k)) data[k] = toJson(Array.isArray(body[k]) ? body[k] : []);
  // metaToken: só substitui quando vier preenchido (o GET não devolve mais o token)
  const token = newMetaToken(body.metaToken);
  if (token) data.metaToken = token;

  return data as Prisma.ClientUncheckedUpdateInput;
}

// GET /api/clients — Lista os clientes da organização atual
router.get("/api/clients", asyncHandler(async (req: Request, res: Response) => {
  const scope = resolveScope(req, res);
  if (!scope) return;

  const filtered = await prisma.client.findMany({
    where: {
      ...clientWhere(req),
    },
    orderBy: { createdAt: "asc" }, // mesma ordem de inserção do antigo array
  });

  res.json({
    clients: filtered.map((c) => serializeListItem(scope, {
      id: c.id,
      name: c.name,
      tradeName: c.tradeName,
      slug: c.slug,
      document: c.document,
      documentType: c.documentType,
      status: c.status,
      segment: c.segment,
      whatsapp: c.whatsapp,
      email: c.email,
      managerId: c.managerId,
      origin: c.origin,
      contractTotalCents: c.contractTotalCents,
      billingType: c.billingType,
      adBudgetCents: c.adBudgetCents,
      metaTokenValid: c.metaTokenValid,
      selectedAdAccountsCount: c.selectedAdAccountIds?.length || 0,
      selectedInstagramCount: c.selectedInstagramIds?.length || 0,
      isActive: c.isActive,
      createdAt: c.createdAt,
    })),
    total: filtered.length,
  });
}));

// GET /api/clients/:id — Detalhes completos de um cliente
router.get("/api/clients/:id", asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  // ":id" não pode capturar /api/clients/routines (rota tratada em api.routes.ts)
  if (req.params.id === "routines") return next();
  const scope = resolveScope(req, res);
  if (!scope) return;

  const client = await findScopedClient(scope, String(req.params.id));
  if (!client) {
    return res.status(404).json({ error: "Cliente não encontrado" });
  }
  // Usuário restrito recebe só a lista branca (sem notas internas, contrato e cobrança)
  res.json({ client: scope.isClientUser ? pickFields(client, SCOPED_CLIENT_FIELDS) : serializeClient(client) });
}));

// POST /api/clients — Cadastra novo cliente
router.post("/api/clients", asyncHandler(async (req: Request, res: Response) => {
  const scope = resolveScope(req, res);
  if (!scope) return;
  if (scope.isClientUser) {
    return res.status(403).json({ error: "Sem permissão para cadastrar clientes" });
  }
  const orgId = scope.orgId;
  if (!orgId) return res.status(401).json({ error: "Organização necessária" });
  const body = req.body || {};

  if (!body.name || !String(body.name).trim()) {
    return res.status(400).json({ error: "Nome do cliente é obrigatório" });
  }
  const igError = invalidInstagramIds(body);
  if (igError) return res.status(400).json({ error: igError, code: "IG_ID_INVALIDO" });
  const goals = parseGoalFields(body);
  if ("error" in goals) return res.status(400).json({ error: goals.error, code: "METRICA_PRINCIPAL_INVALIDA" });
  // GT.8 (GOV_ASSIGNMENT_WRITE_ENABLED=1): cliente novo nasce sem titular legado; "" e null passam.
  const titularLegado = recusaTitularLegado(
    { managerId: body.managerId, assignedGestorId: body.assignedGestorId },
    { managerId: null, assignedGestorId: null },
  );
  if (titularLegado.length) {
    return res.status(422).json({
      error: "O gestor responsável agora é trocado pela tela de atribuição.",
      code: "USE_ATRIBUICAO",
      campos: titularLegado,
    });
  }
  const metaToken = newMetaToken(body.metaToken);

  const now = new Date();
  const buildData = (slug: string): Prisma.ClientUncheckedCreateInput => ({
    id: genId("cli"),
    organizationId: orgId,
    name: String(body.name).trim(),
    tradeName: body.tradeName || undefined,
    slug,
    documentType: body.documentType || "CPF",
    document: body.document || undefined,
    contactName: body.contactName || undefined,
    contactRole: body.contactRole || undefined,
    whatsapp: body.whatsapp || undefined,
    email: body.email || undefined,
    phone: body.phone || undefined,
    addressStreet: body.addressStreet || undefined,
    addressNumber: body.addressNumber || undefined,
    addressComplement: body.addressComplement || undefined,
    addressNeighborhood: body.addressNeighborhood || undefined,
    addressCity: body.addressCity || undefined,
    addressState: body.addressState || undefined,
    addressZip: body.addressZip || undefined,
    segment: body.segment || undefined,
    website: body.website || undefined,
    instagramHandle: body.instagramHandle || undefined,
    businessType: body.businessType || "INFOPRODUTOR",
    status: body.status || "ONBOARDING",
    managerId: body.managerId || undefined,
    origin: body.origin || undefined,
    relationshipStartDate: body.relationshipStartDate || undefined,
    contractTotalCents: toBig(body.contractTotalCents || 0),
    billingType: body.billingType || "MENSAL",
    billingDueDay: toIntOpt(body.billingDueDay) || 10,
    paymentMethod: body.paymentMethod || "PIX",
    billingEmail: body.billingEmail || undefined,
    billingNotes: body.billingNotes || undefined,
    contractStartDate: body.contractStartDate || undefined,
    contractEndDate: body.contractEndDate || undefined,
    contractDurationMonths: toIntOpt(body.contractDurationMonths) || undefined,
    autoRenew: body.autoRenew !== undefined ? !!body.autoRenew : true,
    adjustmentIndex: body.adjustmentIndex || undefined,
    adjustmentDate: body.adjustmentDate || undefined,
    contractFileUrl: body.contractFileUrl || undefined,
    contractSignatureStatus: body.contractSignatureStatus || "RASCUNHO",
    cancellationReason: body.cancellationReason || undefined,
    adBudgetCents: toBig(body.adBudgetCents || 0),
    adBudgetPayer: body.adBudgetPayer || "CLIENTE",
    metaToken,
    metaTokenValid: body.metaTokenValid !== undefined ? !!body.metaTokenValid : !!metaToken,
    metaBusinessId: body.metaBusinessId || undefined,
    metaPageId: body.metaPageId || undefined,
    metaPageName: body.metaPageName || undefined,
    metaIgAccountId: body.metaIgAccountId || undefined,
    selectedAdAccountIds: toStrArr(body.selectedAdAccountIds),
    selectedAdAccounts: toJson(Array.isArray(body.selectedAdAccounts) ? body.selectedAdAccounts : []),
    selectedInstagramIds: toStrArr(body.selectedInstagramIds),
    selectedInstagramAccounts: toJson(
      Array.isArray(body.selectedInstagramAccounts) ? body.selectedInstagramAccounts : []
    ),
    mainObjective: body.mainObjective || undefined,
    monthlyLeadsGoal: toIntOpt(body.monthlyLeadsGoal) || undefined,
    monthlyFollowersGoal: toIntOpt(body.monthlyFollowersGoal) || undefined,
    targetCplCents: toBigOpt(body.targetCplCents) || undefined,
    mainResultType: goals.data.mainResultType ?? undefined,
    goalProducts: goals.data.goalProducts ?? toJson([]),
    targetRoas: toNum(body.targetRoas) || undefined,
    monthlyRevenueGoalCents: toBig(body.monthlyRevenueGoalCents || 0),
    ltvCents: toBigOpt(body.ltvCents) || undefined,
    reportFrequency: body.reportFrequency || "MENSAL",
    reportChannel: body.reportChannel || "WHATSAPP",
    internalNotes: body.internalNotes || undefined,
    services: toJson(Array.isArray(body.services) ? body.services : []),
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });

  // Slug único por organização; em caso de corrida (P2002) tenta de novo com outro sufixo
  let newClient: Client | null = null;
  for (let attempt = 0; attempt < 3 && !newClient; attempt++) {
    let slug = await uniqueSlug(orgId, String(body.name));
    if (attempt > 0) slug = `${slug}-${Math.random().toString(36).substring(2, 6)}`;
    try {
      // FIX-lead-cliente: contas selecionadas do cliente novo mudam o dono possível: retirada da prova na mesma transação
      newClient = await prisma.$transaction(async (tx) => {
        await routingLock(tx, ROUTING_LOCK_WAIT_MS);
        const c = await tx.client.create({ data: buildData(slug) });
        await applyLinkChange(tx, c.id, null, linkSnapOf(c));
        return c;
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") continue;
      throw err;
    }
  }
  if (!newClient) {
    return res
      .status(409)
      .json({ error: "Já existe um cliente com esse nome nesta organização" });
  }

  // Com token e Instagram vinculados, já começa a baixar os dados do orgânico
  if (newClient.metaToken && Array.isArray(newClient.selectedInstagramAccounts) && newClient.selectedInstagramAccounts.length) {
    triggerClientSync(newClient.id);
  }

  kickLeadRouting();
  res.status(201).json({
    client: serializeClient(newClient),
    message: "Cliente cadastrado com sucesso",
  });
}));

// PUT /api/clients/:id — Atualiza cliente
router.put("/api/clients/:id", asyncHandler(async (req: Request, res: Response) => {
  const scope = resolveScope(req, res);
  if (!scope) return;
  if (scope.isClientUser) return forbidClientUser(res);

  const existing = await findScopedClient(scope, String(req.params.id));
  if (!existing) {
    return res.status(404).json({ error: "Cliente não encontrado" });
  }

  const body: Record<string, any> = req.body || {};
  const igError = invalidInstagramIds(body);
  if (igError) return res.status(400).json({ error: igError, code: "IG_ID_INVALIDO" });
  const goals = parseGoalFields(body);
  if ("error" in goals) return res.status(400).json({ error: goals.error, code: "METRICA_PRINCIPAL_INVALIDA" });

  // Modo simulação das conversões (AUTO-7): só OWNER/ADMIN, modo real só com alvo da Meta
  // resolvido (mesma regra de PATCH /api/conversions/config) e quem mudou fica em conversion_config_audits.
  const updateData: Prisma.ClientUncheckedUpdateInput = { ...buildUpdateData(body), ...goals.data };
  // GT.8 (GOV_ASSIGNMENT_WRITE_ENABLED=1): o titular muda só pela atribuição; desligada, nada muda aqui.
  const titularLegado = recusaTitularLegado(updateData as Record<string, unknown>, existing);
  if (titularLegado.length) {
    return res.status(422).json({
      error: "O gestor responsável agora é trocado pela tela de atribuição.",
      code: "USE_ATRIBUICAO",
      campos: titularLegado,
    });
  }
  const simChange = typeof updateData.simulationMode === "boolean" && updateData.simulationMode !== existing.simulationMode;
  if (typeof updateData.simulationMode === "boolean" && !simChange) delete updateData.simulationMode;
  if (simChange) {
    if (!req.user || !isUnrestrictedRole(req.user.role)) {
      return res.status(403).json({ error: "Apenas OWNER ou ADMIN pode alternar o Modo Simulação.", code: "FORBIDDEN" });
    }
    if (updateData.simulationMode === false) {
      const [web, waba] = await Promise.all([resolveMetaTarget(existing.id, "web"), resolveMetaTarget(existing.id, "waba")]);
      if (!web.ok && !waba.ok) {
        return res.status(409).json({ error: `Não dá para sair do modo simulação: ${web.reason} ${waba.reason}`.trim(), code: "META_TARGET_MISSING" });
      }
    }
  }

  // Merge parcial: id, organizationId, slug e createdAt são imutáveis
  const updated = await prisma.$transaction(async (tx) => {
    // FIX-lead-cliente: trava do roteamento primeiro, depois o vínculo; a retirada da prova vai na mesma transação
    await routingLock(tx, ROUTING_LOCK_WAIT_MS);
    const linkBefore = await lockClientLink(tx, existing.id);
    const u = await tx.client.update({
      where: { id: existing.id },
      data: { ...updateData, updatedAt: new Date() },
    });
    await applyLinkChange(tx, existing.id, linkBefore, linkSnapOf(u));
    if (simChange) {
      await tx.conversionConfigAudit.create({
        data: { clientId: existing.id, userId: req.user?.id ?? null, userName: req.user?.name ?? null, field: "simulationMode", before: String(existing.simulationMode), after: String(u.simulationMode) },
      });
    }
    return u;
  });

  // Sincroniza de novo só com token novo ou quando o conjunto de contas do Instagram mudou
  const tokenChanged = newMetaToken(body.metaToken) !== undefined && newMetaToken(body.metaToken) !== existing.metaToken;
  const igChanged =
    body.selectedInstagramAccounts !== undefined &&
    igIdSet(existing.selectedInstagramAccounts) !== igIdSet(updated.selectedInstagramAccounts);
  if (
    (tokenChanged || igChanged) &&
    updated.metaToken &&
    Array.isArray(updated.selectedInstagramAccounts) &&
    updated.selectedInstagramAccounts.length
  ) {
    triggerClientSync(updated.id);
  }

  // FIX-lead-cliente: contas selecionadas ou status podem ter mudado: a reavaliação do roteamento confere logo
  kickLeadRouting();
  res.json({
    client: serializeClient(updated),
    message: "Cliente atualizado com sucesso",
  });
}));

// ==========================================
// Helper: Meta Graph API Token Validation
// ==========================================
async function validateMetaToken(token: string) {
  const cleanToken = token.trim();
  if (!cleanToken) {
    return { valid: false, error: "Token não fornecido" };
  }

  // Cliente Graph do tráfego (P1-13): versão única, host verificado, timeout, token no cabeçalho
  // Authorization (nunca na URL) e mensagens de erro sem o token. Cada chamada devolve { data } ou { error }.
  type R = { data?: any; error?: string };
  const get = (path: string, params: Record<string, string | number> = {}): Promise<R> =>
    graphGetWithToken(cleanToken, path, params).then(
      (data) => ({ data }),
      (err) => ({ error: redact(String(err?.message ?? err)) })
    );
  const getAll = (path: string, params: Record<string, string | number> = {}): Promise<R> =>
    graphGetAllWithToken(cleanToken, path, params, 10).then(
      (data) => ({ data: { data } }),
      (err) => ({ error: redact(String(err?.message ?? err)) })
    );

  try {
    // 1. /me (User Tokens e System User Tokens). debug_token não é usado: exigiria o token na URL.
    const me = await get("me", { fields: "id,name" });
    const meData = me.data;
    const isValidMe = !!meData?.id;

    let adRes: R | null = null;
    // 2. Se /me não confirmou, testa /me/adaccounts (tokens de System User com escopo específico)
    if (!isValidMe) {
      adRes = await getAll("me/adaccounts", { fields: "id,name,account_id,currency,account_status", limit: 100 });
      if (!adRes.data) {
        return { valid: false, error: me.error || adRes.error || "Token inválido ou expirado" };
      }
    }

    // Token é funcional! Busca ativos vinculados em paralelo
    const [bizRes, adRes2, pageRes] = await Promise.all([
      getAll("me/businesses", { fields: "id,name,verification_status", limit: 100 }),
      adRes ? Promise.resolve(adRes) : getAll("me/adaccounts", { fields: "id,name,account_id,currency,account_status", limit: 100 }),
      getAll("me/accounts", { fields: "id,name,instagram_business_account{id,username,name,profile_picture_url}", limit: 100 }),
    ]);

    const businesses = Array.isArray(bizRes.data?.data) ? bizRes.data.data : [];
    const rawAdAccounts = Array.isArray(adRes2.data?.data) ? adRes2.data.data : [];
    // Remove o access_token de cada página (não é pedido, mas por garantia): nunca vai para o navegador
    const pages = (Array.isArray(pageRes.data?.data) ? pageRes.data.data : []).map((p: any) => {
      if (!p || typeof p !== "object") return p;
      const { access_token: _pageToken, ...page } = p;
      return page;
    });

    // Formata contas de anúncios com identificadores limpos
    const adAccounts = rawAdAccounts.map((acc: any) => ({
      id: acc.id,
      accountId: acc.account_id || acc.id?.replace("act_", ""),
      name: acc.name || `Conta ${acc.account_id || acc.id}`,
      currency: acc.currency || "BRL",
      accountStatus: acc.account_status,
      amountSpent: acc.amount_spent,
    }));

    // Extrai contas do Instagram com username e dados limpos
    const instagramAccounts: Array<{
      id: string;
      username: string;
      name?: string;
      pageName?: string;
      pageId?: string;
      profilePictureUrl?: string;
    }> = [];

    const seenIgIds = new Set<string>();

    pages.forEach((page: any) => {
      if (page.instagram_business_account?.id) {
        const ig = page.instagram_business_account;
        if (!seenIgIds.has(ig.id)) {
          seenIgIds.add(ig.id);
          instagramAccounts.push({
            id: ig.id,
            username: ig.username || page.name,
            name: ig.name || ig.username || page.name,
            pageName: page.name,
            pageId: page.id,
            profilePictureUrl: ig.profile_picture_url,
          });
        }
      }
    });

    // Se houver Business Managers, também verifica se há contas de Instagram vinculadas diretamente à BM
    if (businesses.length > 0) {
      await Promise.allSettled(
        businesses.map(async (biz: any) => {
          if (!/^\d+$/.test(String(biz?.id ?? ""))) return;
          const bizIg = await getAll(`${biz.id}/instagram_business_accounts`, { fields: "id,username,name,profile_picture_url", limit: 100 });
          if (Array.isArray(bizIg.data?.data)) {
            bizIg.data.data.forEach((ig: any) => {
              if (ig?.id && !seenIgIds.has(ig.id)) {
                seenIgIds.add(ig.id);
                instagramAccounts.push({
                  id: ig.id,
                  username: ig.username || ig.name || `IG_${ig.id}`,
                  name: ig.name || ig.username,
                  pageName: biz.name,
                  profilePictureUrl: ig.profile_picture_url,
                });
              }
            });
          }
        })
      );
    }

    return {
      valid: true,
      user: meData?.id ? { id: meData.id, name: meData.name } : undefined,
      businesses,
      adAccounts,
      instagramAccounts,
      pages,
      tokenInfo: {
        is_valid: true,
        type: meData?.id ? "USER" : "SYSTEM_USER",
        user_id: meData?.id,
        user_name: meData?.name,
      },
    };
  } catch (err: any) {
    return {
      valid: false,
      error: "Erro ao comunicar com a API da Meta",
      details: redact(String(err?.message ?? err)),
    };
  }
}

/** Só papéis da agência validam tokens Meta (evita oráculo de tokens para usuários-cliente). */
const requireAgency: RequestHandler = (req, res, next) => {
  const scope = resolveScope(req, res);
  if (!scope) return;
  if (scope.isClientUser) return forbidClientUser(res);
  next();
};

// Compartilhado pelas duas rotas de validação: 10 chamadas/min por usuário
const validateTokenLimiter = rateLimit({
  windowMs: 60_000,
  max: 10,
  key: (req) => (req.user?.id ? `user:${req.user.id}` : ""),
});

// POST /api/clients/validate-meta-token — Validação standalone (ex: na tela de novo cliente)
router.post(
  "/api/clients/validate-meta-token",
  requireAgency,
  validateTokenLimiter,
  asyncHandler(async (req: Request, res: Response) => {
    const token = newMetaToken(req.body?.token);
    if (!token) {
      return res.status(400).json({ valid: false, error: "Token é obrigatório" });
    }

    const result = await validateMetaToken(token);
    return res.json(result);
  })
);

// POST /api/clients/:id/validate-meta-token — Validação e vinculo a cliente existente
// Sem token no body, usa o token salvo do cliente (o formulário de edição lista as contas sem ver o token).
router.post(
  "/api/clients/:id/validate-meta-token",
  requireAgency,
  validateTokenLimiter,
  asyncHandler(async (req: Request, res: Response) => {
    const scope = resolveScope(req, res);
    if (!scope) return;

    const client = await findScopedClient(scope, String(req.params.id));
    if (!client) {
      return res.status(404).json({ valid: false, error: "Cliente não encontrado" });
    }

    const token = newMetaToken(req.body?.token) ?? newMetaToken(client.metaToken);
    if (!token) {
      return res.status(400).json({ valid: false, error: "Cliente sem token salvo. Informe um token." });
    }

    const result = await validateMetaToken(token);
    // Só marca como válido quando o token validado é o que está salvo
    if (result.valid && token === newMetaToken(client.metaToken)) {
      await prisma.client.update({
        where: { id: client.id },
        data: {
          metaTokenValid: true,
          ...(result.businesses?.length ? { metaBusinessId: result.businesses[0].id } : {}),
          updatedAt: new Date(),
        },
      });
    }

    return res.json(result);
  })
);

// POST /api/clients/:id/encerrar: só OWNER e com o nome digitado. Freia o cliente e abre o pedido de exclusão.
router.post(
  "/api/clients/:id/encerrar",
  requireRole(UserRole.OWNER),
  asyncHandler(async (req: Request, res: Response) => {
    if (!requireOrganization(req, res)) return;
    const client = await scopedClient(req, String(req.params.id));
    if (!client) return res.status(404).json({ error: "Cliente não encontrado" });

    const v = validarPedido({ confirm: req.body?.confirm, motivo: req.body?.motivo, nome: client.name });
    if (!v.ok) {
      const error =
        v.code === "NOME"
          ? "Digite o nome do cliente exatamente como está no cadastro."
          : "Escreva o motivo do encerramento (de 5 a 300 letras).";
      return res.status(400).json({ error, code: v.code });
    }

    const r = await encerrarCliente(prisma, {
      clientId: client.id,
      organizationId: client.organizationId,
      userId: req.user!.id,
      motivo: v.motivo,
    });
    return res.json({
      success: true,
      encerradoEm: r.encerradoEm.toISOString(),
      apagarAte: r.apagarAte.toISOString(),
      contas: r.contas,
      fluxos: r.fluxos,
    });
  })
);

// GET /api/clients/:id/instagram-diagnostic (IG.1b, D96): só agência; chave desligada responde 404 como se não existisse.
router.get(
  "/api/clients/:id/instagram-diagnostic",
  asyncHandler(async (_req: Request, res: Response, next: NextFunction) => {
    if (!igDiagnosticLigado()) return res.status(404).json({ error: "Não encontrado" });
    next();
  }),
  requireAgency,
  asyncHandler(async (req: Request, res: Response) => {
    if (!requireOrganization(req, res)) return;
    const client = await scopedClient(req, String(req.params.id));
    if (!client) return res.status(404).json({ error: "Cliente não encontrado" });
    const dto = await diagnosticoConexaoIg(prisma, client.id);
    if (!dto) return res.status(404).json({ error: "Cliente não encontrado" });
    res.setHeader("Cache-Control", "no-store");
    res.json(dto);
  })
);

// GET /api/clients/:id/export/{contatos,fluxos}.csv: só OWNER, lê e devolve o arquivo em pedaços.
function rotaCsv(arquivo: "contatos" | "fluxos", gerar: typeof contatosCsv) {
  router.get(
    `/api/clients/:id/export/${arquivo}.csv`,
    requireRole(UserRole.OWNER),
    asyncHandler(async (req: Request, res: Response) => {
      if (!requireOrganization(req, res)) return;
      const client = await scopedClient(req, String(req.params.id));
      if (!client) return res.status(404).json({ error: "Cliente não encontrado" });

      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${arquivo}_${client.id}.csv"`);
      res.setHeader("Cache-Control", "no-store");
      try {
        for await (const parte of gerar(prisma, client.id)) {
          if (!res.write(parte)) await new Promise<void>((ok) => res.once("drain", ok));
        }
        res.end();
      } catch (e) {
        // sem log de conteúdo; corta a resposta para o arquivo não parecer completo
        res.destroy(e instanceof Error ? e : undefined);
      }
    })
  );
}
rotaCsv("contatos", contatosCsv);
rotaCsv("fluxos", fluxosCsv);

export const clientRoutes = router;
