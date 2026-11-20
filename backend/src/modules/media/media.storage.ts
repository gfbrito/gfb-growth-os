/**
 * Disco da biblioteca de mídia: tudo dentro de STORAGE_LOCAL_PATH/media (volume persistente
 * /app/data/uploads em produção). Nenhum caminho vem do usuário: arquivos finais são
 * media/<clientId>/<assetId>.<ext> e parciais media/.tmp/<uploadId>.part.
 */
import { mkdir, open, statfs } from "node:fs/promises";
import path from "node:path";
import { uploadsRoot } from "../traffic/traffic.media.js";
import { META_HEAD_BYTES, imageDimensions, mp4Meta, wavDuration, EMPTY_META, type MediaMeta } from "./media.metadata.js";
import { assetRelativePath, resolveInsideRoot, uploadTempRelativePath, type DetectedType } from "./media.validation.js";

export function mediaRoot(): string {
  return uploadsRoot();
}

export function assetAbsolutePath(storagePath: string): string {
  return resolveInsideRoot(mediaRoot(), storagePath);
}

export function tempAbsolutePath(uploadId: string): string {
  return resolveInsideRoot(mediaRoot(), uploadTempRelativePath(uploadId));
}

export function newAssetPaths(clientId: string, assetId: string, ext: string): { rel: string; abs: string } {
  const rel = assetRelativePath(clientId, assetId, ext);
  return { rel, abs: resolveInsideRoot(mediaRoot(), rel) };
}

export async function ensureDirFor(abs: string): Promise<void> {
  await mkdir(path.dirname(abs), { recursive: true });
}

/** Espaço livre no volume de uploads (null se o sistema não informar). */
export async function freeBytes(): Promise<number | null> {
  try {
    await mkdir(mediaRoot(), { recursive: true });
    const s = await statfs(mediaRoot());
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
}

/**
 * Grava um pedaço na posição `offset`, depois de cortar o arquivo nesse ponto (se um pedaço
 * anterior foi gravado mas o banco não registrou, o resto é descartado e regravado).
 */
export async function writeChunkAt(abs: string, offset: number, data: Buffer): Promise<void> {
  await ensureDirFor(abs);
  const fh = await open(abs, offset === 0 ? "w" : "r+");
  try {
    await fh.truncate(offset);
    let written = 0;
    while (written < data.length) {
      const { bytesWritten } = await fh.write(data, written, data.length - written, offset + written);
      written += bytesWritten;
    }
    await fh.sync();
  } finally {
    await fh.close();
  }
}

/** Lê o início do arquivo e o tamanho. */
export async function readHead(abs: string, bytes = META_HEAD_BYTES): Promise<{ head: Buffer; size: number }> {
  const fh = await open(abs, "r");
  try {
    const { size } = await fh.stat();
    const buf = Buffer.alloc(Math.min(bytes, size));
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    return { head: buf.subarray(0, bytesRead), size };
  } finally {
    await fh.close();
  }
}

const ISO_BMFF = new Set(["video/mp4", "video/quicktime", "video/3gpp", "audio/mp4"]);

/** Dimensões e duração quando dá para tirar sem dependência nativa. */
export async function extractMeta(abs: string, detected: DetectedType, head: Buffer, size: number): Promise<MediaMeta> {
  if (detected.kind === "IMAGE") {
    const d = imageDimensions(head, detected.mime);
    return { width: d?.width ?? null, height: d?.height ?? null, durationSeconds: null };
  }
  if (detected.mime === "audio/wav") return { ...EMPTY_META, durationSeconds: wavDuration(head, size) };
  if (ISO_BMFF.has(detected.mime)) {
    const fh = await open(abs, "r");
    try {
      const meta = await mp4Meta(async (pos, len) => {
        const buf = Buffer.alloc(Math.max(0, Math.min(len, size - pos)));
        const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
        return buf.subarray(0, bytesRead);
      }, size);
      return detected.kind === "AUDIO" ? { ...meta, width: null, height: null } : meta;
    } finally {
      await fh.close();
    }
  }
  return { ...EMPTY_META };
}
