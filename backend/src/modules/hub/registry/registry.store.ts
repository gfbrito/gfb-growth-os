/**
 * HUB.10: acesso tipado ao cadastro do hub. Só banco: sem cálculo de valor efetivo (HUB.15),
 * bootstrap (HUB.13) nem índice entre clientes (HUB.14).
 *
 * Toda função recebe o escopo {organizationId, clientId} e o usa em toda consulta. Quem chama
 * a partir de uma rota confere antes o acesso do usuário ao cliente (middlewares/orgScope.ts).
 * As FKs compostas recusam no banco ligação entre clientes ou organizações.
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { canonicalCnpj } from "../../../utils/cnpjBr.js";
import { normalizarCampo, normalizarIdentidade, valueHash, type IdentityKind } from "./registry.normalize.js";

type Db = PrismaClient | Prisma.TransactionClient;

export interface HubScope {
  organizationId: string;
  clientId: string;
}

export type Alcance = "LOCAL" | "REGIONAL" | "ESTADUAL" | "NACIONAL" | "ECOMMERCE";
export type ClaimSource =
  | "AUTO_HISTORICO" | "AUTO_PLATAFORMA" | "MIGRADO_CLIENT" | "PADRAO_SEGMENTO"
  | "CONFIRMADO_GESTOR" | "CONFIRMADO_DONO_LOJA" | "VERIFICADO_EXTERNO";
export type ClaimStatus = "ATIVA" | "PENDENTE" | "SUPERADA" | "EXPIRADA" | "REVOGADA" | "QUARENTENA";
export type BudgetPlatform = "META" | "GOOGLE" | "TOTAL";
export type BudgetBasis = "GROSS" | "MEDIA_NET" | "UNKNOWN";

/** Copia só as duas chaves: um objeto maior nunca vira filtro ou dado. Escopo vazio é recusado. */
function escopo({ organizationId, clientId }: HubScope): HubScope {
  // O Prisma ignora filtro `undefined`: sem esta recusa a consulta sairia sem isolamento.
  if (!organizationId || !clientId) throw new Error("hub: escopo sem organização ou cliente");
  return { organizationId, clientId };
}

// ---------------------------------------------------------------- unidades

export type UnitInput = Omit<
  Prisma.HubStoreUnitUncheckedCreateInput,
  "id" | "organizationId" | "clientId" | "identities" | "claims" | "budgetTargets" | "createdAt" | "updatedAt" | "version" | "alcance"
> & { alcance?: Alcance | null };

function cnpjCanonico<T extends { cnpj?: unknown }>(data: T): T {
  if (data.cnpj === undefined || data.cnpj === null) return data;
  const cnpj = canonicalCnpj(data.cnpj);
  if (!cnpj) throw new Error("hub: CNPJ inválido");
  return { ...data, cnpj };
}

export async function createUnit(db: Db, scope: HubScope, data: UnitInput) {
  return db.hubStoreUnit.create({ data: { ...cnpjCanonico(data), ...escopo(scope) } });
}

export async function listUnits(db: Db, scope: HubScope) {
  return db.hubStoreUnit.findMany({ where: escopo(scope), orderBy: [{ name: "asc" }, { id: "asc" }] });
}

export async function getUnit(db: Db, scope: HubScope, id: string) {
  return db.hubStoreUnit.findFirst({ where: { id, ...escopo(scope) } });
}

/** Grava só se a versão lida ainda é a atual. false = não existe neste escopo ou mudou. */
export async function updateUnit(db: Db, scope: HubScope, id: string, version: number, data: Partial<UnitInput>): Promise<boolean> {
  const r = await db.hubStoreUnit.updateMany({
    where: { id, version, ...escopo(scope) },
    data: { ...cnpjCanonico(data), ...escopo(scope), version: { increment: 1 } },
  });
  return r.count === 1;
}

// ---------------------------------------------------------------- afirmações

export interface ClaimInput {
  unitId?: string | null;
  field: string;
  /** Valor como veio; é normalizado aqui. */
  value: string;
  source: ClaimSource;
  sourceDetail: string;
  trust: number;
  polarity?: "AFIRMA" | "NEGA";
  evidence?: Prisma.InputJsonValue;
  actorUserId?: string | null;
  changeRequestId?: string | null;
  status?: ClaimStatus;
  validUntil?: Date | null;
}

export async function addClaim(db: Db, scope: HubScope, { value, ...data }: ClaimInput) {
  const valueNorm = normalizarCampo(data.field, value);
  return db.hubFieldClaim.create({
    data: { ...data, ...escopo(scope), valueNorm, valueHash: valueHash(data.field, valueNorm) },
  });
}

export async function listClaims(db: Db, scope: HubScope, filtro: { unitId?: string | null; field?: string; status?: ClaimStatus } = {}) {
  const { unitId, field, status } = filtro;
  return db.hubFieldClaim.findMany({ where: { unitId, field, status, ...escopo(scope) }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
}

/** Única mudança permitida numa afirmação. false = não existe neste escopo. */
export async function setClaimStatus(db: Db, scope: HubScope, id: string, status: ClaimStatus): Promise<boolean> {
  return (await db.hubFieldClaim.updateMany({ where: { id, ...escopo(scope) }, data: { status } })).count === 1;
}

// ---------------------------------------------------------------- identidades

export interface IdentityInput {
  unitId?: string | null;
  kind: IdentityKind;
  /** Valor como veio; telefone vira contactKey. */
  value: string;
  role?: string | null;
  shared?: boolean;
  economicGroupId?: string | null;
  trust: number;
  bestSource: ClaimSource;
  independentSources?: number;
  negatedByClientIds?: string[];
  quarantined?: boolean;
  revokedAt?: Date | null;
  lastSeenInAdAt?: Date | null;
}

/** Uma linha por (organização, tipo, valor, cliente). Campo omitido na regravação fica como estava. */
export async function upsertIdentity(db: Db, scope: HubScope, { value, kind, ...data }: IdentityInput) {
  const { organizationId, clientId } = escopo(scope);
  const { valueNorm, displayValue } = normalizarIdentidade(kind, value);
  return db.hubIdentity.upsert({
    where: { organizationId_kind_valueNorm_clientId: { organizationId, kind, valueNorm, clientId } },
    create: { ...data, organizationId, clientId, kind, valueNorm, displayValue },
    update: { ...data, displayValue, ...escopo(scope) },
  });
}

export async function listIdentities(db: Db, scope: HubScope, filtro: { unitId?: string | null; kind?: IdentityKind } = {}) {
  const { unitId, kind } = filtro;
  return db.hubIdentity.findMany({ where: { unitId, kind, ...escopo(scope) }, orderBy: [{ kind: "asc" }, { valueNorm: "asc" }] });
}

// ---------------------------------------------------------------- grupo econômico

/** Cria o grupo com os clientes. Cliente de outra organização ou já em grupo é recusado pelo banco. */
export async function createEconomicGroup(
  db: Db,
  organizationId: string,
  data: { name: string; clientIds: string[]; evidence?: Prisma.InputJsonValue },
) {
  if (!organizationId) throw new Error("hub: escopo sem organização");
  if (data.clientIds.length === 0 || data.clientIds.some((id) => !id)) throw new Error("hub: grupo sem cliente");
  // O organizationId dos membros vem da relação (FK composta com o grupo e com o cliente).
  return db.hubEconomicGroup.create({
    data: {
      organizationId, name: data.name, evidence: data.evidence,
      members: { create: data.clientIds.map((clientId) => ({ client: { connect: { id_organizationId: { id: clientId, organizationId } } } })) },
    },
    include: { members: true },
  });
}

/** O grupo do cliente, com os membros; null se não está em grupo. */
export async function getEconomicGroup(db: Db, scope: HubScope) {
  const { organizationId, clientId } = escopo(scope);
  return db.hubEconomicGroup.findFirst({
    where: { organizationId, members: { some: { clientId, organizationId } } },
    include: { members: { where: { organizationId }, orderBy: { clientId: "asc" } } },
  });
}

// ---------------------------------------------------------------- verba e CPA-alvo

export interface ExtraBudget {
  cents: number;
  basis: BudgetBasis;
  de: string;
  ate: string;
  motivo: string;
}

export interface BudgetTargetInput {
  unitId?: string | null;
  platform: BudgetPlatform;
  /** AAAA-MM */
  month: string;
  budgetCents?: bigint | null;
  extraBudget?: ExtraBudget[];
  budgetBasis?: BudgetBasis;
  basisSource?: "ASKED" | "DEFAULT_MIGRATION" | "CONTRACT" | "INFERRED" | null;
  basisConfirmedBy?: string | null;
  basisConfirmedAt?: Date | null;
  budgetNetCents?: bigint | null;
  regimeVersionId?: string | null;
  targetCpaCents?: bigint | null;
  cpaBasis?: BudgetBasis;
  resultEvent?: string | null;
  payer?: string | null;
  trust: number;
  source: ClaimSource;
  claimId: string;
}

/**
 * Uma meta por unidade (ou cliente todo) x plataforma x mês. Campo omitido fica como estava.
 * Duas gravações simultâneas da mesma chave nova: a segunda falha no índice único.
 */
export async function setBudgetTarget(db: Db, scope: HubScope, input: BudgetTargetInput) {
  const s = escopo(scope);
  for (const e of input.extraBudget ?? []) {
    if (!Number.isSafeInteger(e.cents) || e.cents < 0) throw new Error("hub: verba extra em centavos inteiros, sem negativo");
  }
  const data = { ...input, unitId: input.unitId ?? null, extraBudget: input.extraBudget as unknown as Prisma.InputJsonValue | undefined };
  const atual = await db.hubBudgetTarget.findFirst({
    where: { ...s, unitId: data.unitId, platform: data.platform, month: data.month },
    select: { id: true },
  });
  if (!atual) return db.hubBudgetTarget.create({ data: { ...data, ...s } });
  return db.hubBudgetTarget.update({ where: { id: atual.id, ...s }, data: { ...data, ...s } });
}

export async function listBudgetTargets(db: Db, scope: HubScope, filtro: { month?: string; platform?: BudgetPlatform; unitId?: string | null } = {}) {
  const { month, platform, unitId } = filtro;
  return db.hubBudgetTarget.findMany({
    where: { month, platform, unitId, ...escopo(scope) },
    orderBy: [{ month: "asc" }, { platform: "asc" }, { id: "asc" }],
  });
}
