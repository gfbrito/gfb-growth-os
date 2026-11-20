import React, { useCallback, useEffect, useId, useState } from 'react';
import { Loader2, Plug, Save } from 'lucide-react';
import { toast } from './ui/Toast';

/**
 * Painel admin — WhatsApp (gateway) (só OWNER).
 * Configura o gateway (EvoGo ou Evolution): URL, token e o chip que o token da EvoGo representa.
 * Backend: backend/src/modules/whatsapp/whatsapp.admin.controller.ts e whatsapp.controller.ts
 */

type Provider = 'evogo' | 'evolution';
interface GatewaySettings {
  provider: Provider;
  url: string;
  instanceKey: string;
  hasToken: boolean;
  tokenLast4: string | null;
  ready: boolean;
  source: string | null;
}
interface InstanceRow {
  instanceKey: string;
  name: string | null;
  phone: string | null;
  status: string;
}
interface ChipResult {
  instanceKey: string;
  status: string;
  source: 'gateway' | 'erro' | 'manual';
  changed: boolean;
  detail: string;
}
interface RefreshResponse {
  results: ChipResult[];
  gatewayReported: boolean;
  failed: number;
}
interface SendStatus {
  globalDisabled: boolean;
}

const inputStyle: React.CSSProperties = {
  width: '100%', padding: '9px 12px', background: '#0B0F19', border: '1px solid rgba(255,255,255,0.12)', borderRadius: '8px',
  color: '#F8FAFC', fontSize: '0.85rem', fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box',
};
const labelStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '0.75rem', fontWeight: 600, color: 'var(--text-muted)' };
const btnStyle: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '8px 14px', borderRadius: '8px', fontSize: '0.8rem', fontWeight: 600,
  cursor: 'pointer', color: '#E2E8F0', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.12)', fontFamily: 'inherit',
};
const primaryBtn: React.CSSProperties = { ...btnStyle, background: 'var(--accent-green)', border: '1px solid #10B981', color: '#03140D' };
const cardStyle: React.CSSProperties = {
  background: 'var(--bg-card, rgba(255,255,255,0.03))', border: '1px solid rgba(255,255,255,0.08)', borderRadius: '12px', padding: '18px',
  display: 'flex', flexDirection: 'column', gap: '14px',
};
const hintStyle: React.CSSProperties = { fontSize: '0.72rem', fontWeight: 400, color: 'var(--text-muted)' };

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, { ...init, headers: init?.body ? { 'Content-Type': 'application/json' } : undefined });
  const d = await r.json().catch(() => null);
  if (!r.ok) throw new Error(d?.error || `Erro HTTP ${r.status}`);
  return d as T;
}
const errText = (e: unknown) => (e instanceof Error ? e.message : 'Erro de conexão com o servidor');

export function WhatsAppGatewayAdmin() {
  const id = useId();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saved, setSaved] = useState<GatewaySettings | null>(null);
  const [provider, setProvider] = useState<Provider>('evogo');
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [instanceKey, setInstanceKey] = useState('');
  const [instances, setInstances] = useState<InstanceRow[]>([]);
  const [globalDisabled, setGlobalDisabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; lines: string[] } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [gw, inst, st] = await Promise.all([
        call<GatewaySettings>('/api/admin/whatsapp/gateway'),
        call<{ instances: InstanceRow[] }>('/api/whatsapp/instances'),
        call<SendStatus>('/api/whatsapp/status').catch(() => null),
      ]);
      setSaved(gw);
      setProvider(gw.provider);
      setUrl(gw.url);
      setInstanceKey(gw.instanceKey);
      setToken('');
      setInstances(inst.instances || []);
      setGlobalDisabled(st ? st.globalDisabled : null);
    } catch (e) {
      setLoadError(errText(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (url.trim() && !/^https?:\/\/\S+$/i.test(url.trim())) {
      setFormError('URL inválida. Use o formato http://grupos_evogo:8080');
      return;
    }
    setSaving(true);
    try {
      await call('/api/admin/whatsapp/gateway', {
        method: 'PUT',
        body: JSON.stringify({ provider, url: url.trim(), token, instanceKey: provider === 'evogo' ? instanceKey : '' }),
      });
      toast.success('Gateway de WhatsApp salvo.');
      await load();
    } catch (err) {
      setFormError(errText(err));
      toast.error(errText(err));
    } finally {
      setSaving(false);
    }
  };

  const test = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const r = await call<RefreshResponse>('/api/whatsapp/instances/refresh-status', { method: 'POST' });
      const lines = r.results.map((c) => `${c.instanceKey}: ${c.status} (${c.source === 'gateway' ? 'gateway' : c.source === 'erro' ? 'erro' : 'manual'}) ${c.detail}`);
      const ok = r.gatewayReported && r.failed === 0;
      const head = !r.results.length
        ? 'Nenhum chip cadastrado para testar.'
        : ok
          ? 'Conexão com o gateway funcionando.'
          : r.gatewayReported
            ? `${r.failed} chip(s) com erro ao consultar o gateway.`
            : 'O gateway não informou o status de nenhum chip. Salve a configuração e vincule o chip.';
      setTestResult({ ok, lines: [head, ...lines] });
      if (ok) toast.success('Conexão com o gateway funcionando.');
      else toast.error(head);
    } catch (err) {
      setTestResult({ ok: false, lines: [errText(err)] });
      toast.error(errText(err));
    } finally {
      setTesting(false);
    }
  };

  if (loading) {
    return (
      <div role="status" style={{ padding: '24px', color: 'var(--text-muted)', display: 'flex', gap: '8px', alignItems: 'center' }}>
        <Loader2 size={16} style={{ animation: 'spin 1s linear infinite' }} aria-hidden="true" /> Carregando configuração do gateway...
      </div>
    );
  }
  if (loadError) {
    return (
      <div style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '10px', alignItems: 'flex-start' }}>
        <div role="alert" style={{ color: 'var(--accent-rose)', fontSize: '0.85rem' }}>Não foi possível carregar: {loadError}</div>
        <button type="button" style={btnStyle} onClick={() => void load()}>Tentar de novo</button>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', maxWidth: '720px' }}>
      <div>
        <h2 style={{ margin: 0, fontSize: '1.2rem' }}>WhatsApp (gateway)</h2>
        <p style={{ margin: '4px 0 0', ...hintStyle }}>
          Gateway usado nos lançamentos, no chat e nas conversões. Sem ele, nenhuma mensagem sai.
          {saved?.source ? ` Configuração atual: ${saved.source}.` : ' Ainda não configurado.'}
        </p>
      </div>

      <form onSubmit={save} style={cardStyle} aria-label="Configuração do gateway de WhatsApp" noValidate>
        <label style={labelStyle} htmlFor={`${id}-provider`}>
          Tipo do gateway
          <select id={`${id}-provider`} style={inputStyle} value={provider} onChange={(e) => setProvider(e.target.value as Provider)}>
            <option value="evogo">EvoGo</option>
            <option value="evolution">Evolution API (v2)</option>
          </select>
          <span style={hintStyle}>
            {provider === 'evogo' ? 'A EvoGo só envia texto, e o token representa um único chip.' : 'A Evolution usa uma chave global e envia mídia.'}
          </span>
        </label>

        <label style={labelStyle} htmlFor={`${id}-url`}>
          URL
          <input id={`${id}-url`} type="url" inputMode="url" style={inputStyle} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://grupos_evogo:8080" autoComplete="off" aria-describedby={formError ? `${id}-err` : undefined} />
        </label>

        <label style={labelStyle} htmlFor={`${id}-token`}>
          {provider === 'evogo' ? 'Token da instância' : 'Chave global (apikey)'}
          <input id={`${id}-token`} type="password" style={inputStyle} value={token} onChange={(e) => setToken(e.target.value)} placeholder="Digite para trocar" autoComplete="new-password" aria-describedby={`${id}-token-hint`} />
          <span id={`${id}-token-hint`} style={hintStyle}>
            {saved?.hasToken ? `Token configurado ${saved.tokenLast4 ? `••••${saved.tokenLast4}` : '••••'}. Deixe em branco para manter.` : 'Nenhum token salvo.'}
          </span>
        </label>

        {provider === 'evogo' && (
          <label style={labelStyle} htmlFor={`${id}-chip`}>
            Chip vinculado ao token
            <select id={`${id}-chip`} style={inputStyle} value={instanceKey} onChange={(e) => setInstanceKey(e.target.value)}>
              <option value="">Nenhum (status do chip fica manual)</option>
              {instanceKey && !instances.some((i) => i.instanceKey === instanceKey) && <option value={instanceKey}>{instanceKey} (não cadastrado)</option>}
              {instances.map((i) => (
                <option key={i.instanceKey} value={i.instanceKey}>
                  {(i.name || i.instanceKey) + (i.phone ? ` · ${i.phone}` : '')}
                </option>
              ))}
            </select>
            <span style={hintStyle}>O chip que este token da EvoGo representa. Com ele, o status do chip vem do gateway.</span>
          </label>
        )}

        {formError && (
          <div id={`${id}-err`} role="alert" style={{ color: 'var(--accent-rose)', fontSize: '0.8rem' }}>{formError}</div>
        )}

        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
          <button type="submit" style={primaryBtn} disabled={saving}>
            {saving ? <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} aria-hidden="true" /> : <Save size={14} aria-hidden="true" />}
            {saving ? 'Salvando...' : 'Salvar'}
          </button>
        </div>
      </form>

      <section style={cardStyle} aria-labelledby={`${id}-brake`}>
        <h3 id={`${id}-brake`} style={{ margin: 0, fontSize: '0.95rem' }}>Freio global de envios</h3>
        {globalDisabled === null ? (
          <span style={hintStyle}>Estado indisponível.</span>
        ) : (
          <div style={{ fontSize: '0.85rem', color: globalDisabled ? 'var(--accent-amber)' : 'var(--accent-green)', fontWeight: 600 }}>
            {globalDisabled ? 'Ligado: nenhum envio sai (WHATSAPP_SENDS_DISABLED).' : 'Desligado: os envios estão liberados.'}
          </div>
        )}
        <span style={hintStyle}>Somente leitura. Para mudar, altere a variável WHATSAPP_SENDS_DISABLED no servidor.</span>
      </section>

      <section style={cardStyle} aria-labelledby={`${id}-test`}>
        <h3 id={`${id}-test`} style={{ margin: 0, fontSize: '0.95rem' }}>Testar conexão</h3>
        <span style={hintStyle}>Consulta o status dos chips no gateway já salvo. Não envia mensagem. Salve antes de testar mudanças.</span>
        <div>
          <button type="button" style={btnStyle} onClick={() => void test()} disabled={testing} aria-busy={testing}>
            {testing ? <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} aria-hidden="true" /> : <Plug size={14} aria-hidden="true" />}
            {testing ? 'Testando...' : 'Testar conexão'}
          </button>
        </div>
        <div role={testResult && !testResult.ok ? 'alert' : 'status'} aria-live="polite">
          {testResult && (
            <ul style={{ margin: 0, paddingLeft: '18px', fontSize: '0.8rem', color: testResult.ok ? 'var(--accent-green)' : 'var(--accent-amber)' }}>
              {testResult.lines.map((l, i) => <li key={i} style={i === 0 ? { fontWeight: 600 } : undefined}>{l}</li>)}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
