import { useState } from 'react';
import { apiFetch } from '../../api';
import { Button } from '../ui/Button';

const link = { color: 'var(--accent-cyan)', textDecoration: 'underline' } as const;

/** Janela de aceite dos termos. Não fecha por fora nem por botão: só aceitando. */
export function TermsAcceptModal({ versao, onAccepted }: { versao: string; onAccepted: () => void }) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(false);

  async function accept() {
    setSending(true);
    setError(false);
    try {
      await apiFetch('/api/terms/accept', { method: 'POST', body: { versao } });
      onAccepted();
    } catch {
      setError(true);
      setSending(false);
    }
  }

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 1100, background: 'rgba(9, 13, 20, 0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 'var(--space-4)' }}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="terms-accept-title"
        style={{ width: '100%', maxWidth: 480, background: 'var(--bg-surface-elevated)', border: '1px solid var(--border-default)', borderRadius: 12, padding: 'var(--space-5, 24px)' }}
      >
        <h2 id="terms-accept-title" style={{ fontSize: 'var(--fs-lg)', fontWeight: 700, color: 'var(--text-main)', margin: 0 }}>Termos de uso do painel</h2>
        <p style={{ color: 'var(--text-muted)', fontSize: 'var(--fs-sm)', lineHeight: 1.5, margin: '12px 0 8px' }}>
          Para continuar usando o painel, leia os termos de uso e a política de privacidade. Guardamos a data do seu aceite.
        </p>
        <p style={{ fontSize: 'var(--fs-sm)', margin: '0 0 16px', display: 'flex', gap: 16 }}>
          <a href="/termos" target="_blank" rel="noopener noreferrer" style={link}>Termos de uso</a>
          <a href="/privacidade" target="_blank" rel="noopener noreferrer" style={link}>Política de privacidade</a>
        </p>
        {error && (
          <p role="alert" style={{ color: 'var(--accent-rose)', fontSize: 'var(--fs-sm)', margin: '0 0 12px' }}>
            Não deu para salvar seu aceite. Tente de novo.
          </p>
        )}
        <Button variant="primary" block loading={sending} onClick={accept} autoFocus style={{ minHeight: 44 }}>
          Li e aceito
        </Button>
      </div>
    </div>
  );
}
