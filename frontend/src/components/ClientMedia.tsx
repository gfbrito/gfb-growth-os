import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, ExternalLink, FileText, HardDrive, Image, Loader2, Music, RefreshCw, Trash2, Upload, Video, X } from 'lucide-react';
import { Button } from './ui/Button';

/**
 * Biblioteca de mídia do cliente: envio em partes (gravado no servidor), lista, abrir/baixar e apagar.
 * Não há edição nem processamento de vídeo. Transcrição só aparece se o servidor tiver um provedor.
 */

type MediaKind = 'IMAGE' | 'VIDEO' | 'AUDIO' | 'PDF';

interface MediaFile {
  id: string;
  name: string;
  mimeType: string;
  kind: MediaKind;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  durationSeconds: number | null;
  createdAt: string;
  url: string;
}

interface LibraryInfo {
  usage: { usedBytes: number; quotaBytes: number };
  limits: { maxFileBytes: number; chunkBytes: number; allowedTypes: string };
  transcribe: { configured: boolean; message: string };
}

interface UploadItem {
  key: string;
  file: File;
  progress: number;
  status: 'pending' | 'uploading' | 'done' | 'error' | 'canceled';
  error?: string;
}

const KIND_FILTERS: Array<{ id: MediaKind | 'ALL'; label: string }> = [
  { id: 'ALL', label: 'Todos' },
  { id: 'IMAGE', label: 'Imagens' },
  { id: 'VIDEO', label: 'Vídeos' },
  { id: 'AUDIO', label: 'Áudios' },
  { id: 'PDF', label: 'PDFs' },
];

const KIND_ICON = { IMAGE: Image, VIDEO: Video, AUDIO: Music, PDF: FileText } as const;
const KIND_LABEL: Record<MediaKind, string> = { IMAGE: 'Imagem', VIDEO: 'Vídeo', AUDIO: 'Áudio', PDF: 'PDF' };
/** Miniatura: a própria imagem, só quando é leve e o navegador sabe mostrar. */
const THUMB_MAX_BYTES = 8 * 1024 * 1024;
const THUMB_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif'];
const INLINE_TYPES = /^(image\/(jpeg|png|gif|webp|avif)|video\/(mp4|webm|quicktime)|audio\/(mpeg|mp4|wav|ogg|flac|aac))$/;
const ACCEPT = 'image/*,video/*,audio/*,application/pdf,.mkv,.heic,.heif';

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toLocaleString('pt-BR', { maximumFractionDigits: v < 10 ? 1 : 0 })} ${units[i]}`;
}

function formatDuration(s: number): string {
  const total = Math.round(s);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

async function readError(res: Response, fallback: string): Promise<string> {
  try {
    const data = await res.json();
    return typeof data?.error === 'string' && data.error ? data.error : fallback;
  } catch {
    return fallback;
  }
}

class UploadCanceled extends Error {}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Envia um arquivo em partes, com até 3 tentativas por parte em falha de rede ou do servidor. */
async function uploadInParts(
  clientId: string,
  file: File,
  onProgress: (pct: number) => void,
  signal: AbortSignal,
): Promise<void> {
  const init = await fetch('/api/media/uploads', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId, fileName: file.name, sizeBytes: file.size }),
    signal,
  });
  if (!init.ok) throw new Error(await readError(init, 'Não foi possível iniciar o envio.'));
  const { upload } = await init.json();
  const id: string = upload.id;
  const chunk: number = upload.chunkBytes;
  const total: number = upload.totalChunks;
  const base = `/api/media/uploads/${encodeURIComponent(id)}`;

  try {
    for (let i = 0; i < total; i++) {
      const body = file.slice(i * chunk, Math.min(file.size, (i + 1) * chunk));
      for (let attempt = 1; ; attempt++) {
        if (signal.aborted) throw new UploadCanceled();
        let res: Response | null = null;
        try {
          res = await fetch(`${base}/chunks/${i}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/octet-stream' },
            body,
            signal,
          });
        } catch {
          if (signal.aborted) throw new UploadCanceled();
          if (attempt >= 3) throw new Error('Falha de conexão durante o envio. Tente de novo.');
        }
        if (res?.ok) break;
        if (res && res.status < 500 && res.status !== 409 && res.status !== 429) {
          throw new Error(await readError(res, 'O servidor recusou o arquivo.'));
        }
        if (res && attempt >= 3) throw new Error(await readError(res, 'O servidor não conseguiu gravar o arquivo.'));
        await sleep(1000 * attempt);
      }
      onProgress(Math.round(((i + 1) / total) * 100));
    }
    const done = await fetch(`${base}/complete`, { method: 'POST', signal });
    if (!done.ok) throw new Error(await readError(done, 'Não foi possível concluir o envio.'));
  } catch (err) {
    // Libera a sessão no servidor (cancelado ou falhou no meio)
    fetch(base, { method: 'DELETE' }).catch(() => {});
    throw err;
  }
}

export function ClientMedia({ clientId, canDelete }: { clientId: string; canDelete: boolean }) {
  const [files, setFiles] = useState<MediaFile[]>([]);
  const [info, setInfo] = useState<LibraryInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [kind, setKind] = useState<MediaKind | 'ALL'>('ALL');
  const [queue, setQueue] = useState<UploadItem[]>([]);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [brokenThumbs, setBrokenThumbs] = useState<Record<string, true>>({});
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const runningRef = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const qs = new URLSearchParams({ clientId });
      if (kind !== 'ALL') qs.set('kind', kind);
      const res = await fetch(`/api/media/files?${qs}`);
      if (!res.ok) throw new Error(await readError(res, 'Não foi possível carregar os arquivos.'));
      const data = await res.json();
      setFiles(data.files ?? []);
      setInfo({ usage: data.usage, limits: data.limits, transcribe: data.transcribe });
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Não foi possível carregar os arquivos.');
    } finally {
      setLoading(false);
    }
  }, [clientId, kind]);

  useEffect(() => {
    void load();
  }, [load]);

  // Sai da tela no meio de um envio: cancela
  useEffect(() => () => abortRef.current?.abort(), []);

  const patchItem = (key: string, patch: Partial<UploadItem>) =>
    setQueue((q) => q.map((it) => (it.key === key ? { ...it, ...patch } : it)));

  const runQueue = useCallback(
    async (items: UploadItem[]) => {
      if (runningRef.current) return;
      runningRef.current = true;
      try {
        for (const item of items) {
          const ctrl = new AbortController();
          abortRef.current = ctrl;
          patchItem(item.key, { status: 'uploading', progress: 0 });
          try {
            await uploadInParts(clientId, item.file, (p) => patchItem(item.key, { progress: p }), ctrl.signal);
            patchItem(item.key, { status: 'done', progress: 100 });
          } catch (err) {
            if (err instanceof UploadCanceled || ctrl.signal.aborted) {
              patchItem(item.key, { status: 'canceled' });
              break;
            }
            patchItem(item.key, { status: 'error', error: err instanceof Error ? err.message : 'Falha no envio.' });
          }
        }
      } finally {
        abortRef.current = null;
        runningRef.current = false;
        void load();
      }
    },
    [clientId, load],
  );

  const onPick = (list: FileList | null) => {
    if (!list || list.length === 0) return;
    const max = info?.limits.maxFileBytes ?? Infinity;
    const items: UploadItem[] = Array.from(list).map((file, i) => ({
      key: `${Date.now()}_${i}_${file.name}`,
      file,
      progress: 0,
      status: file.size > max ? 'error' : file.size === 0 ? 'error' : 'pending',
      error:
        file.size > max
          ? `Maior que o limite de ${formatBytes(max)}.`
          : file.size === 0
            ? 'Arquivo vazio.'
            : undefined,
    }));
    setQueue((q) => [...q.filter((it) => it.status === 'uploading' || it.status === 'pending'), ...items]);
    if (inputRef.current) inputRef.current.value = '';
    void runQueue(items.filter((it) => it.status === 'pending'));
  };

  const cancelUploads = () => {
    abortRef.current?.abort();
    setQueue((q) => q.map((it) => (it.status === 'pending' ? { ...it, status: 'canceled' } : it)));
  };

  const removeFile = async (id: string) => {
    setDeleting(id);
    setActionError(null);
    try {
      const res = await fetch(`/api/media/files/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(await readError(res, 'Não foi possível apagar o arquivo.'));
      setFiles((f) => f.filter((x) => x.id !== id));
      void load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Não foi possível apagar o arquivo.');
    } finally {
      setDeleting(null);
      setConfirmDelete(null);
    }
  };

  const uploading = queue.some((it) => it.status === 'uploading' || it.status === 'pending');
  const usagePct = info && info.usage.quotaBytes > 0 ? Math.min(100, Math.round((info.usage.usedBytes / info.usage.quotaBytes) * 100)) : 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
      {/* Cabeçalho: enviar + espaço usado */}
      <div className="glass-panel" style={{ padding: 'var(--space-4)', display: 'flex', flexWrap: 'wrap', gap: 'var(--space-4)', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ minWidth: 0, flex: '1 1 260px' }}>
          <h2 style={{ margin: 0, fontSize: 'var(--fs-lg)', fontWeight: 700, color: 'var(--text-main)' }}>Arquivos do cliente</h2>
          <p style={{ margin: 'var(--space-1) 0 0', fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' }}>
            {info
              ? `Aceita ${info.limits.allowedTypes}, até ${formatBytes(info.limits.maxFileBytes)} por arquivo.`
              : 'Imagens, vídeos, áudios e PDF.'}
          </p>
          {info && (
            <div style={{ marginTop: '10px', display: 'flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' }}>
              <HardDrive size={14} aria-hidden />
              <span>
                {formatBytes(info.usage.usedBytes)} de {formatBytes(info.usage.quotaBytes)} usados
              </span>
              <div
                role="progressbar"
                aria-label="Espaço usado"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={usagePct}
                style={{ flex: '0 1 140px', height: '6px', borderRadius: '3px', background: 'var(--bg-subtle)', overflow: 'hidden' }}
              >
                <div style={{ width: `${usagePct}%`, height: '100%', background: usagePct > 90 ? 'var(--accent-rose)' : 'var(--accent-cyan)' }} />
              </div>
            </div>
          )}
        </div>
        <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
          <input ref={inputRef} type="file" multiple accept={ACCEPT} style={{ display: 'none' }} onChange={(e) => onPick(e.target.files)} />
          <Button type="button" variant="primary" onClick={() => inputRef.current?.click()} disabled={uploading}>
            <Upload size={16} aria-hidden /> Enviar arquivos
          </Button>
          {uploading && (
            <Button type="button" onClick={cancelUploads}>
              <X size={16} aria-hidden /> Cancelar envio
            </Button>
          )}
        </div>
      </div>

      {/* Fila de envio */}
      {queue.length > 0 && (
        <div className="glass-panel" style={{ padding: 'var(--space-3) var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          {queue.map((it) => (
            <div key={it.key} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', fontSize: 'var(--fs-md)' }}>
              <span style={{ flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--text-main)' }} title={it.file.name}>
                {it.file.name}
              </span>
              <span style={{ flex: '0 0 auto', color: it.status === 'error' ? 'var(--accent-rose)' : 'var(--text-muted)' }} role={it.status === 'error' ? 'alert' : undefined}>
                {it.status === 'uploading' && `${it.progress}%`}
                {it.status === 'pending' && 'Na fila'}
                {it.status === 'done' && 'Enviado'}
                {it.status === 'canceled' && 'Cancelado'}
                {it.status === 'error' && (it.error || 'Falhou')}
              </span>
              {it.status === 'uploading' && (
                <div style={{ flex: '0 0 100px', height: '6px', borderRadius: '3px', background: 'var(--bg-subtle)', overflow: 'hidden' }}>
                  <div style={{ width: `${it.progress}%`, height: '100%', background: 'var(--accent-cyan)', transition: 'width .2s' }} />
                </div>
              )}
            </div>
          ))}
          {!uploading && (
            <Button type="button" style={{ alignSelf: 'flex-start' }} onClick={() => setQueue([])}>
              Limpar lista
            </Button>
          )}
        </div>
      )}

      {/* Filtros */}
      <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center' }}>
        {KIND_FILTERS.map((f) => (
          <Button
            key={f.id}
            type="button"
            variant={kind === f.id ? 'primary' : 'secondary'}
            aria-pressed={kind === f.id}
            onClick={() => setKind(f.id)}
          >
            {f.label}
          </Button>
        ))}
        <Button type="button" onClick={() => void load()} disabled={loading} aria-label="Atualizar lista">
          <RefreshCw size={14} aria-hidden /> Atualizar
        </Button>
      </div>

      {actionError && (
        <div role="alert" style={{ padding: '10px 14px', borderRadius: 'var(--radius-md)', background: 'var(--accent-rose-bg)', border: '1px solid var(--accent-rose-border)', color: 'var(--accent-rose)', fontSize: 'var(--fs-md)' }}>
          {actionError}
        </div>
      )}

      {/* Lista */}
      {loading && files.length === 0 ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', color: 'var(--text-muted)', fontSize: 'var(--fs-md)', padding: 'var(--space-6) 0' }}>
          <Loader2 size={16} className="animate-spin" aria-hidden /> Carregando arquivos...
        </div>
      ) : loadError ? (
        <div role="alert" className="glass-panel" style={{ padding: 'var(--space-4)', fontSize: 'var(--fs-md)', color: 'var(--accent-rose)' }}>
          {loadError}{' '}
          <Button type="button" onClick={() => void load()}>
            Tentar de novo
          </Button>
        </div>
      ) : files.length === 0 ? (
        <div className="glass-panel" style={{ padding: 'var(--space-7) var(--space-4)', textAlign: 'center', color: 'var(--text-muted)', fontSize: 'var(--fs-md)' }}>
          {kind === 'ALL' ? 'Nenhum arquivo enviado ainda. Use "Enviar arquivos" para começar.' : 'Nenhum arquivo deste tipo.'}
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 220px), 1fr))', gap: 'var(--space-3)' }}>
          {files.map((f) => {
            const Icon = KIND_ICON[f.kind] ?? FileText;
            const showThumb = f.kind === 'IMAGE' && f.sizeBytes <= THUMB_MAX_BYTES && THUMB_TYPES.includes(f.mimeType) && !brokenThumbs[f.id];
            const details = [
              KIND_LABEL[f.kind],
              formatBytes(f.sizeBytes),
              f.width && f.height ? `${f.width}×${f.height}` : null,
              f.durationSeconds ? formatDuration(f.durationSeconds) : null,
            ].filter(Boolean);
            return (
              <div key={f.id} className="glass-panel" style={{ padding: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
                <div style={{ height: '140px', background: 'var(--bg-subtle)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  {showThumb ? (
                    <img
                      src={`${f.url}?inline=1`}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                      onError={() => setBrokenThumbs((b) => ({ ...b, [f.id]: true }))}
                    />
                  ) : (
                    <Icon size={40} aria-hidden style={{ color: 'var(--text-muted)' }} />
                  )}
                </div>
                <div style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 'var(--space-1)', flex: 1 }}>
                  <div title={f.name} style={{ fontSize: 'var(--fs-md)', fontWeight: 600, color: 'var(--text-main)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {f.name}
                  </div>
                  <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{details.join(' · ')}</div>
                  <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{formatDate(f.createdAt)}</div>
                  <div style={{ display: 'flex', gap: 'var(--space-2)', marginTop: 'auto', paddingTop: 'var(--space-2)', flexWrap: 'wrap' }}>
                    {INLINE_TYPES.test(f.mimeType) && (
                      <a className="o-btn" href={`${f.url}?inline=1`} target="_blank" rel="noopener noreferrer" aria-label={`Abrir ${f.name}`}>
                        <ExternalLink size={14} aria-hidden /> Abrir
                      </a>
                    )}
                    <a className="o-btn" href={f.url} download aria-label={`Baixar ${f.name}`}>
                      <Download size={14} aria-hidden /> Baixar
                    </a>
                    {canDelete &&
                      (confirmDelete === f.id ? (
                        <>
                          <Button variant="danger" type="button" disabled={deleting === f.id} onClick={() => void removeFile(f.id)}>
                            {deleting === f.id ? 'Apagando...' : 'Confirmar'}
                          </Button>
                          <Button type="button" disabled={deleting === f.id} onClick={() => setConfirmDelete(null)}>
                            Não
                          </Button>
                        </>
                      ) : (
                        <Button type="button" aria-label={`Apagar ${f.name}`} onClick={() => setConfirmDelete(f.id)}>
                          <Trash2 size={14} aria-hidden />
                        </Button>
                      ))}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {info && !info.transcribe.configured && (
        <p style={{ margin: 0, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{info.transcribe.message}</p>
      )}
    </div>
  );
}
