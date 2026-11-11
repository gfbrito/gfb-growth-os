import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, CheckCircle2, AlertTriangle, Loader2, CloudDownload } from 'lucide-react';

export interface SyncStatus {
  status: 'IDLE' | 'RUNNING' | 'DONE' | 'ERROR';
  stage: string | null;
  progress: number;
  total: number;
  startedAt: string | null;
  lastSyncedAt: string | null;
  lastError: string | null;
}

function tempoRelativo(iso: string | null): string {
  if (!iso) return '';
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (min < 1) return 'agora mesmo';
  if (min < 60) return `há ${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return `há ${h} h`;
  return `há ${Math.round(h / 24)} dia(s)`;
}

/**
 * Mostra se os dados do Instagram estão sendo baixados da Meta, quando foi a
 * última atualização e permite sincronizar agora. Na primeira visita de uma
 * conta nunca sincronizada, inicia o download sozinho.
 * Chama onFinished quando um download termina, para a tela recarregar os dados.
 */
export function SyncStatusBar({ clientId, igUserId, onFinished }: { clientId: string; igUserId: string; onFinished: () => void }) {
  const [st, setSt] = useState<SyncStatus | null>(null);
  const [starting, setStarting] = useState(false);
  const prevStatus = useRef<string | null>(null);
  const autoStarted = useRef<string | null>(null);

  const start = useCallback(async () => {
    setStarting(true);
    try {
      await fetch(`/api/organic/${clientId}/sync?ig=${encodeURIComponent(igUserId)}`, { method: 'POST' });
      setSt((s) => (s ? { ...s, status: 'RUNNING', stage: 'Conectando à Meta', progress: 0, total: 0 } : s));
      prevStatus.current = 'RUNNING';
    } finally {
      setStarting(false);
    }
  }, [clientId, igUserId]);

  const poll = useCallback(async () => {
    const r = await fetch(`/api/organic/${clientId}/sync-status?ig=${encodeURIComponent(igUserId)}`).catch(() => null);
    if (!r?.ok) return;
    const s: SyncStatus = await r.json();
    setSt(s);
    if (prevStatus.current === 'RUNNING' && s.status !== 'RUNNING') onFinished();
    prevStatus.current = s.status;
    // Conta nunca sincronizada: baixa automaticamente na primeira visita
    if (s.status === 'IDLE' && !s.lastSyncedAt && autoStarted.current !== igUserId) {
      autoStarted.current = igUserId;
      start();
    }
  }, [clientId, igUserId, onFinished, start]);

  useEffect(() => {
    prevStatus.current = null;
    setSt(null);
    poll();
  }, [poll]);

  // Enquanto baixa, consulta o progresso a cada 2s; parado, a cada 60s
  useEffect(() => {
    const ms = st?.status === 'RUNNING' ? 2000 : 60000;
    const t = setInterval(poll, ms);
    return () => clearInterval(t);
  }, [st?.status, poll]);

  if (!st) return null;

  const running = st.status === 'RUNNING';
  const pct = running && st.total > 0 ? Math.min(100, Math.round((st.progress / st.total) * 100)) : null;
  const tone = running
    ? { bg: 'rgba(14, 165, 233, 0.08)', border: 'rgba(14, 165, 233, 0.3)', color: '#38BDF8' }
    : st.status === 'ERROR' || st.lastError
    ? { bg: 'rgba(245, 158, 11, 0.08)', border: 'rgba(245, 158, 11, 0.3)', color: '#FBBF24' }
    : { bg: 'rgba(16, 185, 129, 0.06)', border: 'rgba(16, 185, 129, 0.25)', color: '#34D399' };

  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '12px',
        flexWrap: 'wrap',
        padding: '10px 14px',
        borderRadius: '10px',
        background: tone.bg,
        border: `1px solid ${tone.border}`,
        position: 'relative',
        overflow: 'hidden',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
        {running ? (
          <Loader2 size={16} color={tone.color} className="animate-spin" />
        ) : st.status === 'ERROR' || st.lastError ? (
          <AlertTriangle size={16} color={tone.color} />
        ) : st.lastSyncedAt ? (
          <CheckCircle2 size={16} color={tone.color} />
        ) : (
          <CloudDownload size={16} color={tone.color} />
        )}
        <div style={{ fontSize: '12.5px', lineHeight: 1.35, minWidth: 0 }}>
          {running ? (
            <>
              <strong style={{ color: '#F8FAFC' }}>Baixando dados do Instagram…</strong>{' '}
              <span style={{ color: '#94A3B8' }}>
                {st.stage || 'Conectando à Meta'}
                {pct !== null ? ` · ${pct}%` : ''}
                {!st.lastSyncedAt ? ' · a primeira vez pode levar alguns minutos' : ''}
              </span>
            </>
          ) : st.status === 'ERROR' ? (
            <>
              <strong style={{ color: '#F8FAFC' }}>Não foi possível baixar os dados.</strong>{' '}
              <span style={{ color: '#94A3B8' }}>{st.lastError}</span>
            </>
          ) : st.lastSyncedAt ? (
            <>
              <strong style={{ color: '#F8FAFC' }}>Dados atualizados {tempoRelativo(st.lastSyncedAt)}</strong>{' '}
              <span style={{ color: '#94A3B8' }}>
                {st.lastError ? `· ${st.lastError}` : '· atualização automática a cada 6 horas'}
              </span>
            </>
          ) : (
            <span style={{ color: '#94A3B8' }}>Os dados desta conta ainda não foram baixados.</span>
          )}
        </div>
      </div>
      <button
        type="button"
        className="btn btn-secondary"
        onClick={start}
        disabled={running || starting}
        style={{ padding: '5px 10px', fontSize: '12px' }}
      >
        <RefreshCw size={13} className={running || starting ? 'animate-spin' : undefined} />
        {running ? 'Sincronizando' : 'Sincronizar agora'}
      </button>
      {running && (
        <div
          aria-hidden="true"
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
