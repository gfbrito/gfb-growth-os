import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, ChevronDown, ChevronRight, ChevronUp, Loader2, Mail, MessageCircle, Save, Send, Server } from 'lucide-react';
import { Button } from './ui/Button';

/**
 * Painel admin — Avisos de novo lead (só OWNER).
 * Canais (EvoGo e SMTP), destinos por cliente e configuração por formulário do Meta Lead Ads.
 * Backend: backend/src/modules/notifications/leadNotify.admin.routes.ts
 */

const API = '/api/admin/lead-notify';

interface Channels {
  app: boolean;
  whatsapp: boolean;
  email: boolean;
}
interface FieldCfg {
  key: string;
  emoji?: string;
  label?: string;
  hidden?: boolean;
}
interface FormRow {
  id: string;
  name: string | null;
  pageName: string | null;
  status: string | null;
  leads: number;
  lastLeadAt: string | null;
  enabled: boolean;
  channels: Channels;
  fields: FieldCfg[];
}
interface ClientRow {
  id: string;
  name: string;
  tradeName: string | null;
  leadNotifyEnabled: boolean;
  leadNotifyWhatsapp: string | null;
  leadNotifyEmail: string | null;
  forms: FormRow[];
}
interface Settings {
  whatsapp: { url: string; hasToken: boolean; tokenLast4: string | null; ready: boolean };
  smtp: { host: string; port: number; secure: boolean; user: string; from: string; hasPass: boolean; ready: boolean };
}
interface SendResult {
  whatsapp: { sent: number; failed: number; skipped: string | null; error?: string };
  email: { sent: number; failed: number; skipped: string | null; error?: string };
}

// ---------------------------------------------------------------------------
// Estilos
// ---------------------------------------------------------------------------

const iconBtn: React.CSSProperties = { background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: 0, display: 'flex' };
const checkStyle: React.CSSProperties = { width: '16px', height: '16px', accentColor: 'var(--accent-green)', margin: 0 };
const spin: React.CSSProperties = { animation: 'spin 1s linear infinite' };

const Spinner = ({ size = 14 }: { size?: number }) => <Loader2 size={size} style={spin} />;

function Msg({ msg }: { msg: { ok: boolean; text: string } | null }) {
  if (!msg) return null;
  return <div style={{ fontSize: 'var(--fs-md)', color: msg.ok ? 'var(--accent-green)' : 'var(--accent-amber)', whiteSpace: 'pre-wrap' }}>{msg.text}</div>;
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`${API}${path}`, {
    ...init,
    headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
  });
  const d = await r.json().catch(() => null);
  if (!r.ok) throw new Error(d?.error || `Erro HTTP ${r.status}`);
  return d as T;
}
const errText = (e: unknown) => (e instanceof Error ? e.message : 'Erro de conexão com o servidor');

function describe(label: string, r: SendResult['whatsapp']): string {
  if (r.skipped) return `${label}: não enviado (${r.skipped})`;
  if (r.failed) return `${label}: ${r.sent} enviado(s), ${r.failed} falha(s)${r.error ? ` — ${r.error}` : ''}`;
  return `${label}: enviado`;
}

// Sugestões iguais às do backend (leadNotify.ts)
const humanizeQuestion = (k: string) => {
  const t = k.replace(/[?:]+$/, '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : t;
};
const EMOJI_HINTS: Array<[RegExp, string]> = [
  [/renda|sal[aá]rio|faturamento|or[cç]amento|investir|valor/i, '💰'],
  [/origem|vem|profiss|trabalh|ocupa/i, '💼'],
  [/carteira|cnpj|document/i, '📄'],
  [/im[oó]vel|casa|apartamento|moradia/i, '🏠'],
  [/civil|casad/i, '💍'],
  [/dependente|filho/i, '👨‍👩‍👧'],
  [/cidade|bairro|estado|regi[aã]o|endere/i, '📍'],
  [/idade|nascimento/i, '🎂'],
  [/quando|prazo|data|hor[aá]rio/i, '📅'],
  [/interesse|objetivo|procura/i, '🎯'],
];
const defaultEmoji = (k: string) => EMOJI_HINTS.find(([re]) => re.test(k))?.[1] ?? '▪️';

const fmtDate = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';

function Card({ title, icon, children, right }: { title: string; icon: React.ReactNode; children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <section className="glass-panel" style={{ padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <h3 style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 'var(--fs-lg)', fontWeight: 700, color: 'var(--white)', margin: 0 }}>
          {icon}
          {title}
        </h3>
        {right}
      </div>
      {children}
    </section>
  );
}

function StatusPill({ ok, okText, offText }: { ok: boolean; okText: string; offText: string }) {
  return (
    <span
      style={{
        fontSize: 'var(--fs-xs)', fontWeight: 700, padding: '3px 8px', borderRadius: '999px',
        color: ok ? 'var(--accent-green)' : 'var(--accent-amber)', background: ok ? 'rgba(16,185,129,0.12)' : 'var(--accent-amber-bg)',
      }}
    >
      {ok ? okText : offText}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Canais
// ---------------------------------------------------------------------------

function WhatsappCard({ s, onSaved }: { s: Settings['whatsapp']; onSaved: () => void }) {
  const [url, setUrl] = useState(s.url || 'http://grupos_evogo:8080');
  const [token, setToken] = useState('');
  const [number, setNumber] = useState('');
  const [busy, setBusy] = useState<'save' | 'test' | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const save = async () => {
    setBusy('save');
    setMsg(null);
    try {
      await api('/settings/whatsapp', { method: 'PUT', body: JSON.stringify({ url, token }) });
      setToken('');
      setMsg({ ok: true, text: 'Salvo.' });
      onSaved();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  };
  const test = async () => {
    setBusy('test');
    setMsg(null);
    try {
      const r = await api<{ status: { ok: boolean; detail: string }; sent?: boolean; error?: string }>('/settings/whatsapp/test', {
        method: 'POST',
        body: JSON.stringify({ number }),
      });
      const parts = [r.status.ok ? 'Instância respondeu.' : r.status.detail];
      if (number) parts.push(r.sent ? `Mensagem de teste enviada para ${number}.` : `Mensagem não enviada${r.error ? `: ${r.error}` : ''}.`);
      setMsg({ ok: r.status.ok && (!number || !!r.sent), text: parts.join('\n') });
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card title="WhatsApp (EvoGo)" icon={<MessageCircle size={16} />} right={<StatusPill ok={s.ready} okText="Configurado" offText="Não configurado" />}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 'var(--space-3)' }}>
        <label className="gfb-field">
          URL da EvoGo
          <input className="gfb-input" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://grupos_evogo:8080" />
        </label>
        <label className="gfb-field">
          Token da instância {s.hasToken && <span style={{ color: 'var(--text-dim)', fontWeight: 400 }}>(salvo: ••••{s.tokenLast4 ?? ''} — em branco mantém)</span>}
          <input className="gfb-input" style={{ fontFamily: 'var(--font-mono)' }} type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder={s.hasToken ? '••••••••' : 'token da instância'} />
        </label>
      </div>
      <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <Button type="button" variant="primary" onClick={save} disabled={!!busy}>{busy === 'save' ? <Spinner /> : <Save size={14} />}Salvar</Button>
        <input className="gfb-input" style={{ width: '200px' }} value={number} onChange={(e) => setNumber(e.target.value)} placeholder="Nº para teste (opcional)" />
        <Button type="button" onClick={test} disabled={!!busy || !s.ready}>{busy === 'test' ? <Spinner /> : <Send size={14} />}Testar</Button>
      </div>
      <Msg msg={msg} />
    </Card>
  );
}

function SmtpCard({ s, onSaved }: { s: Settings['smtp']; onSaved: () => void }) {
  const [f, setF] = useState({ host: s.host, port: String(s.port || 587), secure: s.secure, user: s.user, from: s.from, pass: '' });
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState<'save' | 'test' | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const set = (k: keyof typeof f, v: string | boolean) => setF((p) => ({ ...p, [k]: v }));

  const save = async () => {
    setBusy('save');
    setMsg(null);
    try {
      await api('/settings/smtp', { method: 'PUT', body: JSON.stringify({ ...f, port: Number(f.port) }) });
      set('pass', '');
      setMsg({ ok: true, text: 'Salvo.' });
      onSaved();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  };
  const test = async () => {
    setBusy('test');
    setMsg(null);
    try {
      const r = await api<{ sent: boolean; error?: string }>('/settings/smtp/test', { method: 'POST', body: JSON.stringify({ to }) });
      setMsg(r.sent ? { ok: true, text: `E-mail de teste enviado para ${to}.` } : { ok: false, text: `Falhou: ${r.error ?? 'erro desconhecido'}` });
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card title="E-mail (SMTP)" icon={<Mail size={16} />} right={<StatusPill ok={s.ready} okText="Configurado" offText={s.host ? (s.user && !s.hasPass ? 'Incompleto: falta a senha' : 'Incompleto') : 'Não configurado'} />}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 'var(--space-3)' }}>
        <label className="gfb-field">Servidor<input className="gfb-input" value={f.host} onChange={(e) => set('host', e.target.value)} placeholder="smtp.gmail.com" /></label>
        <label className="gfb-field">Porta<input className="gfb-input" value={f.port} onChange={(e) => set('port', e.target.value.replace(/\D/g, ''))} placeholder="587" /></label>
        <label className="gfb-field">Usuário<input className="gfb-input" value={f.user} onChange={(e) => set('user', e.target.value)} autoComplete="off" /></label>
        <label className="gfb-field">
          Senha {s.hasPass && <span style={{ color: 'var(--text-dim)', fontWeight: 400 }}>(salva — em branco mantém)</span>}
          <input className="gfb-input" type="password" autoComplete="new-password" value={f.pass} onChange={(e) => set('pass', e.target.value)} placeholder={s.hasPass ? '••••••••' : ''} />
        </label>
        <label className="gfb-field">Remetente<input className="gfb-input" value={f.from} onChange={(e) => set('from', e.target.value)} placeholder="GFB Digital <avisos@gfbdigital.com.br>" /></label>
        <label className="gfb-field" style={{ flexDirection: 'row', alignItems: 'center', gap: 'var(--space-2)', paddingTop: 'var(--space-5)' }}>
          <input type="checkbox" style={checkStyle} checked={f.secure} onChange={(e) => set('secure', e.target.checked)} />
          SSL direto (porta 465)
        </label>
      </div>
      <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <Button type="button" variant="primary" onClick={save} disabled={!!busy}>{busy === 'save' ? <Spinner /> : <Save size={14} />}Salvar</Button>
        <input className="gfb-input" style={{ width: '220px' }} value={to} onChange={(e) => setTo(e.target.value)} placeholder="E-mail para teste" />
        <Button type="button" onClick={test} disabled={!!busy || !s.ready || !to}>{busy === 'test' ? <Spinner /> : <Send size={14} />}Testar</Button>
      </div>
      <Msg msg={msg} />
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Formulário
// ---------------------------------------------------------------------------

function FormEditor({ client, form, onSaved }: { client: ClientRow; form: FormRow; onSaved: (f: FormRow) => void }) {
  const [enabled, setEnabled] = useState(form.enabled);
  const [channels, setChannels] = useState<Channels>(form.channels);
  const [fields, setFields] = useState<FieldCfg[]>(form.fields);
  const [questions, setQuestions] = useState<Array<{ key: string; sample: string | null }> | null>(null);
  const [preview, setPreview] = useState<{ text: string; real: boolean } | null>(null);
  const [busy, setBusy] = useState<'save' | 'test' | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const base = `/clients/${encodeURIComponent(client.id)}/forms/${encodeURIComponent(form.id)}`;

  useEffect(() => {
    let cancelled = false;
    api<{ questions: Array<{ key: string; sample: string | null }> }>(`${base}/questions`)
      .then((d) => { if (!cancelled) setQuestions(d.questions); })
      .catch((e) => { if (!cancelled) { setQuestions([]); setMsg({ ok: false, text: errText(e) }); } });
    return () => { cancelled = true; };
  }, [base]);

  // Linhas = configuradas (ordem salva) + perguntas do formulário ainda sem configuração
  const known = new Set(fields.map((f) => f.key));
  const rows: FieldCfg[] = [...fields, ...(questions || []).filter((q) => !known.has(q.key)).map((q) => ({ key: q.key }))];
  const sample = new Map((questions || []).map((q) => [q.key, q.sample]));
  const setRows = (next: FieldCfg[]) => setFields(next);
  const update = (i: number, patch: Partial<FieldCfg>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= rows.length) return;
    const next = [...rows];
    [next[i], next[j]] = [next[j], next[i]];
    setRows(next);
  };

  // Prévia ao vivo (com atraso curto para não chamar a cada tecla)
  const rowsKey = JSON.stringify(rows);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!questions) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      api<{ text: string; real: boolean }>(`${base}/preview`, { method: 'POST', body: rowsKey === '[]' ? '{"fields":[]}' : `{"fields":${rowsKey}}` })
        .then(setPreview)
        .catch(() => undefined);
    }, 350);
    return () => window.clearTimeout(timer.current);
  }, [base, rowsKey, questions]);

  const save = async () => {
    setBusy('save');
    setMsg(null);
    try {
      await api(base, { method: 'PUT', body: JSON.stringify({ enabled, channels, fields: rows }) });
      setFields(rows);
      setMsg({ ok: true, text: 'Formulário salvo.' });
      onSaved({ ...form, enabled, channels, fields: rows });
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  };
  const test = async () => {
    setBusy('test');
    setMsg(null);
    try {
      const r = await api<SendResult>(`${base}/test`, { method: 'POST', body: JSON.stringify({ channels, fields: rows }) });
      const ok = (r.whatsapp.sent > 0 || r.email.sent > 0) && !r.whatsapp.failed && !r.email.failed;
      setMsg({ ok, text: `${describe('WhatsApp', r.whatsapp)}\n${describe('E-mail', r.email)}` });
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 'var(--space-4)', padding: 'var(--space-3) 0 var(--space-1)' }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', minWidth: 0 }}>
        <div style={{ display: 'flex', gap: 'var(--space-4)', flexWrap: 'wrap', fontSize: 'var(--fs-md)', color: '#E2E8F0' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', cursor: 'pointer', fontWeight: 700 }}>
            <input type="checkbox" style={checkStyle} checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            Avisar leads deste formulário
          </label>
        </div>
        <div style={{ display: 'flex', gap: 'var(--space-4)', flexWrap: 'wrap', fontSize: 'var(--fs-md)', color: '#CBD5E1', opacity: enabled ? 1 : 0.45 }}>
          <span style={{ color: 'var(--text-muted)', fontWeight: 600 }}>Chega por:</span>
          {(['app', 'whatsapp', 'email'] as const).map((k) => (
            <label key={k} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', cursor: 'pointer' }}>
              <input type="checkbox" style={checkStyle} checked={channels[k]} disabled={!enabled} onChange={(e) => setChannels((p) => ({ ...p, [k]: e.target.checked }))} />
              {k === 'app' ? 'Painel (sino)' : k === 'whatsapp' ? 'WhatsApp' : 'E-mail'}
            </label>
          ))}
        </div>

        <div style={{ fontSize: 'var(--fs-sm)', fontWeight: 600, color: 'var(--text-muted)' }}>
          Perguntas — emoji, rótulo e ordem na mensagem (em branco = sugestão em cinza)
        </div>
        {!questions ? (
          <div style={{ fontSize: 'var(--fs-md)', color: 'var(--text-dim)' }}><Spinner size={14} /> Carregando perguntas…</div>
        ) : !rows.length ? (
          <div style={{ fontSize: 'var(--fs-md)', color: 'var(--text-dim)' }}>Nenhum lead baixado deste formulário ainda.</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
            {rows.map((r, i) => (
              <div key={r.key} style={{ display: 'grid', gridTemplateColumns: '16px 52px minmax(0,1fr) 68px', gap: 'var(--space-2)', alignItems: 'center', opacity: r.hidden ? 0.45 : 1 }}>
                <div style={{ display: 'flex', flexDirection: 'column' }}>
                  <Button type="button" variant="ghost" size="sm" iconOnly onClick={() => move(i, -1)} aria-label="Subir"><ChevronUp size={14} /></Button>
                  <Button type="button" variant="ghost" size="sm" iconOnly onClick={() => move(i, 1)} aria-label="Descer"><ChevronDown size={14} /></Button>
                </div>
                <input className="gfb-input" style={{ textAlign: 'center' }} value={r.emoji ?? ''} placeholder={defaultEmoji(r.key)} maxLength={16} onChange={(e) => update(i, { emoji: e.target.value })} aria-label="Emoji" />
                <div style={{ minWidth: 0 }}>
                  <input className="gfb-input" value={r.label ?? ''} placeholder={humanizeQuestion(r.key)} maxLength={80} onChange={(e) => update(i, { label: e.target.value })} aria-label="Rótulo" />
                  <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)', marginTop: '2px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={r.key}>
                    {sample.has(r.key) ? `ex.: ${sample.get(r.key) ?? '—'}` : 'não aparece nos leads recentes deste formulário'}
                  </div>
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-1)', fontSize: 'var(--fs-sm)', color: '#CBD5E1', cursor: 'pointer' }}>
                  <input type="checkbox" style={checkStyle} checked={!r.hidden} onChange={(e) => update(i, { hidden: !e.target.checked })} />
                  Mostrar
                </label>
              </div>
            ))}
          </div>
        )}

        <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
          <Button type="button" variant="primary" onClick={save} disabled={!!busy}>{busy === 'save' ? <Spinner /> : <Save size={14} />}Salvar formulário</Button>
          <Button type="button" onClick={test} disabled={!!busy}>{busy === 'test' ? <Spinner /> : <Send size={14} />}Enviar teste</Button>
        </div>
        <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)' }}>
          O teste manda o último lead deste formulário, marcado [TESTE], para os destinos do cliente, pelos canais marcados (sem salvar).
        </div>
        <Msg msg={msg} />
      </div>

      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 'var(--fs-sm)', fontWeight: 600, color: 'var(--text-muted)', marginBottom: '6px' }}>
          Prévia da mensagem {preview && !preview.real && <span style={{ color: 'var(--text-dim)', fontWeight: 400 }}>(exemplo, sem dados de lead real)</span>}
        </div>
        <pre
          style={{
            margin: 0, padding: '12px 14px', borderRadius: 'var(--radius-md)', background: '#0B141A', border: '1px solid rgba(255,255,255,0.08)',
            color: '#E9EDEF', fontSize: 'var(--fs-md)', lineHeight: 1.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontFamily: 'inherit',
          }}
        >
          {preview ? preview.text.replace(/\*([^*\n]+)\*/g, '$1') : '…'}
        </pre>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Cliente
// ---------------------------------------------------------------------------

function ClientCard({ client, onChange }: { client: ClientRow; onChange: (c: ClientRow) => void }) {
  const [open, setOpen] = useState(false);
  const [enabled, setEnabled] = useState(client.leadNotifyEnabled);
  const [whatsapp, setWhatsapp] = useState(client.leadNotifyWhatsapp ?? '');
  const [email, setEmail] = useState(client.leadNotifyEmail ?? '');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [openForm, setOpenForm] = useState<string | null>(null);
  const dirty = enabled !== client.leadNotifyEnabled || whatsapp !== (client.leadNotifyWhatsapp ?? '') || email !== (client.leadNotifyEmail ?? '');

  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api<{ client: Pick<ClientRow, 'leadNotifyEnabled' | 'leadNotifyWhatsapp' | 'leadNotifyEmail'> }>(`/clients/${encodeURIComponent(client.id)}`, {
        method: 'PUT',
        body: JSON.stringify({ enabled, whatsapp, email }),
      });
      setWhatsapp(r.client.leadNotifyWhatsapp ?? '');
      setEmail(r.client.leadNotifyEmail ?? '');
      onChange({ ...client, ...r.client });
      setMsg({ ok: true, text: 'Salvo.' });
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  };

  const activeForms = client.forms.filter((f) => f.enabled).length;

  return (
    <div className="glass-panel" style={{ padding: '14px 18px' }}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        style={{ ...iconBtn, width: '100%', justifyContent: 'space-between', gap: 'var(--space-3)', color: '#F1F5F9', fontFamily: 'inherit', flexWrap: 'wrap' }}
      >
        <span style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 'var(--fs-base)', fontWeight: 700, minWidth: 0 }}>
          {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{client.tradeName || client.name}</span>
        </span>
        <span style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' }}>
          {client.forms.length ? `${activeForms}/${client.forms.length} formulário(s) ativos` : 'sem formulários'}
          <StatusPill ok={client.leadNotifyEnabled} okText="Avisos ligados" offText="Desligado" />
        </span>
      </button>

      {open && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)', marginTop: '14px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 'var(--space-3)', alignItems: 'end' }}>
            <label className="gfb-field" style={{ flexDirection: 'row', alignItems: 'center', gap: 'var(--space-2)', color: '#E2E8F0', fontSize: 'var(--fs-md)' }}>
              <input type="checkbox" style={checkStyle} checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
              Receber avisos de novos leads
            </label>
            <label className="gfb-field">
              WhatsApp (com DDD; vários separados por vírgula)
              <input className="gfb-input" value={whatsapp} onChange={(e) => setWhatsapp(e.target.value)} placeholder="(64) 99999-0000" />
            </label>
            <label className="gfb-field">
              E-mail (vários separados por vírgula)
              <input className="gfb-input" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="vendas@empresa.com" />
            </label>
          </div>
          <div style={{ display: 'flex', gap: 'var(--space-3)', alignItems: 'center', flexWrap: 'wrap' }}>
            <Button type="button" variant="primary" onClick={save} disabled={busy || !dirty}>{busy ? <Spinner /> : <Save size={14} />}Salvar cliente</Button>
            <Msg msg={msg} />
          </div>

          <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: '10px' }}>
            <div style={{ fontSize: 'var(--fs-sm)', fontWeight: 600, color: 'var(--text-muted)', marginBottom: '6px' }}>Formulários do Meta Lead Ads</div>
            {!client.forms.length && (
              <div style={{ fontSize: 'var(--fs-md)', color: 'var(--text-dim)' }}>
                Nenhum formulário sincronizado. Eles aparecem aqui depois da sincronização de leads do Tráfego pago.
              </div>
            )}
            {client.forms.map((f) => (
              <div key={f.id} style={{ borderBottom: '1px dashed rgba(255,255,255,0.08)', padding: 'var(--space-2) 0' }}>
                <button
                  type="button"
                  onClick={() => setOpenForm((o) => (o === f.id ? null : f.id))}
                  aria-expanded={openForm === f.id}
                  style={{ ...iconBtn, width: '100%', justifyContent: 'space-between', gap: 'var(--space-3)', color: '#E2E8F0', fontFamily: 'inherit', flexWrap: 'wrap', textAlign: 'left' }}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 'var(--fs-base)', fontWeight: 600, minWidth: 0 }}>
                    {openForm === f.id ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{f.name || f.id}</span>
                  </span>
                  <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)', display: 'flex', gap: 'var(--space-3)', alignItems: 'center' }}>
                    {f.leads} lead(s) · último {fmtDate(f.lastLeadAt)}
                    <span style={{ color: f.enabled ? 'var(--accent-green)' : 'var(--text-dim)', fontWeight: 700 }}>
                      {f.enabled ? [f.channels.app && 'Painel', f.channels.whatsapp && 'WhatsApp', f.channels.email && 'E-mail'].filter(Boolean).join(' · ') || 'nenhum canal' : 'desativado'}
                    </span>
                  </span>
                </button>
                {openForm === f.id && (
                  <FormEditor client={client} form={f} onSaved={(nf) => onChange({ ...client, forms: client.forms.map((x) => (x.id === nf.id ? nf : x)) })} />
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Página
// ---------------------------------------------------------------------------

export function LeadNotifyAdmin() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [clients, setClients] = useState<ClientRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');

  const loadSettings = useCallback(() => {
    api<Settings>('/settings').then(setSettings).catch((e) => setError(errText(e)));
  }, []);
  useEffect(() => {
    loadSettings();
    api<{ clients: ClientRow[] }>('/clients').then((d) => setClients(d.clients)).catch((e) => setError(errText(e)));
  }, [loadSettings]);

  const shown = (clients || []).filter((c) => `${c.name} ${c.tradeName ?? ''}`.toLowerCase().includes(filter.trim().toLowerCase()));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)', maxWidth: '1100px', margin: '0 auto', width: '100%' }}>
      <div>
        <h2 style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 'var(--fs-xl)', fontWeight: 800, color: 'var(--white)', margin: 0 }}>
          <Bell size={20} /> Avisos de novos leads
        </h2>
        <p style={{ fontSize: 'var(--fs-md)', color: 'var(--text-muted)', margin: 'var(--space-1) 0 0' }}>
          Cada lead novo do Meta Lead Ads vira um aviso no painel, no WhatsApp e no e-mail do cliente. O lead chega na sincronização (a cada 30 min, das 7h às 23h).
        </p>
      </div>
      {error && <Msg msg={{ ok: false, text: error }} />}

      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 'var(--fs-md)', fontWeight: 700, color: 'var(--text-muted)' }}>
        <Server size={14} /> Canais de envio
      </div>
      {settings ? (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(420px, 1fr))', gap: 'var(--space-4)' }}>
          <WhatsappCard s={settings.whatsapp} onSaved={loadSettings} />
          <SmtpCard s={settings.smtp} onSaved={loadSettings} />
        </div>
      ) : (
        !error && <div style={{ color: 'var(--text-dim)', fontSize: 'var(--fs-base)' }}><Spinner /> Carregando…</div>
      )}

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-2)', flexWrap: 'wrap', marginTop: 'var(--space-2)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 'var(--fs-md)', fontWeight: 700, color: 'var(--text-muted)' }}>
          <Bell size={14} /> Clientes e formulários
        </div>
        <input className="gfb-input" style={{ width: '240px' }} value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Buscar cliente" />
      </div>
      {!clients ? (
        !error && <div style={{ color: 'var(--text-dim)', fontSize: 'var(--fs-base)' }}><Spinner /> Carregando…</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          {shown.map((c) => (
            <ClientCard key={c.id} client={c} onChange={(nc) => setClients((all) => (all || []).map((x) => (x.id === nc.id ? nc : x)))} />
          ))}
          {!shown.length && <div style={{ color: 'var(--text-dim)', fontSize: 'var(--fs-base)' }}>Nenhum cliente.</div>}
        </div>
      )}
    </div>
  );
}
