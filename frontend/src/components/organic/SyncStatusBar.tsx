import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, CheckCircle2, AlertTriangle, Loader2, CloudDownload, Clock } from 'lucide-react';
import type { SyncStatusResponse, SyncEstado } from './organic.types';
import { useOrganic, organicRequest } from './ui/api';
import type { ApiFailure } from './ui/api';
import { fmtRelative, fmtTimeBRT } from './ui/format';

const SYNC_STARTED_EVENT = 'organic-sync-started';
const POLL_RUNNING_MS = 2000;
const POLL_IDLE_MS = 60000;
const AUTO_SYNC_STALE_START_MS = 10 * 60 * 1000;
const STALE_DATA_MS = 24 * 60 * 60 * 1000;

/** Avisa a barra de status que uma sincronização foi iniciada em outro lugar (ex.: Diagnóstico). */
export function notifySyncStarted(igUserId: string): void {
  window.dispatchEvent(new CustomEvent(SYNC_STARTED_EVENT, { detail: { igUserId } }));
}

function minutesUntil(iso: string | null | undefined, nowMs: number): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (!Number.isFinite(t) || t <= nowMs) return null;
  return Math.max(1, Math.ceil((t - nowMs) / 60000));
}

/** Mensagem pt-BR para falhas de POST /sync. */
export function syncErrorMessage(err: ApiFailure, proximaSyncPermitidaEm?: string | null): string {
  if (err.status === 429) {
    const min = err.retryAfterS != null
      ? Math.max(1, Math.ceil(err.retryAfterS / 60))
      : minutesUntil(proximaSyncPermitidaEm, Date.now());
    const espera = min != null ? `Aguarde ${min} min` : 'Aguarde alguns minutos';
    return err.code === 'RATE_LIMIT'
      ? `Muitas sincronizações em pouco tempo. ${espera} e tente de novo.`
      : `A conta foi sincronizada há pouco. ${espera} para sincronizar de novo.`;
  }
  if (err.status === 409) return 'Já existe uma sincronização em andamento.';
  if (err.status === 403) return 'Seu perfil de acesso não pode iniciar sincronizações.';
  if (err.status === 0) return 'Sem conexão com o servidor. Verifique a internet e tente de novo.';
  return err.message || 'Não foi possível iniciar a sincronização.';
}

/**
 * Mostra se os dados do Instagram estão sendo baixados, quando foi a última
 * atualização e permite sincronizar agora (apenas perfis com permissão).
 * Chama onFinished somente quando um download termina com sucesso.
 */
export function SyncStatusBar({ onFinished }: { onFinished: () => void }) {
  const { clientId, igUserId, canTriggerSync, refreshKey } = useOrganic();
  const [st, setSt] = useState<SyncStatusResponse | null>(null);
  const [starting, setStarting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const prevStatus = useRef<SyncEstado | null>(null);
  /** Incrementado ao iniciar uma sync; respostas de polls disparados antes são descartadas. */
  const epochRef = useRef(0);
  const autoTriedFor = useRef<string | null>(null);
  const onFinishedRef = useRef(onFinished);
  onFinishedRef.current = onFinished;
  const pollNowRef = useRef<(delayMs?: number) => void>(() => {});
  const startRef = useRef<() => void>(() => {});
  const canSyncRef = useRef(canTriggerSync);
  canSyncRef.current = canTriggerSync;

  const start = useCallback(async () => {
    if (!canSyncRef.current) return;
    setStarting(true);
    setActionError(null);
    const r = await organicRequest<{ started: true }>({ clientId, igUserId }, 'sync', { method: 'POST' });
    setStarting(false);
    if (r.ok) {
      epochRef.current += 1;
      prevStatus.current = 'RUNNING';
      setSt((s) => (s ? { ...s, status: 'RUNNING', stage: null, progress: 0, total: 0, lastError: null } : s));
      pollNowRef.current(POLL_RUNNING_MS);
    } else {
      setActionError(syncErrorMessage(r.error, st?.proximaSyncPermitidaEm));
      if (r.error.status === 409) pollNowRef.current(0);
    }
  }, [clientId, igUserId, st?.proximaSyncPermitidaEm]);
  startRef.current = start;

  // Polling: 2 s em andamento, 60 s parado; pausa com a aba oculta; cancela ao trocar de conta.
  useEffect(() => {
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    prevStatus.current = null;
    setSt(null);
    setActionError(null);

    const schedule = (ms: number) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(tick, ms);
    };

    async function tick() {
      timer = null;
      if (ac.signal.aborted) return;
      if (document.hidden) return; // retoma no visibilitychange
      const epoch = epochRef.current;
      const r = await organicRequest<SyncStatusResponse>({ clientId, igUserId }, 'sync-status', { signal: ac.signal });
      if (ac.signal.aborted) return;
      if (epoch !== epochRef.current) return; // resposta anterior ao início de uma nova sync
      setNowMs(Date.now());
      if (r.ok) {
        const s = r.data;
        setSt(s);
        if (prevStatus.current === 'RUNNING' && s.status === 'DONE') onFinishedRef.current();
        prevStatus.current = s.status;

        // Auto-sync: só conta nunca sincronizada, sem início recente, uma vez por montagem/conta.
        const startedMs = s.startedAt ? Date.parse(s.startedAt) : null;
        const cooldown = minutesUntil(s.proximaSyncPermitidaEm, Date.now()) != null;
        if (
          autoTriedFor.current !== igUserId &&
          canSyncRef.current &&
          s.lastSyncedAt == null &&
          s.status !== 'RUNNING' &&
          !cooldown &&
          (startedMs == null || Date.now() - startedMs > AUTO_SYNC_STALE_START_MS)
        ) {
          autoTriedFor.current = igUserId;
          startRef.current();
        }
        schedule(s.status === 'RUNNING' ? POLL_RUNNING_MS : POLL_IDLE_MS);
      } else {
        schedule(POLL_IDLE_MS);
      }
    }

    pollNowRef.current = (delayMs = 0) => schedule(delayMs);

    const onVisibility = () => {
      if (!document.hidden) schedule(0);
    };
    const onStarted = (e: Event) => {
      const detail = (e as CustomEvent<{ igUserId?: string }>).detail;
      if (detail?.igUserId && detail.igUserId !== igUserId) return;
      epochRef.current += 1;
      prevStatus.current = 'RUNNING';
      schedule(0);
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener(SYNC_STARTED_EVENT, onStarted);
    tick();

    return () => {
      ac.abort();
      if (timer) clearTimeout(timer);
      pollNowRef.current = () => {};
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener(SYNC_STARTED_EVENT, onStarted);
    };
  }, [clientId, igUserId]);

  // Após mutações no painel, consulta de novo.
  const firstRefresh = useRef(true);
  useEffect(() => {
    if (firstRefresh.current) {
      firstRefresh.current = false;
      return;
    }
    pollNowRef.current(0);
  }, [refreshKey]);

  // Relógio para contagem do cooldown e "há X".
  const cooldownMin = minutesUntil(st?.proximaSyncPermitidaEm, nowMs);
  useEffect(() => {
    if (cooldownMin == null) return;
    const t = setInterval(() => setNowMs(Date.now()), 30000);
    return () => clearInterval(t);
  }, [cooldownMin]);

  if (!st) {
    return (
      <div className="o-card" role="status" aria-live="polite" style={{ padding: '10px 14px', fontSize: 'var(--fs-sm)' }}>
        <span className="o-muted">Verificando a atualização dos dados…</span>
      </div>
    );
  }

  const running = st.status === 'RUNNING';
  const isError = st.status === 'ERROR';
  const lastMs = st.lastSyncedAt ? Date.parse(st.lastSyncedAt) : null;
  const stale = lastMs != null && nowMs - lastMs > STALE_DATA_MS;
  const pct = running && st.total > 0 ? Math.min(100, Math.round((st.progress / st.total) * 100)) : null;

  const tone = running
    ? { bg: 'var(--o-info-bg)', color: 'var(--o-info)' }
    : isError || stale
    ? { bg: 'var(--o-warn-bg)', color: 'var(--o-warn)' }
    : st.lastSyncedAt
    ? { bg: 'var(--o-pos-bg)', color: 'var(--o-pos)' }
    : { bg: 'var(--o-card)', color: 'var(--o-text-2)' };

  // Anuncia só mudanças de estado (não o estágio/percentual, que mudam a cada 2 s; a barra de progresso cobre isso).
  const anuncio = running
    ? 'Sincronização do Instagram em andamento.'
    : isError
    ? 'Não foi possível baixar os dados do Instagram.'
    : st.lastSyncedAt
    ? 'Dados do Instagram atualizados.'
    : 'Os dados desta conta ainda não foram baixados.';

  const Icon = running ? Loader2 : isError || stale ? AlertTriangle : st.lastSyncedAt ? CheckCircle2 : CloudDownload;

  return (
    <div
      className="no-print"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 'var(--o-s3)',
        flexWrap: 'wrap',
        padding: '10px 14px',
        borderRadius: 'var(--o-r-card)',
        background: tone.bg,
        border: '1px solid var(--o-border)',
        position: 'relative',
        overflow: 'hidden',
      }}
    >
      <span className="o-sr-only" role="status" aria-live="polite">{anuncio}</span>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--space-3)', minWidth: 0, flex: '1 1 260px' }}>
        <Icon size={16} color={tone.color} className={running ? 'animate-spin' : undefined} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
        <div style={{ fontSize: 'var(--fs-md)', lineHeight: 1.4, minWidth: 0 }}>
          {running ? (
            <>
              <strong style={{ color: 'var(--o-text)' }}>Baixando dados do Instagram…</strong>{' '}
              <span className="o-muted">
                {st.stage || 'Conectando à Meta'}
                {pct !== null ? ` · ${pct}%` : ''}
                {!st.lastSyncedAt ? ' · a primeira vez pode levar alguns minutos' : ''}
              </span>
            </>
          ) : isError ? (
            <>
              <strong style={{ color: 'var(--o-text)' }}>Não foi possível baixar os dados.</strong>{' '}
              {st.lastError && <span className="o-muted">{st.lastError}</span>}
              {st.lastSyncedAt && (
                <span className="o-muted"> · Últimos dados: {fmtRelative(st.lastSyncedAt, nowMs)}</span>
              )}
            </>
          ) : st.lastSyncedAt ? (
            <>
              <strong style={{ color: 'var(--o-text)' }}>Dados atualizados {fmtRelative(st.lastSyncedAt, nowMs)}</strong>
              <span className="o-muted">
                {st.lastStoriesSyncAt ? ` · Stories atualizados ${fmtRelative(st.lastStoriesSyncAt, nowMs)}` : ''}
                {' · Automático: stories e seguidores a cada 15 min, comentários a cada 30 min, posts novos de hora em hora e coleta completa às 01:30'}
              </span>
              {stale && (
                <div style={{ color: 'var(--o-warn)', marginTop: 2 }}>
                  Os dados estão há mais de 24 h sem atualização.
                </div>
              )}
            </>
          ) : (
            <span className="o-muted">
              Os dados desta conta ainda não foram baixados.
              {!canTriggerSync ? ' A agência precisa iniciar a primeira sincronização.' : ''}
            </span>
          )}
          {actionError && (
            <div role="alert" style={{ color: 'var(--o-warn)', marginTop: 'var(--space-1)' }}>
              {actionError}
            </div>
          )}
        </div>
      </div>
      {canTriggerSync && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--o-s2)', flexWrap: 'wrap' }}>
          {cooldownMin != null && !running && (
            <span className="o-muted" style={{ fontSize: 'var(--fs-sm)', display: 'inline-flex', alignItems: 'center', gap: 'var(--space-1)' }}>
              <Clock size={14} aria-hidden="true" />
              Aguarde {cooldownMin} min
              {st.proximaSyncPermitidaEm ? ` (liberado às ${fmtTimeBRT(st.proximaSyncPermitidaEm)})` : ''}
            </span>
          )}
          <button
            type="button"
            className="o-btn"
            onClick={() => start()}
            disabled={running || starting || cooldownMin != null}
          >
            <RefreshCw size={14} aria-hidden="true" className={running || starting ? 'animate-spin' : undefined} />
            {running ? 'Sincronizando' : starting ? 'Iniciando…' : 'Sincronizar agora'}
          </button>
        </div>
      )}
      {running && (
        <div
          role="progressbar"
          aria-label="Progresso da sincronização"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct ?? undefined}
          style={{
            position: 'absolute',
            left: 0,
            bottom: 0,
            height: '2px',
            width: pct !== null ? `${pct}%` : '35%',
            background: tone.color,
            transition: 'width 0.6s ease',
            animation: pct === null ? 'gfb-indeterminate 1.4s ease-in-out infinite' : undefined,
          }}
        />
      )}
    </div>
  );
}

export default SyncStatusBar;
