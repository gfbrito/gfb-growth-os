import { useCallback, useEffect, useMemo, useState } from 'react';
import { Activity, FileText } from 'lucide-react';
import { ErrorBoundary } from '../ErrorBoundary';
import { SyncStatusBar } from './SyncStatusBar';
import { OrganicOverview } from './OrganicOverview';
import { OrganicContents } from './OrganicContents';
import { OrganicRanking } from './OrganicRanking';
import { OrganicReels, OrganicStories } from './OrganicReelsStories';
import { OrganicAudience } from './OrganicAudience';
import { OrganicComments } from './OrganicComments';
import { OrganicPerformance } from './OrganicPerformance';
import { OrganicReportModal } from './OrganicReportModal';
import { OrganicDiagnosticModal } from './OrganicDiagnosticModal';
import { OrganicContext, type OrganicContextValue } from './ui/api';
import { Tabs, TabPanel } from './ui/Tabs';
import { ChipGroup } from './ui/ChipGroup';
import { EmptyState } from './ui/StateViews';
import { PERIOD_LABELS } from './ui/format';
import { TokenBanner } from './features/TokenBanner';
import type { OrganicTabKey, PeriodKeyDTO, PeriodPresetDTO } from './organic.types';
import { PeriodPicker } from './ui/PeriodPicker';
import { readStoredChoice, writeStored } from '../../storage';

type UserRole = 'MASTER_AGENCY' | 'CLIENT_OWNER' | 'CLIENT_ATTENDANT';

interface IgAccount {
  id: string;
  username?: string;
  name?: string;
}

const TAB_ID_PREFIX = 'organic-tab';

const TABS: Array<{ key: OrganicTabKey; label: string }> = [
  { key: 'visao_geral', label: 'Visão geral' },
  { key: 'conteudos', label: 'Conteúdos' },
  { key: 'ranking', label: 'Ranking' },
  { key: 'reels', label: 'Reels' },
  { key: 'stories', label: 'Stories' },
  { key: 'publico', label: 'Público' },
  { key: 'comentarios', label: 'Comentários' },
  { key: 'desempenho', label: 'Desempenho' },
];

/** Abas cujos dados não dependem do período selecionado. */
const TABS_SEM_PERIODO: ReadonlySet<OrganicTabKey> = new Set<OrganicTabKey>(['publico', 'comentarios']);

const PERIOD_KEYS: PeriodPresetDTO[] = ['hoje', 'ontem', '7d', '30d', 'este_mes', 'mes_passado', 'todo'];

function accountLabel(acc: IgAccount): string {
  return `@${acc.username || acc.name || acc.id}`;
}

export function OrganicPanel({ client, userRole = 'CLIENT_ATTENDANT', allowedTabs = null }: {
  client: any;
  userRole?: UserRole;
  /** Abas liberadas para o usuário neste cliente (null = todas). */
  allowedTabs?: readonly OrganicTabKey[] | null;
}) {
  const accounts: IgAccount[] = useMemo(() => {
    const raw = client?.selectedInstagramAccounts;
    if (!Array.isArray(raw)) return [];
    return raw.filter((a: any) => a && typeof a.id === 'string' && a.id.length > 0);
  }, [client?.selectedInstagramAccounts]);

  const [chosenIg, setChosenIg] = useState<string | null>(null);
  const [periodo, setPeriodo] = useState<PeriodKeyDTO>(() => readStoredChoice('gfb:periodo:organic', PERIOD_KEYS, '30d'));
  const [activeTab, setActiveTab] = useState<OrganicTabKey>('visao_geral');

  // A conta selecionada é sempre derivada das contas do cliente atual: ao trocar de cliente,
  // uma escolha antiga que não pertence a ele cai para a primeira conta (nunca busca com IG alheio).
  const igUserId = useMemo(() => {
    if (chosenIg && accounts.some((a) => a.id === chosenIg)) return chosenIg;
    return accounts[0]?.id ?? null;
  }, [accounts, chosenIg]);

  if (!client?.id || accounts.length === 0 || !igUserId) {
    return (
      <div className="organic">
        <EmptyState
          title={userRole === 'MASTER_AGENCY' ? 'Nenhuma conta do Instagram vinculada' : 'Estamos configurando o seu Instagram'}
          description={
            userRole === 'MASTER_AGENCY'
              ? 'Conecte o token da Meta e selecione as contas do Instagram no cadastro do cliente para ver as métricas orgânicas.'
              : 'Assim que a conexão estiver pronta, as métricas do seu perfil aparecem aqui. Nossa equipe já está cuidando disso.'
          }
        />
      </div>
    );
  }

  const account = accounts.find((a) => a.id === igUserId) ?? accounts[0];

  return (
    <OrganicWorkspace
      key={`${client.id}:${igUserId}`}
      clientId={String(client.id)}
      clientName={client.tradeName || client.name || ''}
      accounts={accounts}
      igUserId={igUserId}
      username={account.username || account.name || ''}
      onSelectIg={setChosenIg}
      userRole={userRole}
      periodo={periodo}
      onChangePeriodo={(p) => { setPeriodo(p); writeStored('gfb:periodo:organic', p); }}
      activeTab={activeTab}
      onChangeTab={setActiveTab}
      allowedTabs={allowedTabs}
    />
  );
}

interface WorkspaceProps {
  clientId: string;
  clientName: string;
  accounts: IgAccount[];
  igUserId: string;
  username: string;
  onSelectIg: (id: string) => void;
  userRole: UserRole;
  periodo: PeriodKeyDTO;
  onChangePeriodo: (p: PeriodKeyDTO) => void;
  activeTab: OrganicTabKey;
  onChangeTab: (t: OrganicTabKey) => void;
  allowedTabs: readonly OrganicTabKey[] | null;
}

/** Montado com key = cliente:conta, então toda troca de conta descarta o estado das abas. */
function OrganicWorkspace(props: WorkspaceProps) {
  const { clientId, clientName, accounts, igUserId, username, onSelectIg, userRole, periodo, onChangePeriodo, activeTab: activeRaw, onChangeTab: changeTabRaw, allowedTabs } = props;

  // Só as abas liberadas para o usuário (permissão por aba)
  const allowedKey = allowedTabs ? allowedTabs.join(',') : '*';
  const tabs = useMemo(
    () => (allowedKey === '*' ? TABS : TABS.filter((t) => allowedKey.split(',').includes(t.key))),
    [allowedKey],
  );
  // Aba atual não liberada cai na primeira liberada
  const activeTab: OrganicTabKey | null = tabs.some((t) => t.key === activeRaw) ? activeRaw : tabs[0]?.key ?? null;
  useEffect(() => {
    if (activeTab && activeTab !== activeRaw) changeTabRaw(activeTab);
  }, [activeTab, activeRaw, changeTabRaw]);
  /** Atalhos internos (ex.: Visão geral → Comentários) só levam a abas liberadas. */
  const onChangeTab = useCallback(
    (t: OrganicTabKey) => {
      if (tabs.some((x) => x.key === t)) changeTabRaw(t);
    },
    [tabs, changeTabRaw],
  );
  // O boletim mensal resume a conta inteira: segue a permissão da Visão geral
  const canReport = tabs.some((t) => t.key === 'visao_geral');

  const [refreshKey, setRefreshKey] = useState(0);
  const [reportOpen, setReportOpen] = useState(false);
  const [diagnosticOpen, setDiagnosticOpen] = useState(false);

  const requestRefresh = useCallback(() => setRefreshKey((k) => k + 1), []);
  const openDiagnostic = useCallback(() => setDiagnosticOpen(true), []);

  const ctx = useMemo<OrganicContextValue>(
    () => ({
      clientId,
      igUserId,
      username,
      clientName,
      periodo,
      refreshKey,
      userRole,
      canTriggerSync: userRole !== 'CLIENT_ATTENDANT',
      canEditPreferences: userRole !== 'CLIENT_ATTENDANT',
      requestRefresh,
      openDiagnostic,
    }),
    [clientId, igUserId, username, clientName, periodo, refreshKey, userRole, requestRefresh, openDiagnostic],
  );

  const semPeriodo = activeTab !== null && TABS_SEM_PERIODO.has(activeTab);

  return (
    <OrganicContext.Provider value={ctx}>
      <div className="organic" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--o-s4, 16px)', minWidth: 0 }}>
        <header style={{ display: 'flex', flexDirection: 'column', gap: 'var(--o-s3, 12px)' }}>
          <SyncStatusBar onFinished={requestRefresh} />
          <TokenBanner />

          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--o-s3, 12px)' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--o-s2, 8px)', minWidth: 0 }}>
              <span className="o-label" id="organic-conta-label">Conta</span>
              {accounts.length > 1 ? (
                <ChipGroup
                  ariaLabel="Conta do Instagram"
                  size="sm"
                  options={accounts.map((a) => ({ value: a.id, label: accountLabel(a) }))}
                  value={igUserId}
                  onChange={onSelectIg}
                />
              ) : (
                <span aria-labelledby="organic-conta-label" style={{ fontWeight: 600, color: 'var(--o-text)' }}>
                  {accountLabel(accounts[0])}
                </span>
              )}
            </div>
            <div className="no-print" style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--o-s2, 8px)' }}>
              {canReport && (
                <button type="button" className="o-btn o-btn--primary" onClick={() => setReportOpen(true)}>
                  <FileText size={14} aria-hidden="true" />
                  Boletim mensal
                </button>
              )}
              <button type="button" className="o-btn o-btn--ghost" onClick={openDiagnostic}>
                <Activity size={14} aria-hidden="true" />
                Diagnóstico
              </button>
            </div>
          </div>

          {activeTab && <Tabs<OrganicTabKey>
            tabs={tabs}
            active={activeTab}
            onChange={onChangeTab}
            ariaLabel="Seções do Instagram orgânico"
            idPrefix={TAB_ID_PREFIX}
          />}

          {activeTab && <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--o-s2, 8px)', minWidth: 0 }}>
            <span className="o-label">Período</span>
            {semPeriodo ? (
              <span className="o-muted" role="note">Esta aba não depende do período.</span>
            ) : (
              <PeriodPicker<PeriodPresetDTO>
                presets={PERIOD_KEYS.map((k) => ({ value: k, label: PERIOD_LABELS[k] }))}
                value={periodo}
                onChange={onChangePeriodo}
              />
            )}
          </div>}
        </header>

        {!activeTab ? (
          <EmptyState title="Nenhuma aba liberada" description="Seu acesso a este cliente não inclui nenhuma aba do Instagram orgânico. Fale com a agência." />
        ) : (
        <TabPanel idPrefix={TAB_ID_PREFIX} tabKey={activeTab}>
          <ErrorBoundary key={activeTab} fallbackTitle="Esta aba encontrou um erro inesperado.">
            {activeTab === 'visao_geral' && <OrganicOverview onNavigateTab={onChangeTab} onOpenDiagnostic={openDiagnostic} />}
            {activeTab === 'conteudos' && <OrganicContents />}
            {activeTab === 'ranking' && <OrganicRanking />}
            {activeTab === 'reels' && <OrganicReels />}
            {activeTab === 'stories' && <OrganicStories />}
            {activeTab === 'publico' && <OrganicAudience />}
            {activeTab === 'comentarios' && <OrganicComments />}
            {activeTab === 'desempenho' && <OrganicPerformance />}
          </ErrorBoundary>
        </TabPanel>
        )}

        {reportOpen && canReport && <OrganicReportModal open onClose={() => setReportOpen(false)} />}
        {diagnosticOpen && <OrganicDiagnosticModal open onClose={() => setDiagnosticOpen(false)} />}
      </div>
    </OrganicContext.Provider>
  );
}

export default OrganicPanel;
