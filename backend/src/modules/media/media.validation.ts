/**
 * Regras puras da biblioteca de mídia: tipo pelo conteúdo (magic bytes), nome seguro,
 * limites, plano de pedaços (upload em partes) e caminhos dentro da raiz de uploads.
 * Nada aqui toca disco ou banco.
 */
import path from "node:path";

export type MediaKind = "IMAGE" | "VIDEO" | "AUDIO" | "PDF";

export interface DetectedType {
  mime: string;
  ext: string;
  kind: MediaKind;
}

const IMAGE_BRANDS: Record<string, DetectedType> = {
  avif: { mime: "image/avif", ext: "avif", kind: "IMAGE" },
  avis: { mime: "image/avif", ext: "avif", kind: "IMAGE" },
  heic: { mime: "image/heic", ext: "heic", kind: "IMAGE" },
  heix: { mime: "image/heic", ext: "heic", kind: "IMAGE" },
  mif1: { mime: "image/heic", ext: "heic", kind: "IMAGE" },
  msf1: { mime: "image/heic", ext: "heic", kind: "IMAGE" },
};

function ascii(buf: Uint8Array, start: number, len: number): string {
  if (buf.length < start + len) return "";
  let s = "";
  for (let i = start; i < start + len; i++) s += String.fromCharCode(buf[i]);
  return s;
}

function startsWith(buf: Uint8Array, bytes: number[], offset = 0): boolean {
  if (buf.length < offset + bytes.length) return false;
  return bytes.every((b, i) => buf[offset + i] === b);
}

/**
 * Tipo do arquivo pelos primeiros bytes. Só a lista permitida (imagem, vídeo, áudio, PDF);
 * qualquer outra coisa (inclusive SVG, HTML, executáveis, ZIP) → null.
 */
export function detectMediaType(head: Uint8Array): DetectedType | null {
  if (!head || head.length < 4) return null;
  // Imagens
  if (startsWith(head, [0xff, 0xd8, 0xff])) return { mime: "image/jpeg", ext: "jpg", kind: "IMAGE" };
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { mime: "image/png", ext: "png", kind: "IMAGE" };
  const gif = ascii(head, 0, 6);
  if (gif === "GIF87a" || gif === "GIF89a") return { mime: "image/gif", ext: "gif", kind: "IMAGE" };
  if (ascii(head, 0, 4) === "RIFF") {
    const form = ascii(head, 8, 4);
    if (form === "WEBP") return { mime: "image/webp", ext: "webp", kind: "IMAGE" };
    if (form === "WAVE") return { mime: "audio/wav", ext: "wav", kind: "AUDIO" };
    return null;
  }
  // PDF
  if (ascii(head, 0, 5) === "%PDF-") return { mime: "application/pdf", ext: "pdf", kind: "PDF" };
  // ISO BMFF (MP4, MOV, M4A, HEIC/AVIF)
  if (ascii(head, 4, 4) === "ftyp") {
    const brand = ascii(head, 8, 4).toLowerCase();
    if (!brand) return null;
    if (IMAGE_BRANDS[brand]) return IMAGE_BRANDS[brand];
    if (brand === "qt  ") return { mime: "video/quicktime", ext: "mov", kind: "VIDEO" };
    if (brand === "m4a " || brand === "m4b " || brand === "m4p ") return { mime: "audio/mp4", ext: "m4a", kind: "AUDIO" };
    if (brand.startsWith("3g")) return { mime: "video/3gpp", ext: "3gp", kind: "VIDEO" };
    return { mime: "video/mp4", ext: "mp4", kind: "VIDEO" };
  }
  // Matroska / WebM
  if (startsWith(head, [0x1a, 0x45, 0xdf, 0xa3])) {
    const probe = ascii(head, 0, Math.min(head.length, 64));
    if (probe.includes("webm")) return { mime: "video/webm", ext: "webm", kind: "VIDEO" };
    if (probe.includes("matroska")) return { mime: "video/x-matroska", ext: "mkv", kind: "VIDEO" };
    return null;
  }
  // Áudio
  if (ascii(head, 0, 4) === "OggS") return { mime: "audio/ogg", ext: "ogg", kind: "AUDIO" };
  if (ascii(head, 0, 4) === "fLaC") return { mime: "audio/flac", ext: "flac", kind: "AUDIO" };
  if (ascii(head, 0, 3) === "ID3") return { mime: "audio/mpeg", ext: "mp3", kind: "AUDIO" };
  if (head[0] === 0xff && (head[1] & 0xe0) === 0xe0) {
    const layer = (head[1] >> 1) & 0x03;
    // ADTS (AAC cru): layer 00
    if ((head[1] & 0xf6) === 0xf0) return { mime: "audio/aac", ext: "aac", kind: "AUDIO" };
    const version = (head[1] >> 3) & 0x03;
    const bitrate = head[2] >> 4;
    if (layer !== 0 && version !== 1 && bitrate !== 0x0f) return { mime: "audio/mpeg", ext: "mp3", kind: "AUDIO" };
  }
  return null;
}

/** Bytes que o detector precisa ver (o 1º pedaço sempre tem pelo menos isso, salvo arquivo menor). */
export const DETECT_HEAD_BYTES = 64;

const RESERVED_WIN = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;

/**
 * Nome de exibição seguro do arquivo enviado. Só para mostrar e para o Content-Disposition:
 * o nome no disco é sempre <id>.<ext detectada>. Tira diretórios, controles, caracteres
 * proibidos e pontos/espaços nas pontas; corta em 120 caracteres mantendo a extensão.
 */
export function safeDisplayName(raw: unknown, fallbackExt?: string): string {
  let name = typeof raw === "string" ? raw : "";
  name = name.normalize("NFC");
  // Só o último componente de caminho (Windows ou Unix)
  name = name.split(/[\\/]/).pop() ?? "";
  // eslint-disable-next-line no-control-regex
  name = name.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "");
  name = name.replace(/[<>:"|?*]/g, "_");
  name = name.replace(/\s+/g, " ").replace(/^[\s.]+|[\s.]+$/g, "");
  if (RESERVED_WIN.test(name)) name = `_${name}`;
  if (!name) name = fallbackExt ? `arquivo.${fallbackExt}` : "arquivo";
  const MAX = 120;
  if (name.length > MAX) {
    const dot = name.lastIndexOf(".");
    const ext = dot > 0 && name.length - dot <= 10 ? name.slice(dot) : "";
    name = name.slice(0, MAX - ext.length).replace(/[\s.]+$/, "") + ext;
  }
  return name;
}

/**
 * Troca a extensão do nome de exibição pela do tipo detectado quando não bate
 * ("foto.exe" que é PNG vira "foto.exe.png"; "foto.JPEG" de um JPEG fica como está).
 */
export function displayNameForType(name: string, detected: DetectedType): string {
  const lower = name.toLowerCase();
  const aliases: Record<string, string[]> = {
    jpg: [".jpg", ".jpeg", ".jfif"],
    mp4: [".mp4", ".m4v"],
    m4a: [".m4a", ".m4b", ".mp4"],
    heic: [".heic", ".heif"],
    mkv: [".mkv"],
    "3gp": [".3gp", ".3g2"],
  };
  const ok = aliases[detected.ext] ?? [`.${detected.ext}`];
  if (ok.some((e) => lower.endsWith(e))) return name;
  return safeDisplayName(`${name}.${detected.ext}`);
}

/** Content-Disposition com nome ASCII e filename* UTF-8 (RFC 6266/5987). */
export function contentDisposition(type: "inline" | "attachment", name: string): string {
  const safe = safeDisplayName(name);
  const asciiName = safe.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\x20-\x7e]/g, "_").replace(/["\\%]/g, "_");
  const encoded = encodeURIComponent(safe).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${type}; filename="${asciiName}"; filename*=UTF-8''${encoded}`;
}

/** Só imagem, vídeo e áudio abrem no navegador; PDF e o resto sempre baixam. */
export function canServeInline(mime: string): boolean {
  return /^(image\/(jpeg|png|gif|webp|avif)|video\/(mp4|webm|quicktime)|audio\/(mpeg|mp4|wav|ogg|flac|aac))$/.test(mime);
}

// ---------------------------------------------------------------------------
// Limites (variáveis de ambiente)
// ---------------------------------------------------------------------------

export const MB = 1024 * 1024;
/** Tamanho de cada pedaço. Abaixo do client_max_body_size do nginx (50 MB). */
export const CHUNK_BYTES = 8 * MB;
export const UPLOAD_TTL_MS = 24 * 3600_000;
export const MAX_OPEN_UPLOADS_PER_USER = 5;

export interface MediaLimits {
  maxFileBytes: number;
  clientQuotaBytes: number;
  chunkBytes: number;
}

function posInt(v: string | undefined, def: number, max: number): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), max) : def;
}

/** MEDIA_MAX_UPLOAD_MB (default 500, teto 4096) e MEDIA_CLIENT_QUOTA_MB (default 10240). */
export function mediaLimitsFromEnv(env: Record<string, string | undefined> = process.env): MediaLimits {
  return {
    maxFileBytes: posInt(env.MEDIA_MAX_UPLOAD_MB, 500, 4096) * MB,
    clientQuotaBytes: posInt(env.MEDIA_CLIENT_QUOTA_MB, 10240, 1024 * 1024) * MB,
    chunkBytes: CHUNK_BYTES,
  };
}

export type InitCheck =
  | { ok: true; totalChunks: number }
  | { ok: false; status: number; code: string; error: string };

/** Valida o pedido de abertura de sessão. */
export function checkUploadInit(p: {
  sizeBytes: unknown;
  limits: MediaLimits;
  usedBytes: number;
  openUploads: number;
}): InitCheck {
  const size = Number(p.sizeBytes);
  if (!Number.isSafeInteger(size) || size <= 0) {
    return { ok: false, status: 400, code: "INVALID_SIZE", error: "Tamanho do arquivo inválido." };
  }
  if (size > p.limits.maxFileBytes) {
    return {
      ok: false,
      status: 413,
      code: "FILE_TOO_LARGE",
      error: `Arquivo maior que o limite de ${Math.round(p.limits.maxFileBytes / MB)} MB.`,
    };
  }
  if (p.usedBytes + size > p.limits.clientQuotaBytes) {
    return { ok: false, status: 413, code: "QUOTA_EXCEEDED", error: "Espaço de mídia deste cliente esgotado. Apague arquivos antigos." };
  }
  if (p.openUploads >= MAX_OPEN_UPLOADS_PER_USER) {
    return { ok: false, status: 429, code: "TOO_MANY_UPLOADS", error: "Muitos envios em andamento. Termine ou cancele um antes." };
  }
  return { ok: true, totalChunks: Math.ceil(size / p.limits.chunkBytes) };
}

/** Tamanho esperado do pedaço `index`. */
export function expectedChunkSize(index: number, totalBytes: number, chunkBytes: number, totalChunks: number): number {
  return index < totalChunks - 1 ? chunkBytes : totalBytes - chunkBytes * (totalChunks - 1);
}

export type ChunkCheck =
  | { action: "append"; offset: number }
  | { action: "duplicate" }
  | { action: "reject"; status: number; code: string; error: string };

/**
 * Pedaços chegam em ordem. O pedaço anterior reenviado (resposta perdida) é aceito sem gravar
 * de novo; fora de ordem ou com tamanho errado é recusado.
 */
export function checkChunk(p: {
  index: number;
  size: number;
  nextChunk: number;
  totalChunks: number;
  totalBytes: number;
  chunkBytes: number;
}): ChunkCheck {
  const { index, size, nextChunk, totalChunks, totalBytes, chunkBytes } = p;
  if (!Number.isInteger(index) || index < 0 || index >= totalChunks) {
    return { action: "reject", status: 400, code: "INVALID_CHUNK", error: "Número do pedaço inválido." };
  }
  const expected = expectedChunkSize(index, totalBytes, chunkBytes, totalChunks);
  if (size !== expected) {
    return { action: "reject", status: 400, code: "CHUNK_SIZE", error: `Pedaço ${index} com ${size} bytes; esperado ${expected}.` };
  }
  if (index === nextChunk - 1) return { action: "duplicate" };
  if (index !== nextChunk) {
    return { action: "reject", status: 409, code: "CHUNK_ORDER", error: `Pedaço fora de ordem: esperado ${nextChunk}.` };
  }
  return { action: "append", offset: index * chunkBytes };
}

// ---------------------------------------------------------------------------
// Caminhos e escopo
// ---------------------------------------------------------------------------

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function isSafeId(id: unknown): id is string {
  return typeof id === "string" && ID_RE.test(id);
}

/** Caminho relativo do arquivo final. clientId e id já validados (só [A-Za-z0-9_-]). */
export function assetRelativePath(clientId: string, assetId: string, ext: string): string {
  if (!isSafeId(clientId) || !isSafeId(assetId) || !/^[a-z0-9]{2,5}$/.test(ext)) throw new Error("Caminho de mídia inválido");
  return `media/${clientId}/${assetId}.${ext}`;
}

export function uploadTempRelativePath(uploadId: string): string {
  if (!isSafeId(uploadId)) throw new Error("Caminho de upload inválido");
  return `media/.tmp/${uploadId}.part`;
}

/** Resolve um caminho relativo dentro da raiz; recusa absoluto, NUL e qualquer saída da raiz. */
export function resolveInsideRoot(root: string, rel: string): string {
  if (typeof rel !== "string" || !rel || rel.includes("\0") || path.isAbsolute(rel)) throw new Error("Caminho de mídia inválido");
  const base = path.resolve(root);
  const abs = path.resolve(base, rel);
  if (!abs.startsWith(base + path.sep)) throw new Error("Caminho de mídia inválido");
  return abs;
}

/**
 * Usuário pode ver/alterar mídia deste cliente? Irrestrito: sim (o handler confere a
 * organização). Restrito: só cliente da lista dele com o módulo `media` liberado.
 */
export function canUseClientMedia(
  user: { access?: Record<string, readonly string[]> | null } | undefined | null,
  clientId: string | null | undefined,
): boolean {
  if (!user) return false;
  if (!clientId) return false;
  if (user.access === null || user.access === undefined) return true;
  if (!Object.hasOwn(user.access, clientId)) return false;
  return user.access[clientId].includes("media");
}

/** Sessão de upload só aceita pedaços de quem a abriu, ainda aberta e dentro do prazo. */
export function uploadUsableBy(
  session: { userId: string; status: string; expiresAt: Date },
  userId: string | undefined,
  now: Date = new Date(),
): { ok: true } | { ok: false; status: number; code: string; error: string } {
  if (!userId || session.userId !== userId) return { ok: false, status: 404, code: "NOT_FOUND", error: "Sessão de upload não encontrada." };
  if (session.status !== "UPLOADING") return { ok: false, status: 409, code: "UPLOAD_CLOSED", error: "Este envio já foi encerrado." };
  if (session.expiresAt.getTime() <= now.getTime()) return { ok: false, status: 410, code: "UPLOAD_EXPIRED", error: "Este envio expirou. Envie o arquivo de novo." };
  return { ok: true };
}
