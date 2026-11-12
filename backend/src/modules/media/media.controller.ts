import { Request, Response, NextFunction } from "express";
import { MediaJob } from "@prisma/client";
import { prisma, nowIso, genId } from "../../services/db.js";
import { mediaEngineService } from "../../services/mediaEngineService.js";
import { chunkUploadService } from "../../services/chunkUploadService.js";
import { isScopedUser } from "../../middlewares/access.js";

/**
 * Cliente dono do job. Restrito (cliente ou GESTOR) grava sempre no cliente-alvo;
 * irrestrito pode informar clientId (body/query) ou criar job interno (null).
 */
function jobClientId(req: Request): string | null {
  if (isScopedUser(req.user)) return req.user?.clientId || null;
  const v = (req.body && typeof req.body.clientId === "string" && req.body.clientId) || req.query.clientId;
  return typeof v === "string" && v ? v : null;
}

export interface MockMediaJob {
  id: string;
  type: "CAPTION_REEL_916" | "AUDIO_EVENT_DIARIZATION";
  status: "QUEUED" | "PROCESSING" | "COMPLETED" | "FAILED";
  title: string;
  progress: number;
  durationSeconds: number;
  outputVideoUrl?: string;
  transcriptSample?: Array<{
    speaker: string;
    timestamp: string;
    text: string;
    confidence: number;
  }>;
  createdAt: string;
}

/**
 * Jobs de mídia persistidos no model MediaJob (Prisma). Os jobs de demonstração
 * do antigo array em memória não foram portados — produção começa vazia.
 * Uploads continuam em disco (STORAGE_LOCAL_PATH) via chunkUploadService.
 */

/** Converte a linha do Prisma no formato antigo da API (chaves null omitidas). */
function serializeJob(row: MediaJob): MockMediaJob {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) if (v !== null) out[k] = v;
  return out as unknown as MockMediaJob;
}

/** Cria o job já em PROCESSING e agenda a conclusão simulada (como antes, via setTimeout). */
async function createProcessingJob(params: {
  clientId: string | null;
  title: string;
  progress: number;
  durationSeconds: number;
  completeAfterMs: number;
  outputVideoUrl?: string;
}): Promise<MockMediaJob> {
  const row = await prisma.mediaJob.create({
    data: {
      id: genId("job_cap"),
      type: "CAPTION_REEL_916",
      status: "PROCESSING",
      clientId: params.clientId,
      title: params.title,
      progress: params.progress,
      durationSeconds: params.durationSeconds,
      createdAt: nowIso(),
    },
  });

  setTimeout(() => {
    prisma.mediaJob
      .update({
        where: { id: row.id },
        data: { status: "COMPLETED", progress: 100, outputVideoUrl: params.outputVideoUrl ?? null },
      })
      .catch((err) => console.error("Erro ao concluir job de mídia:", err));
  }, params.completeAfterMs);

  return serializeJob(row);
}

export async function listMediaJobs(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    // Mais recentes primeiro (o array antigo usava unshift)
    // Restrito só vê jobs do cliente-alvo (nunca os internos, sem cliente)
    const where = isScopedUser(req.user) ? { clientId: req.user?.clientId || "__none__" } : {};
    const rows = await prisma.mediaJob.findMany({ where, orderBy: { createdAt: "desc" } });
    res.json({ jobs: rows.map(serializeJob) });
  } catch (err) {
    next(err);
  }
}

export async function createCaptionJob(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { title } = req.body;

    const newJob = await createProcessingJob({
      clientId: jobClientId(req),
      title: title || "Novo Vídeo Legendado 9:16.mp4",
      progress: 45,
      durationSeconds: 60,
      completeAfterMs: 4000, // Simula a conclusão após 4 segundos
      outputVideoUrl: "https://capi.gfbdigital.com.br/sample_ready.mp4",
    });

    res.status(202).json({ job: newJob });
  } catch (err) {
    next(err);
  }
}

export async function listSpeakers(req: Request, res: Response): Promise<void> {
  res.json({ speakers: mediaEngineService.listSpeakers() });
}

export async function addSpeaker(req: Request, res: Response): Promise<void> {
  const { name, role } = req.body;
  if (!name) {
    res.status(400).json({ error: "Nome do orador é obrigatório" });
    return;
  }
  const speaker = mediaEngineService.registerSpeaker(name, role || "SPEAKER");
  res.status(201).json({ success: true, speaker });
}

export async function exportJobMarkdown(req: Request, res: Response, next: NextFunction): Promise<void> {
  const id = String(req.params.id);
  let job: MediaJob | null;
  try {
    job = await prisma.mediaJob.findUnique({ where: { id } });
  } catch (err) {
    next(err);
    return;
  }
  // Restrito: job de outro cliente (ou interno) não existe para ele
  if (isScopedUser(req.user) && (!job || job.clientId !== req.user?.clientId)) {
    res.status(404).json({ error: "Job não encontrado" });
    return;
  }

  const diarization = mediaEngineService.diarizeLongAudio({
    audioTitle: job?.title || "Gravação Mesa de Som.wav",
    durationSeconds: job?.durationSeconds || 7200,
  });

  res.setHeader("Content-Type", "text/markdown; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="ata_${id}.md"`);
  res.send(diarization.markdownExport);
}

// ==================== CHUNKED UPLOAD CONTROLLERS ====================

export async function initChunkUpload(req: Request, res: Response): Promise<void> {
  try {
    const { fileName, fileSizeBytes, mimeType } = req.body;
    if (!fileName || !fileSizeBytes) {
      res.status(400).json({ error: "fileName e fileSizeBytes são obrigatórios." });
      return;
    }

    const session = chunkUploadService.initUploadSession({
      fileName,
      fileSizeBytes: Number(fileSizeBytes),
      mimeType,
    });

    res.json({ success: true, session });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
}

export async function receiveChunk(req: Request, res: Response): Promise<void> {
  try {
    const { uploadId, chunkIndex, chunkDataSize } = req.body;
    if (!uploadId || chunkIndex === undefined) {
      res.status(400).json({ error: "uploadId e chunkIndex são obrigatórios." });
      return;
    }

    const result = chunkUploadService.receiveChunk({
      uploadId,
      chunkIndex: Number(chunkIndex),
      chunkDataSize: Number(chunkDataSize || 0),
    });

    res.json({ success: true, ...result });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
}

export async function completeChunkUpload(req: Request, res: Response, next: NextFunction): Promise<void> {
  const { uploadId } = req.body;
  if (!uploadId) {
    res.status(400).json({ error: "uploadId é obrigatório." });
    return;
  }

  let session: ReturnType<typeof chunkUploadService.finalizeUpload>;
  try {
    session = chunkUploadService.finalizeUpload(uploadId);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
    return;
  }

  try {
    // Cria automaticamente o Job no pipeline de Mídia
    const newJob = await createProcessingJob({
      clientId: jobClientId(req),
      title: session.fileName,
      progress: 30,
      durationSeconds: 45,
      completeAfterMs: 3500,
      outputVideoUrl: session.outputMediaUrl,
    });

    res.json({ success: true, session, job: newJob });
  } catch (err) {
    // Falha de banco → error handler (500), não 400
    next(err);
  }
}

export async function getChunkUploadStatus(req: Request, res: Response): Promise<void> {
  const uploadId = String(req.params.uploadId);
  const session = chunkUploadService.getSession(uploadId);

  if (!session) {
    res.status(404).json({ error: "Sessão de upload não encontrada." });
    return;
  }

  res.json({ session });
}


