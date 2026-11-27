import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, CloudDownload, Loader2, RefreshCw } from 'lucide-react';
import { ErrorBoundary } from '../ErrorBoundary';
import { Tabs, TabPanel } from '../organic/ui/Tabs';
import { ChipGroup } from '../organic/ui/ChipGroup';
import { EmptyState, ErrorState, LoadingState } from '../organic/ui/StateViews';
import { fmtDateTimeBRT, fmtRelative } from '../organic/ui/format';
import { TrafficContext, isApiFailure, trafficGet, trafficRequest, useTraffic } from './ui/api';
import type { ApiFailure, TrafficContextValue, TrafficTabKey } from './ui/api';
import { TRAFFIC_PERIOD_KEYS, TRAFFIC_PERIOD_LABELS } from './ui/glossary';
import { PeriodPicker, todayBRT } from '../organic/ui/PeriodPicker';
import type { ContaDTO, ContasResponse, StatusResponse, SyncResponse, TrafficPeriodKey, TrafficPresetKey } from './traffic.types';
import { TrafficOverview } from './TrafficOverview';
import { TrafficCampaigns } from './TrafficCampaigns';
import { TrafficCreatives } from './TrafficCreatives';
import { TrafficCreativeDetail } from './TrafficCreativeDetail';
import { TrafficLeads } from './TrafficLeads';
import { TrafficAudiences } from './TrafficAudiences';
import { TrafficStatus } from './TrafficStatus';
import { TrafficSettings } from './TrafficSettings';
import './traffic.css';
import { readStoredChoice, writeStored } from '../../storage';

const PERIOD_KEYS: readonly TrafficPeriodKey[] = ['hoje', 'ontem', '7d', '14d', '30d', 'este_mes', 'mes_passado', '90d'];

type UserRole = 'MASTER_AGENCY' | 'CLIENT_OWNER' | 'CLIENT_ATTENDANT';

interface AdAccount { id: string; name: string; currency: string | null }

const TAB_ID_PREFIX = 'traffic-tab';
const POLL_RUNNING_MS = 3000;
const POLL_IDLE_MS = 60000;

const ALL_TABS: Array<{ key: TrafficTabKey; label: string }> = [
  { key: 'visao_geral', label: 'Visão geral' },
  { key: 'campanhas', label: 'Campanhas' },
  { key: 'criativos', label: 'Criativos' },
  { key: 'leads', label: 'Leads' },
  { key: 'publicos', label: 'Públicos' },
  { key: 'status', label: 'Status' },
  { key: 'configuracoes', label: 'Configurações' },
];

/** Tabs whose data does not depend on the selected period. */
const TABS_SEM_PERIODO: ReadonlySet<TrafficTabKey> = new Set<TrafficTabKey>(['status', 'configuracoes']);
/** Na aba Leads, as janelas móveis vão até hoje (backend: resolveLeadsPeriodo). */
const LEADS_ATE_HOJE: ReadonlySet<TrafficPeriodKey> = new Set<TrafficPeriodKey>(['7d', '14d', '30d', '90d']);
/** Tabs that only make sense once the account has data. */
const TABS_COM_DADOS: ReadonlySet<TrafficTabKey> = new Set<TrafficTabKey>(['visao_geral', 'campanhas', 'criativos', 'leads', 'publicos']);

function normalizeAccounts(client: any): AdAccount[] {
  const out: AdAccount[] = [];
  const seen = new Set<string>();
  const raw = Array.isArray(client?.selectedAdAccounts) ? client.selectedAdAccounts : [];
  for (const a of raw) {
    if (!a || typeof a.id !== 'string' || !a.id) continue;
    const id = a.id.startsWith('act_') ? a.id : `act_${a.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name: typeof a.name === 'string' && a.name ? a.name : id, currency: typeof a.currency === 'string' && a.currency ? a.currency : null });
  }
  const ids = Array.isArray(client?.selectedAdAccountIds) ? client.selectedAdAccountIds : [];
  for (const rawId of ids) {
    if (typeof rawId !== 'string' || !rawId) continue;
    const id = rawId.startsWith('act_') ? rawId : `act_${rawId}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name: id, currency: null });
  }
  return out;
}

export function TrafficPanel({ client, userRole = 'CLIENT_ATTENDANT', allowedTabs = null, initialTab }: {
  client: any;
  userRole?: UserRole;
  /** Abas liberadas para o usuário neste cliente (null = todas). */
  allowedTabs?: readonly TrafficTabKey[] | null;
  /** Aba ao abrir (link de notificação, ex.: "leads"). Aba inválida ou não liberada cai na primeira liberada. */
  initialTab?: string | null;
}) {
  const accounts = useMemo(() => normalizeAccounts(client), [client?.selectedAdAccounts, client?.selectedAdAccountIds]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [periodo, setPeriodo] = useState<TrafficPeriodKey>(() => readStoredChoice('gfb:periodo:traffic', PERIOD_KEYS, '30d'));
  const [activeTab, setActiveTab] = useState<TrafficTabKey>(() =>
    ALL_TABS.some((t) => t.key === initialTab) ? (initialTab as TrafficTabKey) : 'visao_geral',
  );

  // Always derived from the current client's accounts: a stale choice from another client falls back to the first one.
  const conta = useMemo(() => {
    if (chosen && accounts.some((a) => a.id === chosen)) return chosen;
    return accounts[0]?.id ?? null;
  }, [accounts, chosen]);

  if (!client?.id || accounts.length === 0 || !conta) {
    return (
      <div className="organic traffic">
        <EmptyState
          title={userRole === 'MASTER_AGENCY' ? 'Nenhuma conta de anúncios vinculada' : 'Estamos configurando o seu tráfego pago'}
          description={
            userRole === 'MASTER_AGENCY'
              ? 'Abra o cadastro do cliente, conecte o token da Meta e marque as contas de anúncios em “Contas de anúncios”. Depois disso, a primeira sincronização baixa os últimos 90 dias.'
              : 'Assim que a conexão estiver pronta, os números das suas campanhas aparecem aqui. Nossa equipe já está cuidando disso.'
          }
        />
      </div>
    );
  }

  return (
    <TrafficWorkspace
      key={`${client.id}:${conta}`}
      clientId={String(client.id)}
      accounts={accounts}
      conta={conta}
      onSelectConta={setChosen}
      userRole={userRole}
      periodo={periodo}
      onChangePeriodo={(p) => { setPeriodo(p); writeStored('gfb:periodo:traffic', p); }}
      activeTab={activeTab}
      onChangeTab={setActiveTab}
      allowedTabs={allowedTabs}
    />
  );
}

interface WorkspaceProps {
  clientId: string; accounts: AdAccount[]; conta: string; onSelectConta: (id: string) => void; userRole: UserRole;
  periodo: TrafficPeriodKey; onChangePeriodo: (p: TrafficPeriodKey) => void;
  activeTab: TrafficTabKey; onChangeTab: (t: TrafficTabKey) => void;
  allowedTabs: readonly TrafficTabKey[] | null;
}

function syncErrorMessage(err: ApiFailure): string {
  if (err.status === 409) return 'Já existe uma sincronização em andamento para esta conta.';
  if (err.status === 403) return 'Seu perfil de acesso não pode iniciar sincronizações.';
  if (err.status === 429) return err.message || 'Os números de hoje acabaram de ser atualizados. Tente de novo em 1 minuto.';
  if (err.status === 0) return 'Sem conexão com o servidor. Verifique a internet e tente de novo.';
  return err.message || 'Não foi possível iniciar a sincronização.';
}

/** Mounted with key = client:account, so switching accounts drops every tab's state. */
function TrafficWorkspace(props: WorkspaceProps) {
  const { clientId, accounts, conta, onSelectConta, userRole, periodo, onChangePeriodo, activeTab, onChangeTab: changeTabRaw, allowedTabs } = props;
  const allowedKey = allowedTabs ? allowedTabs.join(',') : '*';
  const account = accounts.find((a) => a.id === conta) ?? accounts[0];

  const [refreshKey, setRefreshKey] = useState(0);
  const [creativeKey, setCreativeKey] = useState<string | null>(null);
  const [contas, setContas] = useState<ContasResponse | null>(null);
  const [contasError, setContasError] = useState<ApiFailure | null>(null);
  const [starting, setStarting] = useState(false);
  const [actionMsg, setActionMsg] = useState<{ tone: 'erro' | 'ok'; text: string } | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const requestRefresh = useCallback(() => setRefreshKey((k) => k + 1), []);
  const openCreative = useCallback((key: string) => setCreativeKey(key), []);

  // ---- account list / sync state polling (3 s while syncing, 60 s idle, paused when hidden) ----
  const pollRef = useRef<(delay?: number) => void>(() => {});
  const wasRunning = useRef<boolean | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = (ms: number) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(tick, ms);
    };
    async function tick() {
      timer = null;
      if (ac.signal.aborted || document.hidden) return;
      try {
        const r = await trafficGet<ContasResponse>(clientId, 'contas', undefined, ac.signal);
        if (ac.signal.aborted) return;
        setContas(r);
        setContasError(null);
        setNowMs(Date.now());
        const c = r.contas.find((x) => x.id === conta);
        const running = !!c?.sincronizando;
        if (wasRunning.current === true && !running) {
          setRefreshKey((k) => k + 1); // a sync just finished: reload every tab
        }
        wasRunning.current = running;
        schedule(running ? POLL_RUNNING_MS : POLL_IDLE_MS);
      } catch (e) {
        if (ac.signal.aborted) return;
        setContasError(isApiFailure(e) ? e : { status: 0, code: 'REDE', message: 'Sem conexão com o servidor.' });
        schedule(POLL_IDLE_MS);
      }
    }
    pollRef.current = (delay = 0) => schedule(delay);
    const onVisibility = () => { if (!document.hidden) schedule(0); };
    document.addEventListener('visibilitychange', onVisibility);
    tick();
    return () => {
      ac.abort();
      if (timer) clearTimeout(timer);
      pollRef.current = () => {};
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [clientId, conta]);

  const contaInfo: ContaDTO | null = contas?.contas.find((c) => c.id === conta) ?? null;
  const podeEditar = !!contas?.pode_editar;
  const running = !!contaInfo?.sincronizando;
  const firstSync = !!contaInfo && !contaInfo.sincronizada;

  const startSync = useCallback(async () => {
    setStarting(true);
    setActionMsg(null);
    try {
      const r = await trafficRequest<SyncResponse>(clientId, 'sync', { method: 'POST', conta });
      if (r && r.iniciado === false) {
        setActionMsg({ tone: 'erro', text: r.motivo || 'A sincronização não foi iniciada.' });
      } else if (contaInfo?.sincronizada) {
        // already synced: the server refreshed today's numbers from Meta
        setActionMsg({ tone: 'ok', text: 'Números de hoje atualizados agora.' });
        setRefreshKey((k) => k + 1);
        return;
      } else {
        wasRunning.current = true;
        setContas((prev) => prev && { ...prev, contas: prev.contas.map((c) => (c.id === conta ? { ...c, sincronizando: true } : c)) });
      }
      pollRef.current(POLL_RUNNING_MS);
    } catch (e) {
      const err: ApiFailure = isApiFailure(e) ? e : { status: 0, code: 'REDE', message: '' };
      setActionMsg({ tone: 'erro', text: syncErrorMessage(err) });
      if (err.status === 409) { wasRunning.current = true; pollRef.current(0); }
    } finally {
      setStarting(false);
    }
  }, [clientId, conta, contaInfo?.sincronizada]);

  // Relative "há X min" stays fresh.
  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 30000);
    return () => clearInterval(t);
  }, []);

  // Só as abas liberadas para o usuário (permissão por aba) e, Configurações, só para quem edita
  const tabs = useMemo(
    () => ALL_TABS.filter((t) => (t.key !== 'configuracoes' || podeEditar) && (allowedKey === '*' || allowedKey.split(',').includes(t.key))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [podeEditar, allowedKey],
  );
  const tabsKey = tabs.map((t) => t.key).join(',');
  // Aba atual não liberada (estado antigo, atalho de outra aba) cai na primeira liberada
  const tab: TrafficTabKey | null = tabs.some((t) => t.key === activeTab) ? activeTab : tabs[0]?.key ?? null;
  useEffect(() => {
    if (tab && tab !== activeTab) changeTabRaw(tab);
  }, [tab, activeTab, changeTabRaw]);

  /** Troca de aba só para abas liberadas (atalhos internos podem apontar para outras). */
  const onChangeTab = useCallback((t: TrafficTabKey) => {
    if (tabsKey.split(',').includes(t)) changeTabRaw(t);
  }, [tabsKey, changeTabRaw]);

  const setTab = useCallback((t: TrafficTabKey) => {
    if (!tabsKey.split(',').includes(t)) return;
    onChangeTab(t);
    if (typeof window !== 'undefined') {
      const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      document.getElementById(`${TAB_ID_PREFIX}-tab-${t}`)?.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
    }
  }, [onChangeTab, tabsKey]);

  const ctx = useMemo<TrafficContextValue>(() => ({
    clientId, conta, contaNome: contaInfo?.nome || account.name, moeda: contaInfo?.moeda || account.currency || 'BRL',
    periodo, refreshKey, podeEditar, requestRefresh, setTab, openCreative,
  }), [clientId, conta, contaInfo?.nome, contaInfo?.moeda, account.name, account.currency, periodo, refreshKey, podeEditar, requestRefresh, setTab, openCreative]);

  const semPeriodo = tab !== null && TABS_SEM_PERIODO.has(tab);
  const contaOptions = (contas?.contas.length ? contas.contas.filter((c) => accounts.some((a) => a.id === c.id)).map((c) => ({ id: c.id, nome: c.nome })) : accounts.map((a) => ({ id: a.id, nome: a.name })));
  const contaMissing = !!contas && !contaInfo;

  return (
    <TrafficContext.Provider value={ctx}>
      <div className="organic traffic" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--o-s4, 16px)', minWidth: 0 }}>
        <header style={{ display: 'flex', flexDirection: 'column', gap: 'var(--o-s3, 12px)' }}>
          <SyncBar
            contas={contas}
            contaInfo={contaInfo}
            loadError={contasError}
            onRetry={() => pollRef.current(0)}
            running={running}
            starting={starting}
            podeEditar={podeEditar}
            onSync={startSync}
            actionMsg={actionMsg}
            nowMs={nowMs}
          />
          {contas && !contas.token_ok && (
            <div className="t-banner t-banner--warn" role="alert">
              <AlertTriangle size={16} aria-hidden="true" />
              <div>
                {userRole === 'MASTER_AGENCY' ? (
                  <>
                    <strong>O token da Meta deste cliente está inválido ou expirou.</strong>{' '}
                    <span className="o-muted">Os dados já baixados continuam aqui, mas nada novo chega até alguém reconectar o token no cadastro do cliente.</span>
                  </>
                ) : (
                  <>
                    <strong>Estamos ajustando a conexão com a Meta; a agência já foi avisada.</strong>{' '}
                    <span className="o-muted">Os números já carregados continuam aqui, mas pode haver atraso nas novidades até lá.</span>
                  </>
                )}
              </div>
            </div>
          )}

          <div className="t-toolbar">
            <div className="o-row" style={{ minWidth: 0 }}>
              <span className="o-label" id="traffic-conta-label">Conta</span>
              {contaOptions.length > 1 ? (
                <select
                  className="t-select"
                  aria-labelledby="traffic-conta-label"
                  value={conta}
                  onChange={(e) => onSelectConta(e.target.value)}
                >
                  {contaOptions.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
                </select>
              ) : (
                <span aria-labelledby="traffic-conta-label" className="t-conta-nome">{ctx.contaNome}</span>
              )}
              {contaInfo && contaInfo.status !== null && contaInfo.status !== 1 && (
                <span className="o-badge o-badge--neg">{contaInfo.status_label}</span>
              )}
            </div>
          </div>

          {tab && (
            <Tabs<TrafficTabKey> tabs={tabs} active={tab} onChange={onChangeTab} ariaLabel="Seções de tráfego pago" idPrefix={TAB_ID_PREFIX} />
          )}

          {tab && <div className="o-row" style={{ minWidth: 0 }}>
            <span className="o-label">Período</span>
            {semPeriodo ? (
              <span className="o-muted" role="note">Esta aba não depende do período.</span>
            ) : (
              <PeriodPicker<TrafficPresetKey>
                presets={TRAFFIC_PERIOD_KEYS.map((k) => ({ value: k, label: TRAFFIC_PERIOD_LABELS[k] }))}
                value={periodo}
                onChange={onChangePeriodo}
              />
            )}
            {tab === 'leads' && (LEADS_ATE_HOJE.has(periodo) || periodo.endsWith(`~${todayBRT()}`)) && (
              <span className="o-muted o-xs" role="note" title="Na aba Leads, os períodos de dias corridos vão até agora; os números de campanhas terminam ontem, como na Meta.">
                inclui hoje
              </span>
            )}
          </div>}
        </header>

        {!tab ? (
          !contas && !contasError ? (
            <LoadingState variant="kpis" label="Carregando a conta de anúncios…" />
          ) : (
            <EmptyState title="Nenhuma aba liberada" description="Seu acesso a este cliente não inclui nenhuma aba de tráfego pago disponível para o seu perfil. Fale com a agência." />
          )
        ) : (
        <TabPanel idPrefix={TAB_ID_PREFIX} tabKey={tab}>
          <ErrorBoundary key={tab} fallbackTitle="Esta aba encontrou um erro inesperado.">
            {contaMissing ? (
              <EmptyState
                title="Conta não encontrada"
                description="Esta conta de anúncios não está mais entre as contas vinculadas ao cliente. Confira o cadastro do cliente."
              />
            ) : !contas && !contasError && TABS_COM_DADOS.has(tab) ? (
              <LoadingState variant="kpis" label="Carregando a conta de anúncios…" />
            ) : firstSync && TABS_COM_DADOS.has(tab) ? (
              <FirstSyncState running={running} podeEditar={podeEditar} starting={starting} onSync={startSync} />
            ) : (
              <>
                {tab === 'visao_geral' && <TrafficOverview />}
                {tab === 'campanhas' && <TrafficCampaigns />}
                {tab === 'criativos' && <TrafficCreatives />}
                {tab === 'leads' && <TrafficLeads />}
                {tab === 'publicos' && <TrafficAudiences />}
                {tab === 'status' && <TrafficStatus />}
                {tab === 'configuracoes' && podeEditar && <TrafficSettings />}
              </>
            )}
          </ErrorBoundary>
        </TabPanel>
        )}

        {creativeKey && (
          <ErrorBoundary key={creativeKey} fallbackTitle="O detalhe do criativo encontrou um erro inesperado." onReset={() => setCreativeKey(null)}>
            <TrafficCreativeDetail creativeKey={creativeKey} onClose={() => setCreativeKey(null)} />
          </ErrorBoundary>
        )}
      </div>
    </TrafficContext.Provider>
  );
}

function SyncBar(p: {
  contas: ContasResponse | null; contaInfo: ContaDTO | null; loadError: ApiFailure | null; onRetry: () => void;
  running: boolean; starting: boolean; podeEditar: boolean; onSync: () => void;
  actionMsg: { tone: 'erro' | 'ok'; text: string } | null; nowMs: number;
}) {
  const { contas, contaInfo, running, starting, podeEditar, nowMs } = p;
  if (!contas) {
    if (p.loadError) {
      return <ErrorState title="Não foi possível carregar a conta de anúncios." error={p.loadError} onRetry={p.onRetry} />;
    }
    return (
      <div className="o-card" role="status" aria-live="polite" style={{ padding: '10px 14px', fontSize: 'var(--fs-sm)' }}>
        <span className="o-muted">Verificando a atualização dos dados…</span>
      </div>
    );
  }
  // Only a completed first sync counts as "data up to date"; a lone job that finished earlier does not.
  const ultima = contaInfo?.sincronizada ? contaInfo.ultima_sync ?? null : null;
  const tone = running ? 'info' : !ultima ? 'idle' : 'ok';
  const Icon = running ? Loader2 : ultima ? CheckCircle2 : CloudDownload;
  const anuncio = running ? 'Sincronização da conta de anúncios em andamento.' : ultima ? 'Dados de anúncios atualizados.' : 'Os dados desta conta ainda não foram baixados.';
  return (
    <div className={`t-syncbar t-syncbar--${tone} no-print`}>
      <span className="o-sr-only" role="status" aria-live="polite">{anuncio}</span>
      <div className="t-syncbar-text">
        <Icon size={16} className={running ? 'animate-spin' : undefined} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
        <div style={{ minWidth: 0 }}>
          {running ? (
            <>
              <strong>Baixando dados da Meta…</strong>{' '}
              <span className="o-muted">{contaInfo?.sincronizada ? 'Os números serão atualizados quando terminar.' : 'A primeira vez pode levar alguns minutos.'}</span>
            </>
          ) : ultima ? (
            <>
              <strong title={fmtDateTimeBRT(ultima)}>Dados atualizados {fmtRelative(ultima, nowMs)}</strong>
              <span className="o-muted"> · {fmtDateTimeBRT(ultima)} · histórico gravado todo dia às 01:30, leads a cada 5 min; “hoje” vem ao vivo da Meta</span>
            </>
          ) : (
            <span className="o-muted">
              {contaInfo && !contaInfo.sincronizada ? 'A primeira sincronização desta conta ainda não foi concluída.' : 'Os dados desta conta ainda não foram baixados.'}
              {!podeEditar ? ' A primeira sincronização começa sozinha em até 5 minutos.' : ''}
            </span>
          )}
          {p.actionMsg && (
            <div role="alert" style={{ color: p.actionMsg.tone === 'erro' ? 'var(--o-warn)' : 'var(--o-pos)', marginTop: 'var(--space-1)' }}>{p.actionMsg.text}</div>
          )}
        </div>
      </div>
      {podeEditar && (
        <button type="button" className="o-btn" onClick={p.onSync} disabled={running || starting}>
          <RefreshCw size={14} aria-hidden="true" className={running || starting ? 'animate-spin' : undefined} />
          {running ? 'Sincronizando' : starting ? 'Atualizando…' : 'Atualizar agora'}
        </button>
      )}
      {running && <div className="t-syncbar-progress" role="progressbar" aria-label="Sincronização em andamento" />}
    </div>
  );
}

const JOB_LABELS: Record<string, string> = {
  conta: 'Situação da conta', estrutura: 'Campanhas, conjuntos e anúncios', backfill: 'Histórico de 90 dias',
  insights: 'Números diários', criativos: 'Criativos e capas', leads: 'Leads dos formulários', publicos: 'Públicos',
};

/** Shown instead of empty data while the account has never finished a sync. */
function FirstSyncState(p: { running: boolean; podeEditar: boolean; starting: boolean; onSync: () => void }) {
  const { clientId, conta, refreshKey } = useTraffic();
  const [status, setStatus] = useState<StatusResponse | null>(null);
  useEffect(() => {
    if (!p.running) return;
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      try {
        const s = await trafficGet<StatusResponse>(clientId, 'status', { conta }, ac.signal);
        if (!ac.signal.aborted) setStatus(s);
      } catch { /* the step list is optional */ }
      if (!ac.signal.aborted) timer = setTimeout(tick, POLL_RUNNING_MS);
    };
    tick();
    return () => { ac.abort(); if (timer) clearTimeout(timer); };
  }, [clientId, conta, p.running, refreshKey]);

  const rotinas = status?.sync.rotinas ?? [];
  return (
    <div className="o-card">
      <div className="o-card-body" style={{ alignItems: 'center', textAlign: 'center', padding: 'var(--o-s6) var(--o-s4)' }}>
        {p.running ? <Loader2 size={24} className="animate-spin" aria-hidden="true" color="var(--o-info)" /> : <CloudDownload size={24} aria-hidden="true" color="var(--o-text-2)" />}
        <div className="o-state-title" style={{ fontSize: 'var(--fs-lg)', fontWeight: 700 }}>
          {p.running ? 'Primeira sincronização em andamento' : 'Esta conta ainda não foi sincronizada'}
        </div>
        <p className="o-muted" style={{ maxWidth: 520, margin: 0 }}>
          {p.running
            ? 'Estamos baixando da Meta as campanhas, os últimos 90 dias de números, os criativos e os leads. Isso pode levar alguns minutos; esta tela se atualiza sozinha.'
            : p.podeEditar
              ? 'Inicie a primeira sincronização para baixar campanhas, os últimos 90 dias de números, criativos e leads.'
              : 'A primeira sincronização começa sozinha em até 5 minutos. Volte em instantes.'}
        </p>
        {rotinas.length > 0 && (
          <ul className="t-steps" aria-label="Etapas da sincronização">
            {rotinas.map((r) => (
              <li key={r.job}>
                {r.status === 'rodando' ? <Loader2 size={14} className="animate-spin" aria-hidden="true" color="var(--o-info)" />
                  : r.status === 'ok' ? <CheckCircle2 size={14} aria-hidden="true" color="var(--o-pos)" />
                  : r.status === 'erro' || r.status === 'parcial' ? <AlertTriangle size={14} aria-hidden="true" color="var(--o-warn)" />
                  : <span className="t-step-dot" aria-hidden="true" />}
                <span>{r.label || JOB_LABELS[r.job] || r.job}</span>
                <span className="o-muted o-xs">
                  {r.status === 'rodando' ? 'em andamento' : r.status === 'ok' ? 'concluído' : r.status === 'erro' ? 'erro' : r.status === 'parcial' ? 'parcial' : 'aguardando'}
                </span>
              </li>
            ))}
          </ul>
        )}
        {!p.running && p.podeEditar && (
          <button type="button" className="o-btn o-btn--primary" onClick={p.onSync} disabled={p.starting}>
            <RefreshCw size={14} aria-hidden="true" className={p.starting ? 'animate-spin' : undefined} />
            {p.starting ? 'Iniciando…' : 'Sincronizar agora'}
          </button>
        )}
      </div>
    </div>
  );
}

export default TrafficPanel;
