import { useCallback, useEffect, useId, useState } from 'react';
import { Copy, Link2, Send, X } from 'lucide-react';
import { Button } from '../ui/Button';
import { DialogBehavior } from '../ui/DialogBehavior';
import { confirmDialog } from '../ui/ConfirmDialog';
import { toast } from '../ui/Toast';
import { SECOES, type ReportConfig, type ReportTemplate, type SecaoKey } from './report.types';
import { SECAO_LABEL } from './AgencyNote';
import type { MonthOption } from './reportModel';

/** Item de GET/POST /api/reports/:clientId/links. `url` (com o token) só vem na resposta do POST. */
export interface ReportLink {
  id: string;
  mes: string | null;
  criado_em: string;
  expira_em: string | null;
  revogado: boolean;
  visualizacoes: number;
  ultima_visualizacao: string | null;
  url?: string;
}

/** Resposta de POST /api/reports/:clientId/enviar. */
export interface SendResult {
  enviados: string[];
  erros: string[];
}

type Envio = ReportConfig['envio'];

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, {
    credentials: 'same-origin',
    ...init,
    headers: { Accept: 'application/json', ...(init?.body ? { 'Content-Type': 'application/json' } : {}), ...(init?.headers ?? {}) },
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const raw = j?.error;
    throw new Error(typeof raw === 'string' ? raw : raw?.message || j?.message || `Erro ${r.status}.`);
  }
  return j as T;
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : 'Sem conexão com o servidor.');

const fmtDateTime = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }) : '—';

function absoluteUrl(u: string): string {
  return u.startsWith('/') ? `${window.location.origin}${u}` : u;
}

function splitList(s: string): string[] {
  return s.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
}

const sectionStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', paddingBottom: 'var(--space-5)', borderBottom: '1px solid var(--border-subtle)' };
const h3Style: React.CSSProperties = { margin: 0, fontSize: 'var(--fs-lg)', fontWeight: 700 };
const mutedP: React.CSSProperties = { margin: 0, fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' };

function Status({ loading, error, onRetry }: { loading: boolean; error: string | null; onRetry: () => void }) {
  if (loading) return <p role="status" style={mutedP}>Carregando…</p>;
  if (error)
    return (
      <div role="alert" style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center', flexWrap: 'wrap' }}>
        <span style={{ color: 'var(--accent-amber)', fontSize: 'var(--fs-md)' }}>{error}</span>
        <Button type="button" size="sm" onClick={onRetry}>Tentar de novo</Button>
      </div>
    );
  return null;
}

/* ------------------------------------------------------------------ */
/* Seções visíveis + envio automático (mesmo recurso: /config)          */
/* ------------------------------------------------------------------ */

function ConfigPanels({ clientId, months, currentMes, onChanged }: {
  clientId: string;
  months: MonthOption[];
  currentMes: string;
  onChanged: () => void;
}) {
  const ids = useId();
  const url = `/api/reports/${encodeURIComponent(clientId)}/config`;
  const [cfg, setCfg] = useState<ReportConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [secoes, setSecoes] = useState<SecaoKey[]>([]);
  const [envio, setEnvio] = useState<Envio | null>(null);
  const [zaps, setZaps] = useState('');
  const [emails, setEmails] = useState('');
  const [savingSec, setSavingSec] = useState(false);
  const [savingEnv, setSavingEnv] = useState(false);
  const [sendMes, setSendMes] = useState(() => months.find((m) => m.value < months[0].value)?.value ?? currentMes);
  const [sending, setSending] = useState(false);
  const [sendResult, setSendResult] = useState<SendResult | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [templates, setTemplates] = useState<ReportTemplate[] | null>(null);
  const [tplError, setTplError] = useState<string | null>(null);
  const [tplId, setTplId] = useState('');
  const [applying, setApplying] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    apiJson<ReportConfig>(url)
      .then((c) => {
        setCfg(c);
        setSecoes(c.secoes_visiveis);
        setEnvio(c.envio);
        setZaps(c.envio.whatsapp.join('\n'));
        setEmails(c.envio.emails.join('\n'));
      })
      .catch((e) => setError(errMsg(e)))
      .finally(() => setLoading(false));
  }, [url]);
  useEffect(load, [load]);

  const loadTemplates = useCallback(() => {
    setTplError(null);
    apiJson<ReportTemplate[] | { modelos?: ReportTemplate[]; templates?: ReportTemplate[] }>('/api/reports/templates')
      .then((r) => setTemplates(Array.isArray(r) ? r : (r.modelos ?? r.templates ?? [])))
      .catch((e) => setTplError(errMsg(e)));
  }, []);
  useEffect(loadTemplates, [loadTemplates]);

  const applyTemplate = async () => {
    const t = templates?.find((x) => x.id === tplId);
    if (!t) return;
    const msg = cfg?.layout
      ? `O layout atual deste cliente será substituído pelo modelo "${t.nome}".`
      : `O relatório deste cliente passa a usar o layout do modelo "${t.nome}".`;
    if (!(await confirmDialog({ title: 'Aplicar modelo?', message: msg, confirmLabel: 'Aplicar' }))) return;
    setApplying(true);
    try {
      await apiJson<unknown>(`/api/reports/${encodeURIComponent(clientId)}/aplicar-modelo`, { method: 'POST', body: JSON.stringify({ templateId: t.id }) });
      toast.success(`Modelo "${t.nome}" aplicado.`);
      load();
      onChanged();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setApplying(false);
    }
  };

  const resetLayout = async () => {
    if (!cfg) return;
    if (!(await confirmDialog({ title: 'Voltar ao relatório padrão?', message: 'O layout montado para este cliente será descartado e o relatório volta a mostrar as seções padrão.', confirmLabel: 'Voltar ao padrão' }))) return;
    setApplying(true);
    try {
      await put({ ...cfg, layout: null });
      toast.success('Relatório padrão restaurado.');
      onChanged();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setApplying(false);
    }
  };

  const put = async (next: ReportConfig) => {
    const saved = await apiJson<ReportConfig>(url, { method: 'PUT', body: JSON.stringify(next) });
    // Alguns PUTs podem não devolver a config; nesse caso fica o que enviamos.
    const c = saved && Array.isArray(saved.secoes_visiveis) ? saved : next;
    setCfg(c);
    return c;
  };

  const saveSections = async () => {
    if (!cfg) return;
    setSavingSec(true);
    try {
      const c = await put({ ...cfg, secoes_visiveis: SECOES.filter((s) => secoes.includes(s)) });
      setSecoes(c.secoes_visiveis);
      onChanged();
      toast.success('Seções salvas.');
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setSavingSec(false);
    }
  };

  const saveEnvio = async () => {
    if (!cfg || !envio) return;
    const whatsapp = splitList(zaps).map((n) => n.replace(/\D/g, ''));
    const mails = splitList(emails);
    if (whatsapp.some((n) => n.length < 10 || n.length > 15)) {
      toast.error('Confira os números de WhatsApp: use DDI + DDD + número, só dígitos (ex.: 5511999998888).');
      return;
    }
    if (mails.some((m) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(m))) {
      toast.error('Há um e-mail inválido na lista.');
      return;
    }
    if (envio.ativo && envio.canais.length === 0) {
      toast.error('Escolha ao menos um canal (WhatsApp ou e-mail) para ativar o envio.');
      return;
    }
    setSavingEnv(true);
    try {
      const c = await put({ ...cfg, envio: { ...envio, whatsapp, emails: mails } });
      setEnvio(c.envio);
      setZaps(c.envio.whatsapp.join('\n'));
      setEmails(c.envio.emails.join('\n'));
      toast.success('Envio automático salvo.');
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setSavingEnv(false);
    }
  };

  const sendNow = async () => {
    if (!(await confirmDialog({ title: 'Enviar agora?', message: `Enviar o relatório de ${months.find((m) => m.value === sendMes)?.label ?? sendMes} para os destinos salvos?`, confirmLabel: 'Enviar' }))) return;
    setSending(true);
    setSendResult(null);
    setSendError(null);
    try {
      // 422 = nada saiu; o corpo traz { enviados: [], erros: [...] } com o motivo de cada canal
      const r = await fetch(`/api/reports/${encodeURIComponent(clientId)}/enviar`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ mes: sendMes }),
      });
      const j = await r.json().catch(() => ({}));
      if (Array.isArray(j?.enviados) && Array.isArray(j?.erros)) {
        setSendResult({ ...(j as SendResult), erros: j.erros.length || j.enviados.length ? j.erros : ['Nenhum destino recebeu o relatório.'] });
      } else if (!r.ok) {
        const raw = j?.error;
        setSendError(typeof raw === 'string' ? raw : raw?.message || 'Não foi possível enviar o relatório.');
      } else {
        setSendError('Resposta inesperada do servidor.');
      }
    } catch (e) {
      setSendError(errMsg(e));
    } finally {
      setSending(false);
    }
  };

  const toggleCanal = (c: 'whatsapp' | 'email', on: boolean) =>
    setEnvio((e) => (e ? { ...e, canais: on ? [...e.canais.filter((x) => x !== c), c] : e.canais.filter((x) => x !== c) } : e));

  return (
    <>
      <section style={sectionStyle} aria-labelledby={`${ids}-tpl`}>
        <h3 id={`${ids}-tpl`} style={h3Style}>Layout</h3>
        <Status loading={loading} error={error} onRetry={load} />
        {cfg && (
          <p style={mutedP}>
            {cfg.layout
              ? `Este cliente usa um layout montado (${cfg.layout.blocos.length} blocos). As seções visíveis abaixo só valem para o relatório padrão.`
              : 'Este cliente usa o relatório padrão por seções.'}
          </p>
        )}
        {tplError && <p role="alert" style={{ ...mutedP, color: 'var(--accent-amber)' }}>Modelos: {tplError}</p>}
        {templates && templates.length === 0 && <p style={mutedP}>Nenhum modelo de relatório criado na agência ainda.</p>}
        {templates && templates.length > 0 && (
          <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <div className="gfb-field">
              <label htmlFor={`${ids}-tplsel`} className="gfb-field__label">Aplicar um modelo</label>
              <select id={`${ids}-tplsel`} value={tplId} onChange={(e) => setTplId(e.target.value)}>
                <option value="">Escolha um modelo…</option>
                {templates.map((t) => <option key={t.id} value={t.id}>{t.nome}</option>)}
              </select>
            </div>
            <Button type="button" onClick={applyTemplate} disabled={!tplId || applying || !cfg}>{applying ? 'Aplicando…' : 'Aplicar modelo'}</Button>
          </div>
        )}
        {cfg?.layout && (
          <div>
            <Button type="button" variant="ghost" onClick={resetLayout} disabled={applying}>Voltar ao relatório padrão</Button>
          </div>
        )}
      </section>

      <section style={sectionStyle} aria-labelledby={`${ids}-sec`}>
        <h3 id={`${ids}-sec`} style={h3Style}>Seções visíveis</h3>
        <p style={mutedP}>O que aparece para o cliente, no PDF e no link público. Seção sem dado no mês já fica de fora sozinha.</p>
        <Status loading={loading} error={error} onRetry={load} />
        {cfg && (
          <>
            <fieldset style={{ border: 0, padding: 0, margin: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 'var(--space-2)' }}>
              <legend className="sr-only">Seções do relatório</legend>
              {SECOES.map((s) => (
                <label key={s} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', minHeight: 32, fontSize: 'var(--fs-md)' }}>
                  <input
                    type="checkbox"
                    checked={secoes.includes(s)}
                    onChange={(e) => setSecoes((cur) => (e.target.checked ? [...cur, s] : cur.filter((x) => x !== s)))}
                  />
                  {SECAO_LABEL[s]}
                </label>
              ))}
            </fieldset>
            {secoes.length === 0 && <p role="status" style={{ ...mutedP, color: 'var(--accent-amber)' }}>Nenhuma seção marcada: o relatório ficará vazio.</p>}
            <div>
              <Button type="button" variant="primary" onClick={saveSections} disabled={savingSec}>{savingSec ? 'Salvando…' : 'Salvar seções'}</Button>
            </div>
          </>
        )}
      </section>

      <section style={sectionStyle} aria-labelledby={`${ids}-env`}>
        <h3 id={`${ids}-env`} style={h3Style}>Envio automático</h3>
        <p style={mutedP}>
          Todo mês, no dia e hora escolhidos (horário de Brasília), enviamos o relatório do mês anterior com os principais números e o link público.
        </p>
        <Status loading={loading} error={error} onRetry={load} />
        {envio && (
          <>
            <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 'var(--fs-md)', fontWeight: 600 }}>
              <input type="checkbox" checked={envio.ativo} onChange={(e) => setEnvio({ ...envio, ativo: e.target.checked })} />
              Enviar automaticamente todo mês
            </label>
            <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
              <div className="gfb-field">
                <label htmlFor={`${ids}-dia`} className="gfb-field__label">Dia do mês</label>
                <select id={`${ids}-dia`} value={envio.dia} onChange={(e) => setEnvio({ ...envio, dia: Number(e.target.value) })}>
                  {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => <option key={d} value={d}>{d}</option>)}
                </select>
              </div>
              <div className="gfb-field">
                <label htmlFor={`${ids}-hora`} className="gfb-field__label">Hora</label>
                <select id={`${ids}-hora`} value={envio.hora} onChange={(e) => setEnvio({ ...envio, hora: Number(e.target.value) })}>
                  {Array.from({ length: 24 }, (_, i) => i).map((h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}
                </select>
              </div>
            </div>
            <fieldset style={{ border: 0, padding: 0, margin: 0, display: 'flex', gap: 'var(--space-4)', flexWrap: 'wrap' }}>
              <legend className="gfb-field__label" style={{ marginBottom: 'var(--space-1)' }}>Canais</legend>
              <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                <input type="checkbox" checked={envio.canais.includes('whatsapp')} onChange={(e) => toggleCanal('whatsapp', e.target.checked)} /> WhatsApp
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                <input type="checkbox" checked={envio.canais.includes('email')} onChange={(e) => toggleCanal('email', e.target.checked)} /> E-mail
              </label>
            </fieldset>
            <div className="gfb-field">
              <label htmlFor={`${ids}-zap`} className="gfb-field__label">Números de WhatsApp (um por linha)</label>
              <textarea id={`${ids}-zap`} className="gfb-input" rows={3} value={zaps} onChange={(e) => setZaps(e.target.value)} aria-describedby={`${ids}-zap-h`} placeholder="5511999998888" />
              <p id={`${ids}-zap-h`} className="gfb-field__hint">Com DDI e DDD, só números.</p>
            </div>
            <div className="gfb-field">
              <label htmlFor={`${ids}-mail`} className="gfb-field__label">E-mails (um por linha)</label>
              <textarea id={`${ids}-mail`} className="gfb-input" rows={3} value={emails} onChange={(e) => setEmails(e.target.value)} placeholder="contato@cliente.com.br" />
            </div>
            {envio.ultimo_envio_mes && (
              <p style={mutedP}>Último envio automático: relatório de {months.find((m) => m.value === envio.ultimo_envio_mes)?.label ?? envio.ultimo_envio_mes}.</p>
            )}
            <div>
              <Button type="button" variant="primary" onClick={saveEnvio} disabled={savingEnv}>{savingEnv ? 'Salvando…' : 'Salvar envio automático'}</Button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', marginTop: 'var(--space-2)' }}>
              <p style={{ margin: 0, fontWeight: 600, fontSize: 'var(--fs-md)' }}>Enviar agora</p>
              <p style={mutedP}>Usa os canais e destinos salvos acima (salve antes, se mudou algo).</p>
              <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'flex-end', flexWrap: 'wrap' }}>
                <div className="gfb-field">
                  <label htmlFor={`${ids}-smes`} className="gfb-field__label">Mês do relatório</label>
                  <select id={`${ids}-smes`} value={sendMes} onChange={(e) => setSendMes(e.target.value)}>
                    {months.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                  </select>
                </div>
                <Button type="button" onClick={sendNow} disabled={sending || cfg?.envio.canais.length === 0}>
                  <Send size={14} aria-hidden="true" /> {sending ? 'Enviando…' : 'Enviar agora'}
                </Button>
              </div>
              {cfg?.envio.canais.length === 0 && <p style={mutedP}>Escolha e salve ao menos um canal para poder enviar.</p>}
              <div aria-live="polite">
                {sendError && <p role="alert" style={{ margin: 0, color: 'var(--accent-amber)', fontSize: 'var(--fs-md)' }}>{sendError}</p>}
                {sendResult && (
                  <div style={{ fontSize: 'var(--fs-md)', display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' }}>
                    {sendResult.enviados.length > 0 ? (
                      <p style={{ margin: 0, color: 'var(--accent-green)' }}>Enviado para: {sendResult.enviados.join(', ')}.</p>
                    ) : (
                      <p style={{ margin: 0 }}>Nada foi enviado.</p>
                    )}
                    {sendResult.erros.length > 0 && (
                      <ul style={{ margin: 0, paddingLeft: 'var(--space-5)', color: 'var(--accent-amber)' }}>
                        {sendResult.erros.map((e, i) => <li key={i}>{e}</li>)}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </section>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Links públicos                                                       */
/* ------------------------------------------------------------------ */

function LinksPanel({ clientId, months }: { clientId: string; months: MonthOption[] }) {
  const ids = useId();
  const base = `/api/reports/${encodeURIComponent(clientId)}/links`;
  const [links, setLinks] = useState<ReportLink[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const closed = months.slice(1); // meses já fechados
  const [modo, setModo] = useState<'ultimo' | 'fixo'>('ultimo');
  const [mesFixo, setMesFixo] = useState(closed[0]?.value ?? months[0].value);
  const [expira, setExpira] = useState<string>('');
  const [creating, setCreating] = useState(false);
  const [fresh, setFresh] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    apiJson<ReportLink[] | { links: ReportLink[] }>(base)
      .then((r) => setLinks(Array.isArray(r) ? r : r.links ?? []))
      .catch((e) => setError(errMsg(e)))
      .finally(() => setLoading(false));
  }, [base]);
  useEffect(load, [load]);

  const copy = async (u: string) => {
    try {
      await navigator.clipboard.writeText(u);
      toast.success('Link copiado.');
    } catch {
      toast.error('Não deu para copiar automaticamente. Selecione o link e copie.');
    }
  };

  const create = async () => {
    setCreating(true);
    setFresh(null);
    try {
      const body = { mes: modo === 'fixo' ? mesFixo : null, expira_dias: expira ? Number(expira) : null };
      const l = await apiJson<ReportLink>(base, { method: 'POST', body: JSON.stringify(body) });
      if (l.url) setFresh(absoluteUrl(l.url));
      load();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setCreating(false);
    }
  };

  const revoke = async (l: ReportLink) => {
    if (!(await confirmDialog({ title: 'Revogar link?', message: 'Quem tiver este link deixa de ver o relatório. Não dá para desfazer.', confirmLabel: 'Revogar', tone: 'danger' }))) return;
    try {
      await apiJson<unknown>(`${base}/${encodeURIComponent(l.id)}`, { method: 'DELETE' });
      toast.success('Link revogado.');
      load();
    } catch (e) {
      toast.error(errMsg(e));
    }
  };

  const mesLabel = (m: string | null) => (m ? months.find((x) => x.value === m)?.label ?? m : 'Sempre o último mês fechado');
  const expired = (l: ReportLink) => !!l.expira_em && new Date(l.expira_em).getTime() < Date.now();

  return (
    <section style={sectionStyle} aria-labelledby={`${ids}-h`}>
      <h3 id={`${ids}-h`} style={h3Style}>Links públicos</h3>
      <p style={mutedP}>Quem tiver o link vê o relatório sem login, só leitura. Visualizações da equipe logada não contam.</p>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
        <fieldset style={{ border: 0, padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' }}>
          <legend className="gfb-field__label">Mês mostrado pelo link</legend>
          <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
            <input type="radio" name={`${ids}-modo`} checked={modo === 'ultimo'} onChange={() => setModo('ultimo')} />
            Sempre o último mês fechado (o link se atualiza sozinho)
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
            <input type="radio" name={`${ids}-modo`} checked={modo === 'fixo'} onChange={() => setModo('fixo')} />
            Um mês fixo:
            <select aria-label="Mês fixo do link" value={mesFixo} disabled={modo !== 'fixo'} onChange={(e) => setMesFixo(e.target.value)}>
              {months.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
            </select>
          </label>
        </fieldset>
        <div className="gfb-field">
          <label htmlFor={`${ids}-exp`} className="gfb-field__label">Expira em</label>
          <select id={`${ids}-exp`} value={expira} onChange={(e) => setExpira(e.target.value)}>
            <option value="">Não expira (até revogar)</option>
            <option value="7">7 dias</option>
            <option value="30">30 dias</option>
            <option value="90">90 dias</option>
            <option value="365">1 ano</option>
          </select>
        </div>
        <div>
          <Button type="button" variant="primary" onClick={create} disabled={creating}>
            <Link2 size={14} aria-hidden="true" /> {creating ? 'Criando…' : 'Criar link'}
          </Button>
        </div>
      </div>

      {fresh && (
        <div role="status" className="o-card" style={{ padding: 'var(--space-3)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', border: '1px solid var(--accent-green)' }}>
          <p style={{ margin: 0, fontWeight: 700, fontSize: 'var(--fs-md)' }}>Link criado. Copie agora: ele só aparece esta vez.</p>
          <p style={mutedP}>Por segurança guardamos só uma impressão digital do link. Se perder, revogue e crie outro.</p>
          <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
            <input className="gfb-input" readOnly value={fresh} aria-label="Link público criado" onFocus={(e) => e.currentTarget.select()} style={{ flex: '1 1 240px' }} />
            <Button type="button" onClick={() => copy(fresh)}><Copy size={14} aria-hidden="true" /> Copiar</Button>
          </div>
        </div>
      )}

      <Status loading={loading} error={error} onRetry={load} />
      {links && links.length === 0 && <p style={mutedP}>Nenhum link criado ainda.</p>}
      {links && links.length > 0 && (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          {links.map((l) => {
            const inactive = l.revogado || expired(l);
            return (
              <li key={l.id} className="o-card" style={{ padding: 'var(--space-3)', display: 'flex', justifyContent: 'space-between', gap: 'var(--space-3)', flexWrap: 'wrap', opacity: inactive ? 0.65 : 1 }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 'var(--fs-sm)' }}>
                  <strong style={{ fontSize: 'var(--fs-md)' }}>{mesLabel(l.mes)}</strong>
                  <span>
                    {l.revogado ? 'Revogado' : expired(l) ? 'Expirado' : 'Ativo'} · criado em {fmtDateTime(l.criado_em)}
                    {l.expira_em ? ` · ${expired(l) ? 'expirou' : 'expira'} em ${fmtDateTime(l.expira_em)}` : ' · sem expiração'}
                  </span>
                  <span className="o-muted">
                    {l.visualizacoes === 1 ? '1 visualização' : `${l.visualizacoes} visualizações`}
                    {l.ultima_visualizacao ? ` · última em ${fmtDateTime(l.ultima_visualizacao)}` : ''}
                  </span>
                </div>
                {!l.revogado && (
                  <div style={{ alignSelf: 'center' }}>
                    <Button type="button" size="sm" variant="danger" onClick={() => revoke(l)}>Revogar</Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/**
 * Gaveta de configurações do relatório (só para quem pode editar): seções visíveis, links públicos e envio automático.
 */
export function ReportSettings({ clientId, clientName, months, currentMes, onClose, onChanged }: {
  clientId: string;
  clientName: string;
  months: MonthOption[];
  currentMes: string;
  onClose: () => void;
  /** Seções ou layout mudaram: recarregar o relatório. */
  onChanged: () => void;
}) {
  const titleId = useId();
  return (
    <div className="gfb-drawer-backdrop no-print" onClick={onClose}>
      <DialogBehavior targetId="dlg-report-settings" onClose={onClose} />
      <div
        id="dlg-report-settings"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 560,
          height: '100%',
          background: 'var(--bg-surface, #0B1120)',
          borderLeft: '1px solid var(--border-subtle)',
          display: 'flex',
          flexDirection: 'column',
          boxShadow: '-10px 0 40px rgba(0, 0, 0, 0.6)',
        }}
      >
        <div style={{ padding: 'var(--space-5)', borderBottom: '1px solid var(--border-subtle)', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 'var(--space-3)' }}>
          <div>
            <h2 id={titleId} style={{ margin: 0, fontSize: 'var(--fs-xl)', fontWeight: 800 }}>Configurar relatório</h2>
            {clientName && <p style={mutedP}>{clientName}</p>}
          </div>
          <Button type="button" size="sm" variant="ghost" onClick={onClose} aria-label="Fechar configurações">
            <X size={16} aria-hidden="true" />
          </Button>
        </div>
        <div style={{ padding: 'var(--space-5)', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
          <ConfigPanels clientId={clientId} months={months} currentMes={currentMes} onChanged={onChanged} />
          <LinksPanel clientId={clientId} months={months} />
        </div>
      </div>
    </div>
  );
}
