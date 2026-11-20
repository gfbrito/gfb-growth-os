import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { Send, RefreshCw, AlertCircle } from 'lucide-react';
import { toast } from '../ui/Toast';
import { confirmDialog } from '../ui/ConfirmDialog';

/**
 * Mensagens em massa do CRM (sub-aba "Mensagens em Massa").
 * Prévia no servidor (contagem sem opt-out, sem telefone inválido e sem repetido; bloqueios e avisos),
 * confirmação, e histórico com os números reais da fila do WhatsApp. Polling leve enquanto há campanha na
 * fila, pausado com a aba oculta. Nada aqui diz "enviado" sem o servidor dizer.
 */

interface Preview {
  matched: number;
  eligible: number;
  excludedOptOut: number;
  excludedInvalid: number;
  excludedDuplicate: number;
  maxRecipients: number;
  clientDailyRemaining: number;
  chipDailyRemaining: number | null;
  chip: { instanceKey: string; name: string; status: string } | null;
  willQueue: boolean;
  notSentReason: string | null;
  blockers: string[];
  warnings: string[];
  estimatedMinutes: number;
  sampleText: string | null;
  canSend: boolean;
}

type BroadcastState = 'QUEUED' | 'SENDING' | 'SENT' | 'PARTIAL' | 'FAILED' | 'NOT_SENT';

interface Broadcast {
  id: string;
  createdAt: string;
  message: string;
  filters: { temperatures?: string[]; stages?: string[]; origin?: string | null; tags?: string[] };
  instanceKey: string | null;
  matchedCount: number;
  excludedOptOut: number;
  excludedInvalid: number;
  excludedDuplicate: number;
  notSentReason: string | null;
  author: { id: string; name: string | null } | null;
  counts: { queued: number; sent: number; failed: number; notSent: number; total: number };
  status: BroadcastState;
  statusLabel: string;
  reasons: Array<{ status: string; reason: string | null; count: number }>;
}

const POLL_MS = 5_000;
const DEFAULT_MESSAGE = '{Olá|Oi}, {nome}! ';

const TEMP_LABELS: Record<string, string> = { HOT: 'Quentes', WARM: 'Mornos', COLD: 'Frios', INACTIVE: 'Inativos' };
const STAGE_LABELS: Record<string, string> = { LEAD: 'Leads', BUYER: 'Compradores', RECURRING: 'Recorrentes', VIP: 'VIPs' };
const ORIGIN_LABELS: Record<string, string> = { ORGANIC: 'Orgânico', ADS: 'Anúncios', INDICATION: 'Indicação', IMPORT: 'Importação', MANUAL: 'Manual' };

const STATE_COLORS: Record<BroadcastState, string> = {
  QUEUED: 'var(--accent-cyan)',
  SENDING: 'var(--accent-cyan)',
  SENT: 'var(--accent-green)',
  PARTIAL: 'var(--accent-amber)',
  FAILED: 'var(--accent-rose)',
  NOT_SENT: 'var(--accent-amber)',
};

const selectStyle: CSSProperties = {
  width: '100%', background: 'rgba(255, 255, 255, 0.05)', border: '1px solid var(--border-subtle)', borderRadius: '8px',
  padding: '8px 12px', color: 'var(--white)', fontSize: '0.85rem',
};
const labelStyle: CSSProperties = { fontSize: '0.75rem', color: 'var(--text-dim)', display: 'block', marginBottom: '4px' };

async function sendJson<T = any>(url: string, init?: RequestInit): Promise<{ ok: boolean; status: number; data: T }> {
  const res = await fetch(url, init);
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data: data as T };
}

function describeFilters(f: Broadcast['filters']): string {
  const parts: string[] = [];
  if (f?.temperatures?.length) parts.push(f.temperatures.map((t) => TEMP_LABELS[t] || t).join(', '));
  if (f?.stages?.length) parts.push(f.stages.map((s) => STAGE_LABELS[s] || s).join(', '));
  if (f?.origin) parts.push(`origem ${ORIGIN_LABELS[f.origin] || f.origin}`);
  if (f?.tags?.length) parts.push(`tags: ${f.tags.join(', ')}`);
  return parts.length ? parts.join(' · ') : 'Toda a base';
}

export function CrmBroadcasts({ clientId }: { clientId: string }) {
  const base = `/api/crm/${encodeURIComponent(clientId)}/broadcasts`;
  const [temperature, setTemperature] = useState('ALL');
  const [stage, setStage] = useState('ALL');
  const [origin, setOrigin] = useState('ALL');
  const [tagsText, setTagsText] = useState('');
  const [message, setMessage] = useState(DEFAULT_MESSAGE);

  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewKey, setPreviewKey] = useState(0);
  const [sending, setSending] = useState(false);

  const [history, setHistory] = useState<Broadcast[] | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const tags = tagsText.split(',').map((t) => t.trim()).filter(Boolean);
  const filters = { temperature, stage, origin, tags };
  const filtersKey = JSON.stringify(filters);

  // Prévia no servidor, com espera curta depois da digitação
  useEffect(() => {
    if (!clientId) return;
    const ctrl = new AbortController();
    setPreviewLoading(true);
    const t = window.setTimeout(() => {
      sendJson<Preview & { error?: string }>(`${base}/preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filters: JSON.parse(filtersKey), message }),
        signal: ctrl.signal,
      })
        .then(({ ok, data }) => {
          if (!ok) throw new Error(data?.error || 'Não foi possível calcular a audiência.');
          setPreview(data);
          setPreviewError(null);
        })
        .catch((err) => {
          if (err?.name === 'AbortError') return;
          setPreview(null);
          setPreviewError(err?.message || 'Não foi possível calcular a audiência.');
        })
        .finally(() => {
          if (!ctrl.signal.aborted) setPreviewLoading(false);
        });
    }, 400);
    return () => {
      window.clearTimeout(t);
      ctrl.abort();
    };
  }, [base, clientId, filtersKey, message, previewKey]);

  const loadHistory = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const { ok, data } = await sendJson<{ broadcasts?: Broadcast[]; error?: string }>(`${base}?limit=20`, { signal });
        if (!ok) throw new Error(data?.error || 'Não foi possível carregar o histórico.');
        setHistory(data.broadcasts || []);
        setHistoryError(null);
      } catch (err: any) {
        if (err?.name === 'AbortError') return;
        setHistoryError(err?.message || 'Não foi possível carregar o histórico.');
      }
    },
    [base],
  );

  useEffect(() => {
    const ctrl = new AbortController();
    void loadHistory(ctrl.signal);
    return () => ctrl.abort();
  }, [loadHistory]);

  // Polling leve só enquanto há campanha na fila; para com a aba oculta e volta ao reaparecer
  const active = !!history?.some((b) => b.status === 'QUEUED' || b.status === 'SENDING');
  const loadRef = useRef(loadHistory);
  loadRef.current = loadHistory;
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let t: number | undefined;
    const step = () => {
      if (stopped || document.hidden) return;
      void loadRef.current().finally(() => {
        if (!stopped) t = window.setTimeout(step, POLL_MS);
      });
    };
    const onVisible = () => {
      if (stopped || document.hidden) return;
      window.clearTimeout(t);
      step();
    };
    document.addEventListener('visibilitychange', onVisible);
    t = window.setTimeout(step, POLL_MS);
    return () => {
      stopped = true;
      window.clearTimeout(t);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [active]);

  const blocked = !preview || preview.blockers.length > 0 || !message.trim();
  const handleSend = async () => {
    if (!preview || blocked || !preview.canSend || sending) return;
    const n = preview.eligible;
    const excluded = preview.excludedOptOut + preview.excludedInvalid + preview.excludedDuplicate;
    const lines = [
      `${n} destinatário(s) de ${preview.matched} contato(s) que casam com os filtros.`,
      excluded
        ? `Fora: ${preview.excludedOptOut} com opt-out, ${preview.excludedInvalid} com telefone inválido, ${preview.excludedDuplicate} repetido(s).`
        : null,
      preview.notSentReason
        ? `Atenção: nada será enviado (${preview.notSentReason}). A campanha fica registrada com os itens como não enviados.`
        : `Chip: ${preview.chip?.name || preview.chip?.instanceKey}. Saída gradual, ~${preview.estimatedMinutes} min (intervalo de 15 s ou mais entre mensagens).`,
      ...preview.warnings.filter((w) => !preview.notSentReason || !w.startsWith('Nada será enviado')),
      preview.sampleText ? `Exemplo: "${preview.sampleText}"` : null,
    ].filter(Boolean);
    const ok = await confirmDialog({
      title: preview.notSentReason ? 'Registrar campanha sem envio?' : `Enfileirar ${n} mensagem(ns)?`,
      message: lines.join('\n\n'),
      confirmLabel: preview.notSentReason ? 'Registrar sem enviar' : `Enfileirar ${n}`,
    });
    if (!ok) return;
    setSending(true);
    try {
      const { ok: resOk, data } = await sendJson<{ broadcast?: Broadcast; error?: string }>(base, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filters, message, expectedCount: n }),
      });
      if (!resOk || !data.broadcast) {
        toast(data?.error || 'Não foi possível criar a campanha.', 'error');
        setPreviewKey((k) => k + 1);
        return;
      }
      const b = data.broadcast;
      if (b.notSentReason) toast(`Campanha registrada, mas nada foi enviado: ${b.notSentReason}.`, 'error');
      else toast(`Campanha na fila: ${b.counts.total} mensagem(ns). Acompanhe o envio no histórico.`, 'info');
      setHistory((h) => [b, ...(h || []).filter((x) => x.id !== b.id)]);
      setPreviewKey((k) => k + 1);
    } catch {
      toast('Falha de rede ao criar a campanha. Confira o histórico antes de tentar de novo.', 'error');
      void loadHistory();
    } finally {
      setSending(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      <div className="glass-panel" style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '18px' }}>
        <h3 style={{ fontSize: '1.15rem', fontWeight: 800, color: 'var(--white)', margin: 0 }}>Nova campanha de mensagens em massa</h3>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '14px' }}>
          <div>
            <label htmlFor="bcast-temp" style={labelStyle}>Temperatura</label>
            <select id="bcast-temp" value={temperature} onChange={(e) => setTemperature(e.target.value)} style={selectStyle}>
              <option value="ALL">Todas</option>
              {Object.entries(TEMP_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="bcast-stage" style={labelStyle}>Estágio no funil</label>
            <select id="bcast-stage" value={stage} onChange={(e) => setStage(e.target.value)} style={selectStyle}>
              <option value="ALL">Todos</option>
              {Object.entries(STAGE_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="bcast-origin" style={labelStyle}>Origem</label>
            <select id="bcast-origin" value={origin} onChange={(e) => setOrigin(e.target.value)} style={selectStyle}>
              <option value="ALL">Todas</option>
              {Object.entries(ORIGIN_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="bcast-tags" style={labelStyle}>Tags (qualquer uma, separadas por vírgula)</label>
            <input id="bcast-tags" className="gfb-input" value={tagsText} onChange={(e) => setTagsText(e.target.value)} placeholder="ex.: vip, black-friday" />
          </div>
        </div>

        {/* Prévia da audiência (servidor) */}
        <div
          role="status"
          aria-live="polite"
          style={{ background: 'var(--accent-cyan-bg)', border: '1px solid var(--accent-cyan-border)', padding: '12px 16px', borderRadius: '8px', display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '0.85rem' }}
        >
          {previewError ? (
            <span style={{ color: 'var(--accent-rose)' }}>{previewError}</span>
          ) : !preview ? (
            <span style={{ color: 'var(--text-muted)' }}>Calculando a audiência…</span>
          ) : (
            <>
              <span style={{ color: 'var(--white)', opacity: previewLoading ? 0.6 : 1 }}>
                Audiência: <strong>{preview.eligible} destinatário(s)</strong> de {preview.matched} contato(s) com esses filtros
                {' '}(fora: {preview.excludedOptOut} opt-out, {preview.excludedInvalid} telefone inválido, {preview.excludedDuplicate} repetido)
              </span>
              <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                Teto por envio: {preview.maxRecipients} · Cliente ainda pode enviar hoje: {preview.clientDailyRemaining}
                {preview.chip ? ` · Chip: ${preview.chip.name || preview.chip.instanceKey}${preview.chipDailyRemaining !== null ? ` (resta ${preview.chipDailyRemaining} hoje)` : ''}` : ''}
                {preview.willQueue ? ` · Saída gradual: ~${preview.estimatedMinutes} min` : ''}
              </span>
            </>
          )}
        </div>

        {preview && (preview.blockers.length > 0 || preview.warnings.length > 0) && (
          <ul style={{ margin: 0, paddingLeft: '18px', display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.8rem' }}>
            {preview.blockers.map((b) => <li key={b} style={{ color: 'var(--accent-rose)' }}>{b}</li>)}
            {preview.warnings.map((w) => <li key={w} style={{ color: 'var(--accent-amber)' }}>{w}</li>)}
          </ul>
        )}

        <div>
          <label htmlFor="bcast-msg" style={labelStyle}>Mensagem</label>
          <textarea
            id="bcast-msg"
            rows={4}
            maxLength={1000}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            style={{ width: '100%', background: 'rgba(255, 255, 255, 0.05)', border: '1px solid var(--border-subtle)', borderRadius: '8px', padding: '10px 14px', color: 'var(--white)', fontSize: '0.85rem' }}
          />
          <div style={{ fontSize: '0.7rem', color: 'var(--text-dim)', marginTop: '4px' }}>
            Variações: <code>{'{Olá|Oi|Tudo bem}'}</code> (uma é sorteada por contato) e <code>{'{nome}'}</code> (primeiro nome). {message.length}/1000
          </div>
          {preview?.sampleText && (
            <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '6px' }}>
              Exemplo: <span style={{ color: 'var(--white)' }}>{preview.sampleText}</span>
            </div>
          )}
        </div>

        {preview && !preview.canSend && (
          <p role="note" style={{ margin: 0, fontSize: '0.8rem', color: 'var(--accent-amber)' }}>
            Só a agência (dono, administrador ou gestor) dispara mensagens em massa. Você pode ver a prévia e o histórico.
          </p>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="btn btn-primary"
            disabled={blocked || !preview?.canSend || sending || previewLoading}
            onClick={() => void handleSend()}
            style={{ padding: '8px 22px', fontSize: '0.85rem', display: 'flex', alignItems: 'center', gap: '6px' }}
          >
            <Send size={15} />
            {sending
              ? 'Criando…'
              : preview?.notSentReason
                ? 'Revisar e registrar (sem envio)'
                : `Revisar e enfileirar ${preview?.eligible ?? 0}`}
          </button>
        </div>
      </div>

      {/* Histórico real (números do whatsapp_outbox) */}
      <div className="glass-panel" style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
          <h4 style={{ fontSize: '0.95rem', fontWeight: 800, margin: 0 }}>Histórico de campanhas</h4>
          <button type="button" className="btn btn-secondary" onClick={() => void loadHistory()} style={{ padding: '4px 10px', fontSize: '0.75rem', display: 'flex', alignItems: 'center', gap: '4px' }}>
            <RefreshCw size={13} /> Atualizar
          </button>
        </div>
        {historyError && (
          <p role="alert" style={{ margin: 0, fontSize: '0.82rem', color: 'var(--accent-rose)', display: 'flex', gap: '6px', alignItems: 'center' }}>
            <AlertCircle size={14} /> {historyError}
          </p>
        )}
        {history === null && !historyError && <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-muted)' }}>Carregando…</p>}
        {history?.length === 0 && <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-muted)' }}>Nenhuma campanha criada por aqui.</p>}
        {!!history?.length && (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem' }}>
              <thead>
                <tr style={{ textAlign: 'left', color: 'var(--text-dim)' }}>
                  <th scope="col" style={{ padding: '6px 8px' }}>Criada</th>
                  <th scope="col" style={{ padding: '6px 8px' }}>Audiência</th>
                  <th scope="col" style={{ padding: '6px 8px' }}>Situação</th>
                  <th scope="col" style={{ padding: '6px 8px', textAlign: 'right' }}>Na fila</th>
                  <th scope="col" style={{ padding: '6px 8px', textAlign: 'right' }}>Enviados</th>
                  <th scope="col" style={{ padding: '6px 8px', textAlign: 'right' }}>Falhos</th>
                  <th scope="col" style={{ padding: '6px 8px', textAlign: 'right' }}>Não enviados</th>
                </tr>
              </thead>
              <tbody>
                {history.map((b) => {
                  const done = b.counts.total - b.counts.queued;
                  const pct = b.counts.total ? Math.round((done / b.counts.total) * 100) : 0;
                  const reason = b.notSentReason || b.reasons[0]?.reason || null;
                  return (
                    <tr key={b.id} style={{ borderTop: '1px solid var(--border-subtle)', verticalAlign: 'top' }}>
                      <td style={{ padding: '8px' }}>
                        <div>{new Date(b.createdAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</div>
                        <div style={{ color: 'var(--text-dim)', fontSize: '0.72rem' }}>{b.author?.name || 'Autor removido'}</div>
                      </td>
                      <td style={{ padding: '8px', maxWidth: '280px' }}>
                        <div>{describeFilters(b.filters)}</div>
                        <div style={{ color: 'var(--text-dim)', fontSize: '0.72rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={b.message}>{b.message}</div>
                      </td>
                      <td style={{ padding: '8px', minWidth: '150px' }}>
                        <span style={{ color: STATE_COLORS[b.status], fontWeight: 700 }}>{b.statusLabel}</span>
                        {(b.status === 'QUEUED' || b.status === 'SENDING') && (
                          <div
                            role="progressbar"
                            aria-label="Progresso da campanha"
                            aria-valuemin={0}
                            aria-valuemax={b.counts.total}
                            aria-valuenow={done}
                            style={{ marginTop: '4px', height: '6px', borderRadius: '3px', background: 'rgba(255,255,255,0.08)', overflow: 'hidden' }}
                          >
                            <div style={{ width: `${pct}%`, height: '100%', background: 'var(--accent-cyan)' }} />
                          </div>
                        )}
                        {reason && <div style={{ color: 'var(--text-dim)', fontSize: '0.72rem', marginTop: '4px' }}>{reason}</div>}
                      </td>
                      <td style={{ padding: '8px', textAlign: 'right' }}>{b.counts.queued}</td>
                      <td style={{ padding: '8px', textAlign: 'right', color: 'var(--accent-green)' }}>{b.counts.sent}</td>
                      <td style={{ padding: '8px', textAlign: 'right', color: b.counts.failed ? 'var(--accent-rose)' : undefined }}>{b.counts.failed}</td>
                      <td style={{ padding: '8px', textAlign: 'right', color: b.counts.notSent ? 'var(--accent-amber)' : undefined }}>{b.counts.notSent}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
