import { useState, useEffect } from 'react';
import { RefreshCw, Copy, Check } from 'lucide-react';
import { confirmDialog } from '../ui/ConfirmDialog';

// -----------------------------------------------------------------------------
// Webhooks de venda: URLs com o segredo do cliente, regenerar e tokens oficiais
// -----------------------------------------------------------------------------
interface SalesWebhooksConfig {
  urls: { kiwify: string; hotmart: string; eduzz: string };
  platformTokens: { kiwify: string | null; hotmart: string | null; eduzz: string | null };
}

const WEBHOOK_PLATFORMS: Array<{ key: 'kiwify' | 'hotmart' | 'eduzz'; name: string; tokenLabel: string; help: string }> = [
  { key: 'kiwify', name: 'Kiwify', tokenLabel: 'Token do webhook', help: 'Na Kiwify: Apps > Webhooks > token gerado ao criar o webhook. Ele assina cada envio.' },
  { key: 'hotmart', name: 'Hotmart', tokenLabel: 'Hottok', help: 'Na Hotmart: Ferramentas > Webhook > seu hottok de verificação.' },
  { key: 'eduzz', name: 'Eduzz', tokenLabel: 'Chave do postback', help: 'Na Eduzz: a chave (api_key / origin_secret) enviada em cada postback.' },
];

export function SalesWebhooksPanel({ clientId }: { clientId: string }) {
  const [cfg, setCfg] = useState<SalesWebhooksConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [tokens, setTokens] = useState<{ kiwify: string; hotmart: string; eduzz: string }>({ kiwify: '', hotmart: '', eduzz: '' });
  const [feedback, setFeedback] = useState<string | null>(null);
  const [restricted, setRestricted] = useState(false);

  const load = (signal?: AbortSignal) => {
    setError(null);
    fetch(`/api/crm/webhooks?clientId=${encodeURIComponent(clientId)}`, { signal })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        // Só dono/administrador da agência vê a URL com o segredo (o backend recusa os demais)
        if (res.status === 403) {
          setRestricted(true);
          return;
        }
        if (!res.ok) throw new Error(data.error || 'Não foi possível carregar os webhooks.');
        setCfg(data);
      })
      .catch((err) => {
        if (err?.name !== 'AbortError') setError(err.message || 'Não foi possível carregar os webhooks.');
      });
  };

  useEffect(() => {
    const ctrl = new AbortController();
    load(ctrl.signal);
    return () => ctrl.abort();
  }, [clientId]);

  const regenerate = async () => {
    if (!(await confirmDialog({ title: 'Gerar um novo segredo?', message: 'As URLs atuais param de funcionar na hora e precisam ser trocadas nas plataformas.', confirmLabel: 'Gerar novo segredo', tone: 'danger' }))) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/crm/webhooks/regenerate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Não foi possível gerar o novo segredo.');
      setCfg(data);
      setFeedback('Novo segredo gerado. Atualize as URLs nas plataformas.');
      setTimeout(() => setFeedback(null), 5000);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const saveTokens = async () => {
    const body: Record<string, string> = { clientId };
    for (const p of WEBHOOK_PLATFORMS) if (tokens[p.key].trim()) body[p.key] = tokens[p.key].trim();
    if (Object.keys(body).length === 1) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/crm/webhooks', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Não foi possível salvar os tokens.');
      setCfg(data);
      setTokens({ kiwify: '', hotmart: '', eduzz: '' });
      setFeedback('Tokens salvos.');
      setTimeout(() => setFeedback(null), 3000);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const clearToken = async (key: 'kiwify' | 'hotmart' | 'eduzz') => {
    if (!(await confirmDialog({ title: 'Remover este token?', message: 'O webhook dessa plataforma passa a ser recusado até um novo token ser cadastrado.', confirmLabel: 'Remover token', tone: 'danger' }))) return;
    setBusy(true);
    try {
      const res = await fetch('/api/crm/webhooks', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId, [key]: '' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Não foi possível remover o token.');
      setCfg(data);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const copy = (text: string, key: string) => {
    navigator.clipboard.writeText(text);
    setCopied(key);
    setTimeout(() => setCopied(null), 2000);
  };

  if (restricted) {
    return (
      <div className="glass-panel" style={{ padding: '16px 22px', fontSize: '0.78rem', color: 'var(--text-dim)' }}>
        Os webhooks de venda (Kiwify, Hotmart, Eduzz) são configurados pela agência. Fale com o dono ou um administrador da agência para alterá-los.
      </div>
    );
  }

  return (
    <div className="glass-panel" style={{ padding: '22px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
        <h4 style={{ fontSize: '0.95rem', fontWeight: 800, color: 'var(--accent-purple)' }}>3. Webhooks de venda (Kiwify, Hotmart, Eduzz)</h4>
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={regenerate} style={{ padding: '4px 10px', fontSize: '0.75rem', display: 'flex', alignItems: 'center', gap: '4px' }}>
          <RefreshCw size={13} /> Gerar novo segredo
        </button>
      </div>
      <p style={{ fontSize: '0.75rem', color: 'var(--text-dim)', margin: 0 }}>
        Cada URL leva o segredo deste cliente. A venda só é aceita com o segredo certo e com a verificação oficial da plataforma (token abaixo). Não compartilhe estas URLs.
      </p>
      {error && (
        <div role="alert" style={{ background: 'rgba(239, 68, 68, 0.1)', border: '1px solid rgba(239, 68, 68, 0.3)', color: '#F87171', padding: '8px 12px', borderRadius: '8px', fontSize: '0.8rem' }}>
          {error} <button type="button" className="btn btn-secondary" style={{ padding: '2px 8px', fontSize: '0.72rem', marginLeft: '8px' }} onClick={() => load()}>Tentar de novo</button>
        </div>
      )}
      {feedback && <div style={{ color: 'var(--accent-green)', fontSize: '0.8rem' }}>{feedback}</div>}
      {cfg &&
        WEBHOOK_PLATFORMS.map((p) => (
          <div key={p.key} style={{ background: 'rgba(0,0,0,0.2)', padding: '10px 14px', borderRadius: '8px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontWeight: 700, fontSize: '0.82rem', color: 'var(--white)' }}>{p.name}</div>
                <code style={{ fontSize: '0.72rem', color: 'var(--accent-cyan)', wordBreak: 'break-all' }}>{cfg.urls[p.key]}</code>
              </div>
              <button type="button" onClick={() => copy(cfg.urls[p.key], p.key)} className="btn btn-secondary" style={{ padding: '4px 10px', fontSize: '0.75rem', display: 'flex', alignItems: 'center', gap: '4px' }}>
                {copied === p.key ? <Check size={13} /> : <Copy size={13} />}
                {copied === p.key ? 'Copiado' : 'Copiar URL'}
              </button>
            </div>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
              <label style={{ fontSize: '0.72rem', color: 'var(--text-dim)' }} htmlFor={`wh-token-${p.key}`}>
                {p.tokenLabel}: {cfg.platformTokens[p.key] ? <strong style={{ color: 'var(--accent-green)' }}>cadastrado ({cfg.platformTokens[p.key]})</strong> : <strong style={{ color: '#F59E0B' }}>não cadastrado (vendas recusadas)</strong>}
              </label>
              <input
                id={`wh-token-${p.key}`}
                type="password"
                autoComplete="off"
                placeholder={cfg.platformTokens[p.key] ? 'Trocar token' : 'Colar token'}
                value={tokens[p.key]}
                onChange={(e) => setTokens({ ...tokens, [p.key]: e.target.value })}
                style={{ flex: 1, minWidth: '160px', background: 'rgba(255,255,255,0.05)', border: '1px solid var(--border-subtle)', borderRadius: '8px', padding: '6px 8px', color: 'var(--white)', fontSize: '0.8rem' }}
              />
              {cfg.platformTokens[p.key] && (
                <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => clearToken(p.key)} style={{ padding: '4px 8px', fontSize: '0.72rem' }}>
                  Remover
                </button>
              )}
            </div>
            <div style={{ fontSize: '0.7rem', color: 'var(--text-dim)' }}>{p.help}</div>
          </div>
        ))}
      {cfg && (
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button type="button" className="btn btn-primary" disabled={busy || !Object.values(tokens).some((t) => t.trim())} onClick={saveTokens} style={{ padding: '6px 16px', fontSize: '0.8rem' }}>
            Salvar tokens
          </button>
        </div>
      )}
    </div>
  );
}
