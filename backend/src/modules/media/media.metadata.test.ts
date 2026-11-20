/**
 * Metadados leves (dimensões e duração) e plano da limpeza de órfãos. Puro, sem disco nem banco.
 *   cd backend && node --import tsx --test src/modules/media/media.metadata.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { bufferReader, imageDimensions, mp4Meta, parseMoov, wavDuration } from "./media.metadata.js";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
// O plano da limpeza é puro; o módulo importa o Prisma Client, que não conecta sem consulta
const { planMediaCleanup } = await import("./media.cleanup.js");

function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
}
function box(type: string, ...payload: Buffer[]): Buffer {
  const body = Buffer.concat(payload);
  return Buffer.concat([u32(8 + body.length), Buffer.from(type, "latin1"), body]);
}

test("imageDimensions: PNG, GIF, JPEG (com EXIF antes do SOF) e WebP", () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), u32(13), Buffer.from("IHDR"), u32(1080), u32(1920)]);
  assert.deepEqual(imageDimensions(png, "image/png"), { width: 1080, height: 1920 });

  const gif = Buffer.from([...Buffer.from("GIF89a"), 0x40, 0x01, 0xf0, 0x00]);
  assert.deepEqual(imageDimensions(gif, "image/gif"), { width: 320, height: 240 });

  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, 0x00, 0x08]), Buffer.from("Exif\0\0")]);
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, 0x02, 0xd0, 0x05, 0x00, 0x03]);
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8]), app1, sof, Buffer.alloc(16)]);
  assert.deepEqual(imageDimensions(jpeg, "image/jpeg"), { width: 1280, height: 720 });

  const vp8x = Buffer.alloc(30);
  vp8x.write("RIFF", 0, "latin1");
  vp8x.write("WEBP", 8, "latin1");
  vp8x.write("VP8X", 12, "latin1");
  vp8x.writeUIntLE(799, 24, 3);
  vp8x.writeUIntLE(599, 27, 3);
  assert.deepEqual(imageDimensions(vp8x, "image/webp"), { width: 800, height: 600 });

  assert.equal(imageDimensions(Buffer.from([0xff, 0xd8, 0xff]), "image/jpeg"), null);
  assert.equal(imageDimensions(Buffer.alloc(40), "image/png"), null);
});

test("wavDuration: data/byteRate, inclusive tamanho aberto de gravação em fluxo", () => {
  const fmt = Buffer.alloc(24);
  fmt.write("fmt ", 0, "latin1");
  fmt.writeUInt32LE(16, 4);
  fmt.writeUInt16LE(1, 8);
  fmt.writeUInt16LE(2, 10);
  fmt.writeUInt32LE(44100, 12);
  fmt.writeUInt32LE(176400, 16);
  const dataHdr = Buffer.alloc(8);
  dataHdr.write("data", 0, "latin1");
  dataHdr.writeUInt32LE(176400 * 3, 4);
  const head = Buffer.concat([Buffer.from("RIFF\0\0\0\0WAVE", "latin1"), fmt, dataHdr]);
  assert.equal(wavDuration(head, head.length + 176400 * 3), 3);
  dataHdr.writeUInt32LE(0xffffffff, 4);
  const open = Buffer.concat([Buffer.from("RIFF\0\0\0\0WAVE", "latin1"), fmt, dataHdr]);
  assert.equal(wavDuration(open, open.length + 176400 * 2), 2);
  assert.equal(wavDuration(Buffer.from("RIFF\0\0\0\0WEBP"), 100), null);
});

function mvhd(timescale: number, duration: number): Buffer {
  const p = Buffer.alloc(100);
  p.writeUInt32BE(timescale, 12);
  p.writeUInt32BE(duration, 16);
  return box("mvhd", p);
}
function tkhd(w: number, h: number): Buffer {
  const p = Buffer.alloc(84);
  p.writeUInt32BE(w * 65536, 76);
  p.writeUInt32BE(h * 65536, 80);
  return box("tkhd", p);
}

test("mp4Meta: moov no fim (sem faststart), duração do mvhd e dimensões do 1º trak com vídeo", async () => {
  const moov = box("moov", mvhd(1000, 61500), box("trak", tkhd(0, 0)), box("trak", tkhd(1080, 1920)));
  const file = Buffer.concat([box("ftyp", Buffer.from("isom\0\0\0\0")), box("mdat", Buffer.alloc(5000)), moov]);
  assert.deepEqual(await mp4Meta(bufferReader(file), file.length), { width: 1080, height: 1920, durationSeconds: 61.5 });
  assert.deepEqual(parseMoov(moov), { width: 1080, height: 1920, durationSeconds: 61.5 });
});

test("mp4Meta: arquivo truncado ou sem moov devolve vazio sem quebrar", async () => {
  const noMoov = Buffer.concat([box("ftyp", Buffer.from("isom\0\0\0\0")), box("mdat", Buffer.alloc(100))]);
  assert.deepEqual(await mp4Meta(bufferReader(noMoov), noMoov.length), { width: null, height: null, durationSeconds: null });
  const broken = Buffer.concat([box("ftyp", Buffer.from("isom\0\0\0\0")), u32(999999), Buffer.from("mdat")]);
  assert.deepEqual(await mp4Meta(bufferReader(broken), broken.length), { width: null, height: null, durationSeconds: null });
});

test("limpeza: órfãos dos dois lados, folga de 1 h, cliente apagado e trava contra volume ausente", () => {
  const now = Date.parse("2026-11-20T12:00:00Z");
  const old = now - 2 * 3600_000;
  const recent = now - 10 * 60_000;
  const plan = planMediaCleanup({
    now,
    assets: [
      { id: "a1", clientId: "c1", storagePath: "media/c1/a1.mp4", createdAt: old },
      { id: "a2", clientId: "c1", storagePath: "media/c1/a2.png", createdAt: old }, // sem arquivo
      { id: "a3", clientId: "gone", storagePath: "media/gone/a3.pdf", createdAt: old }, // cliente apagado
      { id: "a4", clientId: "c1", storagePath: "media/c1/a4.png", createdAt: recent }, // recém-criado, sem arquivo ainda
    ],
    existingClientIds: new Set(["c1"]),
    diskFiles: [
      { rel: "media/c1/a1.mp4", mtimeMs: old },
      { rel: "media/c1/orfao.mp4", mtimeMs: old },
      { rel: "media/c1/novo.mp4", mtimeMs: recent },
      { rel: "media/gone/a3.pdf", mtimeMs: old },
    ],
    tmpFiles: [
      { uploadId: "open1", mtimeMs: old },
      { uploadId: "dead1", mtimeMs: old },
      { uploadId: "dead2", mtimeMs: recent },
    ],
    openUploadIds: new Set(["open1"]),
  });
  assert.deepEqual(plan.deleteFiles.sort(), ["media/c1/orfao.mp4", "media/gone/a3.pdf"]);
  assert.deepEqual(plan.deleteTmp, ["dead1"]);
  assert.deepEqual(plan.missingAssetIds, ["a2"]);
  assert.equal(plan.holdMissing, false);
  assert.deepEqual(plan.deleteAssetIds.sort(), ["a2", "a3"]);

  // Disco vazio com registros (volume não montado): não apaga registro nenhum
  const assets = Array.from({ length: 50 }, (_, i) => ({ id: `x${i}`, clientId: "c1", storagePath: `media/c1/x${i}.mp4`, createdAt: old }));
  const held = planMediaCleanup({ now, assets, existingClientIds: new Set(["c1"]), diskFiles: [], tmpFiles: [], openUploadIds: new Set() });
  assert.equal(held.holdMissing, true);
  assert.deepEqual(held.deleteAssetIds, []);
  assert.equal(held.missingAssetIds.length, 50);

  // Muitos sumidos de uma vez (acima de 10%): segura também
  const many = planMediaCleanup({
    now,
    assets,
    existingClientIds: new Set(["c1"]),
    diskFiles: assets.slice(0, 30).map((a) => ({ rel: a.storagePath, mtimeMs: old })),
    tmpFiles: [],
    openUploadIds: new Set(),
  });
  assert.equal(many.holdMissing, true);
  assert.deepEqual(many.deleteAssetIds, []);
});
