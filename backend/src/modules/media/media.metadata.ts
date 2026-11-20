/**
 * Metadados leves da mídia, sem dependência nativa (sem ffprobe/sharp):
 * - dimensões de JPEG, PNG, GIF e WebP pelo cabeçalho;
 * - duração de WAV (fmt + data);
 * - duração e dimensões de MP4/MOV/M4A pelos boxes mvhd/tkhd do moov (onde quer que esteja).
 * MP3, OGG, FLAC, WebM/MKV e PDF ficam sem duração/dimensão (a tela mostra só tamanho e tipo).
 */

export interface MediaMeta {
  width: number | null;
  height: number | null;
  durationSeconds: number | null;
}

export const EMPTY_META: MediaMeta = { width: null, height: null, durationSeconds: null };

/** Quanto do início do arquivo ler para imagens e WAV. */
export const META_HEAD_BYTES = 512 * 1024;

const MAX_DIM = 100_000;

function dims(w: number, h: number): { width: number; height: number } | null {
  return w > 0 && h > 0 && w <= MAX_DIM && h <= MAX_DIM ? { width: w, height: h } : null;
}

const JPEG_SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

export function imageDimensions(buf: Buffer, mime: string): { width: number; height: number } | null {
  try {
    if (mime === "image/png") {
      if (buf.length < 24 || buf.toString("ascii", 12, 16) !== "IHDR") return null;
      return dims(buf.readUInt32BE(16), buf.readUInt32BE(20));
    }
    if (mime === "image/gif") {
      if (buf.length < 10) return null;
      return dims(buf.readUInt16LE(6), buf.readUInt16LE(8));
    }
    if (mime === "image/webp") {
      if (buf.length < 30) return null;
      const chunk = buf.toString("ascii", 12, 16);
      if (chunk === "VP8 ") return dims(buf.readUInt16LE(26) & 0x3fff, buf.readUInt16LE(28) & 0x3fff);
      if (chunk === "VP8L") {
        const b = buf.readUInt32LE(21);
        return dims((b & 0x3fff) + 1, ((b >>> 14) & 0x3fff) + 1);
      }
      if (chunk === "VP8X") return dims(1 + buf.readUIntLE(24, 3), 1 + buf.readUIntLE(27, 3));
      return null;
    }
    if (mime === "image/jpeg") {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) return null;
        const marker = buf[i + 1];
        if (marker === 0xff) {
          i++;
          continue;
        }
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
          i += 2;
          continue;
        }
        if (JPEG_SOF.has(marker)) return dims(buf.readUInt16BE(i + 7), buf.readUInt16BE(i + 5));
        if (marker === 0xd9 || marker === 0xda) return null;
        const len = buf.readUInt16BE(i + 2);
        if (len < 2) return null;
        i += 2 + len;
      }
      return null;
    }
  } catch {
    return null;
  }
  return null;
}

/** Duração de WAV PCM. `fileSize` cobre o tamanho "aberto" (0xFFFFFFFF) de gravações em fluxo. */
export function wavDuration(buf: Buffer, fileSize: number): number | null {
  try {
    if (buf.length < 12 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") return null;
    let i = 12;
    let byteRate = 0;
    while (i + 8 <= buf.length) {
      const id = buf.toString("ascii", i, i + 4);
      const size = buf.readUInt32LE(i + 4);
      if (id === "fmt " && i + 16 <= buf.length) byteRate = buf.readUInt32LE(i + 16);
      if (id === "data") {
        if (!byteRate) return null;
        const dataStart = i + 8;
        const dataSize = size === 0xffffffff || dataStart + size > fileSize ? fileSize - dataStart : size;
        return round2(dataSize / byteRate);
      }
      i += 8 + size + (size % 2);
    }
  } catch {
    return null;
  }
  return null;
}

function round2(n: number): number | null {
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
}

/** Leitura posicional (arquivo no disco ou Buffer nos testes). */
export type ReadAt = (position: number, length: number) => Promise<Buffer>;

export function bufferReader(buf: Buffer): ReadAt {
  return async (pos, len) => buf.subarray(pos, Math.min(buf.length, pos + len));
}

const MAX_MOOV_BYTES = 32 * 1024 * 1024;
const MAX_TOP_BOXES = 4096;

interface Box {
  type: string;
  start: number;
  headerSize: number;
  size: number;
}

function readBoxHeader(buf: Buffer, pos: number, limit: number): Box | null {
  if (pos + 8 > limit) return null;
  let size = buf.readUInt32BE(pos);
  const type = buf.toString("latin1", pos + 4, pos + 8);
  let headerSize = 8;
  if (size === 1) {
    if (pos + 16 > limit) return null;
    size = Number(buf.readBigUInt64BE(pos + 8));
    headerSize = 16;
  } else if (size === 0) {
    size = limit - pos;
  }
  if (size < headerSize || pos + size > limit) return null;
  return { type, start: pos, headerSize, size };
}

function children(buf: Buffer, parent: Box): Box[] {
  const out: Box[] = [];
  let p = parent.start + parent.headerSize;
  const end = parent.start + parent.size;
  while (p < end && out.length < 1024) {
    const b = readBoxHeader(buf, p, end);
    if (!b) break;
    out.push(b);
    p += b.size;
  }
  return out;
}

/** Extrai duração (mvhd) e dimensões (1º tkhd com largura) de um moov já lido. */
export function parseMoov(moov: Buffer): MediaMeta {
  const root = readBoxHeader(moov, 0, moov.length);
  if (!root || root.type !== "moov") return { ...EMPTY_META };
  let durationSeconds: number | null = null;
  let width: number | null = null;
  let height: number | null = null;
  for (const b of children(moov, root)) {
    if (b.type === "mvhd") {
      const o = b.start + b.headerSize;
      const version = moov[o];
      let timescale = 0;
      let duration = 0;
      if (version === 1 && o + 32 <= b.start + b.size) {
        timescale = moov.readUInt32BE(o + 20);
        duration = Number(moov.readBigUInt64BE(o + 24));
      } else if (o + 20 <= b.start + b.size) {
        timescale = moov.readUInt32BE(o + 12);
        duration = moov.readUInt32BE(o + 16);
      }
      if (timescale > 0 && duration > 0 && duration !== 0xffffffff) durationSeconds = round2(duration / timescale);
    }
    if (b.type === "trak" && width === null) {
      const tkhd = children(moov, b).find((c) => c.type === "tkhd");
      if (tkhd && tkhd.size >= tkhd.headerSize + 84) {
        const end = tkhd.start + tkhd.size;
        const w = moov.readUInt32BE(end - 8) / 65536;
        const h = moov.readUInt32BE(end - 4) / 65536;
        const d = dims(Math.round(w), Math.round(h));
        if (d) {
          width = d.width;
          height = d.height;
        }
      }
    }
  }
  return { width, height, durationSeconds };
}

/** Procura o moov entre os boxes de topo (faststart ou no fim do arquivo) e o interpreta. */
export async function mp4Meta(readAt: ReadAt, fileSize: number): Promise<MediaMeta> {
  let pos = 0;
  for (let n = 0; n < MAX_TOP_BOXES && pos + 8 <= fileSize; n++) {
    const head = await readAt(pos, 16);
    if (head.length < 8) break;
    const s32 = head.readUInt32BE(0);
    const size = s32 === 1 && head.length >= 16 ? Number(head.readBigUInt64BE(8)) : s32 === 0 ? fileSize - pos : s32;
    const type = head.toString("latin1", 4, 8);
    if (size < 8 || pos + size > fileSize) break;
    if (type === "moov") {
      if (size > MAX_MOOV_BYTES) return { ...EMPTY_META };
      return parseMoov(await readAt(pos, size));
    }
    pos += size;
  }
  return { ...EMPTY_META };
}
