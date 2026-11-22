import { useCallback, useEffect, useId, useState } from 'react';
import { CalendarClock, History, RefreshCw, Send, Users } from 'lucide-react';
import { Button } from '../ui/Button';
import { toast } from '../ui/Toast';
import { confirmDialog } from '../ui/ConfirmDialog';
import { AudiencePicker, audienceProblem, describeAudience } from './AudiencePicker';
import {
  type Audience,
  type Campaign,
  type CampaignStatus,
  type Option,
  brtToIso,
  cancelCampaign,
  createCampaign,
  fetchCampaigns,
  fmtDateTime,
  friendly,
  nowBrt,
  previewAudience,
} from './pushApi';

const TITLE_MAX = 60;
const BODY_MAX = 200;

type LinkKind = 'app' | 'tarefas' | 'relatorios' | 'cliente' | 'custom';

const LINK_OPTIONS: Array<{ v: LinkKind; label: string }> = [
  { v: 'app', label: 'Abrir o app' },
  { v: 'cliente', label: 'Painel de um cliente' },
  { v: 'relatorios', label: 'Relatórios de um cliente' },
  { v: 'tarefas', label: 'Tarefas' },
  { v: 'custom', label: 'Outro endereço do app' },
];

function buildUrl(kind: LinkKind, clientId: string, custom: string): { url: string; problem: string | null } {
  if (kind === 'app') return { url: '/', problem: null };
  if (kind === 'tarefas') return { url: '/?view=tarefas', problem: null };
  if (kind === 'cliente' || kind === 'relatorios') {
    if (!clientId) return { url: '/', problem: 'Escolha o cliente do link.' };
    const q = `/?cliente=${encodeURIComponent(clientId)}`;
    return { url: kind === 'relatorios' ? `${q}&aba=reports` : q, problem: null };
  }
  const c = custom.trim();
  if (!c) return { url: '/', problem: 'Digite o endereço do link.' };
  if (!c.startsWith('/') || c.startsWith('//')) return { url: '/', problem: 'O endereço precisa começar com "/" (uma página do próprio app).' };
  return { url: c, problem: null };
}

const STATUS_LABEL: Record<CampaignStatus, { text: string; cls: string }> = {
  agendada: { text: 'Agendada', cls: 'pc-pill--cyan' },
  enviando: { text: 'Enviando', cls: 'pc-pill--amber' },
  enviada: { text: 'Enviada', cls: 'pc-pill--green' },
  cancelada: { text: 'Cancelada', cls: 'pc-pill--dim' },
  falhou: { text: 'Falhou', cls: 'pc-pill--rose' },
};

/** Prévia de como a notificação aparece no celular. */
export function PhonePreview({ title, body }: { title: string; body: string }) {
  return (
    <div className="pc-phone" aria-label="Prévia da notificação no celular">
      <div className="pc-phone__screen">
        <div className="pc-phone__clock" aria-hidden="true">
          09:41
        </div>
        <div className="pc-notif">
          <img src="/icons/icon-192.png" alt="" width={34} height={34} className="pc-notif__icon" />
          <div className="pc-notif__content">
            <div className="pc-notif__head">
              <span className="pc-notif__app">GROWTH OS</span>
              <span className="pc-notif__time">agora</span>
            </div>
            <div className="pc-notif__title">{title.trim() || 'Título da mensagem'}</div>
            <div className="pc-notif__body">{body.trim() || 'O texto da mensagem aparece aqui.'}</div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function SendMessageTab({
  clients,
  users,
}: {
  clients: Option[];
  users: Array<Option & { email: string }> | null;
}) {
  const ids = { title: useId(), body: useId(), link: useId(), linkClient: useId(), custom: useId(), date: useId(), time: useId() };
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [linkKind, setLinkKind] = useState<LinkKind>('app');
  const [linkClient, setLinkClient] = useState('');
  const [customUrl, setCustomUrl] = useState('');
  const [audience, setAudience] = useState<Audience>({ tipo: 'equipe' });
  const [audienceKey, setAudienceKey] = useState(0); // recria o seletor ao limpar o formulário
  const [when, setWhen] = useState<'agora' | 'agendar'>('agora');
  const initial = nowBrt(60);
  const [date, setDate] = useState(initial.date);
  const [time, setTime] = useState(initial.time);
  const [sending, setSending] = useState(false);
  const [triedSubmit, setTriedSubmit] = useState(false);

  // Contador "vai chegar para X pessoas em Y aparelhos"
  const [reach, setReach] = useState<{ users: number; devices: number } | null>(null);
  const [reachState, setReachState] = useState<'idle' | 'loading' | 'error'>('idle');
  const audienceJson = JSON.stringify(audience);
  const audienceIssue = audienceProblem(audience);
  useEffect(() => {
    if (audienceIssue) {
      setReach(null);
      setReachState('idle');
      return;
    }
    let cancelled = false;
    setReachState('loading');
    const t = window.setTimeout(() => {
      previewAudience(JSON.parse(audienceJson) as Audience)
        .then((r) => {
          if (cancelled) return;
          setReach(r);
          setReachState('idle');
        })
        .catch(() => {
          if (cancelled) return;
          setReach(null);
          setReachState('error');
        });
    }, 400);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [audienceJson, audienceIssue]);

  // Histórico
  const [history, setHistory] = useState<Campaign[] | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const list = await fetchCampaigns();
      list.sort((a, b) => (b.sendAt ?? b.createdAt ?? '').localeCompare(a.sendAt ?? a.createdAt ?? ''));
      setHistory(list);
    } catch (e) {
      setHistoryError(friendly(e, 'Não foi possível carregar o histórico.'));
    } finally {
      setHistoryLoading(false);
    }
  }, []);
  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  const link = buildUrl(linkKind, linkClient, customUrl);
  const sendAtIso = when === 'agendar' ? brtToIso(date, time) : null;
  const problems: string[] = [];
  if (!title.trim()) problems.push('Escreva o título.');
  if (!body.trim()) problems.push('Escreva a mensagem.');
  if (link.problem) problems.push(link.problem);
  if (audienceIssue) problems.push(audienceIssue);
  if (when === 'agendar') {
    if (!sendAtIso) problems.push('Escolha a data e a hora do envio.');
    else if (new Date(sendAtIso).getTime() < Date.now() + 60_000) problems.push('Escolha um horário daqui a pelo menos 1 minuto.');
  }

  const resetForm = () => {
    setTitle('');
    setBody('');
    setLinkKind('app');
    setLinkClient('');
    setCustomUrl('');
    setAudience({ tipo: 'equipe' });
    setAudienceKey((k) => k + 1);
    setWhen('agora');
    setTriedSubmit(false);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setTriedSubmit(true);
    if (problems.length) return;
    const who = reach ? `${reach.users} pessoa(s) em ${reach.devices} aparelho(s)` : describeAudience(audience, clients);
    const ok = await confirmDialog({
      title: when === 'agora' ? 'Enviar agora?' : 'Agendar envio?',
      message:
        when === 'agora'
          ? `“${title.trim()}” vai chegar agora para ${who}. Depois de enviada, não dá para desfazer.`
          : `“${title.trim()}” vai sair em ${fmtDateTime(sendAtIso)} (horário de Brasília) para ${who}. Dá para cancelar até lá.`,
      confirmLabel: when === 'agora' ? 'Enviar agora' : 'Agendar',
    });
    if (!ok) return;
    setSending(true);
    try {
      await createCampaign({ title: title.trim(), body: body.trim(), url: link.url, audience, sendAt: sendAtIso });
      toast.success(when === 'agora' ? 'Mensagem enviada! Ela chega em alguns segundos.' : `Mensagem agendada para ${fmtDateTime(sendAtIso)}.`);
      resetForm();
      loadHistory();
    } catch (err) {
      toast.error(friendly(err, 'Não foi possível enviar a mensagem.'));
    } finally {
      setSending(false);
    }
  };

  const onCancel = async (c: Campaign) => {
    const ok = await confirmDialog({
      title: 'Cancelar o envio agendado?',
      message: `“${c.title}” não será mais enviada.`,
      confirmLabel: 'Cancelar envio',
      cancelLabel: 'Manter',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await cancelCampaign(c.id);
      toast.success('Envio cancelado.');
      loadHistory();
    } catch (err) {
      toast.error(friendly(err, 'Não foi possível cancelar.'));
    }
  };

  return (
    <div className="pc-stack">
      <form className="pc-compose" onSubmit={submit} noValidate>
        <section className="glass-panel pc-card pc-compose__form">
          <h3 className="pc-card__title">
            <Send size={16} aria-hidden="true" /> Nova mensagem
          </h3>

          <div className="gfb-field">
            <label className="gfb-field__label" htmlFor={ids.title}>
              Título
            </label>
            <input
              id={ids.title}
              className="gfb-input"
              value={title}
              maxLength={TITLE_MAX}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Ex.: Reunião de resultados amanhã"
            />
            <span className="gfb-field__hint pc-count">
              {title.length}/{TITLE_MAX}
            </span>
          </div>

          <div className="gfb-field">
            <label className="gfb-field__label" htmlFor={ids.body}>
              Mensagem
            </label>
            <textarea
              id={ids.body}
              className="gfb-input"
              rows={3}
              value={body}
              maxLength={BODY_MAX}
              onChange={(e) => setBody(e.target.value)}
              placeholder="Ex.: Às 10h vamos revisar as campanhas do mês. Toque para ver o relatório."
            />
            <span className="gfb-field__hint pc-count">
              {body.length}/{BODY_MAX}
            </span>
          </div>

          <div className="pc-row">
            <div className="gfb-field">
              <label className="gfb-field__label" htmlFor={ids.link}>
                Ao tocar, abrir
              </label>
              <select id={ids.link} className="gfb-input" value={linkKind} onChange={(e) => setLinkKind(e.target.value as LinkKind)}>
                {LINK_OPTIONS.map((o) => (
                  <option key={o.v} value={o.v}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>
            {(linkKind === 'cliente' || linkKind === 'relatorios') && (
              <div className="gfb-field">
                <label className="gfb-field__label" htmlFor={ids.linkClient}>
                  Cliente
                </label>
                <select id={ids.linkClient} className="gfb-input" value={linkClient} onChange={(e) => setLinkClient(e.target.value)}>
                  <option value="">Escolha…</option>
                  {clients.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {linkKind === 'custom' && (
              <div className="gfb-field">
                <label className="gfb-field__label" htmlFor={ids.custom}>
                  Endereço
                </label>
                <input
                  id={ids.custom}
                  className="gfb-input"
                  value={customUrl}
                  onChange={(e) => setCustomUrl(e.target.value)}
                  placeholder="/?view=tarefas"
                  inputMode="url"
                  autoCapitalize="off"
                  autoCorrect="off"
                />
                <span className="gfb-field__hint">Só páginas do próprio app, começando com “/”.</span>
              </div>
            )}
          </div>

          <fieldset className="pc-fieldset">
            <legend className="gfb-field__label">Para quem vai</legend>
            <AudiencePicker key={audienceKey} value={audience} onChange={setAudience} clients={clients} users={users} />
            <p className="pc-reach" aria-live="polite">
              <Users size={14} aria-hidden="true" />
              {audienceIssue
                ? audienceIssue
                : reachState === 'loading'
                  ? 'Contando quem vai receber…'
                  : reachState === 'error'
                    ? 'Não foi possível contar quem vai receber agora.'
                    : reach
                      ? reach.users === 0
                        ? 'Ninguém desse grupo ativou as notificações ainda.'
                        : `Vai chegar para ${reach.users} ${reach.users === 1 ? 'pessoa' : 'pessoas'} em ${reach.devices} ${reach.devices === 1 ? 'aparelho' : 'aparelhos'}.`
                      : ''}
            </p>
          </fieldset>

          <fieldset className="pc-fieldset">
            <legend className="gfb-field__label">Quando</legend>
            <div className="pc-seg" role="radiogroup" aria-label="Quando enviar">
              <label className={`pc-seg__opt${when === 'agora' ? ' is-on' : ''}`}>
                <input type="radio" name="pc-when" checked={when === 'agora'} onChange={() => setWhen('agora')} />
                Agora
              </label>
              <label className={`pc-seg__opt${when === 'agendar' ? ' is-on' : ''}`}>
                <input type="radio" name="pc-when" checked={when === 'agendar'} onChange={() => setWhen('agendar')} />
                Agendar
              </label>
            </div>
            {when === 'agendar' && (
              <div className="pc-row">
                <div className="gfb-field">
                  <label className="gfb-field__label" htmlFor={ids.date}>
                    Dia
                  </label>
                  <input id={ids.date} type="date" className="gfb-input" value={date} min={nowBrt().date} onChange={(e) => setDate(e.target.value)} />
                </div>
                <div className="gfb-field">
                  <label className="gfb-field__label" htmlFor={ids.time}>
                    Hora (Brasília)
                  </label>
                  <input id={ids.time} type="time" className="gfb-input" value={time} onChange={(e) => setTime(e.target.value)} />
                </div>
              </div>
            )}
          </fieldset>

          {triedSubmit && problems.length > 0 && (
            <ul className="pc-problems" role="alert">
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}

          <div className="pc-actions">
            <Button type="submit" variant="primary" loading={sending}>
              {when === 'agora' ? <Send size={14} aria-hidden="true" /> : <CalendarClock size={14} aria-hidden="true" />}
              {when === 'agora' ? 'Enviar agora' : 'Agendar envio'}
            </Button>
          </div>
        </section>

        <aside className="pc-compose__preview" aria-label="Prévia">
          <span className="pc-muted pc-small">Prévia</span>
          <PhonePreview title={title} body={body} />
        </aside>
      </form>

      <section className="glass-panel pc-card">
        <div className="pc-card__head">
          <h3 className="pc-card__title">
            <History size={16} aria-hidden="true" /> Mensagens enviadas e agendadas
          </h3>
          <Button type="button" size="sm" variant="ghost" onClick={loadHistory} loading={historyLoading} aria-label="Atualizar histórico">
            {!historyLoading && <RefreshCw size={14} aria-hidden="true" />}
            Atualizar
          </Button>
        </div>
        {historyError ? (
          <div className="pc-state pc-state--error">
            <p>{historyError}</p>
            <Button type="button" size="sm" onClick={loadHistory}>
              Tentar de novo
            </Button>
          </div>
        ) : history === null ? (
          <p className="pc-muted">Carregando…</p>
        ) : history.length === 0 ? (
          <div className="pc-state">
            <p>Nenhuma mensagem enviada ainda.</p>
            <p className="pc-muted pc-small">Ideias: avisar a equipe de uma reunião, lembrar os clientes de aprovar os criativos da semana ou avisar que o relatório do mês saiu.</p>
          </div>
        ) : (
          <ul className="pc-list">
            {history.map((c) => {
              const st = STATUS_LABEL[c.status];
              return (
                <li key={c.id} className="pc-item">
                  <div className="pc-item__main">
                    <div className="pc-item__top">
                      <strong className="pc-item__title">{c.title}</strong>
                      <span className={`pc-pill ${st.cls}`}>{st.text}</span>
                    </div>
                    {c.body && <p className="pc-item__body">{c.body}</p>}
                    <p className="pc-muted pc-small">
                      {describeAudience(c.audience, clients)} ·{' '}
                      {c.status === 'agendada' ? `sai em ${fmtDateTime(c.sendAt)}` : fmtDateTime(c.sentAt ?? c.sendAt ?? c.createdAt)}
                      {(c.status === 'enviada' || c.status === 'enviando' || c.status === 'falhou') &&
                        ` · ${c.sent} entregue(s)${c.failed ? `, ${c.failed} falha(s)` : ''}`}
                    </p>
                  </div>
                  {c.status === 'agendada' && (
                    <Button type="button" size="sm" variant="danger" onClick={() => onCancel(c)}>
                      Cancelar
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
