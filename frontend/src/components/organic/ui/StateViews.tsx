import { AlertTriangle, Info, Inbox, RefreshCw } from 'lucide-react';
import type { ApiFailure, ApiState } from './api';
import { OrganicContext } from './api';
import { useContext } from 'react';

type Variant = 'kpis' | 'chart' | 'list' | 'block';

export function LoadingState(p: { variant?: Variant; label?: string }) {
  const variant = p.variant ?? 'block';
  const label = p.label ?? 'Carregando dados do Instagram…';
  let body: React.ReactNode;
  if (variant === 'kpis') {
    body = (
      <div className="o-grid">
        {Array.from({ length: 4 }, (_, i) => <div key={i} className="o-skeleton" style={{ height: 88 }} />)}
      </div>
    );
  } else if (variant === 'chart') {
    body = <div className="o-skeleton" style={{ height: 220 }} />;
  } else if (variant === 'list') {
    body = (
      <div className="o-stack" style={{ gap: 'var(--space-2)' }}>
        {Array.from({ length: 5 }, (_, i) => <div key={i} className="o-skeleton" style={{ height: 52 }} />)}
      </div>
    );
  } else {
    body = <div className="o-skeleton" style={{ height: 120 }} />;
  }
  return (
    <div aria-busy="true">
      <span role="status" className="o-sr-only">{label}</span>
      <div aria-hidden="true">{body}</div>
    </div>
  );
}

export function EmptyState(p: { title?: string; description?: string; action?: { label: string; onClick: () => void } }) {
  return (
    <div className="o-state o-state--empty" role="status">
      <Inbox size={20} aria-hidden="true" />
      <div className="o-state-title">{p.title ?? 'Sem dados no período'}</div>
      {p.description && <div>{p.description}</div>}
      {p.action && (
        <button type="button" className="o-btn" onClick={p.action.onClick} style={{ marginTop: 'var(--space-1)' }}>
          {p.action.label}
        </button>
      )}
    </div>
  );
}

export function ErrorState(p: { title?: string; error?: ApiFailure | null; onRetry?: () => void }) {
  const ctx = useContext(OrganicContext);
  const showDiag = !!ctx && !!p.error && (p.error.code === 'TOKEN_INVALIDO' || p.error.code === 'META_ERRO' || p.error.status >= 500);
  return (
    <div className="o-state o-state--error" role="alert">
      <AlertTriangle size={20} aria-hidden="true" color="#F87171" />
      <div className="o-state-title">{p.title ?? 'Não foi possível carregar os dados.'}</div>
      {p.error?.message && <div>{p.error.message}</div>}
      {p.error?.retryAfterS ? <div>Tente de novo em {Math.ceil(p.error.retryAfterS)} s.</div> : null}
      {(p.onRetry || showDiag) && (
        <div className="o-row" style={{ justifyContent: 'center', marginTop: 'var(--space-1)' }}>
          {p.onRetry && (
            <button type="button" className="o-btn" onClick={p.onRetry}>
              <RefreshCw size={14} aria-hidden="true" /> Tentar novamente
            </button>
          )}
          {showDiag && ctx && (
            <button type="button" className="o-btn o-btn--ghost" onClick={ctx.openDiagnostic}>Ver diagnóstico</button>
          )}
        </div>
      )}
    </div>
  );
}

export function PartialBadge(p: { children: React.ReactNode; tone?: 'warn' | 'info' }) {
  const tone = p.tone ?? 'warn';
  return (
    <span className={`o-badge o-badge--${tone}`}>
      {tone === 'warn' ? <AlertTriangle size={14} aria-hidden="true" /> : <Info size={14} aria-hidden="true" />}
      {p.children}
    </span>
  );
}

export function DataGate<T>(p: {
  state: ApiState<T>; isEmpty?: (d: T) => boolean; empty?: React.ReactNode;
  loadingVariant?: Variant; children: (d: T) => React.ReactNode;
}) {
  const { data, error, loading, stale, reload } = p.state;
  if (error && !loading) {
    return <ErrorState error={error} onRetry={reload} />;
  }
  if (data === null || data === undefined) {
    if (loading) return <LoadingState variant={p.loadingVariant} />;
    return <>{p.empty ?? <EmptyState />}</>;
  }
  if (p.isEmpty && p.isEmpty(data)) {
    return (
      <div className={stale ? 'o-stale' : undefined} aria-busy={stale || undefined}>
        {p.empty ?? <EmptyState />}
      </div>
    );
  }
  return (
    <div className={stale ? 'o-stale' : undefined} aria-busy={stale || undefined}>
      {stale && <span role="status" className="o-sr-only">Atualizando…</span>}
      {p.children(data)}
    </div>
  );
}
