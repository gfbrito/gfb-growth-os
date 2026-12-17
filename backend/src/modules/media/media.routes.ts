import { clientWhere, requireOrganization } from "../../middlewares/orgScope.js";
/**
 * Biblioteca de mídia por cliente (imagem, vídeo, áudio, PDF).
 *
 * Upload em partes sequenciais de 8 MB (application/octet-stream) gravadas em disco; a sessão fica no
 * banco (media_uploads), presa ao usuário que a abriu e ao cliente, e expira em 24 h. O tipo é
 * conferido pelo conteúdo (magic bytes) no 1º pedaço e de novo no fim. Download só por rota
 * autenticada, com escopo de cliente (clientResourceGuard + checagem aqui). Não há processamento
 * de vídeo; transcrição só com MEDIA_TRANSCRIBE_PROVIDER (hoje: não configurada).
 */
import express, { Router, type Request, type Response } from "express";
import { randomUUID } from "node:crypto";
import { rename, unlink } from "node:fs/promises";
import { prisma } from "../../services/prisma.js";
import { wrapAsyncRouter } from "../../utils/asyncHandler.js";
import { logger } from "../../utils/logger.js";
import { denyAttendant, isScopedUser } from "../../middlewares/access.js";
import {
  CHUNK_BYTES,
  DETECT_HEAD_BYTES,
  UPLOAD_TTL_MS,
  canServeInline,
  canUseClientMedia,
  checkChunk,
  checkUploadInit,
  contentDisposition,
  detectMediaType,
  displayNameForType,
  isSafeId,
  mediaLimitsFromEnv,
  safeDisplayName,
  uploadUsableBy,
  type MediaKind,
} from "./media.validation.js";
import {
  assetAbsolutePath,
  ensureDirFor,
  extractMeta,
  freeBytes,
  newAssetPaths,
  readHead,
  tempAbsolutePath,
  writeChunkAt,
} from "./media.storage.js";
import { getTranscribeProvider, transcribeStatus } from "./media.transcribe.js";

const router = wrapAsyncRouter(Router());
router.use("/api/media", (req, res, next) => { if (requireOrganization(req, res)) next(); });

/** Folga de disco exigida além do tamanho do arquivo. */
const DISK_MARGIN_BYTES = 1024 * 1024 * 1024;
const KINDS: MediaKind[] = ["IMAGE", "VIDEO", "AUDIO", "PDF"];
export const ALLOWED_TYPES_LABEL =
  "imagens (JPG, PNG, GIF, WebP, AVIF, HEIC), vídeos (MP4, MOV, WebM, MKV, 3GP), áudios (MP3, M4A, AAC, WAV, OGG, FLAC) e PDF";

/** Upload em andamento neste processo (um pedido por sessão de cada vez). */
const busy = new Set<string>();

function fail(res: Response, status: number, code: string, error: string): void {
  res.status(status).json({ error, code });
}

/** O cliente existe e é da organização do usuário? */
async function clientInOrg(req: Request, clientId: string): Promise<boolean> {
  const n = await prisma.client.count({ where: { AND: [{ id: clientId }, clientWhere(req)] } });
  return n > 0;
}

/** Cliente-alvo do pedido: restrito usa sempre o dele; irrestrito informa clientId (query ou corpo). */
async function targetClientId(req: Request): Promise<string | null> {
  const raw = isScopedUser(req.user)
    ? req.user?.clientId
    : (typeof req.query.clientId === "string" && req.query.clientId) || (req.body && typeof req.body.clientId === "string" ? req.body.clientId : "");
  if (!isSafeId(raw) || !canUseClientMedia(req.user, raw)) return null;
  return (await clientInOrg(req, raw)) ? raw : null;
}

/** A biblioteca só alcança upload; a mídia recebida (INBOUND) tem guarda e acesso próprios (1.12). */
export const assetDaBiblioteca = (id: string) => prisma.mediaAsset.findFirst({ where: { id, source: "UPLOAD" } });

async function loadAsset(req: Request) {
  const id = String(req.params.id);
  if (!isSafeId(id)) return null;
  const asset = await assetDaBiblioteca(id);
  if (!asset || !canUseClientMedia(req.user, asset.clientId)) return null;
  if (!(await clientInOrg(req, asset.clientId))) return null;
  return asset;
}

async function loadUpload(req: Request) {
  const id = String(req.params.id);
  if (!isSafeId(id)) return null;
  const up = await prisma.mediaUpload.findUnique({ where: { id } });
  if (!up || up.userId !== req.user?.id || !canUseClientMedia(req.user, up.clientId)) return null;
  if (!(await clientInOrg(req, up.clientId))) return null;
  return up;
}

type AssetRow = NonNullable<Awaited<ReturnType<typeof loadAsset>>>;
type UploadRow = NonNullable<Awaited<ReturnType<typeof loadUpload>>>;

function serializeAsset(a: AssetRow) {
  return {
    id: a.id,
    clientId: a.clientId,
    name: a.originalName,
    mimeType: a.mimeType,
    kind: a.kind,
    sizeBytes: Number(a.sizeBytes),
    width: a.width,
    height: a.height,
    durationSeconds: a.durationSeconds,
    createdAt: a.createdAt.toISOString(),
    url: `/api/media/files/${encodeURIComponent(a.id)}/raw`,
  };
}

function serializeUpload(u: UploadRow) {
  return {
    id: u.id,
    status: u.status,
    name: u.originalName,
    totalBytes: Number(u.totalBytes),
    receivedBytes: Number(u.receivedBytes),
    chunkBytes: u.chunkBytes,
    totalChunks: u.totalChunks,
    nextChunk: u.nextChunk,
    expiresAt: u.expiresAt.toISOString(),
  };
}

/** Espaço usado pelo cliente: arquivos + envios abertos (reservados). */
export async function usedBytes(clientId: string): Promise<number> {
  const [assets, open] = await Promise.all([
    // Mídia recebida (INBOUND) não conta na cota da biblioteca: tem guarda própria de 90 dias.
    prisma.mediaAsset.aggregate({ where: { clientId, source: "UPLOAD" }, _sum: { sizeBytes: true } }),
    prisma.mediaUpload.aggregate({ where: { clientId, status: "UPLOADING", expiresAt: { gt: new Date() } }, _sum: { totalBytes: true } }),
  ]);
  return Number(assets._sum.sizeBytes ?? 0n) + Number(open._sum.totalBytes ?? 0n);
}

async function closeUpload(id: string, status: "ABORTED" | "FAILED" | "EXPIRED"): Promise<void> {
  await prisma.mediaUpload.updateMany({ where: { id, status: "UPLOADING" }, data: { status } });
  await unlink(tempAbsolutePath(id)).catch(() => {});
}

// ---------------------------------------------------------------------------
// Biblioteca
// ---------------------------------------------------------------------------

router.get("/api/media/files", async (req: Request, res: Response) => {
  const clientId = await targetClientId(req);
  if (!clientId) return fail(res, 404, "CLIENT_NOT_FOUND", "Cliente não encontrado.");
  const kind = typeof req.query.kind === "string" ? req.query.kind.toUpperCase() : "";
  // 1.12: a biblioteca mostra só o que foi enviado por upload; mídia recebida no WhatsApp (INBOUND) fica fora.
  const where = { clientId, source: "UPLOAD", ...(KINDS.includes(kind as MediaKind) ? { kind } : {}) };
  const limits = mediaLimitsFromEnv();
  const [rows, used] = await Promise.all([
    prisma.mediaAsset.findMany({ where, orderBy: { createdAt: "desc" }, take: 500 }),
    usedBytes(clientId),
  ]);
  res.json({
    files: rows.map(serializeAsset),
    usage: { usedBytes: used, quotaBytes: limits.clientQuotaBytes },
    limits: { maxFileBytes: limits.maxFileBytes, chunkBytes: limits.chunkBytes, allowedTypes: ALLOWED_TYPES_LABEL },
    transcribe: transcribeStatus(),
  });
});

router.get("/api/media/files/:id", async (req: Request, res: Response) => {
  const asset = await loadAsset(req);
  if (!asset) return fail(res, 404, "NOT_FOUND", "Arquivo não encontrado.");
  res.json({ file: serializeAsset(asset) });
});

router.get("/api/media/files/:id/raw", async (req: Request, res: Response) => {
  const asset = await loadAsset(req);
  if (!asset) return fail(res, 404, "NOT_FOUND", "Arquivo não encontrado.");
  let abs: string;
  try {
    abs = assetAbsolutePath(asset.storagePath);
  } catch {
    return fail(res, 404, "NOT_FOUND", "Arquivo não encontrado.");
  }
  const inline = req.query.inline === "1" && canServeInline(asset.mimeType);
  res.setHeader("Content-Type", asset.mimeType);
  res.setHeader("Content-Disposition", contentDisposition(inline ? "inline" : "attachment", asset.originalName));
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "default-src 'none'; img-src 'self'; media-src 'self'; sandbox");
  res.setHeader("Cache-Control", "private, max-age=300");
  res.sendFile(abs, { dotfiles: "deny" }, (err) => {
    if (!err || res.headersSent) return;
    logger.warn({ assetId: asset.id, err: (err as Error).message }, "Mídia: arquivo do registro não está no disco");
    fail(res, 404, "FILE_MISSING", "Arquivo não está mais disponível.");
  });
});

router.delete("/api/media/files/:id", async (req: Request, res: Response) => {
  if (denyAttendant(req, res, "apagar arquivos")) return;
  const asset = await loadAsset(req);
  if (!asset) return fail(res, 404, "NOT_FOUND", "Arquivo não encontrado.");
  await prisma.mediaAsset.delete({ where: { id: asset.id } });
  // Registro sai primeiro; se o unlink falhar, a limpeza diária apaga o arquivo órfão
  try {
    await unlink(assetAbsolutePath(asset.storagePath));
  } catch (err) {
    logger.warn({ assetId: asset.id, err: (err as Error).message }, "Mídia: falha ao apagar arquivo (fica para a limpeza)");
  }
  logger.info({ clientId: asset.clientId, assetId: asset.id, userId: req.user?.id }, "Mídia: arquivo apagado");
  res.json({ success: true });
});

router.post("/api/media/files/:id/transcribe", async (req: Request, res: Response) => {
  const asset = await loadAsset(req);
  if (!asset) return fail(res, 404, "NOT_FOUND", "Arquivo não encontrado.");
  const provider = getTranscribeProvider();
  if (!provider) return fail(res, 501, "TRANSCRIBE_NOT_CONFIGURED", transcribeStatus().message);
  if (asset.kind !== "AUDIO" && asset.kind !== "VIDEO") return fail(res, 400, "NOT_TRANSCRIBABLE", "Só áudio e vídeo podem ser transcritos.");
  const out = await provider.transcribe(assetAbsolutePath(asset.storagePath), asset.mimeType);
  res.json({ text: out.text, provider: provider.name });
});

// ---------------------------------------------------------------------------
// Upload em partes
// ---------------------------------------------------------------------------

router.post("/api/media/uploads", async (req: Request, res: Response) => {
  const clientId = await targetClientId(req);
  if (!clientId) return fail(res, 404, "CLIENT_NOT_FOUND", "Cliente não encontrado.");
  const userId = req.user!.id;
  const limits = mediaLimitsFromEnv();
  const [used, openUploads] = await Promise.all([
    usedBytes(clientId),
    prisma.mediaUpload.count({ where: { userId, status: "UPLOADING", expiresAt: { gt: new Date() } } }),
  ]);
  const check = checkUploadInit({ sizeBytes: req.body?.sizeBytes, limits, usedBytes: used, openUploads });
  if (!check.ok) return fail(res, check.status, check.code, check.error);
  const size = Number(req.body.sizeBytes);
  const free = await freeBytes();
  if (free !== null && free < size + DISK_MARGIN_BYTES) {
    logger.error({ freeBytes: free, size }, "Mídia: pouco espaço no volume de uploads");
    return fail(res, 507, "DISK_FULL", "Sem espaço no servidor para este arquivo. Avise a agência.");
  }
  const up = await prisma.mediaUpload.create({
    data: {
      clientId,
      userId,
      originalName: safeDisplayName(req.body?.fileName),
      totalBytes: BigInt(size),
      chunkBytes: limits.chunkBytes,
      totalChunks: check.totalChunks,
      expiresAt: new Date(Date.now() + UPLOAD_TTL_MS),
    },
  });
  await ensureDirFor(tempAbsolutePath(up.id));
  res.status(201).json({ upload: serializeUpload(up) });
});

router.get("/api/media/uploads/:id", async (req: Request, res: Response) => {
  const up = await loadUpload(req);
  if (!up) return fail(res, 404, "NOT_FOUND", "Sessão de upload não encontrada.");
  res.json({ upload: serializeUpload(up) });
});

router.put(
  "/api/media/uploads/:id/chunks/:index",
  express.raw({ type: "application/octet-stream", limit: CHUNK_BYTES + 1024 }),
  async (req: Request, res: Response) => {
    if (!Buffer.isBuffer(req.body)) {
      return fail(res, 415, "UNSUPPORTED_MEDIA_TYPE", "Envie o pedaço como application/octet-stream.");
    }
    const up = await loadUpload(req);
    if (!up) return fail(res, 404, "NOT_FOUND", "Sessão de upload não encontrada.");
    const usable = uploadUsableBy(up, req.user?.id);
    if (!usable.ok) return fail(res, usable.status, usable.code, usable.error);
    if (busy.has(up.id)) return fail(res, 409, "UPLOAD_BUSY", "Outro pedaço deste envio está sendo gravado.");

    const index = Number(req.params.index);
    const data: Buffer = req.body;
    const plan = checkChunk({
      index,
      size: data.length,
      nextChunk: up.nextChunk,
      totalChunks: up.totalChunks,
      totalBytes: Number(up.totalBytes),
      chunkBytes: up.chunkBytes,
    });
    if (plan.action === "reject") return fail(res, plan.status, plan.code, plan.error);
    if (plan.action === "duplicate") return res.json({ upload: serializeUpload(up) });

    busy.add(up.id);
    try {
      let mimeType = up.mimeType;
      if (index === 0) {
        const detected = detectMediaType(data.subarray(0, DETECT_HEAD_BYTES));
        if (!detected) {
          await closeUpload(up.id, "FAILED");
          return fail(res, 415, "TYPE_NOT_ALLOWED", `Tipo de arquivo não permitido. Aceitos: ${ALLOWED_TYPES_LABEL}.`);
        }
        mimeType = detected.mime;
      }
      await writeChunkAt(tempAbsolutePath(up.id), plan.offset, data);
      const upd = await prisma.mediaUpload.updateMany({
        where: { id: up.id, status: "UPLOADING", nextChunk: index },
        data: { nextChunk: index + 1, receivedBytes: BigInt(plan.offset + data.length), mimeType },
      });
      if (upd.count !== 1) return fail(res, 409, "CHUNK_ORDER", "O envio mudou enquanto este pedaço era gravado. Tente de novo.");
      const fresh = await prisma.mediaUpload.findUnique({ where: { id: up.id } });
      res.json({ upload: serializeUpload(fresh!) });
    } finally {
      busy.delete(up.id);
    }
  },
);

router.post("/api/media/uploads/:id/complete", async (req: Request, res: Response) => {
  const up = await loadUpload(req);
  if (!up) return fail(res, 404, "NOT_FOUND", "Sessão de upload não encontrada.");
  const usable = uploadUsableBy(up, req.user?.id);
  if (!usable.ok) return fail(res, usable.status, usable.code, usable.error);
  if (up.nextChunk !== up.totalChunks || up.receivedBytes !== up.totalBytes) {
    return fail(res, 409, "UPLOAD_INCOMPLETE", `Envio incompleto: ${up.nextChunk} de ${up.totalChunks} pedaços.`);
  }
  if (busy.has(up.id)) return fail(res, 409, "UPLOAD_BUSY", "Este envio está sendo finalizado.");
  busy.add(up.id);
  let finalAbs: string | null = null;
  try {
    const tmp = tempAbsolutePath(up.id);
    let head: Buffer;
    let size: number;
    try {
      ({ head, size } = await readHead(tmp));
    } catch {
      await closeUpload(up.id, "FAILED");
      return fail(res, 410, "UPLOAD_LOST", "O arquivo parcial não está mais no servidor. Envie de novo.");
    }
    if (size !== Number(up.totalBytes)) {
      await closeUpload(up.id, "FAILED");
      return fail(res, 409, "UPLOAD_SIZE", "Tamanho recebido não confere. Envie de novo.");
    }
    const detected = detectMediaType(head.subarray(0, DETECT_HEAD_BYTES));
    if (!detected) {
      await closeUpload(up.id, "FAILED");
      return fail(res, 415, "TYPE_NOT_ALLOWED", `Tipo de arquivo não permitido. Aceitos: ${ALLOWED_TYPES_LABEL}.`);
    }
    let meta = { width: null as number | null, height: null as number | null, durationSeconds: null as number | null };
    try {
      meta = await extractMeta(tmp, detected, head, size);
    } catch (err) {
      logger.warn({ uploadId: up.id, err: (err as Error).message }, "Mídia: metadados não lidos");
    }
    const assetId = randomUUID().replace(/-/g, "");
    const { rel, abs } = newAssetPaths(up.clientId, assetId, detected.ext);
    await ensureDirFor(abs);
    await rename(tmp, abs);
    finalAbs = abs;
    const [asset] = await prisma.$transaction([
      prisma.mediaAsset.create({
        data: {
          id: assetId,
          clientId: up.clientId,
          uploadedById: up.userId,
          originalName: displayNameForType(up.originalName, detected),
          storagePath: rel,
          mimeType: detected.mime,
          kind: detected.kind,
          sizeBytes: BigInt(size),
          width: meta.width,
          height: meta.height,
          durationSeconds: meta.durationSeconds,
        },
      }),
      prisma.mediaUpload.update({ where: { id: up.id }, data: { status: "COMPLETED", assetId, mimeType: detected.mime } }),
    ]);
    finalAbs = null;
    logger.info({ clientId: up.clientId, assetId, sizeBytes: size, mime: detected.mime, userId: up.userId }, "Mídia: arquivo recebido");
    res.status(201).json({ file: serializeAsset(asset) });
  } finally {
    busy.delete(up.id);
    // Falhou depois de mover: não deixa arquivo sem registro
    if (finalAbs) {
      await unlink(finalAbs).catch(() => {});
      await prisma.mediaUpload.updateMany({ where: { id: up.id, status: "UPLOADING" }, data: { status: "FAILED" } }).catch(() => {});
    }
  }
});

router.delete("/api/media/uploads/:id", async (req: Request, res: Response) => {
  const up = await loadUpload(req);
  if (!up) return fail(res, 404, "NOT_FOUND", "Sessão de upload não encontrada.");
  if (busy.has(up.id)) return fail(res, 409, "UPLOAD_BUSY", "Aguarde o pedaço atual terminar.");
  await closeUpload(up.id, "ABORTED");
  res.json({ success: true });
});

export const mediaRoutes = router;
