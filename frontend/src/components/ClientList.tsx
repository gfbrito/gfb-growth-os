import React, { useState, useEffect } from 'react';
import {
  Users,
  Plus,
  Search,
  Filter,
  MoreVertical,
  Building2,
  Phone,
  Mail,
  TrendingUp,
  Shield,
  ChevronRight,
  RefreshCw,
  Circle,
} from 'lucide-react';
import type { MainMetric, MetricStatus, MetricWindow, Portfolio, PortfolioRow } from '../portfolio';
import { activateOnKey } from './ui/clickable';
import { Button } from './ui/Button';

interface ClientSummary {
  id: string;
  name: string;
  tradeName?: string;
  slug: string;
  document?: string;
  documentType: string;
  status: string;
  segment?: string;
  whatsapp?: string;
  email?: string;
  managerId?: string;
  origin?: string;
  contractTotalCents: number;
  billingType: string;
  adBudgetCents: number;
  metaTokenValid: boolean;
  isActive: boolean;
  createdAt: string;
}

/** Colunas: cliente, status, contrato, métrica principal, saúde, cadastro, ações. */
const GRID_COLUMNS = 'minmax(180px, 1fr) 100px 110px minmax(340px, 1.7fr) 200px 90px 140px';
const GRID_MIN_WIDTH = '1230px';

const STATUS_MAP: Record<string, { label: string; color: string; bg: string }> = {
  ATIVO: { label: 'Ativo', color: 'var(--accent-green)', bg: 'rgba(16, 185, 129, 0.12)' },
  PAUSADO: { label: 'Pausado', color: '#F59E0B', bg: 'rgba(245, 158, 11, 0.12)' },
  ONBOARDING: { label: 'Onboarding', color: '#0EA5E9', bg: 'rgba(14, 165, 233, 0.12)' },
  CANCELADO: { label: 'Cancelado', color: '#F43F5E', bg: 'rgba(244, 63, 94, 0.12)' },
};

function formatCurrency(cents: number): string {
  return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' });
}

function StatusBadge({ status }: { status: string }) {
  const config = STATUS_MAP[status] || STATUS_MAP.ATIVO;
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 'var(--space-1)',
        padding: '3px 10px',
        borderRadius: '20px',
        fontSize: 'var(--fs-xs)',
        fontWeight: 600,
        background: config.bg,
        color: config.color,
        letterSpacing: '0.02em',
      }}
    >
      <Circle size={14} fill={config.color} color={config.color} />
      {config.label}
    </span>
  );
}

const TOKEN_LABEL: Record<PortfolioRow['token'], { text: string; color: string }> = {
  ok: { text: 'Token ok', color: 'var(--accent-green)' },
  expiring: { text: 'Token vence', color: '#F59E0B' },
  invalid: { text: 'Token inválido', color: '#F43F5E' },
  missing: { text: 'Sem token', color: 'var(--text-dim)' },
};

/** "há 3 h", "há 2 d"; sem data = nunca sincronizou. */
function timeAgo(iso: string | null): string {
  if (!iso) return 'nunca sincronizou';
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (mins < 60) return `há ${mins} min`;
  if (mins < 1440) return `há ${Math.round(mins / 60)} h`;
  return `há ${Math.round(mins / 1440)} d`;
}

/** Pior primeiro: alertas críticos, depois tarefas atrasadas. */
function severity(r: PortfolioRow | undefined): number {
  return r ? r.criticalAlerts * 1000 + r.overdueTasks : -1;
}

function HealthCell({ row }: { row: PortfolioRow }) {
  const tk = TOKEN_LABEL[row.token];
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', fontSize: 'var(--fs-sm)', paddingRight: 'var(--space-2)' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-1) var(--space-3)', alignItems: 'center' }}>
        <span style={{ color: tk.color, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 'var(--space-1)' }}>
          <Shield size={14} aria-hidden="true" />
          {tk.text}{row.token === 'expiring' && row.tokenDaysLeft !== null ? ` (${row.tokenDaysLeft} d)` : ''}
        </span>
        {row.criticalAlerts > 0 && (
          <span
            title={row.alerts.map((a) => a.message).join(' · ')}
            style={{ color: '#F43F5E', fontWeight: 700 }}
          >
            {row.criticalAlerts} {row.criticalAlerts === 1 ? 'alerta crítico' : 'alertas críticos'}
          </span>
        )}
        {row.overdueTasks > 0 && (
          <span style={{ color: '#F59E0B', fontWeight: 700 }}>
            {row.overdueTasks} {row.overdueTasks === 1 ? 'tarefa atrasada' : 'tarefas atrasadas'}
          </span>
        )}
      </div>
      <div style={{ color: '#94A3B8' }}>
        Leads: <strong style={{ color: '#F1F5F9' }}>{row.leads24h}</strong> em 24 h · <strong style={{ color: '#F1F5F9' }}>{row.leads7d}</strong> em 7 d
      </div>
      <div style={{ color: 'var(--text-dim)' }}>Sync: {timeAgo(row.lastSyncAt)}</div>
    </div>
  );
}

// ---------- Métrica principal (Meta Ads) ----------

const STATUS_STYLE: Record<MetricStatus, { color: string; text: string; tint: string }> = {
  bom: { color: 'var(--accent-green)', text: 'bom', tint: 'rgba(16, 185, 129, 0.12)' },
  atencao: { color: '#F59E0B', text: 'atenção', tint: 'rgba(245, 158, 11, 0.12)' },
  ruim: { color: '#F43F5E', text: 'ruim', tint: 'rgba(244, 63, 94, 0.12)' },
  sem_meta: { color: 'var(--text-dim)', text: 'sem meta', tint: 'rgba(148, 163, 184, 0.10)' },
  sem_dados: { color: 'var(--text-dim)', text: 'sem investimento', tint: 'rgba(148, 163, 184, 0.10)' },
};

/** Ordem de gravidade: o pior status dá a cor do cliente. */
const STATUS_RANK: Record<MetricStatus, number> = { ruim: 4, atencao: 3, bom: 2, sem_meta: 1, sem_dados: 0 };

const AUTO_HINT = 'Escolha a métrica principal no cadastro do cliente, aba Metas';

function overallStatus(m: MainMetric): MetricStatus {
  const all = m.produtos.length > 0 ? m.produtos.map((p) => p.semana.status) : [m.semana.status];
  return all.reduce((worst, s) => (STATUS_RANK[s] > STATUS_RANK[worst] ? s : worst), all[0]);
}

function semMetaHint(m: MainMetric): string {
  if (m.objetivo === 'seguidores') return 'Defina a meta de novos seguidores no cadastro do cliente, aba Metas';
  if (m.objetivo === 'faturamento') return 'Defina o ROAS alvo no cadastro do cliente, aba Metas';
  return 'Defina o custo-meta no cadastro do cliente, aba Metas';
}

function fmtInt(n: number): string {
  return Math.round(n).toLocaleString('pt-BR');
}

/** Reais compactos: centavos só abaixo de R$ 10 ("R$ 8,10", "R$ 48", "R$ 12.400"). */
function fmtMoney(v: number): string {
  const d = Math.abs(v) < 10 ? 2 : 0;
  return `R$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
}

function fmtRoas(v: number): string {
  return v.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

/** "2026-11-15" → "15/11" */
function ddmm(iso: string): string {
  const [, mm, dd] = iso.split('-');
  return dd && mm ? `${dd}/${mm}` : iso;
}

function countWord(m: MainMetric, n: number): string {
  if (m.objetivo === 'seguidores') return n === 1 || n === -1 ? 'seguidor' : 'seguidores';
  if (m.tipo === 'alcance') return n === 1 ? 'alcançada' : 'alcançadas';
  return n === 1 ? m.labelSingular : m.label.toLowerCase();
}

/** Texto principal de um período. `full` = linha da semana (mais detalhada); senão, linha do mês. */
function windowText(m: MainMetric, w: MetricWindow, full: boolean): { main: string; extra?: string } {
  const n = w.resultados;
  if (m.objetivo === 'seguidores') {
    return { main: `${n >= 0 ? '+' : ''}${fmtInt(n)} ${countWord(m, n)}` };
  }
  if (m.objetivo === 'faturamento') {
    if (w.faturamento !== null && w.faturamento > 0) {
      const roas = w.roas !== null ? ` · ROAS ${fmtRoas(w.roas)}` : '';
      return {
        main: `${fmtMoney(w.faturamento)}${full ? ' faturados' : ''}${roas}`,
        extra: full && m.tipo ? `${fmtInt(n)} ${countWord(m, n)}` : undefined,
      };
    }
    return { main: w.investimento > 0 ? `${fmtMoney(w.investimento)} investidos, sem faturamento` : 'nada investido' };
  }
  const count = `${fmtInt(n)} ${countWord(m, n)}`;
  if (w.custo === null) {
    return { main: w.investimento > 0 ? `${count} · ${fmtMoney(w.investimento)} investidos` : count };
  }
  let cost = fmtMoney(w.custo);
  if (m.tipo === 'alcance') cost += ' por mil';
  else if (full) cost += ` por ${m.labelSingular}`;
  const roas = m.tipo === 'compras' && w.roas !== null ? ` · ROAS ${fmtRoas(w.roas)}` : '';
  return { main: `${count} · ${cost}${roas}` };
}

function targetText(m: MainMetric, targetCost: number | null): string {
  if (m.objetivo === 'seguidores') {
    return m.metaSeguidoresMes !== null ? `meta do mês: ${fmtInt(m.metaSeguidoresMes)} seguidores` : 'sem meta de seguidores';
  }
  if (m.objetivo === 'faturamento') {
    return m.targetRoas !== null ? `meta: ROAS ${fmtRoas(m.targetRoas)}` : 'sem ROAS alvo';
  }
  if (targetCost === null) return 'sem custo-meta';
  return `meta: ${fmtMoney(targetCost)} ${m.tipo === 'alcance' ? 'por mil alcançadas' : `por ${m.labelSingular}`}`;
}

function windowTooltip(label: string, m: MainMetric, w: MetricWindow, showSpend: boolean): string {
  const parts = [`${label} ${ddmm(w.inicio)}–${ddmm(w.fim)}`];
  if (showSpend) parts.push(`investido ${fmtMoney(w.investimento)}`);
  if (w.faturamento !== null && m.objetivo !== 'seguidores') parts.push(`faturado ${fmtMoney(w.faturamento)}`);
  return parts.join(' · ');
}

function StatusTag({ status, hint }: { status: MetricStatus; hint?: string }) {
  const st = STATUS_STYLE[status];
  return (
    <span
      title={hint}
      style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', color: st.color, fontWeight: 700, whiteSpace: 'nowrap', fontSize: 'var(--fs-xs)' }}
    >
      <Circle size={8} fill={st.color} color={st.color} aria-hidden="true" />
      {st.text}
    </span>
  );
}

const lineText: React.CSSProperties = { color: '#F1F5F9', fontWeight: 600, fontSize: 'var(--fs-sm)', minWidth: 0 };
const monthText: React.CSSProperties = { color: 'var(--text-dim)', fontSize: 'var(--fs-xs)', marginTop: '1px' };
const nameText: React.CSSProperties = {
  color: '#94A3B8',
  fontSize: 'var(--fs-sm)',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

/** Uma linha (semana) + o mês embaixo, menor. `name` só quando há produtos. */
function MetricLine({
  m,
  name,
  semana,
  mes,
  targetCost,
}: {
  m: MainMetric;
  name?: string;
  semana: MetricWindow;
  mes: MetricWindow | null;
  targetCost: number | null;
}) {
  const showSpend = m.objetivo !== 'seguidores';
  const wk = windowText(m, semana, true);
  const mo = mes ? windowText(m, mes, false) : null;
  const tooltip = [
    name ? name : null,
    windowTooltip('Últimos 7 dias', m, semana, showSpend),
    mes ? windowTooltip('Mês', m, mes, showSpend) : null,
    targetText(m, targetCost),
  ].filter(Boolean).join('\n');
  const statusHint = semana.status === 'sem_meta' ? semMetaHint(m) : undefined;
  return (
    <>
      {name !== undefined && <div style={nameText} title={name}>{name}</div>}
      <div title={tooltip} style={{ minWidth: 0 }}>
        <div style={lineText}>
          {wk.main}
          {wk.extra && <span style={{ color: 'var(--text-dim)', fontWeight: 500, fontSize: 'var(--fs-xs)' }}> · {wk.extra}</span>}
        </div>
        {mo && <div style={monthText}>mês: {mo.main}</div>}
      </div>
      <div style={{ paddingTop: '1px' }}>
        <StatusTag status={semana.status} hint={statusHint} />
      </div>
    </>
  );
}

function MetricCell({ m }: { m: MainMetric }) {
  const overall = overallStatus(m);
  const st = STATUS_STYLE[overall];
  const hasProducts = m.produtos.length > 0;
  const showOutros = hasProducts && m.outros !== null && m.outros.semana > 0;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', paddingRight: 'var(--space-3)', minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '5px',
            padding: '2px 8px',
            borderRadius: '20px',
            background: st.tint,
            color: overall === 'sem_meta' || overall === 'sem_dados' ? '#CBD5E1' : st.color,
            fontSize: 'var(--fs-xs)',
            fontWeight: 700,
            letterSpacing: '0.02em',
          }}
          title={`Objetivo: ${m.objetivoLabel} · situação: ${st.text}`}
        >
          <Circle size={7} fill={st.color} color={st.color} aria-hidden="true" />
          {m.objetivoLabel}
        </span>
        {m.auto && (
          <span title={AUTO_HINT} style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)', cursor: 'help' }}>
            (automático)
          </span>
        )}
      </div>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: hasProducts ? 'minmax(48px, 76px) minmax(0, 1fr) auto' : 'minmax(0, 1fr) auto',
          columnGap: 'var(--space-2)',
          rowGap: '5px',
          alignItems: 'start',
        }}
      >
        {hasProducts ? (
          m.produtos.map((p) => (
            <MetricLine key={p.id} m={m} name={p.name} semana={p.semana} mes={p.mes} targetCost={p.targetCost ?? m.targetCost} />
          ))
        ) : (
          <MetricLine m={m} semana={m.semana} mes={m.mes} targetCost={m.targetCost} />
        )}
        {showOutros && m.outros && (
          <>
            <div style={nameText}>Outros</div>
            <div title="Investimento em campanhas que não são de nenhum produto" style={{ minWidth: 0 }}>
              <div style={{ ...lineText, color: '#94A3B8', fontWeight: 500 }}>{fmtMoney(m.outros.semana)} investidos</div>
              {m.outros.mes !== null && <div style={monthText}>mês: {fmtMoney(m.outros.mes)}</div>}
            </div>
            <div />
          </>
        )}
      </div>
    </div>
  );
}

/** Cor da borda esquerda da linha do cliente (só para bom/atenção/ruim). */
function rowAccent(row: PortfolioRow | undefined): string {
  const m = row?.mainMetric;
  if (!m) return 'transparent';
  const s = overallStatus(m);
  return s === 'ruim' || s === 'atencao' || s === 'bom' ? STATUS_STYLE[s].color : 'transparent';
}

const dash = <span style={{ fontSize: 'var(--fs-sm)', color: '#475569' }}>—</span>;

function InstagramIcon({ size = 14, color = '#E1306C' }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2" y="2" width="20" height="20" rx="5" ry="5"></rect>
      <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z"></path>
      <line x1="17.5" y1="6.5" x2="17.51" y2="6.5"></line>
    </svg>
  );
}

const NARROW_QUERY = '(max-width: 720px)';

function useNarrow(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : false,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia(query);
    const onChange = () => setMatches(mql.matches);
    onChange();
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}

/** Linha curta de saúde para o cartão do celular: token · alertas · leads 7 d. */
function HealthLine({ row }: { row: PortfolioRow }) {
  const tk = TOKEN_LABEL[row.token];
  const sep = <span style={{ color: '#475569' }}>·</span>;
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 8px', fontSize: 'var(--fs-xs)', color: '#94A3B8' }}>
      <span style={{ color: tk.color, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
        <Shield size={12} aria-hidden="true" />
        {tk.text}{row.token === 'expiring' && row.tokenDaysLeft !== null ? ` (${row.tokenDaysLeft} d)` : ''}
      </span>
      {row.criticalAlerts > 0 && (
        <>
          {sep}
          <span title={row.alerts.map((a) => a.message).join(' · ')} style={{ color: '#F43F5E', fontWeight: 700 }}>
            {row.criticalAlerts} {row.criticalAlerts === 1 ? 'alerta' : 'alertas'}
          </span>
        </>
      )}
      {row.overdueTasks > 0 && (
        <>
          {sep}
          <span style={{ color: '#F59E0B', fontWeight: 700 }}>
            {row.overdueTasks} {row.overdueTasks === 1 ? 'tarefa atrasada' : 'tarefas atrasadas'}
          </span>
        </>
      )}
      {sep}
      <span>
        <strong style={{ color: '#F1F5F9' }}>{row.leads7d}</strong> {row.leads7d === 1 ? 'lead' : 'leads'} em 7 d
      </span>
    </div>
  );
}

function ClientCard({
  client,
  row,
  hasPortfolio,
  canManageClients,
  onOpen,
  onEdit,
}: {
  client: ClientSummary;
  row: PortfolioRow | undefined;
  hasPortfolio: boolean;
  canManageClients: boolean;
  onOpen: () => void;
  onEdit: () => void;
}) {
  return (
    <div
      tabIndex={0}
      onKeyDown={activateOnKey}
      role="button"
      onClick={onOpen}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
        padding: '14px 14px 14px 13px',
        borderLeft: `3px solid ${rowAccent(row)}`,
        borderBottom: '1px solid rgba(255,255,255,0.06)',
        cursor: 'pointer',
        minWidth: 0,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 'var(--space-2)' }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 700, color: '#F1F5F9', fontSize: 'var(--fs-base)', overflowWrap: 'anywhere' }}>
            {client.tradeName || client.name}
          </div>
          {client.segment && (
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)', marginTop: '2px' }}>{client.segment}</div>
          )}
        </div>
        <div style={{ flexShrink: 0 }}>
          <StatusBadge status={client.status} />
        </div>
      </div>

      {row?.mainMetric ? (
        <MetricCell m={row.mainMetric} />
      ) : hasPortfolio ? (
        <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-dim)' }}>Sem conta de anúncios sincronizada</div>
      ) : null}

      {row ? (
        <HealthLine row={row} />
      ) : client.metaTokenValid ? (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: 'var(--fs-xs)', color: 'var(--accent-green)', fontWeight: 600 }}>
          <Shield size={12} aria-hidden="true" />
          Conectado
        </span>
      ) : null}

      <div style={{ display: 'flex', gap: 'var(--space-2)' }} onClick={(e) => e.stopPropagation()}>
        <Button
          size="sm"
          onClick={onOpen}
          title="Abrir o painel deste cliente"
          style={{ flex: 1, justifyContent: 'center', background: 'rgba(225, 48, 108, 0.15)', border: '1px solid rgba(225, 48, 108, 0.3)', color: '#F472B6' }}
        >
          <InstagramIcon size={14} color="#F472B6" />
          Abrir
        </Button>
        {canManageClients && (
          <Button size="sm" onClick={onEdit} title="Configurações do Cliente" style={{ flex: 1, justifyContent: 'center' }}>
            Editar
          </Button>
        )}
      </div>
    </div>
  );
}

interface ClientListProps {
  onNewClient: () => void;
  onSelectClient: (client: ClientSummary) => void;
  onOpenOrganic?: (client: ClientSummary) => void;
  /** false para a equipe com acesso restrito: esconde "Novo cliente" e "Editar". */
  canManageClients?: boolean;
  /** Resumo da carteira (OWNER/ADMIN). Sem ele, a coluna mostra só o status do token do cadastro. */
  portfolio?: Portfolio | null;
  onRefreshPortfolio?: () => void;
}

export function ClientList({ onNewClient, onSelectClient, onOpenOrganic, canManageClients = true, portfolio, onRefreshPortfolio }: ClientListProps) {
  const [clients, setClients] = useState<ClientSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterStatus, setFilterStatus] = useState<string>('ALL');
  const isNarrow = useNarrow(NARROW_QUERY);

  const fetchClients = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/clients');
      const data = await res.json();
      setClients(data.clients || []);
    } catch (err) {
      console.error('Error fetching clients:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchClients();
  }, []);

  const filtered = clients.filter((c) => {
    const matchSearch =
      !searchQuery ||
      c.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (c.tradeName && c.tradeName.toLowerCase().includes(searchQuery.toLowerCase())) ||
      (c.document && c.document.includes(searchQuery)) ||
      (c.email && c.email.toLowerCase().includes(searchQuery.toLowerCase()));

    const matchStatus = filterStatus === 'ALL' || c.status === filterStatus;

    return matchSearch && matchStatus;
  });
  // Com a carteira carregada, quem precisa de atenção vem primeiro
  if (portfolio) {
    filtered.sort((a, b) => severity(portfolio.byClient[b.id]) - severity(portfolio.byClient[a.id]));
  }

  // Summary stats
  const totalActive = clients.filter((c) => c.status === 'ATIVO').length;
  const totalOnboarding = clients.filter((c) => c.status === 'ONBOARDING').length;
  const totalRevenue = clients
    .filter((c) => c.status === 'ATIVO')
    .reduce((sum, c) => sum + (c.contractTotalCents || 0), 0);

  return (
    <div style={{ maxWidth: '1280px', margin: '0 auto' }}>
      {/* Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: 'var(--space-6)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
          <div
            style={{
              width: '44px',
              height: '44px',
              borderRadius: 'var(--radius-md)',
              background: 'rgba(14, 165, 233, 0.1)',
              border: '1px solid rgba(14, 165, 233, 0.25)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#0EA5E9',
            }}
          >
            <Users size={20} />
          </div>
          <div>
            <h1
              style={{
                fontSize: 'var(--fs-2xl)',
                fontWeight: 800,
                color: '#F8FAFC',
                margin: 0,
                letterSpacing: '-0.02em',
              }}
            >
              Clientes
            </h1>
            <p style={{ fontSize: 'var(--fs-md)', color: 'var(--text-dim)', margin: '2px 0 0' }}>
              {clients.length} {clients.length === 1 ? 'cliente cadastrado' : 'clientes cadastrados'}
            </p>
          </div>
        </div>

        {canManageClients && (
        <Button variant="primary"
          onClick={onNewClient}
        >
          <Plus size={16} />
          Novo Cliente
        </Button>
        )}
      </div>

      {/* Stats Cards */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 160px), 1fr))',
          gap: 'var(--space-4)',
          marginBottom: 'var(--space-6)',
        }}
      >
        <div
          style={{
            background: '#0E131F',
            border: '1px solid rgba(255,255,255,0.08)',
            borderRadius: 'var(--radius-md)',
            padding: '18px 20px',
          }}
        >
          <div style={{ fontSize: 'var(--fs-xs)', fontWeight: 600, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            Clientes ativos
          </div>
          <div style={{ fontSize: 'var(--fs-3xl)', fontWeight: 800, color: 'var(--accent-green)', marginTop: 'var(--space-1)' }}>
            {totalActive}
          </div>
        </div>
        <div
          style={{
            background: '#0E131F',
            border: '1px solid rgba(255,255,255,0.08)',
            borderRadius: 'var(--radius-md)',
            padding: '18px 20px',
          }}
        >
          <div style={{ fontSize: 'var(--fs-xs)', fontWeight: 600, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            Em onboarding
          </div>
          <div style={{ fontSize: 'var(--fs-3xl)', fontWeight: 800, color: '#0EA5E9', marginTop: 'var(--space-1)' }}>
            {totalOnboarding}
          </div>
        </div>
        <div
          style={{
            background: '#0E131F',
            border: '1px solid rgba(255,255,255,0.08)',
            borderRadius: 'var(--radius-md)',
            padding: '18px 20px',
          }}
        >
          <div style={{ fontSize: 'var(--fs-xs)', fontWeight: 600, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            Valor dos contratos ativos
          </div>
          <div style={{ fontSize: 'var(--fs-3xl)', fontWeight: 800, color: '#F8FAFC', marginTop: 'var(--space-1)' }}>
            {formatCurrency(totalRevenue)}
          </div>
        </div>
      </div>

      {/* Search and Filter Bar */}
      <div
        style={{
          display: 'flex',
          gap: 'var(--space-3)',
          marginBottom: 'var(--space-4)',
        }}
      >
        <div style={{ position: 'relative', flex: 1 }}>
          <Search
            size={16}
            style={{
              position: 'absolute',
              left: '14px',
              top: '50%',
              transform: 'translateY(-50%)',
              color: '#475569',
              pointerEvents: 'none',
            }}
          />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Buscar por nome, documento ou e-mail..."
            className="gfb-input" style={{ paddingLeft: '42px' }}
          />
        </div>
        <select
          value={filterStatus}
          onChange={(e) => setFilterStatus(e.target.value)}
          style={{ cursor: 'pointer' }}
        >
          <option value="ALL">Todos os status</option>
          <option value="ATIVO">Ativo</option>
          <option value="ONBOARDING">Onboarding</option>
          <option value="PAUSADO">Pausado</option>
          <option value="CANCELADO">Cancelado</option>
        </select>
        <Button iconOnly
          onClick={() => { fetchClients(); onRefreshPortfolio?.(); }}
          title="Atualizar lista"
        >
          <RefreshCw size={16} />
        </Button>
      </div>

      {/* Clients Table */}
      <div
        style={{
          background: '#0E131F',
          border: '1px solid rgba(255,255,255,0.08)',
          borderRadius: 'var(--radius-lg)',
          overflow: 'hidden',
        }}
      >
        {loading ? (
          <div
            style={{
              padding: '60px 24px',
              textAlign: 'center',
              color: 'var(--text-dim)',
              fontSize: 'var(--fs-base)',
            }}
          >
            <RefreshCw
              size={24}
              style={{ marginBottom: 'var(--space-3)', animation: 'spin 1s linear infinite' }}
            />
            <br />
            Carregando clientes...
          </div>
        ) : filtered.length === 0 ? (
          <div
            style={{
              padding: '60px 24px',
              textAlign: 'center',
            }}
          >
            <div
              style={{
                width: '56px',
                height: '56px',
                borderRadius: 'var(--radius-lg)',
                background: 'rgba(14, 165, 233, 0.08)',
                border: '1px solid rgba(14, 165, 233, 0.15)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                margin: '0 auto 14px',
                color: '#0EA5E9',
              }}
            >
              <Users size={26} />
            </div>
            <div style={{ fontWeight: 700, color: '#F1F5F9', fontSize: 'var(--fs-lg)', marginBottom: '6px' }}>
              {searchQuery || filterStatus !== 'ALL'
                ? 'Nenhum cliente encontrado'
                : 'Nenhum cliente cadastrado'}
            </div>
            <div style={{ fontSize: 'var(--fs-base)', color: 'var(--text-dim)', marginBottom: 'var(--space-5)' }}>
              {searchQuery || filterStatus !== 'ALL'
                ? 'Tente alterar os filtros de busca'
                : canManageClients
                  ? 'Cadastre o primeiro cliente para começar'
                  : 'Seu usuário ainda não tem acesso a nenhum cliente. Fale com a agência.'}
            </div>
            {!searchQuery && filterStatus === 'ALL' && canManageClients && (
              <Button variant="primary"
                onClick={onNewClient}
              >
                <Plus size={16} />
                Cadastrar primeiro cliente
              </Button>
            )}
          </div>
        ) : isNarrow ? (
          <div>
            {filtered.map((client) => (
              <ClientCard
                key={client.id}
                client={client}
                row={portfolio?.byClient[client.id]}
                hasPortfolio={Boolean(portfolio)}
                canManageClients={canManageClients}
                onOpen={() => (onOpenOrganic ? onOpenOrganic(client) : onSelectClient(client))}
                onEdit={() => onSelectClient(client)}
              />
            ))}
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            {/* Table Header */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: GRID_COLUMNS,
                minWidth: GRID_MIN_WIDTH,
                columnGap: 'var(--space-2)',
                padding: 'var(--space-3) var(--space-5)',
                borderLeft: '3px solid transparent',
                background: 'rgba(255,255,255,0.02)',
                borderBottom: '1px solid rgba(255,255,255,0.06)',
                fontSize: 'var(--fs-xs)',
                fontWeight: 600,
                color: 'var(--text-dim)',
                textTransform: 'uppercase',
                letterSpacing: '0.05em',
              }}
            >
              <div>Cliente</div>
              <div>Status</div>
              <div>Contrato</div>
              <div title="Resultado dos anúncios nos últimos 7 dias até ontem; embaixo, o mês até ontem">Métrica principal</div>
              <div>Saúde da conta</div>
              <div>Cadastro</div>
              <div style={{ textAlign: 'right' }}>Ações</div>
            </div>

            {/* Table Rows */}
            {filtered.map((client) => (
              <div tabIndex={0} onKeyDown={activateOnKey} role="button"
                key={client.id}
                onClick={() => onOpenOrganic ? onOpenOrganic(client) : onSelectClient(client)}
                style={{
                  display: 'grid',
                  gridTemplateColumns: GRID_COLUMNS,
                minWidth: GRID_MIN_WIDTH,
                  columnGap: 'var(--space-2)',
                  padding: '14px 20px',
                  borderLeft: `3px solid ${rowAccent(portfolio?.byClient[client.id])}`,
                  borderBottom: '1px solid rgba(255,255,255,0.04)',
                  cursor: 'pointer',
                  transition: 'background 0.12s',
                  alignItems: 'center',
                }}
                onMouseEnter={(e) =>
                  (e.currentTarget.style.background = 'rgba(255,255,255,0.03)')
                }
                onMouseLeave={(e) =>
                  (e.currentTarget.style.background = 'transparent')
                }
              >
                {/* Client Info */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                  <div
                    style={{
                      width: '36px',
                      height: '36px',
                      borderRadius: 'var(--radius-md)',
                      background: 'rgba(16, 185, 129, 0.08)',
                      border: '1px solid rgba(16, 185, 129, 0.15)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: 'var(--accent-green)',
                      fontWeight: 800,
                      fontSize: 'var(--fs-base)',
                      flexShrink: 0,
                    }}
                  >
                    {client.name.charAt(0).toUpperCase()}
                  </div>
                  <div>
                    <div style={{ fontWeight: 600, color: '#F1F5F9', fontSize: 'var(--fs-base)' }}>
                      {client.tradeName || client.name}
                    </div>
                    <div
                      style={{
                        fontSize: 'var(--fs-sm)',
                        color: 'var(--text-dim)',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '0 var(--space-2)',
                        flexWrap: 'wrap',
                        marginTop: '2px',
                      }}
                    >
                      {client.document && <span style={{ whiteSpace: 'nowrap' }}>{client.document}</span>}
                      {client.segment && (
                        <>
                          <span>·</span>
                          <span>{client.segment}</span>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                {/* Status */}
                <div>
                  <StatusBadge status={client.status} />
                </div>

                {/* Contract */}
                <div>
                  <div style={{ fontWeight: 600, fontSize: 'var(--fs-base)', color: '#F1F5F9' }}>
                    {client.contractTotalCents > 0
                      ? formatCurrency(client.contractTotalCents)
                      : '—'}
                  </div>
                  <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)' }}>
                    {client.billingType === 'MENSAL'
                      ? '/mês'
                      : client.billingType === 'UNICO'
                      ? 'único'
                      : 'rec. + var.'}
                  </div>
                </div>

                {/* Métrica principal */}
                <div style={{ minWidth: 0 }}>
                  {portfolio?.byClient[client.id]?.mainMetric ? (
                    <MetricCell m={portfolio.byClient[client.id].mainMetric!} />
                  ) : portfolio?.byClient[client.id] ? (
                    <span title="Sem conta de anúncios sincronizada">{dash}</span>
                  ) : (
                    dash
                  )}
                </div>

                {/* Meta */}
                <div style={{ minWidth: 0 }}>
                  {portfolio?.byClient[client.id] ? (
                    <HealthCell row={portfolio.byClient[client.id]} />
                  ) : client.metaTokenValid ? (
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 'var(--space-1)',
                        fontSize: 'var(--fs-sm)',
                        color: 'var(--accent-green)',
                        fontWeight: 600,
                      }}
                    >
                      <Shield size={14} />
                      Conectado
                    </span>
                  ) : (
                    <span style={{ fontSize: 'var(--fs-sm)', color: '#475569' }}>—</span>
                  )}
                </div>

                {/* Date */}
                <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-dim)' }}>
                  {formatDate(client.createdAt)}
                </div>

                {/* Actions: Orgânico (IG) + Editar */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 'var(--space-2)' }} onClick={(e) => e.stopPropagation()}>
                  <Button size="sm"
                    onClick={() => onOpenOrganic ? onOpenOrganic(client) : onSelectClient(client)}
                    title="Abrir o painel deste cliente"
                    style={{ background: 'rgba(225, 48, 108, 0.15)', border: '1px solid rgba(225, 48, 108, 0.3)', color: '#F472B6' }}
                  >
                    <InstagramIcon size={14} color="#F472B6" />
                    Abrir
                  </Button>

                  {canManageClients && (
                  <Button size="sm"
                    onClick={() => onSelectClient(client)}
                    title="Configurações do Cliente"
                  >
                    Editar
                  </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
