import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Check, Copy, Loader2, Plus, Radio } from 'lucide-react';
import { Button } from './ui/Button';

/**
 * Pixel do site do cliente (ClientPixel): dataset, token da API de Conversões (só mascarado),
 * código de teste e o snippet pronto para colar no <head> do site. Só OWNER/ADMIN (o backend recusa os demais).
 */
interface PixelDto {
  id: string;
  pixelId: string;
  pixelKey: string;
  capiTokenMasked: string | null;
  testCode: string | null;
  testCodeActive: boolean;
  isActive: boolean;
  /** Ausente em servidor antigo: tratado como ligado (comportamento anterior) */
  firePageView?: boolean;
  snippetTag: string;
  lastEventAt: string | null;
  events24h: number;
}

interface FormState {
  pixelId: string;
  capiToken: string;
  testCode: string;
  firePageView: boolean;
}

const EMPTY: FormState = { pixelId: '', capiToken: '', testCode: '', firePageView: true };

const box: React.CSSProperties = {
  background: 'rgba(255,255,255,0.02)',
  border: '1px solid rgba(255,255,255,0.08)',
  borderRadius: 'var(--radius-md)',
  padding: 'var(--space-4)',
  marginBottom: 'var(--space-3)',
};

function fmtDate(iso: string | null): string {
  if (!iso) return 'nenhum evento ainda';
  return new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
}

export function ClientPixelsPanel({ clientId }: { clientId: string }) {
  const [pixels, setPixels] = useState<PixelDto[]>([]);
  const [ingestOpen, setIngestOpen] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  const base = `/api/clients/${encodeURIComponent(clientId)}/pixels`;

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(base);
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || `Erro ao carregar os pixels (HTTP ${res.status})`);
      setPixels(data.pixels || []);
      setIngestOpen(Boolean(data.ingestOpen));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [base]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (body: Record<string, unknown>, id: string | null) => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(id ? `${base}/${encodeURIComponent(id)}` : base, {
        method: id ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || `Erro ao salvar (HTTP ${res.status})`);
      setEditing(null);
      setForm(EMPTY);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const submit = () => {
    const body = { pixelId: form.pixelId, capiToken: form.capiToken, testCode: form.testCode, firePageView: form.firePageView };
    if (editing === 'new') void save(body, null);
    else if (editing) void save(body, editing);
  };

  const copy = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied(null), 2000);
    } catch {
      setError('Não foi possível copiar. Selecione o texto e copie manualmente.');
    }
  };

  const formView = (
    <div style={box}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 220px), 1fr))', gap: 'var(--space-3)' }}>
        <div>
          <label htmlFor="clientpixe-1" className="gfb-field__label">Id do pixel (conjunto de dados)</label>
          <input id="clientpixe-1" className="gfb-input" value={form.pixelId} inputMode="numeric" placeholder="123456789012345" onChange={(e) => setForm({ ...form, pixelId: e.target.value })} />
        </div>
        <div>
          <label htmlFor="clientpixe-2" className="gfb-field__label">Token da API de Conversões</label>
          <input id="clientpixe-2"
            className="gfb-input"
            type="password"
            autoComplete="off"
            value={form.capiToken}
            placeholder={editing === 'new' ? 'EAAx...' : 'Deixe em branco para manter o atual'}
            onChange={(e) => setForm({ ...form, capiToken: e.target.value })}
          />
        </div>
        <div>
          <label htmlFor="clientpixe-3" className="gfb-field__label">Código de teste (opcional)</label>
          <input id="clientpixe-3" className="gfb-input" value={form.testCode} placeholder="TEST12345" onChange={(e) => setForm({ ...form, testCode: e.target.value })} />
        </div>
      </div>
      <div style={{ marginTop: 'var(--space-3)' }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 'var(--fs-md)', color: '#E2E8F0', cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={form.firePageView}
            onChange={(e) => setForm({ ...form, firePageView: e.target.checked })}
          />
          Disparar PageView (desligue se o site já tem o pixel base)
        </label>
        <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)', margin: 'var(--space-1) 0 0 var(--space-6)' }}>
          A mudança leva até 1 hora para valer nos sites que já carregaram o snippet.
        </div>
      </div>
      <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)', marginTop: 'var(--space-2)' }}>
        O código de teste faz TODOS os eventos entrarem como teste no Gerenciador de Eventos. Apague depois de conferir.
      </div>
      <div style={{ display: 'flex', gap: 'var(--space-2)', marginTop: 'var(--space-3)' }}>
        <Button variant="primary" type="button" disabled={saving} onClick={submit}>
          {saving ? <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <Check size={14} />}
          Salvar pixel
        </Button>
        <Button type="button" disabled={saving} onClick={() => { setEditing(null); setForm(EMPTY); }}>
          Cancelar
        </Button>
      </div>
    </div>
  );

  return (
    <div style={{ marginBottom: 'var(--space-7)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', marginBottom: '6px' }}>
        <div style={{ width: 28, height: 28, borderRadius: 'var(--radius-sm)', background: 'rgba(16,185,129,0.1)', border: '1px solid rgba(16,185,129,0.2)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--accent-green)' }}>
          <Radio size={14} />
        </div>
        <h3 style={{ fontSize: 'var(--fs-lg)', fontWeight: 700, color: '#F1F5F9', margin: 0 }}>Pixel do site e API de Conversões</h3>
      </div>
      <p style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-dim)', margin: '0 0 16px 38px' }}>
        Cadastre o pixel do site do cliente e cole o snippet no &lt;head&gt; das páginas. Os eventos do navegador vão também pelo servidor (com deduplicação); a compra chega pelo webhook da plataforma de venda.
      </p>
      <div style={{ marginLeft: '38px' }}>
        {!ingestOpen && (
          <div style={{ ...box, borderColor: 'rgba(234,179,8,0.35)', color: '#EAB308', fontSize: 'var(--fs-md)', display: 'flex', gap: 'var(--space-2)' }}>
            <AlertTriangle size={16} style={{ flexShrink: 0 }} />
            A coleta pública está fechada neste servidor (grupo &quot;tracking&quot; fora de PUBLIC_INGEST_ENABLED). O snippet não carrega até ela ser aberta.
          </div>
        )}
        {error && <div style={{ ...box, borderColor: 'rgba(244,63,94,0.4)', color: '#F43F5E', fontSize: 'var(--fs-md)' }}>{error}</div>}
        {loading ? (
          <div style={{ color: 'var(--text-dim)', fontSize: 'var(--fs-md)' }}>Carregando pixels...</div>
        ) : (
          <>
            {pixels.length === 0 && editing !== 'new' && <div style={{ color: 'var(--text-dim)', fontSize: 'var(--fs-md)', marginBottom: 'var(--space-3)' }}>Nenhum pixel cadastrado.</div>}
            {pixels.map((p) =>
              editing === p.id ? (
                <div key={p.id}>{formView}</div>
              ) : (
                <div key={p.id} style={{ ...box, opacity: p.isActive ? 1 : 0.6 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
                    <div style={{ color: '#F1F5F9', fontWeight: 600, fontSize: 'var(--fs-base)' }}>
                      Pixel {p.pixelId} {!p.isActive && <span style={{ color: '#94A3B8', fontWeight: 400 }}>(inativo)</span>}
                    </div>
                    <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
                      <Button size="sm" type="button" onClick={() => { setEditing(p.id); setForm({ pixelId: p.pixelId, capiToken: '', testCode: p.testCode || '', firePageView: p.firePageView !== false }); }}>
                        Editar
                      </Button>
                      <Button size="sm" type="button" disabled={saving} onClick={() => void save({ isActive: !p.isActive }, p.id)}>
                        {p.isActive ? 'Desativar' : 'Ativar'}
                      </Button>
                    </div>
                  </div>
                  <div style={{ fontSize: 'var(--fs-sm)', color: '#94A3B8', marginTop: '6px', lineHeight: 1.6 }}>
                    Token: {p.capiTokenMasked || 'não cadastrado'} · Último evento: {fmtDate(p.lastEventAt)} · Últimas 24 h: {p.events24h}
                  </div>
                  {p.testCodeActive && (
                    <div style={{ marginTop: 'var(--space-2)', fontSize: 'var(--fs-sm)', color: '#EAB308', display: 'flex', gap: 'var(--space-2)', alignItems: 'center' }}>
                      <AlertTriangle size={14} /> Código de teste {p.testCode} ativo: os eventos entram como teste e não otimizam campanhas.
                    </div>
                  )}
                  <div style={{ marginTop: '10px', display: 'flex', gap: 'var(--space-2)', alignItems: 'stretch' }}>
                    <code className="gfb-input" style={{ flex: 1, fontFamily: 'var(--font-mono)', fontSize: 'var(--fs-sm)', overflowX: 'auto', whiteSpace: 'nowrap' }}>{p.snippetTag}</code>
                    <Button variant="primary" size="sm" type="button" onClick={() => void copy(p.snippetTag, p.id)}>
                      {copied === p.id ? <Check size={14} /> : <Copy size={14} />}
                      {copied === p.id ? 'Copiado' : 'Copiar snippet'}
                    </Button>
                  </div>
                </div>
              )
            )}
            {editing === 'new' ? (
              formView
            ) : (
              <Button type="button" onClick={() => { setEditing('new'); setForm(EMPTY); }}>
                <Plus size={14} /> Adicionar pixel
              </Button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
