import React, { useEffect, useState } from 'react';
import type { Launch, LaunchMetrics } from '../launchTypes';
import { fetchLaunchDashboard, updateLaunch } from '../launchApi';
import { SimpleBarChart } from '../shared/SimpleBarChart';
import { SimpleLineChart } from '../shared/SimpleLineChart';
import { fmtPct, launchPublicUrl } from '../shared/format';
import {
  Users,
  MousePointerClick,
  TrendingUp,
  Percent,
  ExternalLink,
  Copy,
  Check,
  Layers,
  Clock,
  Sparkles,
  ToggleLeft,
  ToggleRight,
} from 'lucide-react';
import { toast } from '../../ui/Toast';
import { Button } from '../../ui/Button';

interface DashboardTabProps {
  launch: Launch;
  onLaunchUpdated: (launch: Launch) => void;
}

export function DashboardTab({ launch, onLaunchUpdated }: DashboardTabProps) {
  const [metrics, setMetrics] = useState<LaunchMetrics | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [copiedLink, setCopiedLink] = useState<boolean>(false);
  const [togglingStatus, setTogglingStatus] = useState<boolean>(false);

  const loadData = async () => {
    try {
      setLoading(true);
      const data = await fetchLaunchDashboard(launch.id);
      setMetrics(data);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [launch.id]);

  const publicUrl = launchPublicUrl(launch.slug, metrics?.publicLink);

  const handleCopyLink = () => {
    navigator.clipboard.writeText(publicUrl);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 2000);
  };

  const handleToggleActive = async () => {
    try {
      setTogglingStatus(true);
      const nextStatus = launch.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE';
      const updated = await updateLaunch(launch.id, { status: nextStatus });
      onLaunchUpdated(updated);
    } catch (err: any) {
      toast.error(err.message || 'Erro ao alterar status');
    } finally {
      setTogglingStatus(false);
    }
  };

  if (loading && !metrics) {
    return (
      <div style={{ padding: '60px 0', textAlign: 'center', color: 'var(--text-muted)' }}>
        Carregando métricas do lançamento...
      </div>
    );
  }

  const m = metrics || {
    totalLeads: 0,
    activeLeads: 0,
    totalClicks: 0,
    todayClicks: 0,
    totalEntries: 0,
    todayEntries: 0,
    todayExits: 0,
    conversionRatePct: 0,
    entriesPerDay: [],
    entryRatePerDay: [],
    exitRatePerDay: [],
    totalCapacity: 0,
    totalOccupied: 0,
    totalOccupiedPct: 0,
    creationQueueCount: 0,
    publicLink: publicUrl,
    recentActivity: { entries7d: 0, clicks7d: 0 },
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>
      {/* Top Banner / Public Link Quick Access */}
      <div
        className="glass-panel"
        style={{
          padding: 'var(--space-5) var(--space-6)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 'var(--space-4)',
          background: 'linear-gradient(135deg, rgba(6, 182, 212, 0.08), rgba(16, 185, 129, 0.04))',
          border: '1px solid rgba(6, 182, 212, 0.25)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
          <div
            style={{
              width: '44px',
              height: '44px',
              borderRadius: 'var(--radius-lg)',
              background: launch.status === 'ACTIVE' ? 'rgba(16, 185, 129, 0.15)' : 'rgba(245, 158, 11, 0.15)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: launch.status === 'ACTIVE' ? 'var(--accent-green)' : 'var(--accent-amber)',
            }}
          >
            <Sparkles size={22} />
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
              <span style={{ fontSize: 'var(--fs-lg)', fontWeight: 800, color: 'var(--white)' }}>Link Inteligente do Lançamento</span>
              <span
                className={launch.status === 'ACTIVE' ? 'badge badge-green' : 'badge badge-amber'}
                style={{ fontSize: 'var(--fs-xs)' }}
              >
                {launch.status === 'ACTIVE' ? 'Recebendo Leads' : 'Pausado'}
              </span>
            </div>
            <code style={{ fontSize: 'var(--fs-base)', color: 'var(--accent-cyan)', marginTop: '2px', display: 'block' }}>
              {publicUrl}
            </code>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
          <Button
            onClick={handleToggleActive}
            disabled={togglingStatus}
            style={{ display: 'flex' }}
          >
            {launch.status === 'ACTIVE' ? (
              <>
                <ToggleRight size={16} color="var(--accent-green)" /> Pausar Captação
              </>
            ) : (
              <>
                <ToggleLeft size={16} color="var(--accent-amber)" /> Reativar Captação
              </>
            )}
          </Button>

          <Button
            onClick={handleCopyLink}
            style={{ display: 'flex' }}
          >
            {copiedLink ? <Check size={14} color="var(--accent-green)" /> : <Copy size={14} />}
            {copiedLink ? 'Copiado!' : 'Copiar Link'}
          </Button>

          <a
            href={`/l/${launch.slug}`}
            target="_blank"
            rel="noreferrer"
            className="o-btn o-btn--primary"
          >
            <ExternalLink size={14} /> Testar Link
          </a>
        </div>
      </div>

      {/* 4 Cards de KPI */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 'var(--space-4)' }}>
        {/* KPI 1: Leads */}
        <div className="glass-panel" style={{ padding: 'var(--space-5)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-dim)', textTransform: 'uppercase', fontWeight: 600 }}>
              Total de Leads
            </span>
            <Users size={18} color="var(--accent-cyan)" />
          </div>
          <div style={{ fontSize: 'var(--fs-3xl)', fontWeight: 800, color: 'var(--white)' }}>
            {(m.totalLeads ?? 0).toLocaleString('pt-BR')}
          </div>
          <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-dim)' }}>
            <strong style={{ color: 'var(--accent-green)' }}>{m.activeLeads ?? 0}</strong> ativos nos grupos
          </div>
        </div>

        {/* KPI 2: Cliques */}
        <div className="glass-panel" style={{ padding: 'var(--space-5)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-dim)', textTransform: 'uppercase', fontWeight: 600 }}>
              Total de Cliques
            </span>
            <MousePointerClick size={18} color="var(--accent-purple)" />
          </div>
          <div style={{ fontSize: 'var(--fs-3xl)', fontWeight: 800, color: 'var(--white)' }}>
            {(m.totalClicks ?? 0).toLocaleString('pt-BR')}
          </div>
          <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-dim)' }}>
            <strong style={{ color: 'var(--accent-cyan)' }}>+{m.todayClicks ?? 0}</strong> cliques hoje
          </div>
        </div>

        {/* KPI 3: Fluxo Hoje */}
        <div className="glass-panel" style={{ padding: 'var(--space-5)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-dim)', textTransform: 'uppercase', fontWeight: 600 }}>
              Movimentação Hoje
            </span>
            <TrendingUp size={18} color="var(--accent-green)" />
          </div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 'var(--space-2)' }}>
            <span style={{ fontSize: 'var(--fs-3xl)', fontWeight: 800, color: 'var(--accent-green)' }}>
              +{m.todayEntries}
            </span>
            <span style={{ fontSize: 'var(--fs-xl)', fontWeight: 700, color: 'var(--accent-rose)' }}>
              -{m.todayExits}
            </span>
          </div>
          <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-dim)' }}>
            Saldo líquido:{' '}
            <strong style={{ color: m.todayEntries >= m.todayExits ? 'var(--accent-green)' : 'var(--accent-rose)' }}>
              {m.todayEntries - m.todayExits >= 0 ? `+${m.todayEntries - m.todayExits}` : m.todayEntries - m.todayExits}
            </strong>
          </div>
        </div>

        {/* KPI 4: Conversão */}
        <div className="glass-panel" style={{ padding: 'var(--space-5)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-dim)', textTransform: 'uppercase', fontWeight: 600 }}>
              Taxa de Conversão
            </span>
            <Percent size={18} color="var(--accent-amber)" />
          </div>
          <div style={{ fontSize: 'var(--fs-3xl)', fontWeight: 800, color: 'var(--accent-amber)' }}>
            {fmtPct(m.conversionRatePct)}
          </div>
          <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-dim)' }}>
            Entradas ÷ visitantes únicos do link
          </div>
        </div>
      </div>

      {/* Visão Geral da Capacidade */}
      <div
        className="glass-panel"
        style={{
          padding: 'var(--space-6)',
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
          gap: 'var(--space-6)',
          alignItems: 'center',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
            <Layers size={18} color="var(--accent-cyan)" />
            <h4 style={{ fontSize: 'var(--fs-lg)', fontWeight: 700, color: 'var(--white)' }}>Ocupação dos Grupos VIP</h4>
          </div>
          <p style={{ fontSize: 'var(--fs-md)', color: 'var(--text-muted)' }}>
            Capacidade total configurada com distribuição inteligente ({launch.fillOrder === 'PROPORTIONAL' ? 'Proporcional' : 'Sequencial'}).
          </p>

          <div style={{ marginTop: 'var(--space-2)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--fs-md)', marginBottom: '6px' }}>
              <span style={{ color: 'var(--text-dim)' }}>
                {(m.totalOccupied ?? 0).toLocaleString('pt-BR')} ocupadas de {(m.totalCapacity ?? 0).toLocaleString('pt-BR')} vagas
              </span>
              <strong style={{ color: (m.totalOccupiedPct ?? 0) > 90 ? 'var(--accent-rose)' : 'var(--accent-green)' }}>
                {fmtPct(m.totalOccupiedPct)}
              </strong>
            </div>
            <div style={{ width: '100%', height: '8px', background: 'rgba(255,255,255,0.06)', borderRadius: '4px', overflow: 'hidden' }}>
              <div
                style={{
                  width: `${Math.min(100, m.totalOccupiedPct ?? 0)}%`,
                  height: '100%',
                  background: (m.totalOccupiedPct ?? 0) > 90 ? 'var(--accent-rose)' : 'linear-gradient(90deg, #10B981, #06B6D4)',
                  borderRadius: '4px',
                }}
              />
            </div>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--space-4)' }}>
          <div style={{ background: 'rgba(0,0,0,0.2)', padding: '14px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-subtle)' }}>
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)', textTransform: 'uppercase' }}>Fila Auto-Criação</div>
            <div style={{ fontSize: 'var(--fs-2xl)', fontWeight: 800, color: 'var(--white)', marginTop: 'var(--space-1)' }}>
              {m.creationQueueCount ?? 0} grupos
            </div>
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: '2px' }}>
              {launch.autoCreateEnabled ? `Gera novo ao atingir ${launch.autoCreateThresholdPercent}%` : 'Desativada'}
            </div>
          </div>

          <div style={{ background: 'rgba(0,0,0,0.2)', padding: '14px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-subtle)' }}>
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)', textTransform: 'uppercase' }}>Atividade 7 Dias</div>
            <div style={{ fontSize: 'var(--fs-2xl)', fontWeight: 800, color: 'var(--accent-cyan)', marginTop: 'var(--space-1)' }}>
              {m.recentActivity?.entries7d ?? 0} entradas
            </div>
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: '2px' }}>
              {m.recentActivity?.clicks7d ?? 0} cliques registrados
            </div>
          </div>
        </div>
      </div>

      {/* 3 Gráficos: Entradas por dia, Taxa de Entrada, Taxa de Saída */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 'var(--space-5)' }}>
        {/* Gráfico 1: Entradas por dia */}
        <div className="glass-panel" style={{ padding: 'var(--space-5)', display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 'var(--fs-base)', fontWeight: 700, color: 'var(--white)' }}>Entradas por Dia (14d)</span>
            <span className="badge badge-green" style={{ fontSize: 'var(--fs-xs)' }}>Volume</span>
          </div>
          <SimpleBarChart
            data={(m.entriesPerDay || []).map((e) => ({ label: e.date, value: e.count }))}
            color="var(--accent-green)"
            height={130}
          />
        </div>

        {/* Gráfico 2: Taxa de Entrada */}
        <div className="glass-panel" style={{ padding: 'var(--space-5)', display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 'var(--fs-base)', fontWeight: 700, color: 'var(--white)' }}>Taxa de Entrada Diária (%)</span>
            <span className="badge badge-cyan" style={{ fontSize: 'var(--fs-xs)' }}>Ritmo</span>
          </div>
          <SimpleLineChart
            data={(m.entryRatePerDay || []).map((e) => ({ label: e.date, value: e.rate }))}
            title="Taxa de entrada diária"
            strokeColor="#06B6D4"
            fillColor="rgba(6, 182, 212, 0.12)"
            height={130}
            valueSuffix="%"
          />
        </div>

        {/* Gráfico 3: Taxa de Saída */}
        <div className="glass-panel" style={{ padding: 'var(--space-5)', display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 'var(--fs-base)', fontWeight: 700, color: 'var(--white)' }}>Taxa de Saída Diária (%)</span>
            <span className="badge badge-rose" style={{ fontSize: 'var(--fs-xs)' }}>Churn</span>
          </div>
          <SimpleLineChart
            data={(m.exitRatePerDay || []).map((e) => ({ label: e.date, value: e.rate }))}
            title="Taxa de saída diária"
            strokeColor="#F43F5E"
            fillColor="rgba(244, 63, 94, 0.12)"
            height={130}
            valueSuffix="%"
          />
        </div>
      </div>
    </div>
  );
}
