/**
 * Creative media of the "Tráfego pago" module.
 * - thumbnails are downloaded at sync time (image/* only, ≤ 2 MB, Meta CDN hosts only)
 *   into `${STORAGE_LOCAL_PATH}/ads/<clientId>/<sha1(key)>.jpg`; DB keeps the relative path;
 * - videos are never downloaded: a fresh `source` URL is fetched from Graph on demand
 *   (memory cache 30 min).
 */
import { createHash } from "node:crypto";
import { mkdir, writeFile, stat, rename } from "node:fs/promises";
import path from "node:path";
import { env } from "../../config/env.js";
import { adsGet, pageGet, AdsGraphError } from "./traffic.graph.js";

const MAX_THUMB_BYTES = 2 * 1024 * 1024;
const VIDEO_TTL_MS = 30 * 60_000;

export function uploadsRoot(): string {
  return path.resolve(process.env.STORAGE_LOCAL_PATH || env.STORAGE_LOCAL_PATH || "./uploads");
}

/** Resolves a stored thumbPath inside the uploads root; throws on traversal / absolute paths. */
export function thumbAbsolutePath(thumbPath: string): string {
  if (typeof thumbPath !== "string" || !thumbPath || thumbPath.includes("\0") || path.isAbsolute(thumbPath)) {
    throw new Error("Caminho de miniatura inválido");
  }
  const root = uploadsRoot();
  const abs = path.resolve(root, thumbPath);
  if (!abs.startsWith(root + path.sep)) throw new Error("Caminho de miniatura inválido");
  return abs;
}

export function thumbRelativePath(clientId: string, key: string): string {
  const safeClient = clientId.replace(/[^A-Za-z0-9_-]/g, "_");
  const h = createHash("sha1").update(key).digest("hex");
  return `ads/${safeClient}/${h}.jpg`;
}

/** Only Meta CDN / Facebook hosts over https (no SSRF to internal hosts). */
export function isAllowedMediaUrl(u: string): boolean {
  try {
    const url = new URL(u);
    if (url.protocol !== "https:") return false;
    const h = url.hostname.toLowerCase();
    return h.endsWith(".fbcdn.net") || h === "fbcdn.net" || h.endsWith(".facebook.com") || h.endsWith(".cdninstagram.com");
  } catch {
    return false;
  }
}

export async function thumbExists(thumbPath: string | null | undefined): Promise<boolean> {
  if (!thumbPath) return false;
  try {
    const s = await stat(thumbAbsolutePath(thumbPath));
    return s.isFile() && s.size > 0;
  } catch {
    return false;
  }
}

/** Downloads one thumbnail. Returns the relative thumbPath, or null when refused/failed. */
export async function downloadThumb(clientId: string, key: string, url: string): Promise<string | null> {
  if (!isAllowedMediaUrl(url)) return null;
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(20_000), redirect: "follow" });
  } catch {
    return null;
  }
  if (!res.ok) return null;
  const ct = (res.headers.get("content-type") || "").toLowerCase();
  if (!ct.startsWith("image/")) return null;
  const len = Number(res.headers.get("content-length"));
  if (Number.isFinite(len) && len > MAX_THUMB_BYTES) return null;
  const reader = res.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_THUMB_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  if (!total) return null;
  const rel = thumbRelativePath(clientId, key);
  const abs = thumbAbsolutePath(rel);
  await mkdir(path.dirname(abs), { recursive: true });
  const tmp = `${abs}.${process.pid}.tmp`;
  await writeFile(tmp, Buffer.concat(chunks));
  await rename(tmp, abs);
  return rel;
}

const videoCache = new Map<string, { url: string | null; at: number }>();

/** Fresh playable `source` for a video (Graph), cached 30 min. null when Meta does not give one. */
export async function getVideoSourceUrl(clientId: string, videoId: string): Promise<string | null> {
  if (!/^\d{3,30}$/.test(videoId)) return null;
  const ck = `${clientId}:${videoId}`;
  const c = videoCache.get(ck);
  if (c && Date.now() - c.at < VIDEO_TTL_MS) return c.url;
  let url: string | null = null;
  try {
    const r = await adsGet<{ source?: string; from?: { id?: string } }>(clientId, videoId, { fields: "source,from" }, { interactive: true });
    url = typeof r?.source === "string" && isAllowedMediaUrl(r.source) ? r.source : null;
    // page-owned videos: Meta omits `source` for the user token; ask again with the owning page's token
    const pageId = r?.from?.id ? String(r.from.id) : null;
    if (!url && pageId && /^\d+$/.test(pageId)) {
      try {
        const p = await pageGet<{ source?: string }>(clientId, pageId, videoId, { fields: "source" }, { interactive: true });
        url = typeof p?.source === "string" && isAllowedMediaUrl(p.source) ? p.source : null;
      } catch (e2) {
        if (e2 instanceof AdsGraphError && e2.isRateLimit) throw e2;
        url = null;
      }
    }
  } catch (err) {
    if (err instanceof AdsGraphError && (err.isTokenError || err.isRateLimit)) throw err;
    url = null;
  }
  videoCache.set(ck, { url, at: Date.now() });
  if (videoCache.size > 2000) {
    const old = [...videoCache.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, 500);
    for (const [k] of old) videoCache.delete(k);
  }
  return url;
}
