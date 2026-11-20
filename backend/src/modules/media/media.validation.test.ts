/**
 * Biblioteca de mídia: tipo pelo conteúdo, nome seguro, limites, pedaços, caminhos e escopo. Puro.
 *   cd backend && node --import tsx --test src/modules/media/media.validation.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import {
  CHUNK_BYTES,
  MB,
  assetRelativePath,
  canServeInline,
  canUseClientMedia,
  checkChunk,
  checkUploadInit,
  contentDisposition,
  detectMediaType,
  displayNameForType,
  mediaLimitsFromEnv,
  resolveInsideRoot,
  safeDisplayName,
  uploadTempRelativePath,
  uploadUsableBy,
} from "./media.validation.js";

const b = (...parts: Array<number[] | string>) =>
  Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p, "latin1") : Buffer.from(p))));

test("detectMediaType: imagens, vídeos, áudios e PDF pelos magic bytes", () => {
  const cases: Array<[Buffer, string | null]> = [
    [b([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]), "image/jpeg"],
    [b([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]), "image/png"],
    [b("GIF89a", [1, 0, 1, 0]), "image/gif"],
    [b("RIFF", [0, 0, 0, 0], "WEBPVP8 "), "image/webp"],
    [b("RIFF", [0, 0, 0, 0], "WAVEfmt "), "audio/wav"],
    [b("%PDF-1.7\n"), "application/pdf"],
    [b([0, 0, 0, 0x20], "ftypisom", [0, 0, 2, 0]), "video/mp4"],
    [b([0, 0, 0, 0x14], "ftypqt  ", [0, 0, 0, 0]), "video/quicktime"],
    [b([0, 0, 0, 0x20], "ftypM4A ", [0, 0, 0, 0]), "audio/mp4"],
    [b([0, 0, 0, 0x18], "ftypheic", [0, 0, 0, 0]), "image/heic"],
    [b([0, 0, 0, 0x1c], "ftypavif", [0, 0, 0, 0]), "image/avif"],
    [b([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0x82, 0x84], "webm"), "video/webm"],
    [b([0x1a, 0x45, 0xdf, 0xa3, 0xa3, 0x42, 0x82, 0x88], "matroska"), "video/x-matroska"],
    [b("ID3", [4, 0, 0, 0]), "audio/mpeg"],
    [b([0xff, 0xfb, 0x90, 0x64]), "audio/mpeg"],
    [b([0xff, 0xf1, 0x50, 0x80]), "audio/aac"],
    [b("OggS", [0, 2]), "audio/ogg"],
    [b("fLaC", [0, 0]), "audio/flac"],
  ];
  for (const [buf, mime] of cases) assert.equal(detectMediaType(buf)?.mime ?? null, mime, mime ?? "null");
});

test("detectMediaType: recusa o que não é mídia (SVG, HTML, ZIP, executável, texto, curto)", () => {
  const refused = [
    b('<svg xmlns="http://www.w3.org/2000/svg">'),
    b("<!DOCTYPE html><html>"),
    b("PK", [3, 4, 20, 0]),
    b("MZ", [0x90, 0, 3, 0]),
    b([0x7f], "ELF", [2, 1]),
    b("just some text here"),
    b("RIFF", [0, 0, 0, 0], "AVI "),
    b([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]),
    b([0xff, 0xd8]),
    Buffer.alloc(0),
  ];
  for (const buf of refused) assert.equal(detectMediaType(buf), null, buf.toString("latin1"));
});

test("tipo vem do conteúdo, não do nome: PNG chamado .exe vira .png; extensão certa fica", () => {
  const png = detectMediaType(b([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))!;
  assert.equal(png.ext, "png");
  assert.equal(displayNameForType("foto.exe", png), "foto.exe.png");
  assert.equal(displayNameForType("Foto.PNG", png), "Foto.PNG");
  const jpg = detectMediaType(b([0xff, 0xd8, 0xff, 0xe1]))!;
  assert.equal(displayNameForType("capa.jpeg", jpg), "capa.jpeg");
});

test("safeDisplayName: sem diretório, sem controle, sem caractere proibido, com teto", () => {
  assert.equal(safeDisplayName("../../etc/passwd"), "passwd");
  assert.equal(safeDisplayName("C:\\Users\\a\\Vídeo final.mp4"), "Vídeo final.mp4");
  assert.equal(safeDisplayName("a\u0000b\r\nc.mp4"), "abc.mp4");
  assert.equal(safeDisplayName('x<y>:"z"|?*.png'), "x_y___z____.png");
  assert.equal(safeDisplayName("evil\u202Egnp.exe"), "evilgnp.exe");
  assert.equal(safeDisplayName("  ..  "), "arquivo");
  assert.equal(safeDisplayName(undefined, "pdf"), "arquivo.pdf");
  assert.equal(safeDisplayName("..hidden.mp4"), "hidden.mp4");
  assert.equal(safeDisplayName("CON.txt"), "_CON.txt");
  const long = safeDisplayName("a".repeat(300) + ".mp4");
  assert.equal(long.length, 120);
  assert.ok(long.endsWith(".mp4"));
  assert.equal(safeDisplayName("Aula   1  .mov"), "Aula 1 .mov");
});

test("contentDisposition: nome ASCII com aspas escapadas e filename* UTF-8", () => {
  const h = contentDisposition("attachment", 'Reunião "final".mp4');
  assert.match(h, /^attachment; filename="Reuniao _final_.mp4"; filename\*=UTF-8''Reuni%C3%A3o%20_final_.mp4$/);
  assert.ok(!contentDisposition("inline", "a\r\nSet-Cookie: x").includes("\n"));
});

test("canServeInline: imagem, vídeo e áudio abrem; PDF, SVG e HTML baixam", () => {
  assert.equal(canServeInline("image/png"), true);
  assert.equal(canServeInline("video/mp4"), true);
  assert.equal(canServeInline("audio/mpeg"), true);
  assert.equal(canServeInline("application/pdf"), false);
  assert.equal(canServeInline("image/svg+xml"), false);
  assert.equal(canServeInline("text/html"), false);
});

test("limites: defaults, teto e valores inválidos", () => {
  assert.deepEqual(mediaLimitsFromEnv({}), { maxFileBytes: 500 * MB, clientQuotaBytes: 10240 * MB, chunkBytes: CHUNK_BYTES });
  assert.equal(mediaLimitsFromEnv({ MEDIA_MAX_UPLOAD_MB: "99999" }).maxFileBytes, 4096 * MB);
  assert.equal(mediaLimitsFromEnv({ MEDIA_MAX_UPLOAD_MB: "abc" }).maxFileBytes, 500 * MB);
  assert.equal(mediaLimitsFromEnv({ MEDIA_MAX_UPLOAD_MB: "-1" }).maxFileBytes, 500 * MB);
  assert.equal(mediaLimitsFromEnv({ MEDIA_CLIENT_QUOTA_MB: "100" }).clientQuotaBytes, 100 * MB);
});

test("checkUploadInit: tamanho, limite, cota e envios abertos", () => {
  const limits = { maxFileBytes: 100 * MB, clientQuotaBytes: 150 * MB, chunkBytes: 8 * MB };
  assert.deepEqual(checkUploadInit({ sizeBytes: 20 * MB, limits, usedBytes: 0, openUploads: 0 }), { ok: true, totalChunks: 3 });
  assert.deepEqual(checkUploadInit({ sizeBytes: 1, limits, usedBytes: 0, openUploads: 0 }), { ok: true, totalChunks: 1 });
  assert.equal((checkUploadInit({ sizeBytes: 0, limits, usedBytes: 0, openUploads: 0 }) as any).code, "INVALID_SIZE");
  assert.equal((checkUploadInit({ sizeBytes: "1e3x", limits, usedBytes: 0, openUploads: 0 }) as any).code, "INVALID_SIZE");
  assert.equal((checkUploadInit({ sizeBytes: 1.5, limits, usedBytes: 0, openUploads: 0 }) as any).code, "INVALID_SIZE");
  assert.equal((checkUploadInit({ sizeBytes: 101 * MB, limits, usedBytes: 0, openUploads: 0 }) as any).code, "FILE_TOO_LARGE");
  assert.equal((checkUploadInit({ sizeBytes: 60 * MB, limits, usedBytes: 100 * MB, openUploads: 0 }) as any).code, "QUOTA_EXCEEDED");
  assert.equal((checkUploadInit({ sizeBytes: 1 * MB, limits, usedBytes: 0, openUploads: 5 }) as any).code, "TOO_MANY_UPLOADS");
});

test("checkChunk: em ordem, tamanho exato, reenvio do anterior aceito sem regravar", () => {
  const base = { totalChunks: 3, totalBytes: 20, chunkBytes: 8 };
  assert.deepEqual(checkChunk({ ...base, index: 0, size: 8, nextChunk: 0 }), { action: "append", offset: 0 });
  assert.deepEqual(checkChunk({ ...base, index: 2, size: 4, nextChunk: 2 }), { action: "append", offset: 16 });
  assert.deepEqual(checkChunk({ ...base, index: 0, size: 8, nextChunk: 1 }), { action: "duplicate" });
  assert.equal((checkChunk({ ...base, index: 2, size: 4, nextChunk: 1 }) as any).code, "CHUNK_ORDER");
  assert.equal((checkChunk({ ...base, index: 1, size: 7, nextChunk: 1 }) as any).code, "CHUNK_SIZE");
  assert.equal((checkChunk({ ...base, index: 2, size: 8, nextChunk: 2 }) as any).code, "CHUNK_SIZE");
  assert.equal((checkChunk({ ...base, index: 3, size: 4, nextChunk: 3 }) as any).code, "INVALID_CHUNK");
  assert.equal((checkChunk({ ...base, index: -1, size: 8, nextChunk: 0 }) as any).code, "INVALID_CHUNK");
  assert.equal((checkChunk({ ...base, index: NaN, size: 8, nextChunk: 0 }) as any).code, "INVALID_CHUNK");
});

test("caminhos: só ids seguros, sempre dentro da raiz", () => {
  assert.equal(assetRelativePath("cl_123", "abc", "mp4"), "media/cl_123/abc.mp4");
  assert.equal(uploadTempRelativePath("up1"), "media/.tmp/up1.part");
  assert.throws(() => assetRelativePath("../x", "abc", "mp4"));
  assert.throws(() => assetRelativePath("c", "a/b", "mp4"));
  assert.throws(() => assetRelativePath("c", "a", "../x"));
  assert.throws(() => uploadTempRelativePath("../../etc"));
  const root = path.resolve("/data/uploads");
  assert.equal(resolveInsideRoot(root, "media/c/a.mp4"), path.join(root, "media/c/a.mp4"));
  for (const bad of ["../x", "/etc/passwd", "media/../../x", "a\0b", "", "."]) {
    assert.throws(() => resolveInsideRoot(root, bad), bad);
  }
});

test("escopo: restrito só no cliente dele e com o módulo media; irrestrito em qualquer um", () => {
  const scoped = { access: { c1: ["media", "traffic"], c2: ["traffic"] } };
  assert.equal(canUseClientMedia(scoped, "c1"), true);
  assert.equal(canUseClientMedia(scoped, "c2"), false);
  assert.equal(canUseClientMedia(scoped, "c3"), false);
  assert.equal(canUseClientMedia(scoped, "__proto__"), false);
  assert.equal(canUseClientMedia(scoped, null), false);
  assert.equal(canUseClientMedia({ access: null }, "qualquer"), true);
  assert.equal(canUseClientMedia({ access: null }, ""), false);
  assert.equal(canUseClientMedia(undefined, "c1"), false);
});

test("sessão de upload: só quem abriu, aberta e no prazo", () => {
  const now = new Date("2026-11-20T12:00:00Z");
  const s = { userId: "u1", status: "UPLOADING", expiresAt: new Date("2026-11-20T13:00:00Z") };
  assert.deepEqual(uploadUsableBy(s, "u1", now), { ok: true });
  assert.equal((uploadUsableBy(s, "u2", now) as any).status, 404);
  assert.equal((uploadUsableBy(s, undefined, now) as any).status, 404);
  assert.equal((uploadUsableBy({ ...s, status: "COMPLETED" }, "u1", now) as any).code, "UPLOAD_CLOSED");
  assert.equal((uploadUsableBy({ ...s, expiresAt: now }, "u1", now) as any).code, "UPLOAD_EXPIRED");
});
