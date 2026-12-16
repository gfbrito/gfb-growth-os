import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  BellOff,
  BellRing,
  Check,
  Loader2,
  Monitor,
  RefreshCw,
  Send,
  Smartphone,
  Tablet,
  Trash2,
  TriangleAlert,
} from 'lucide-react';
import { Button } from '../components/ui/Button';
import { toast } from '../components/ui/Toast';
import { confirmDialog } from '../components/ui/ConfirmDialog';
import { serviceWorkerEnabled } from './serviceWorker';
import {
  type PushDevice,
  type PushEventKey,
  type PushPreferences,
  type PushState,
  detectPushState,
  deviceLabel,
  disablePush,
  enablePush,
  fetchDevices,
  fetchPreferences,
  fetchPublicKey,
  friendlyError,
  isAndroid,
  isIOS,
  isStandalone,
  removeDevice,
  savePreferences,
  sendTest,
} from './push';
import { InstallGuide } from './InstallGuide';
import './pwa.css';

/** Textos simples de cada aviso (a ordem aqui é a ordem na tela). */
const EVENTS: Array<{ key: PushEventKey; title: string; text: string }> = [
  { key: 'lead_novo', title: 'Novo lead', text: 'Quando chegar um contato novo (formulário, anúncio ou WhatsApp).' },
  { key: 'tarefa_atribuida', title: 'Tarefa atribuída a mim', text: 'Quando alguém colocar uma tarefa no seu nome.' },
  { key: 'aprovacao_pendente', title: 'Tarefa aguardando sua aprovação', text: 'Quando uma entrega estiver esperando o seu “ok”.' },
  { key: 'relatorio_disponivel', title: 'Relatório do mês pronto', text: 'Quando o relatório mensal ficar disponível para ver.' },
  {
    key: 'alerta_conta',
    title: 'Problema na conta',
    text: 'Quando uma conexão parar de funcionar, como acesso do Facebook vencido ou falha ao atualizar os dados.',
  },
  { key: 'metrica_ruim', title: 'Métrica ruim', text: 'Um resumo por dia, às 9h, com os clientes que pioraram.' },
  // 3.5: só aparece quando o servidor devolve o aviso em `available` (chave ligada)
  {
    key: 'mensagem_recebida',
    title: 'Mensagem nova em conversa minha',
    text: 'Quando chegar mensagem no WhatsApp numa conversa que está com você. No máximo um aviso a cada 10 minutos por conversa.',
  },
];

interface ClientOption {
  id: string;
  name: string;
}

const fmtDate = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' })
    : null;

function DeviceIcon({ label }: { label: string | null }) {
  const l = (label || '').toLowerCase();
  if (l.includes('iphone') || l.includes('android')) return <Smartphone size={18} aria-hidden="true" />;
  if (l.includes('ipad')) return <Tablet size={18} aria-hidden="true" />;
  return <Monitor size={18} aria-hidden="true" />;
}

function StatusPill({ state }: { state: PushState | null }) {
  const map: Record<PushState, { cls: string; text: string }> = {
    on: { cls: 'is-on', text: 'Ativadas neste aparelho' },
    off: { cls: 'is-off', text: 'Desligadas neste aparelho' },
    denied: { cls: 'is-bad', text: 'Bloqueadas' },
    unsupported: { cls: 'is-bad', text: 'Não suportado' },
    'ios-install': { cls: 'is-off', text: 'Instale o app primeiro' },
  };
  if (!state) return <span className="pwa-pill">Verificando…</span>;
  return <span className={`pwa-pill ${map[state].cls}`}>{map[state].text}</span>;
}

/** Como liberar quando a pessoa bloqueou (texto por aparelho). */
function DeniedHelp() {
  const text = isIOS()
    ? 'No iPhone: abra Ajustes › Notificações › Growth OS e ligue “Permitir Notificações”. Depois volte aqui.'
    : isAndroid()
      ? isStandalone()
        ? 'No Android: segure o ícone do Growth OS › “Informações do app” › Notificações › Permitir. Depois volte aqui.'
        : 'No Android: toque no cadeado ao lado do endereço do site › Permissões › Notificações › Permitir. Depois volte aqui.'
      : 'No computador: clique no cadeado (ou nos ajustes) ao lado do endereço do site › Notificações › Permitir. Depois recarregue a página.';
  return <p className="pwa-muted">{text}</p>;
}

export function NotificationsSettings({
  clientUser,
  onBack,
}: {
  /** Usuário do cliente: sem filtro de clientes e só os avisos liberados para ele. */
  clientUser: boolean;
  onBack?: () => void;
}) {
  // ---- este aparelho ----
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState<'enable' | 'disable' | 'test' | null>(null);
  const publicKeyRef = useRef<string | null>(null);

  const refreshState = useCallback(() => {
    detectPushState()
      .then(setState)
      .catch(() => setState('unsupported'));
  }, []);

  useEffect(() => {
    refreshState();
    // A pessoa pode liberar nos ajustes e voltar para o app
    const onVisible = () => {
      if (document.visibilityState === 'visible') refreshState();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refreshState]);

  // Chave carregada antes do clique: o pedido de permissão sai na hora do toque
  useEffect(() => {
    if (state === 'off' || state === 'on') {
      fetchPublicKey()
        .then((k) => {
          publicKeyRef.current = k;
        })
        .catch(() => {});
    }
  }, [state]);

  // ---- preferências ----
  const [prefs, setPrefs] = useState<PushPreferences | null>(null);
  const [prefsError, setPrefsError] = useState<string | null>(null);
  const [prefsLoading, setPrefsLoading] = useState(true);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const saveSeq = useRef(0);

  const loadPrefs = useCallback(() => {
    setPrefsLoading(true);
    setPrefsError(null);
    fetchPreferences(clientUser)
      .then(setPrefs)
      .catch((e) => setPrefsError(friendlyError(e, 'Não foi possível carregar suas preferências.')))
      .finally(() => setPrefsLoading(false));
  }, [clientUser]);

  // ---- aparelhos ----
  const [devices, setDevices] = useState<PushDevice[] | null>(null);
  const [devicesError, setDevicesError] = useState<string | null>(null);
  const loadDevices = useCallback(() => {
    setDevicesError(null);
    fetchDevices()
      .then(setDevices)
      .catch((e) => {
        setDevices(null);
        setDevicesError(friendlyError(e, 'Não foi possível carregar seus aparelhos.'));
      });
  }, []);

  const [removing, setRemoving] = useState<string | null>(null);
  const onRemoveDevice = async (d: PushDevice) => {
    const name = d.deviceLabel || 'este aparelho';
    const ok = await confirmDialog({
      title: `Remover ${name}?`,
      message: `${name} para de receber avisos. Se for o aparelho que você está usando agora, prefira “Desativar neste aparelho”, lá em cima.`,
      confirmLabel: 'Remover',
      tone: 'danger',
    });
    if (!ok) return;
    setRemoving(d.id);
    try {
      await removeDevice(d.id);
      setDevices((list) => list?.filter((x) => x.id !== d.id) ?? null);
      toast.success(`${name} removido da lista.`);
      refreshState();
    } catch (e) {
      toast.error(friendlyError(e, 'Não foi possível remover o aparelho agora.'));
    } finally {
      setRemoving(null);
    }
  };

  // ---- clientes (só agência) ----
  const [clients, setClients] = useState<ClientOption[]>([]);
  const [clientQuery, setClientQuery] = useState('');

  useEffect(() => {
    loadPrefs();
    loadDevices();
  }, [loadPrefs, loadDevices]);

  useEffect(() => {
    if (clientUser) return;
    let cancelled = false;
    fetch('/api/clients')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled || !d) return;
        const list = Array.isArray(d) ? d : Array.isArray(d.clients) ? d.clients : [];
        setClients(
          list
            .map((c: { id: string; tradeName?: string | null; name?: string | null }) => ({ id: String(c.id), name: c.tradeName || c.name || 'Cliente' }))
            .sort((a: ClientOption, b: ClientOption) => a.name.localeCompare(b.name, 'pt-BR')),
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [clientUser]);

  const persist = useCallback(
    (next: PushPreferences, prev: PushPreferences) => {
      setPrefs(next);
      setSaveState('saving');
      const seq = ++saveSeq.current;
      savePreferences(next)
        .then((saved) => {
          if (seq !== saveSeq.current) return; // chegou uma alteração mais nova
          setPrefs(saved);
          setSaveState('saved');
        })
        .catch((e) => {
          if (seq !== saveSeq.current) return;
          setPrefs(prev);
          setSaveState('error');
          toast.error(friendlyError(e, 'Não foi possível salvar. Tente de novo.'));
        });
    },
    [],
  );

  const toggleEvent = (key: PushEventKey) => {
    if (!prefs) return;
    persist({ ...prefs, events: { ...prefs.events, [key]: !prefs.events[key] } }, prefs);
  };

  const setAllClients = (all: boolean) => {
    if (!prefs) return;
    if (all) persist({ ...prefs, clientIds: null }, prefs);
    else persist({ ...prefs, clientIds: prefs.clientIds ?? [] }, prefs);
  };

  const toggleClient = (id: string) => {
    if (!prefs) return;
    const cur = prefs.clientIds ?? [];
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
    persist({ ...prefs, clientIds: next }, prefs);
  };

  // ---- ações do aparelho ----
  const runTest = async (afterEnable = false) => {
    setBusy('test');
    try {
      const r = await sendTest();
      if (r.sent > 0) {
        toast.success(
          afterEnable
            ? 'Pronto! Notificações ativadas. Enviamos um aviso de teste para você.'
            : `Teste enviado para ${r.sent} ${r.sent === 1 ? 'aparelho' : 'aparelhos'}.`,
        );
      } else {
        toast.error('O teste não chegou a nenhum aparelho. Desative e ative de novo neste aparelho.');
      }
    } catch (e) {
      toast.error(friendlyError(e, 'Não foi possível enviar o teste.'));
    } finally {
      setBusy(null);
    }
  };

  const onEnable = async () => {
    setBusy('enable');
    try {
      const r = await enablePush(publicKeyRef.current);
      if (r === 'denied') {
        setState('denied');
        return;
      }
      if (r === 'dismissed') {
        toast.info('Tudo bem. Quando quiser, toque em “Ativar” de novo e escolha “Permitir”.');
        return;
      }
      setState('on');
      loadDevices();
      setBusy(null);
      await runTest(true);
    } catch (e) {
      toast.error(
        e instanceof Error && e.message === 'SW_UNAVAILABLE'
          ? 'O app ainda está terminando de carregar. Recarregue a página e tente de novo.'
          : e instanceof DOMException && e.name === 'AbortError'
            ? 'O serviço de notificações do navegador não respondeu. Confira a internet e tente de novo em instantes.'
            : friendlyError(e, 'Não foi possível ativar as notificações neste aparelho.'),
      );
      refreshState();
    } finally {
      setBusy(null);
    }
  };

  const onDisable = async () => {
    setBusy('disable');
    try {
      await disablePush();
      toast.success('Notificações desativadas neste aparelho.');
    } catch (e) {
      toast.error(friendlyError(e, 'Não foi possível desativar agora.'));
    } finally {
      setBusy(null);
      refreshState();
      loadDevices();
    }
  };

  const visibleEvents = useMemo(() => (prefs ? EVENTS.filter((e) => prefs.available.includes(e.key)) : []), [prefs]);
  const filteredClients = useMemo(() => {
    const q = clientQuery.trim().toLowerCase();
    return q ? clients.filter((c) => c.name.toLowerCase().includes(q)) : clients;
  }, [clients, clientQuery]);
  const showClientFilter = !clientUser && clients.length > 1;
  const chosen = prefs?.clientIds ?? null;

  return (
    <div className="pwa-screen">
      <div className="pwa-screen__head">
        {onBack && (
          <Button type="button" variant="ghost" iconOnly onClick={onBack} aria-label="Voltar" title="Voltar">
            <ArrowLeft size={18} />
          </Button>
        )}
        <div>
          <h1 className="pwa-screen__title">Notificações</h1>
          <p className="pwa-muted">Receba avisos no celular ou no computador, mesmo com o app fechado.</p>
        </div>
      </div>

      {/* ---------------- Este aparelho ---------------- */}
      <section className="glass-panel pwa-card" aria-labelledby="pwa-device-title">
        <div className="pwa-card__head">
          <h2 id="pwa-device-title" className="pwa-card__title">
            <DeviceIcon label={deviceLabel()} /> Este aparelho <span className="pwa-dim">({deviceLabel()})</span>
          </h2>
          <StatusPill state={state} />
        </div>

        {state === null && (
          <p className="pwa-muted" role="status">
            <Loader2 size={14} className="animate-spin" aria-hidden="true" /> Verificando…
          </p>
        )}

        {state === 'ios-install' && (
          <div className="pwa-install">
            <p className="pwa-lead">
              <strong>Instale o app primeiro.</strong> No iPhone e no iPad, as notificações só funcionam com o Growth OS
              instalado na tela de início (iOS 16.4 ou mais novo).
            </p>
            <InstallGuide platform="ios" />
          </div>
        )}

        {state === 'unsupported' && (
          <div className="pwa-note">
            <TriangleAlert size={18} aria-hidden="true" />
            <p>
              {serviceWorkerEnabled()
                ? 'Este navegador não recebe notificações. Abra o Growth OS no Chrome, Edge, Firefox ou Safari atualizado. Se você abriu por um link dentro do Instagram ou WhatsApp, abra no navegador do celular.'
                : 'As notificações só funcionam no endereço oficial do app (com https). Abra o Growth OS pelo link de sempre.'}
            </p>
          </div>
        )}

        {state === 'denied' && (
          <div className="pwa-install">
            <div className="pwa-note">
              <BellOff size={18} aria-hidden="true" />
              <p>
                As notificações estão <strong>bloqueadas</strong> para o Growth OS neste aparelho. Só você consegue liberar,
                nos ajustes:
              </p>
            </div>
            <DeniedHelp />
            <div className="pwa-actions">
              <Button type="button" onClick={refreshState}>
                <RefreshCw size={14} /> Já liberei
              </Button>
            </div>
          </div>
        )}

        {state === 'off' && (
          <div className="pwa-install">
            <p className="pwa-lead">Toque no botão e depois em “Permitir”. Leva um segundo.</p>
            <Button type="button" variant="primary" className="pwa-big" onClick={onEnable} loading={busy === 'enable'}>
              {busy !== 'enable' && <BellRing size={18} />}
              Ativar notificações neste aparelho
            </Button>
          </div>
        )}

        {state === 'on' && (
          <div className="pwa-install">
            <p className="pwa-lead">
              <Check size={16} aria-hidden="true" className="pwa-ok" /> Tudo certo. Os avisos escolhidos abaixo chegam aqui.
            </p>
            <div className="pwa-actions">
              <Button type="button" variant="primary" onClick={() => runTest(false)} loading={busy === 'test'} disabled={busy !== null}>
                {busy !== 'test' && <Send size={14} />} Enviar teste
              </Button>
              <Button type="button" onClick={onDisable} loading={busy === 'disable'} disabled={busy !== null}>
                {busy !== 'disable' && <BellOff size={14} />} Desativar neste aparelho
              </Button>
            </div>
          </div>
        )}
      </section>

      {/* ---------------- O que avisar ---------------- */}
      <section className="glass-panel pwa-card" aria-labelledby="pwa-events-title">
        <div className="pwa-card__head">
          <h2 id="pwa-events-title" className="pwa-card__title">O que avisar</h2>
          <span className="pwa-save" role="status" aria-live="polite">
            {saveState === 'saving' ? 'Salvando…' : saveState === 'saved' ? 'Salvo' : ''}
          </span>
        </div>
        <p className="pwa-muted">Vale para todos os seus aparelhos.</p>

        {prefsLoading && !prefs && (
          <p className="pwa-muted" role="status">
            <Loader2 size={14} className="animate-spin" aria-hidden="true" /> Carregando…
          </p>
        )}
        {prefsError && (
          <div className="pwa-note" role="alert">
            <TriangleAlert size={18} aria-hidden="true" />
            <p>{prefsError}</p>
            <Button type="button" size="sm" onClick={loadPrefs}>
              Tentar de novo
            </Button>
          </div>
        )}
        {prefs && (
          <ul className="pwa-toggles">
            {visibleEvents.map((ev) => {
              const id = `pwa-ev-${ev.key}`;
              return (
                <li key={ev.key}>
                  <label htmlFor={id} className="pwa-toggle">
                    <span className="pwa-toggle__text">
                      <span className="pwa-toggle__title">{ev.title}</span>
                      <span className="pwa-toggle__desc" id={`${id}-d`}>
                        {ev.text}
                      </span>
                    </span>
                    <input
                      id={id}
                      type="checkbox"
                      role="switch"
                      className="pwa-switch"
                      checked={prefs.events[ev.key]}
                      aria-describedby={`${id}-d`}
                      onChange={() => toggleEvent(ev.key)}
                    />
                  </label>
                </li>
              );
            })}
            {visibleEvents.length === 0 && <li className="pwa-muted">Nenhum aviso disponível para o seu acesso.</li>}
          </ul>
        )}
      </section>

      {/* ---------------- De quais clientes (agência) ---------------- */}
      {showClientFilter && prefs && (
        <section className="glass-panel pwa-card" aria-labelledby="pwa-clients-title">
          <h2 id="pwa-clients-title" className="pwa-card__title">De quais clientes</h2>
          <fieldset className="pwa-radios">
            <legend className="sr-only">De quais clientes receber avisos</legend>
            <label className="pwa-radio">
              <input type="radio" name="pwa-clients" checked={chosen === null} onChange={() => setAllClients(true)} />
              <span>
                <strong>Todos os clientes</strong>
                <span className="pwa-muted"> — inclusive os que entrarem depois</span>
              </span>
            </label>
            <label className="pwa-radio">
              <input type="radio" name="pwa-clients" checked={chosen !== null} onChange={() => setAllClients(false)} />
              <span>
                <strong>Escolher clientes</strong>
              </span>
            </label>
          </fieldset>
          {chosen !== null && (
            <div className="pwa-clients">
              {clients.length > 8 && (
                <input
                  type="search"
                  className="gfb-input"
                  placeholder="Buscar cliente…"
                  aria-label="Buscar cliente"
                  value={clientQuery}
                  onChange={(e) => setClientQuery(e.target.value)}
                />
              )}
              <p className="pwa-muted">
                {chosen.length === 0
                  ? 'Nenhum cliente marcado: você não vai receber avisos de clientes.'
                  : `${chosen.length} ${chosen.length === 1 ? 'cliente marcado' : 'clientes marcados'}.`}
              </p>
              <ul className="pwa-client-list">
                {filteredClients.map((c) => (
                  <li key={c.id}>
                    <label className="pwa-check">
                      <input type="checkbox" checked={chosen.includes(c.id)} onChange={() => toggleClient(c.id)} />
                      <span>{c.name}</span>
                    </label>
                  </li>
                ))}
                {filteredClients.length === 0 && <li className="pwa-muted">Nenhum cliente encontrado.</li>}
              </ul>
            </div>
          )}
        </section>
      )}

      {/* ---------------- Meus aparelhos ---------------- */}
      <section className="glass-panel pwa-card" aria-labelledby="pwa-devices-title">
        <div className="pwa-card__head">
          <h2 id="pwa-devices-title" className="pwa-card__title">Meus aparelhos</h2>
          <Button type="button" variant="ghost" size="sm" onClick={loadDevices} aria-label="Atualizar lista de aparelhos">
            <RefreshCw size={14} />
          </Button>
        </div>
        {devicesError && <p className="pwa-muted">{devicesError}</p>}
        {!devicesError && devices === null && (
          <p className="pwa-muted" role="status">
            <Loader2 size={14} className="animate-spin" aria-hidden="true" /> Carregando…
          </p>
        )}
        {devices && devices.length === 0 && (
          <p className="pwa-muted">Nenhum aparelho recebendo avisos ainda. Ative acima para este aparelho entrar na lista.</p>
        )}
        {devices && devices.length > 0 && (
          <ul className="pwa-devices">
            {devices.map((d) => (
              <li key={d.id} className="pwa-device">
                <span className="pwa-device__icon">
                  <DeviceIcon label={d.deviceLabel} />
                </span>
                <span className="pwa-device__body">
                  <span className="pwa-device__name">{d.deviceLabel || 'Aparelho'}</span>
                  <span className="pwa-device__meta">
                    {d.createdAt ? `Ativado em ${fmtDate(d.createdAt)}` : 'Ativado'}
                    {' · '}
                    {d.lastSuccessAt ? `último aviso entregue em ${fmtDate(d.lastSuccessAt)}` : 'nenhum aviso entregue ainda'}
                  </span>
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  iconOnly
                  className="pwa-device__remove"
                  onClick={() => onRemoveDevice(d)}
                  loading={removing === d.id}
                  disabled={removing !== null}
                  aria-label={`Remover ${d.deviceLabel || 'aparelho'} da lista`}
                  title="Remover da lista"
                >
                  {removing !== d.id && <Trash2 size={16} />}
                </Button>
              </li>
            ))}
          </ul>
        )}
        <p className="pwa-muted">Trocou de celular? Remova o antigo na lixeira ao lado dele.</p>
      </section>
    </div>
  );
}
