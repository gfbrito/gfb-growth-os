import { useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { applyUpdate, useUpdateAvailable } from './serviceWorker';
import './pwa.css';

/** Aviso pequeno quando o deploy trouxe uma versão nova do app. */
export function UpdatePrompt() {
  const available = useUpdateAvailable();
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!available || hidden) return null;
  return (
    <div className="pwa-update" role="status" aria-live="polite">
      <RefreshCw size={16} aria-hidden="true" className="pwa-update__icon" />
      <span className="pwa-update__text">Nova versão disponível</span>
      <button
        type="button"
        className="o-btn o-btn--primary o-btn--sm"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          applyUpdate();
        }}
      >
        {busy ? 'Atualizando…' : 'Atualizar'}
      </button>
      <button type="button" className="gfb-toast__close" aria-label="Depois" title="Depois" onClick={() => setHidden(true)}>
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}
