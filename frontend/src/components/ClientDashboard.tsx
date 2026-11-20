import React, { useCallback, useEffect, useState } from 'react';
import { TrendingUp, DollarSign, Target, Flame, ArrowRight, Clock, Layers, Info, Inbox } from 'lucide-react';
import { Button } from './ui/Button';

/** Resposta de GET /api/dashboard/client/:clientId. */
interface DashboardPayload {
  period: { month: string; today: string; timezone: string };
  revenue: {
    source: 'orders' | 'manual' | 'none';
    monthRevenue: number;
    monthOrders: number;
    todayRevenue: number;
    todayOrders: number;
    deducted: { orders: number; amount: number };
    pendingOrders: number;
  };
  goal: { amount: number; defined: boolean };
  pace: {
    dayOfMonth: number;
    daysInMonth: number;
    remainingDays: number;
    progressPct: number | null;
    remainingAmount: number | null;
    currentDailyPace: number;
    requiredDailyPace: number | null;
    projectedClosing: number;
    projectedDeltaGoal: number | null;
    pacePct: number | null;
    status: 'NO_GOAL' | 'GOAL_REACHED' | 'ON_TRACK' | 'BEHIND';
    method: 'linear';
  };
  temperatureBreakdown: { hot: number; warm: number; cold: number; total: number };
  recentSales: Array<{
    id: string;
    leadName: string;
    productName: string;
    adCampaignName: string | null;
    platform: string;
    createdAt: string;
    capiStatus: string;
    grossAmount: number;
  }>;
}

interface ClientDashboardProps {
  clientId: string;
  onNavigateToTab: (tab: any, subTab?: any) => void;
  clientName?: string;
  /** O CRM só é oferecido como destino quando a aba está liberada neste build. */
  showCrmLink?: boolean;
}

const brl = (n: number) => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const brl0 = (n: number) => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });
const int = (n: number) => n.toLocaleString('pt-BR');

const CAPI_LABEL: Record<string, string> = {
  SENT: 'Enviado à Meta (CAPI)',
  PENDING: 'Envio à Meta pendente',
  FAILED: 'Falha no envio à Meta',
};

function monthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, 15)));
}

function Tip({ text }: { text: string }) {
  return (
    <span title={text} aria-label={text} role="img" style={{ display: 'inline-flex', cursor: 'help', color: 'var(--text-dim)' }}>
      <Info size={14} aria-hidden="true" />
    </span>
  );
}

const PACE_TIP =
  'Projeção linear simples: faturamento confirmado do mês ÷ dias decorridos × dias do mês. ' +
  'Supõe que o ritmo médio até hoje continua igual; não considera sazonalidade, abertura de carrinho ou campanhas futuras. ' +
  'No começo do mês, com poucos dias de dados, oscila muito. Não é uma previsão estatística.';

function headlineOf(d: DashboardPayload): string {
  const { pace, revenue } = d;
  if (revenue.source === 'none') return 'Ainda não há vendas registradas neste mês.';
  if (pace.status === 'GOAL_REACHED') return 'Meta do mês atingida.';
  if (pace.status === 'ON_TRACK') return `No ritmo atual o mês fecha em ${brl0(pace.projectedClosing)}, acima da meta.`;
  if (pace.status === 'BEHIND') return `No ritmo atual o mês fecha em ${brl0(pace.projectedClosing)}, abaixo da meta.`;
  return 'Defina uma meta mensal no cadastro do cliente para acompanhar o ritmo.';
}

export function ClientDashboard({ clientId, onNavigateToTab, clientName = 'Cliente', showCrmLink = false }: ClientDashboardProps) {
  const [data, setData] = useState<DashboardPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true);
    setError(null);
    fetch(`/api/dashboard/client/${encodeURIComponent(clientId)}`, { credentials: 'same-origin', signal: ctrl.signal })
      .then(async (r) => {
        if (!r.ok) {
          const body = await r.json().catch(() => ({}));
          const msg = typeof body?.error === 'string' ? body.error : body?.error?.message;
          throw new Error(msg || `Erro ${r.status} ao carregar o painel.`);
        }
        return r.json() as Promise<DashboardPayload>;
      })
      .then((d) => {
        setData(d);
        setLoading(false);
      })
      .catch((e) => {
        if (e?.name === 'AbortError') return;
        setError(e?.message || 'Não foi possível carregar o painel.');
        setLoading(false);
      });
    return () => ctrl.abort();
  }, [clientId, nonce]);

  const retry = useCallback(() => setNonce((n) => n + 1), []);

  if (loading && !data) {
    return (
      <div className="glass-panel" role="status" aria-live="polite" style={{ padding: 'var(--space-6)', color: 'var(--text-muted)' }}>
        Carregando o painel…
      </div>
    );
  }
  if (error || !data) {
    return (
      <div className="glass-panel" role="alert" style={{ padding: 'var(--space-6)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', alignItems: 'flex-start' }}>
        <strong>Não foi possível carregar o painel.</strong>
        <span style={{ color: 'var(--text-muted)', fontSize: 'var(--fs-base)' }}>{error}</span>
        <Button type="button" onClick={retry}>Tentar de novo</Button>
      </div>
    );
  }

  const { revenue, pace, goal, temperatureBreakdown: temp, recentSales } = data;
  const noRevenue = revenue.source === 'none';
  const isManual = revenue.source === 'manual';
  const manualBadge = isManual ? (
    <span className="badge badge-amber" style={{ fontSize: 'var(--fs-xs)' }}>Informado manualmente</span>
  ) : null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>
      <div className="glass-panel" style={{ padding: '22px 28px', background: 'var(--bg-surface-elevated)', border: '1px solid var(--border-default)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 'var(--space-4)' }}>
          <div>
            <h1 style={{ fontSize: 'var(--fs-2xl)', fontWeight: 700, margin: 'var(--space-1) 0', letterSpacing: '-0.02em', color: '#F8FAFC' }}>
              Painel de Performance · {clientName}
            </h1>
            <p style={{ fontSize: 'var(--fs-base)', color: 'var(--text-muted)', margin: 0 }}>{headlineOf(data)}</p>
            <p style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)', margin: '6px 0 0' }}>
              {monthLabel(data.period.month)} · dia {pace.dayOfMonth} de {pace.daysInMonth} · horário de Brasília
            </p>
          </div>
          {!noRevenue && (
            <div style={{ textAlign: 'right', background: 'rgba(255,255,255,0.03)', padding: '10px 18px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-subtle)' }}>
              <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Média por dia</div>
              <div style={{ fontSize: 'var(--fs-2xl)', fontWeight: 700, color: 'var(--accent-green)', fontVariantNumeric: 'tabular-nums' }}>
                {brl0(pace.currentDailyPace)}/dia
              </div>
              <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: '2px' }}>
                Faturado no mês ÷ {pace.dayOfMonth} {pace.dayOfMonth === 1 ? 'dia' : 'dias'}
              </div>
            </div>
          )}
        </div>
      </div>

      {noRevenue && (
        <div className="glass-panel" role="status" style={{ padding: 'var(--space-6)', display: 'flex', gap: 'var(--space-4)', alignItems: 'flex-start' }}>
          <Inbox size={20} color="var(--text-dim)" aria-hidden="true" />
          <div>
            <div style={{ fontWeight: 700, marginBottom: 'var(--space-1)' }}>Sem vendas registradas</div>
            <div style={{ fontSize: 'var(--fs-base)', color: 'var(--text-muted)', maxWidth: 560 }}>
              O faturamento é somado dos pedidos confirmados que chegam pelas plataformas de venda integradas.
              Quando o primeiro pedido for registrado, os números aparecem aqui.
            </div>
          </div>
        </div>
      )}

      {!noRevenue && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 'var(--space-4)' }}>
            <div className="glass-panel" style={{ padding: 'var(--space-5)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-2)' }}>
                <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)', fontWeight: 600 }}>FATURADO HOJE</span>
                <DollarSign size={16} color="var(--accent-green)" />
              </div>
              <div style={{ fontSize: 'var(--fs-3xl)', fontWeight: 800, color: 'var(--accent-green)', letterSpacing: '-0.02em', fontVariantNumeric: 'tabular-nums' }}>
                {brl(revenue.todayRevenue)}
              </div>
              <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-dim)', marginTop: '6px', display: 'flex', alignItems: 'center', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                {isManual ? manualBadge : (
                  <>
                    <TrendingUp size={14} color="var(--accent-green)" />
                    {int(revenue.todayOrders)} {revenue.todayOrders === 1 ? 'venda confirmada' : 'vendas confirmadas'}
                  </>
                )}
              </div>
            </div>

            <div className="glass-panel" style={{ padding: 'var(--space-5)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-2)' }}>
                <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)', fontWeight: 600 }}>TOTAL ACUMULADO NO MÊS</span>
                <Layers size={16} color="var(--accent-cyan)" />
              </div>
              <div style={{ fontSize: 'var(--fs-3xl)', fontWeight: 800, color: '#FFFFFF', letterSpacing: '-0.02em', fontVariantNumeric: 'tabular-nums' }}>
                {brl(revenue.monthRevenue)}
              </div>
              <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-dim)', marginTop: '6px' }}>
                {isManual ? (
                  manualBadge
                ) : (
                  <>
                    {int(revenue.monthOrders)} {revenue.monthOrders === 1 ? 'pedido confirmado' : 'pedidos confirmados'}
                    {revenue.deducted.orders > 0 && (
                      <> · {int(revenue.deducted.orders)} reembolsado/cancelado ({brl(revenue.deducted.amount)}) fora da soma</>
                    )}
                  </>
                )}
              </div>
            </div>

            <div className="glass-panel" style={{ padding: 'var(--space-5)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-2)' }}>
                <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)', fontWeight: 600 }}>META DO MÊS</span>
                <Target size={16} color="var(--accent-amber)" />
              </div>
              {goal.defined ? (
                <>
                  <div style={{ fontSize: 'var(--fs-3xl)', fontWeight: 800, color: 'var(--accent-amber)', letterSpacing: '-0.02em', fontVariantNumeric: 'tabular-nums' }}>
                    {brl(goal.amount)}
                  </div>
                  <div style={{ marginTop: 'var(--space-2)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--fs-xs)', color: 'var(--text-dim)', marginBottom: 'var(--space-1)' }}>
                      <span>{pace.progressPct != null ? `${pace.progressPct.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% atingido` : ''}</span>
                      <span>{pace.remainingAmount ? `Restam ${brl(pace.remainingAmount)}` : 'Meta atingida'}</span>
                    </div>
                    <div
                      role="progressbar"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.min(100, Math.round(pace.progressPct ?? 0))}
                      aria-label="Progresso da meta do mês"
                      style={{ width: '100%', height: '5px', background: 'rgba(255,255,255,0.08)', borderRadius: '3px', overflow: 'hidden' }}
                    >
                      <div style={{ width: `${Math.min(100, pace.progressPct ?? 0)}%`, height: '100%', background: 'linear-gradient(90deg, #F59E0B, #10B981)' }} />
                    </div>
                  </div>
                </>
              ) : (
                <div style={{ fontSize: 'var(--fs-base)', color: 'var(--text-muted)' }}>Meta não definida. A agência define no cadastro do cliente.</div>
              )}
            </div>

            <div className="glass-panel" style={{ padding: 'var(--space-5)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-2)' }}>
                <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)', fontWeight: 600 }}>RITMO DIÁRIO NECESSÁRIO</span>
                <Clock size={16} color="var(--accent-cyan)" />
              </div>
              {pace.requiredDailyPace != null ? (
                <>
                  <div style={{ fontSize: 'var(--fs-3xl)', fontWeight: 800, color: 'var(--accent-cyan)', letterSpacing: '-0.02em', fontVariantNumeric: 'tabular-nums' }}>
                    {brl0(pace.requiredDailyPace)}/dia
                  </div>
                  <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-dim)', marginTop: '6px' }}>
                    {pace.requiredDailyPace === 0
                      ? 'Meta já atingida'
                      : `Para fechar a meta nos ${pace.remainingDays} ${pace.remainingDays === 1 ? 'dia restante' : 'dias restantes'}`}
                  </div>
                </>
              ) : (
                <div style={{ fontSize: 'var(--fs-base)', color: 'var(--text-muted)' }}>
                  {goal.defined ? 'Hoje é o último dia do mês.' : 'Depende de uma meta definida.'}
                </div>
              )}
            </div>
          </div>

          <div className="glass-panel" style={{ padding: '22px', border: '1px solid var(--border-default)', background: 'var(--bg-surface-elevated)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', marginBottom: '14px', flexWrap: 'wrap' }}>
              <TrendingUp size={16} color="var(--accent-cyan)" />
              <h3 style={{ fontSize: 'var(--fs-xl)', fontWeight: 700, color: '#F1F5F9' }}>Projeção de fechamento do mês</h3>
              <Tip text={PACE_TIP} />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 'var(--space-3)' }}>
              <div style={{ background: 'rgba(255,255,255,0.02)', padding: '12px 14px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-subtle)' }}>
                <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)' }}>Projeção pelo ritmo atual</div>
                <div style={{ fontSize: 'var(--fs-2xl)', fontWeight: 800, color: 'var(--accent-green)', fontVariantNumeric: 'tabular-nums' }}>
                  {brl0(pace.projectedClosing)}
                </div>
                <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)', marginTop: '2px' }}>
                  {brl0(pace.currentDailyPace)}/dia × {pace.daysInMonth} dias
                  {pace.dayOfMonth <= 3 ? ' · poucos dias de dados, estimativa instável' : ''}
                </div>
              </div>
              {goal.defined && pace.projectedDeltaGoal != null && (
                <div style={{ background: 'rgba(255,255,255,0.02)', padding: '12px 14px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-subtle)' }}>
                  <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)' }}>Contra a meta de {brl0(goal.amount)}</div>
                  <div style={{ fontSize: 'var(--fs-2xl)', fontWeight: 800, color: pace.status === 'BEHIND' ? 'var(--accent-amber)' : 'var(--accent-green)' }}>
                    {pace.status === 'GOAL_REACHED' ? 'Meta atingida' : pace.status === 'ON_TRACK' ? 'No ritmo' : 'Abaixo do ritmo'}
                  </div>
                  <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)', marginTop: '2px' }}>
                    Diferença projetada: {pace.projectedDeltaGoal >= 0 ? '+' : '−'}{brl0(Math.abs(pace.projectedDeltaGoal))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 'var(--space-5)' }}>
        <div className="glass-panel" style={{ padding: 'var(--space-6)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-4)', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
            <h3 style={{ fontSize: 'var(--fs-xl)', fontWeight: 800, display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
              <DollarSign size={20} color="var(--accent-green)" />
              Últimas vendas confirmadas
            </h3>
            {showCrmLink && (
              <Button onClick={() => onNavigateToTab('crm', 'sales')} size="sm">
                Ver todas no CRM <ArrowRight size={14} />
              </Button>
            )}
          </div>

          {recentSales.length === 0 ? (
            <p style={{ fontSize: 'var(--fs-base)', color: 'var(--text-muted)', margin: 0 }}>Nenhuma venda confirmada registrada.</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
              {recentSales.map((sale) => (
                <div
                  key={sale.id}
                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 'var(--space-3)', padding: 'var(--space-3) var(--space-4)', background: 'rgba(255, 255, 255, 0.02)', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-subtle)' }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: 'var(--fs-base)' }}>{sale.leadName}</div>
                    <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-dim)' }}>
                      {sale.productName} · Origem:{' '}
                      <span style={{ color: 'var(--accent-cyan)' }}>{sale.adCampaignName || 'não informada'}</span>
                    </div>
                  </div>
                  <div style={{ textAlign: 'right', flexShrink: 0 }}>
                    <div style={{ fontSize: 'var(--fs-xl)', fontWeight: 800, color: 'var(--accent-green)' }}>{brl(sale.grossAmount)}</div>
                    {CAPI_LABEL[sale.capiStatus] && (
                      <span className={`badge ${sale.capiStatus === 'SENT' ? 'badge-green' : 'badge-amber'}`} style={{ fontSize: 'var(--fs-xs)' }}>
                        {CAPI_LABEL[sale.capiStatus]}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="glass-panel" style={{ padding: 'var(--space-6)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-4)' }}>
            <h3 style={{ fontSize: 'var(--fs-xl)', fontWeight: 800, display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
              <Flame size={20} color="var(--accent-amber)" />
              Temperatura da Base
            </h3>
            <span className="badge badge-cyan">{int(temp.total)} {temp.total === 1 ? 'lead' : 'leads'}</span>
          </div>

          {temp.total === 0 ? (
            <p style={{ fontSize: 'var(--fs-base)', color: 'var(--text-muted)', margin: 0 }}>Nenhum lead cadastrado ainda.</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
              {[
                { label: 'Leads quentes', value: temp.hot, bg: 'rgba(239, 68, 68, 0.1)', bd: 'rgba(239, 68, 68, 0.25)', color: '#F87171' },
                { label: 'Leads mornos', value: temp.warm, bg: 'rgba(245, 158, 11, 0.1)', bd: 'rgba(245, 158, 11, 0.25)', color: '#FBBF24' },
                { label: 'Leads frios', value: temp.cold, bg: 'rgba(59, 130, 246, 0.1)', bd: 'rgba(59, 130, 246, 0.25)', color: '#60A5FA' },
              ].map((row) => (
                <div key={row.label} style={{ background: row.bg, padding: '14px', borderRadius: 'var(--radius-md)', border: `1px solid ${row.bd}` }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontWeight: 700, color: row.color, fontSize: 'var(--fs-base)' }}>{row.label}</span>
                    <strong style={{ fontSize: 'var(--fs-xl)' }}>{int(row.value)}</strong>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
