/**
 * Limpeza diária da biblioteca de mídia (SEC-11, SRE-10). Job dentro do processo:
 * - sessões de upload vencidas (24 h) viram EXPIRED; sessões encerradas há mais de 30 dias saem do banco;
 * - parcial em media/.tmp sem sessão aberta → apagado; parcial da mídia recebida (inj_<job>_<tentativa>) de
 *   job em 'processando' nunca é apagado (1.12);
 * - arquivo em media/<cliente>/ sem registro → apagado;
 * - mídia recebida (source INBOUND) vencida (expires_at, 90 dias): linha e arquivo, em lotes, só com
 *   INBOUND_MEDIA_QUEUE_ENABLED=1 e nunca a de job em 'processando' (inboundMedia.expira.ts, 1.12-3);
 * - registro de cliente que não existe mais → registro e arquivo apagados;
 * - registro sem arquivo → registro apagado, MAS só se forem poucos: muitos de uma vez (volume não
 *   montado, disco trocado) seguram a limpeza e viram alertOps.
 * Tudo com folga de 1 h (upload que está terminando não é tocado).
 * Heartbeat "media-cleanup" no /health/ready; MEDIA_CLEANUP_DISABLED=1 desliga.
 */
import { readdir, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { prisma } from "../../services/prisma.js";
import { logger } from "../../utils/logger.js";
import { trackTimer } from "../../utils/shutdown.js";
import { beatFail, beatOk, beatStart, registerScheduler } from "../ops/heartbeat.js";
import { alertOps } from "../ops/alertOps.js";
import { mediaRoot } from "./media.storage.js";
import { parciaisEmUso } from "./inboundMedia.fila.js";
import { apagarMidiaRecebidaVencida } from "./inboundMedia.expira.js"; import { modoGuarda } from "../ops/guardaAutomatica.js";
import { resolveInsideRoot } from "./media.validation.js";

const TICK_MS = 24 * 3600_000;
const FIRST_TICK_MS = 20 * 60_000;
export const CLEANUP_GRACE_MS = 3600_000;
export const CLOSED_UPLOAD_RETENTION_MS = 30 * 86400_000;

export interface CleanupInput {
  now: number;
  /** Registros criados antes do início da varredura. */
  assets: Array<{ id: string; clientId: string; storagePath: string; createdAt: number }>;
  existingClientIds: ReadonlySet<string>;
  /** Arquivos em media/<cliente>/ (caminho relativo à raiz de uploads). */
  diskFiles: Array<{ rel: string; mtimeMs: number }>;
  /** Parciais em media/.tmp (id da sessão). */
  tmpFiles: Array<{ uploadId: string; mtimeMs: number }>;
  openUploadIds: ReadonlySet<string>;
  graceMs?: number;
}

export interface CleanupPlan {
  deleteFiles: string[];
  deleteTmp: string[];
  deleteAssetIds: string[];
  missingAssetIds: string[];
  /** Registros sem arquivo demais: não apaga e avisa o operador. */
  holdMissing: boolean;
}

/** Decide o que apagar. Pura. */
export function planMediaCleanup(p: CleanupInput): CleanupPlan {
  const grace = p.graceMs ?? CLEANUP_GRACE_MS;
  const old = (ms: number) => p.now - ms >= grace;
  const onDisk = new Set(p.diskFiles.map((f) => f.rel));
  const known = new Set(p.assets.map((a) => a.storagePath));

  const deleteFiles = p.diskFiles.filter((f) => !known.has(f.rel) && old(f.mtimeMs)).map((f) => f.rel);
  const deleteTmp = p.tmpFiles.filter((t) => !p.openUploadIds.has(t.uploadId) && old(t.mtimeMs)).map((t) => t.uploadId);

  const deleteAssetIds: string[] = [];
  const missingAssetIds: string[] = [];
  for (const a of p.assets) {
    if (!p.existingClientIds.has(a.clientId)) {
      deleteAssetIds.push(a.id);
      if (onDisk.has(a.storagePath)) deleteFiles.push(a.storagePath);
      continue;
    }
    if (!onDisk.has(a.storagePath) && old(a.createdAt)) missingAssetIds.push(a.id);
  }
  const livingAssets = p.assets.length - deleteAssetIds.length;
  const limit = Math.max(5, Math.ceil(livingAssets * 0.1));
  const holdMissing = missingAssetIds.length > limit || (missingAssetIds.length > 0 && p.diskFiles.length === 0);
  if (!holdMissing) deleteAssetIds.push(...missingAssetIds);
  return { deleteFiles, deleteTmp, deleteAssetIds, missingAssetIds, holdMissing };
}

async function listDir(abs: string): Promise<string[]> {
  try {
    return await readdir(abs);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
}

async function scanDisk(root: string): Promise<{ diskFiles: CleanupInput["diskFiles"]; tmpFiles: CleanupInput["tmpFiles"] }> {
  const mediaDir = path.join(root, "media");
  const diskFiles: CleanupInput["diskFiles"] = [];
  const tmpFiles: CleanupInput["tmpFiles"] = [];
  for (const dir of await listDir(mediaDir)) {
    const dirAbs = path.join(mediaDir, dir);
    const st = await stat(dirAbs).catch(() => null);
    if (!st?.isDirectory()) continue;
    for (const name of await listDir(dirAbs)) {
      const fst = await stat(path.join(dirAbs, name)).catch(() => null);
      if (!fst?.isFile()) continue;
      if (dir === ".tmp") {
        if (name.endsWith(".part")) tmpFiles.push({ uploadId: name.slice(0, -5), mtimeMs: fst.mtimeMs });
      } else {
        diskFiles.push({ rel: `media/${dir}/${name}`, mtimeMs: fst.mtimeMs });
      }
    }
  }
  return { diskFiles, tmpFiles };
}

export async function runMediaCleanupOnce(now = new Date()): Promise<Record<string, number>> {
  const root = mediaRoot();
  const expired = await prisma.mediaUpload.updateMany({
    where: { status: "UPLOADING", expiresAt: { lte: now } },
    data: { status: "EXPIRED" },
  });
  const purgedSessions = await prisma.mediaUpload.deleteMany({
    where: { status: { not: "UPLOADING" }, createdAt: { lt: new Date(now.getTime() - CLOSED_UPLOAD_RETENTION_MS) } },
  });

  // 1.12-3: mídia recebida vencida (90 dias) sai antes da varredura, em lotes; arquivo que sobrar é órfão e cai no plano.
  // 2.5-m: com GUARDA_AUTOMATICA_ENABLED=1 a guarda faz esta passada (mesma função, mesma regra, um contador); aqui pula.
  const vencida = modoGuarda(process.env.GUARDA_AUTOMATICA_ENABLED) === "apagar"
    ? { linhas: 0, arquivos: 0, falhas: 0 }
    : await apagarMidiaRecebidaVencida(prisma, now, async (rel) => { await unlink(resolveInsideRoot(root, rel)); });

  // Banco primeiro, disco depois: arquivo criado no meio da varredura é novo (folga de 1 h)
  const [assets, open, emUso] = await Promise.all([
    prisma.mediaAsset.findMany({ where: { createdAt: { lt: now } }, select: { id: true, clientId: true, storagePath: true, createdAt: true } }),
    prisma.mediaUpload.findMany({ where: { status: "UPLOADING" }, select: { id: true } }),
    parciaisEmUso(prisma),
  ]);
  const clientIds = [...new Set(assets.map((a) => a.clientId))];
  const existing = clientIds.length
    ? await prisma.client.findMany({ where: { id: { in: clientIds } }, select: { id: true } })
    : [];
  const { diskFiles, tmpFiles } = await scanDisk(root);

  const plan = planMediaCleanup({
    now: now.getTime(),
    assets: assets.map((a) => ({ ...a, createdAt: a.createdAt.getTime() })),
    existingClientIds: new Set(existing.map((c) => c.id)),
    diskFiles,
    tmpFiles,
    openUploadIds: new Set([...open.map((u) => u.id), ...emUso]),
  });

  let filesDeleted = 0;
  for (const rel of plan.deleteFiles) {
    try {
      await unlink(resolveInsideRoot(root, rel));
      filesDeleted++;
    } catch (err) {
      logger.warn({ rel, err: (err as Error).message }, "Limpeza de mídia: arquivo não apagado");
    }
  }
  let tmpDeleted = 0;
  for (const id of plan.deleteTmp) {
    try {
      await unlink(resolveInsideRoot(root, `media/.tmp/${id}.part`));
      tmpDeleted++;
    } catch {
      /* já saiu */
    }
  }
  const recordsDeleted = plan.deleteAssetIds.length
    ? (await prisma.mediaAsset.deleteMany({ where: { id: { in: plan.deleteAssetIds } } })).count
    : 0;
  if (plan.holdMissing) {
    void alertOps(
      "media-missing-files",
      `Biblioteca de mídia: ${plan.missingAssetIds.length} registro(s) sem arquivo em ${root}. A limpeza não apagou nada desses registros; confira se o volume de uploads está montado.`,
    );
  }
  return {
    uploadsExpired: expired.count,
    uploadsPurged: purgedSessions.count,
    filesDeleted,
    tmpDeleted,
    recordsDeleted,
    inboundExpired: vencida.linhas,
    inboundFilesDeleted: vencida.arquivos,
    inboundFileFailures: vencida.falhas,
    missingHeld: plan.holdMissing ? plan.missingAssetIds.length : 0,
  };
}

let started = false;
let ticking = false;

async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  beatStart("media-cleanup");
  try {
    const stats = await runMediaCleanupOnce();
    beatOk("media-cleanup");
    logger.info(stats, "Limpeza da biblioteca de mídia");
  } catch (err) {
    beatFail("media-cleanup", err);
    logger.error({ err: (err as Error)?.message }, "Limpeza da biblioteca de mídia: falha");
  } finally {
    ticking = false;
  }
}

/** Chamado no boot (server.ts). MEDIA_CLEANUP_DISABLED=1 desliga. */
export function startMediaCleanup(): void {
  if (started) return;
  if (process.env.NODE_ENV === "test" || process.env.MEDIA_CLEANUP_DISABLED === "1") return;
  started = true;
  registerScheduler("media-cleanup", { intervalMs: TICK_MS, firstDelayMs: FIRST_TICK_MS, maxRunMs: 2 * 3600_000 });
  const first = trackTimer(
    setTimeout(() => {
      void tick();
      const iv = trackTimer(setInterval(() => void tick(), TICK_MS));
      iv.unref?.();
    }, FIRST_TICK_MS),
  );
  first.unref?.();
}
