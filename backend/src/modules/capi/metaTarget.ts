/**
 * Resolvedor único do alvo da Meta (dataset + token) de um cliente (SA-6).
 *
 * - dataset: web = Client.pixelId (senão o ClientPixel ativo mais recente); leads = Client.leadsDatasetId;
 *   waba = Client.wabaDatasetId. Um dataset explícito (ex.: o pixel do snippet) tem prioridade.
 * - token: ClientPixel.capiToken ativo do mesmo dataset; senão Client.metaToken.
 * - testCode: o do ClientPixel do dataset, se houver.
 * Os tokens são lidos pelo Prisma normalmente (a criptografia em repouso é transparente).
 * Nunca loga nem devolve o token para a tela.
 */
import { prisma } from "../../services/db.js";

export type MetaTargetKind = "web" | "leads" | "waba";

export interface MetaTargetClient {
  pixelId: string | null;
  leadsDatasetId: string | null;
  wabaDatasetId: string | null;
  metaToken: string | null;
}
export interface MetaTargetPixel {
  pixelId: string;
  capiToken: string | null;
  testCode: string | null;
  isActive: boolean;
}

export type MetaTarget = { ok: true; datasetId: string; token: string; testCode: string | null; tokenSource: "pixel" | "client" } | { ok: false; reason: string };

export const MSG_NO_DATASET: Record<MetaTargetKind, string> = {
  web: "Cliente sem pixel da Meta cadastrado.",
  leads: "Nenhum conjunto de dados escolhido para os leads.",
  waba: "Cliente sem dataset do WhatsApp (WABA) cadastrado.",
};
export const MSG_NO_TOKEN = "Cliente sem token da Meta cadastrado.";

/** Decisão pura (testada em metaTarget.test.ts). `pixels` em ordem do mais recente para o mais antigo. */
export function pickMetaTarget(kind: MetaTargetKind, client: MetaTargetClient | null, pixels: MetaTargetPixel[], datasetOverride?: string | null): MetaTarget {
  if (!client) return { ok: false, reason: "Cliente não encontrado." };
  const active = pixels.filter((p) => p.isActive);
  const base = kind === "web" ? client.pixelId : kind === "leads" ? client.leadsDatasetId : client.wabaDatasetId;
  const datasetId = (datasetOverride?.trim() || base?.trim() || (kind === "web" ? active[0]?.pixelId?.trim() : "") || "").trim();
  if (!datasetId) return { ok: false, reason: MSG_NO_DATASET[kind] };
  if (!/^\d{5,25}$/.test(datasetId)) return { ok: false, reason: "Id do pixel/dataset da Meta inválido." };
  const pixel = active.find((p) => p.pixelId === datasetId);
  const pixelToken = pixel?.capiToken?.trim();
  if (pixelToken) return { ok: true, datasetId, token: pixelToken, testCode: pixel?.testCode?.trim() || null, tokenSource: "pixel" };
  const clientToken = client.metaToken?.trim();
  if (clientToken) return { ok: true, datasetId, token: clientToken, testCode: pixel?.testCode?.trim() || null, tokenSource: "client" };
  return { ok: false, reason: MSG_NO_TOKEN };
}

export async function resolveMetaTarget(clientId: string, kind: MetaTargetKind, datasetOverride?: string | null): Promise<MetaTarget> {
  const [client, pixels] = await Promise.all([
    prisma.client.findUnique({ where: { id: clientId }, select: { pixelId: true, leadsDatasetId: true, wabaDatasetId: true, metaToken: true } }),
    prisma.clientPixel.findMany({
      where: { clientId, isActive: true },
      select: { pixelId: true, capiToken: true, testCode: true, isActive: true },
      orderBy: { createdAt: "desc" },
      take: 20,
    }),
  ]);
  return pickMetaTarget(kind, client, pixels, datasetOverride);
}

/** Resumo para a tela (sem token): "Web: pixel X, token do cliente" / "WhatsApp: sem dataset". */
export async function describeMetaTargets(clientId: string): Promise<Record<MetaTargetKind, { ok: boolean; datasetId: string | null; tokenSource: string | null; reason: string | null }>> {
  const out = {} as Record<MetaTargetKind, { ok: boolean; datasetId: string | null; tokenSource: string | null; reason: string | null }>;
  for (const kind of ["web", "leads", "waba"] as const) {
    const t = await resolveMetaTarget(clientId, kind);
    out[kind] = t.ok ? { ok: true, datasetId: t.datasetId, tokenSource: t.tokenSource, reason: null } : { ok: false, datasetId: null, tokenSource: null, reason: t.reason };
  }
  return out;
}
