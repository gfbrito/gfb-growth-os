import { Router, Request, Response, NextFunction, RequestHandler } from "express";
import { Prisma, Client } from "@prisma/client";
import { triggerClientSync } from "../organic/organic.sync.js";
import { prisma, nowIso, genId, toJson } from "../../services/db.js";

const router = Router();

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

const CLIENT_GROWTH_ROLES = ["CLIENT_OWNER", "CLIENT_ATTENDANT"];

interface ClientScope {
  orgId: string;
  /** Preenchido quando o usuário é do lado do cliente: só pode acessar este clientId. */
  restrictToClientId?: string;
  isClientUser: boolean;
}

/** Resolve o escopo multi-tenant do request. Responde 401 se não houver organização. */
function resolveScope(req: Request, res: Response): ClientScope | null {
  const orgId = req.user?.organizationId;
  if (!orgId) {
    res.status(401).json({ error: "Autenticação necessária", code: "UNAUTHORIZED" });
    return null;
  }
  const isClientUser = CLIENT_GROWTH_ROLES.includes(req.user?.growthRole || "");
  return {
    orgId,
    isClientUser,
    // Usuário de cliente sem clientId não enxerga nenhum cliente
    restrictToClientId: isClientUser ? req.user?.clientId || "__sem_cliente__" : undefined,
  };
}

/** Busca um cliente respeitando organização e restrição de usuário-cliente. */
async function findScopedClient(scope: ClientScope, id: string): Promise<Client | null> {
  if (scope.restrictToClientId && scope.restrictToClientId !== id) return null;
  return prisma.client.findFirst({ where: { id, organizationId: scope.orgId } });
}

/** Remove chaves null (o arquivo JSON antigo simplesmente não tinha essas chaves). */
function serializeClient(client: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(client)) if (v !== null) out[k] = v;
  return out;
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
  "adjustmentIndex", "adjustmentDate", "contractFileUrl", "cancellationReason", "metaToken",
  "metaBusinessId", "metaPageId", "metaPageName", "metaIgAccountId", "mainObjective", "internalNotes",
  "assignedGestorId", "pixelKey", "pixelId", "wabaAccountId", "wabaDatasetId",
] as const;
const BIG_REQ = [
  "contractTotalCents", "adBudgetCents", "monthlyRevenueGoalCents",
  "revenueGoalCents", "currentRevenueCents", "todayRevenueCents",
] as const;
const BIG_OPT = ["targetCplCents", "ltvCents"] as const;
const INT_REQ = ["billingDueDay"] as const;
const INT_OPT = ["contractDurationMonths", "monthlyLeadsGoal"] as const;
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

  return data as Prisma.ClientUncheckedUpdateInput;
}

// GET /api/clients — Lista os clientes da organização atual
router.get("/api/clients", asyncHandler(async (req: Request, res: Response) => {
  const scope = resolveScope(req, res);
  if (!scope) return;

  const filtered = await prisma.client.findMany({
    where: {
      organizationId: scope.orgId,
      ...(scope.restrictToClientId ? { id: scope.restrictToClientId } : {}),
    },
    orderBy: { createdAt: "asc" }, // mesma ordem de inserção do antigo array
  });

  res.json({
    clients: filtered.map((c) => serializeClient({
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
  // Obs: metaToken continua sendo devolvido (o formulário de edição o reutiliza)
  res.json({ client: serializeClient(client) });
}));

// POST /api/clients — Cadastra novo cliente
router.post("/api/clients", asyncHandler(async (req: Request, res: Response) => {
  const scope = resolveScope(req, res);
  if (!scope) return;
  if (scope.isClientUser) {
    return res.status(403).json({ error: "Sem permissão para cadastrar clientes" });
  }
  const orgId = scope.orgId;
  const body = req.body || {};

  if (!body.name || !String(body.name).trim()) {
    return res.status(400).json({ error: "Nome do cliente é obrigatório" });
  }

  const now = nowIso();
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
    metaToken: body.metaToken || undefined,
    metaTokenValid: body.metaTokenValid !== undefined ? !!body.metaTokenValid : !!body.metaToken,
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
    targetCplCents: toBigOpt(body.targetCplCents) || undefined,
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
      newClient = await prisma.client.create({ data: buildData(slug) });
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

  res.status(201).json({
    client: serializeClient(newClient),
    message: "Cliente cadastrado com sucesso",
  });
}));

// PUT /api/clients/:id — Atualiza cliente
router.put("/api/clients/:id", asyncHandler(async (req: Request, res: Response) => {
  const scope = resolveScope(req, res);
  if (!scope) return;

  const existing = await findScopedClient(scope, String(req.params.id));
  if (!existing) {
    return res.status(404).json({ error: "Cliente não encontrado" });
  }

  // Merge parcial: id, organizationId, slug e createdAt são imutáveis
  const updated = await prisma.client.update({
    where: { id: existing.id },
    data: { ...buildUpdateData(req.body || {}), updatedAt: nowIso() },
  });

  // Token ou contas do Instagram alterados: sincroniza de novo
  if (
    (req.body.metaToken !== undefined || req.body.selectedInstagramAccounts !== undefined) &&
    updated.metaToken &&
    Array.isArray(updated.selectedInstagramAccounts) &&
    updated.selectedInstagramAccounts.length
  ) {
    triggerClientSync(updated.id);
  }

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

  try {
    // 1. Tentar /debug_token (funciona para User Tokens de admin/desenvolvedor do app)
    let debugData: any = null;
    try {
      const debugRes = await fetch(
        `https://graph.facebook.com/debug_token?input_token=${encodeURIComponent(cleanToken)}&access_token=${encodeURIComponent(cleanToken)}`
      );
      debugData = await debugRes.json();
    } catch {
      // Ignora erro e continua com /me
    }

    // 2. Tentar /me (funciona para User Tokens e System User Tokens)
    let meData: any = null;
    try {
      const meRes = await fetch(
        `https://graph.facebook.com/v20.0/me?fields=id,name&access_token=${encodeURIComponent(cleanToken)}`
      );
      meData = await meRes.json();
    } catch {
      // Ignora erro
    }

    const isValidDebug = debugData?.data?.is_valid === true;
    const isValidMe = !!(meData?.id && !meData?.error);

    let adData: any = null;
    let bizData: any = null;
    let pageData: any = null;

    // 3. Se nem debug_token nem /me confirmaram, testa /me/adaccounts (tokens de System User com escopo específico)
    if (!isValidDebug && !isValidMe) {
      try {
        const adCheckRes = await fetch(
          `https://graph.facebook.com/v20.0/me/adaccounts?fields=id,name,account_id,currency,account_status&access_token=${encodeURIComponent(cleanToken)}`
        );
        adData = await adCheckRes.json();
      } catch {}

      const isValidAd = !!(adData?.data && !adData?.error);
      if (!isValidAd) {
        const rawError =
          meData?.error?.message ||
          debugData?.error?.message ||
          adData?.error?.message ||
          "Token inválido ou expirado";
        return {
          valid: false,
          error: rawError,
          details: { meData, debugData, adData },
        };
      }
    }

    // Token é funcional! Busca ativos vinculados em paralelo
    const promises: Promise<any>[] = [];

    if (!bizData) {
      promises.push(
        fetch(
          `https://graph.facebook.com/v20.0/me/businesses?fields=id,name,verification_status&access_token=${encodeURIComponent(cleanToken)}`
        )
          .then((r) => r.json())
          .then((d) => {
            bizData = d;
          })
          .catch(() => {})
      );
    }

    if (!adData) {
      promises.push(
        fetch(
          `https://graph.facebook.com/v20.0/me/adaccounts?fields=id,name,account_id,currency,account_status&access_token=${encodeURIComponent(cleanToken)}`
        )
          .then((r) => r.json())
          .then((d) => {
            adData = d;
          })
          .catch(() => {})
      );
    }

    if (!pageData) {
      promises.push(
        fetch(
          `https://graph.facebook.com/v20.0/me/accounts?fields=id,name,access_token,instagram_business_account{id,username,name,profile_picture_url}&access_token=${encodeURIComponent(cleanToken)}`
        )
          .then((r) => r.json())
          .then((d) => {
            pageData = d;
          })
          .catch(() => {})
      );
    }

    await Promise.all(promises);

    const businesses = Array.isArray(bizData?.data) ? bizData.data : [];
    const rawAdAccounts = Array.isArray(adData?.data) ? adData.data : [];
    const pages = Array.isArray(pageData?.data) ? pageData.data : [];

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
          try {
            const bizIgRes = await fetch(
              `https://graph.facebook.com/v20.0/${biz.id}/instagram_business_accounts?fields=id,username,name,profile_picture_url&access_token=${encodeURIComponent(cleanToken)}`
            );
            const bizIgData = (await bizIgRes.json()) as any;
            if (Array.isArray(bizIgData?.data)) {
              bizIgData.data.forEach((ig: any) => {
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
          } catch {}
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
      tokenInfo: debugData?.data || {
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
      details: err.message,
    };
  }
}

// POST /api/clients/validate-meta-token — Validação standalone (ex: na tela de novo cliente)
router.post(
  "/api/clients/validate-meta-token",
  asyncHandler(async (req: Request, res: Response) => {
    const { token } = req.body;
    if (!token) {
      return res.status(400).json({ valid: false, error: "Token é obrigatório" });
    }

    const result = await validateMetaToken(token);
    return res.json(result);
  })
);

// POST /api/clients/:id/validate-meta-token — Validação e vinculo a cliente existente
router.post(
  "/api/clients/:id/validate-meta-token",
  asyncHandler(async (req: Request, res: Response) => {
    const scope = resolveScope(req, res);
    if (!scope) return;

    const client = await findScopedClient(scope, String(req.params.id));
    if (!client) {
      return res.status(404).json({ valid: false, error: "Cliente não encontrado" });
    }

    const { token } = req.body;
    if (!token) {
      return res.status(400).json({ valid: false, error: "Token é obrigatório" });
    }

    const result = await validateMetaToken(token);
    if (result.valid) {
      await prisma.client.update({
        where: { id: client.id },
        data: {
          metaTokenValid: true,
          ...(result.businesses?.length ? { metaBusinessId: result.businesses[0].id } : {}),
          updatedAt: nowIso(),
        },
      });
    }

    return res.json(result);
  })
);

export const clientRoutes = router;
