import { prisma, fromJson, toJson } from "../../services/db.js";
import type {
  IgDemografiaItem,
  IgMidia,
  OrganicPreferences,
  PeriodUniqueTotals,
} from "./organic.domain.js";
import { DEFAULT_PREFERENCES } from "./organic.service.js";

/**
 * Blob store of the Instagram "Orgânico" module (organic_stores.data, one row per
 * clientId + igUserId). Holds the small documents that are rewritten whole by the
 * sync (profile, media, demographics, online hours, tags, period totals, preferences).
 * Daily metrics, stories and comments live in their own tables (organic.repo.ts).
 */
export interface OrganicStoreData {
  clientId: string;
  igUserId: string;
  username: string;
  followersCount: number | null;
  followsCount: number | null;
  mediaCount: number | null;
  perfilColetadoEm?: string | null;
  /** profile_picture_url da Meta (CDN assinado: expira; ver logoDoPerfil em reports/report.builder.ts). */
  profilePictureUrl?: string | null;
  midias: IgMidia[]; // accumulated by id, never dropped
  demografia: IgDemografiaItem[];
  demografiaColetadaEm?: string | null;
  onlineFollowers: Array<{ hora: number; valor: number }>; // BRT hours 0..23
  onlineFollowersDia?: string | null; // YYYY-MM-DD of the Meta day used
  onlineFollowersColetadoEm?: string | null;
  totaisPeriodo?: Record<string, PeriodUniqueTotals>; // key `${from}|${to}`
  preferencias: OrganicPreferences;
  marcacoes?: Array<{
    id: string;
    username: string;
    caption: string;
    mediaType: string;
    permalink: string;
    timestamp: string;
    likeCount: number;
    commentsCount: number;
  }>;
  /** Routine bookkeeping of the scheduler (organic.sync.ts). */
  rotinas?: {
    midiasEm?: string | null; // ISO, last OK of the hourly posts task
    comentariosEm?: string | null; // ISO, last OK of the 30-min comments task
    diarioEm?: string | null; // ISO, last full (daily) run, OK or not
    diarioOkDia?: string | null; // BRT date whose daily run is done (OK, or gave up after 3 tries)
    diarioFalhas?: { dia: string; n: number } | null;
  };
  /** ISO time the one-shot JSON → tables backfill (v1) finished for this store. */
  backfillV1At?: string | null;
  /** @deprecated legacy, backfill source only. Never read in routes. */ historicoDiario?: any[];
  /** @deprecated legacy, backfill source only */ stories?: any[];
  /** @deprecated legacy, backfill source only */ comentarios?: any[];
  /** @deprecated stale, never read */ kpis?: unknown;
}

export function createEmptyStoreData(clientId: string, igUserId: string, username: string = ""): OrganicStoreData {
  return {
    clientId,
    igUserId,
    username,
    followersCount: null,
    followsCount: null,
    mediaCount: null,
    perfilColetadoEm: null,
    midias: [],
    demografia: [],
    demografiaColetadaEm: null,
    onlineFollowers: [],
    onlineFollowersDia: null,
    onlineFollowersColetadoEm: null,
    totaisPeriodo: {},
    preferencias: DEFAULT_PREFERENCES,
    marcacoes: [],
  };
}

/** Fills missing keys of a stored document (old blobs, partial rows) without inventing values. */
function normalize(raw: Partial<OrganicStoreData> | null | undefined, clientId: string, igUserId: string): OrganicStoreData {
  const base = createEmptyStoreData(clientId, igUserId);
  const d = (raw && typeof raw === "object" ? raw : {}) as Partial<OrganicStoreData>;
  const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
  return {
    ...base,
    ...d,
    clientId,
    igUserId,
    username: typeof d.username === "string" ? d.username : "",
    followersCount: num(d.followersCount),
    followsCount: num(d.followsCount),
    mediaCount: num(d.mediaCount),
    midias: Array.isArray(d.midias) ? d.midias : [],
    demografia: Array.isArray(d.demografia) ? d.demografia : [],
    onlineFollowers: Array.isArray(d.onlineFollowers) ? d.onlineFollowers : [],
    totaisPeriodo: d.totaisPeriodo && typeof d.totaisPeriodo === "object" ? d.totaisPeriodo : {},
    preferencias: d.preferencias && typeof d.preferencias === "object" ? d.preferencias : DEFAULT_PREFERENCES,
    marcacoes: Array.isArray(d.marcacoes) ? d.marcacoes : [],
  };
}

// ---------------------------------------------------------------------------
// Read cache (30 s, per process). Invalidated by every write in this file.
// ---------------------------------------------------------------------------
const CACHE_TTL_MS = 30_000;
const cache = new Map<string, { at: number; data: OrganicStoreData }>();
/** Bumped on every invalidation: a read that started before a write never repopulates the cache. */
const versions = new Map<string, number>();
const cacheKey = (clientId: string, igUserId: string) => `${clientId}|${igUserId}`;

export function invalidateOrganicCache(clientId: string, igUserId: string): void {
  const k = cacheKey(clientId, igUserId);
  versions.set(k, (versions.get(k) ?? 0) + 1);
  cache.delete(k);
}

/** Copy of the top level and its arrays, so callers sorting/filtering don't touch the cached object. */
function shallowCopy(d: OrganicStoreData): OrganicStoreData {
  return {
    ...d,
    midias: [...d.midias],
    demografia: [...d.demografia],
    onlineFollowers: [...d.onlineFollowers],
    marcacoes: d.marcacoes ? [...d.marcacoes] : d.marcacoes,
    totaisPeriodo: d.totaisPeriodo ? { ...d.totaisPeriodo } : d.totaisPeriodo,
  };
}

/** Read-only. NEVER creates a row. null = account never synced. Cached ≤30 s, invalidated by patchOrganicData. */
export async function readOrganicData(clientId: string, igUserId: string): Promise<OrganicStoreData | null> {
  const k = cacheKey(clientId, igUserId);
  const hit = cache.get(k);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return shallowCopy(hit.data);

  const version = versions.get(k) ?? 0;
  const row = await prisma.organicStore.findUnique({
    where: { clientId_igUserId: { clientId, igUserId } },
    select: { data: true },
  });
  if (!row) return null;
  const data = normalize(fromJson<Partial<OrganicStoreData> | null>(row.data, null), clientId, igUserId);
  if ((versions.get(k) ?? 0) === version) cache.set(k, { at: Date.now(), data });
  return shallowCopy(data);
}

/** Ensures the row exists (sync only). */
export async function ensureOrganicStore(clientId: string, igUserId: string, username?: string): Promise<OrganicStoreData> {
  const initial = createEmptyStoreData(clientId, igUserId, username || "");
  const row = await prisma.organicStore.upsert({
    where: { clientId_igUserId: { clientId, igUserId } },
    create: { clientId, igUserId, data: toJson(initial) },
    update: {},
    select: { data: true },
  });
  invalidateOrganicCache(clientId, igUserId);
  return normalize(fromJson<Partial<OrganicStoreData> | null>(row.data, initial), clientId, igUserId);
}

/**
 * Atomic shallow merge of top-level keys: `data = data || $patch::jsonb`.
 * Never rewrites keys outside the patch. Creates the row (empty document + patch) if missing.
 */
export async function patchOrganicData(clientId: string, igUserId: string, patch: Partial<OrganicStoreData>): Promise<void> {
  const { clientId: _c, igUserId: _i, ...rest } = patch as Partial<OrganicStoreData>;
  const patchJson = JSON.stringify(toJson(rest));
  const initialJson = JSON.stringify(toJson({ ...createEmptyStoreData(clientId, igUserId), ...rest }));
  invalidateOrganicCache(clientId, igUserId);
  await prisma.$executeRaw`
    INSERT INTO "organic_stores" ("client_id", "ig_user_id", "data", "updated_at")
    VALUES (${clientId}, ${igUserId}, ${initialJson}::jsonb, NOW())
    ON CONFLICT ("client_id", "ig_user_id")
    DO UPDATE SET "data" = "organic_stores"."data" || ${patchJson}::jsonb, "updated_at" = NOW()`;
  invalidateOrganicCache(clientId, igUserId);
}
