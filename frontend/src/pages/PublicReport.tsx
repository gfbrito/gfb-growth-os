import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { Printer } from 'lucide-react';
import type { ReportPayload, SecaoKey } from '../components/reports/report.types';
import { NoteText } from '../components/reports/AgencyNote';
import { Button } from '../components/ui/Button';

const ReportView = lazy(() => import('../components/reports/view/ReportView'));

type Load =
  | { status: 'loading' }
  | { status: 'error'; code: number; message: string }
  | { status: 'ok'; payload: ReportPayload };


function errorText(code: number, message: string): { title: string; body: string } {
  if (code === 404 || code === 401 || code === 403)
    return { title: 'Link inválido', body: 'Este link de relatório não existe ou foi revogado pela agência. Peça um link novo a quem enviou.' };
  if (code === 410)
    return { title: 'Link expirado', body: 'Este link de relatório expirou. Peça um link novo a quem enviou.' };
  if (code === 429)
    return { title: 'Muitas tentativas', body: 'Aguarde alguns minutos e tente abrir o relatório de novo.' };
  if (code === 0) return { title: 'Sem conexão', body: 'Não foi possível falar com o servidor. Confira sua internet e tente de novo.' };
  return { title: 'Não foi possível abrir o relatório', body: message || 'Tente de novo em alguns minutos.' };
}

/** Página pública só leitura do relatório (sem login): /r/:token → GET /api/public/reports/:token. */
export default function PublicReport({ token }: { token: string }) {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  // Não indexar: o link é privado de quem o recebeu.
  useEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex, nofollow';
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);

  useEffect(() => {
    const ctrl = new AbortController();
    setLoad({ status: 'loading' });
    fetch(`/api/public/reports/${encodeURIComponent(token)}`, { headers: { Accept: 'application/json' }, signal: ctrl.signal, credentials: 'same-origin' })
      .then(async (r) => {
        const j = await r.json().catch(() => ({}));
        if (!r.ok) {
          const raw = j?.error;
          setLoad({ status: 'error', code: r.status, message: typeof raw === 'string' ? raw : raw?.message || j?.message || '' });
          return;
        }
        setLoad({ status: 'ok', payload: j as ReportPayload });
      })
      .catch((e) => {
        if (e?.name !== 'AbortError') setLoad({ status: 'error', code: 0, message: '' });
      });
    return () => ctrl.abort();
  }, [token, attempt]);

  const payload = load.status === 'ok' ? load.payload : null;

  useEffect(() => {
    if (payload) document.title = `Relatório ${payload.rotulo_mes} · ${payload.cliente.nome}`;
  }, [payload]);

  const thumbUrl = useCallback(
    (key: string) => `/api/public/reports/${encodeURIComponent(token)}/thumb/${encodeURIComponent(key)}`,
    [token],
  );
  const renderNote = useMemo(
    () => (secao: SecaoKey | 'geral') => (payload ? <NoteText secao={secao} note={payload.notas[secao]} /> : null),
    [payload],
  );

  return (
    <main style={{ minHeight: '100vh', background: 'var(--bg-canvas)', color: 'var(--text-primary, inherit)', padding: 'var(--space-6, 24px) var(--space-4, 16px)' }}>
      <div className="organic o-print-area" style={{ maxWidth: 1200, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 'var(--o-s4, 16px)' }}>
        {load.status === 'loading' && (
          <p role="status" aria-live="polite" style={{ color: 'var(--text-muted)' }}>Carregando o relatório…</p>
        )}
        {load.status === 'error' && (() => {
          const t = errorText(load.code, load.message);
          return (
            <div role="alert" className="o-card" style={{ padding: 'var(--space-6, 24px)', maxWidth: 520, margin: '10vh auto 0', textAlign: 'center', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
              <h1 style={{ margin: 0, fontSize: 'var(--fs-2xl)', fontWeight: 800 }}>{t.title}</h1>
              <p style={{ margin: 0, color: 'var(--text-muted)' }}>{t.body}</p>
              {(load.code === 0 || load.code === 429 || load.code >= 500) && (
                <div><Button type="button" onClick={() => setAttempt((a) => a + 1)}>Tentar de novo</Button></div>
              )}
            </div>
          );
        })()}
        {payload && (
          <>
            <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 'var(--space-4)', flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                {payload.cliente.logo_url && (
                  <img src={payload.cliente.logo_url} alt="" width={48} height={48} referrerPolicy="no-referrer" onError={(e) => { e.currentTarget.style.display = 'none'; }} style={{ borderRadius: 'var(--radius-md)', objectFit: 'cover' }} />
                )}
                <div>
                  <h1 style={{ margin: 0, fontSize: 'var(--fs-2xl)', fontWeight: 800, letterSpacing: '-0.02em' }}>{payload.cliente.nome}</h1>
                  <p style={{ margin: 'var(--space-1) 0 0', color: 'var(--text-muted)' }}>
                    Relatório de {payload.rotulo_mes}{payload.parcial ? ' (mês em andamento)' : ''}
                  </p>
                </div>
              </div>
              <div className="no-print">
                <Button type="button" onClick={() => window.print()} style={{ display: 'flex' }}>
                  <Printer size={14} aria-hidden="true" /> Imprimir / salvar PDF
                </Button>
              </div>
            </header>
            <Suspense fallback={<p role="status" style={{ color: 'var(--text-muted)' }}>Carregando o relatório…</p>}>
              <ReportView payload={payload} thumbUrl={thumbUrl} renderNote={renderNote} />
            </Suspense>
          </>
        )}
      </div>
    </main>
  );
}
