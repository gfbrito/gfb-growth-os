import React, { useState, useEffect } from 'react';
import type { Launch, LaunchParticipant } from '../launchTypes';
import { fetchLaunchLeads, enrichLeads } from '../launchApi';
import { useCapabilities, ATTENDANT_HINT } from '../../../auth';
import {
  Users,
  Search,
  Filter,
  RefreshCw,
  Download,
  Flame,
  CheckCircle2,
  XCircle,
  Database,
  MessageSquare,
  Sparkles,
} from 'lucide-react';
import { toast } from '../../ui/Toast';
import { Button } from '../../ui/Button';

interface LeadsTabProps {
  launch: Launch;
  onOpenChatWithPhone?: (phone: string, name?: string) => void;
}

export function LeadsTab({ launch, onOpenChatWithPhone }: LeadsTabProps) {
  const { canManage } = useCapabilities();
  const [leads, setLeads] = useState<LaunchParticipant[]>([]);
  const [stats, setStats] = useState<any>({ total: 0, active: 0, left: 0, hot: 0, enriched: 0 });
  const [loading, setLoading] = useState<boolean>(true);
  const [enriching, setEnriching] = useState<boolean>(false);
  const [search, setSearch] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [classFilter, setClassFilter] = useState<string>('ALL');
  const [proximo, setProximo] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);

  const loadLeads = async () => {
    try {
      setLoading(true);
      const res = await fetchLaunchLeads(launch.id, {
        search: search || undefined,
        status: statusFilter !== 'ALL' ? statusFilter : undefined,
        classification: classFilter !== 'ALL' ? classFilter : undefined,
      });
      setLeads(res.participants);
      setStats(res.stats);
      setProximo(res.proximo);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  const loadMore = async () => {
    if (!proximo) return;
    try {
      setLoadingMore(true);
      const res = await fetchLaunchLeads(launch.id, {
        search: search || undefined,
        status: statusFilter !== 'ALL' ? statusFilter : undefined,
        classification: classFilter !== 'ALL' ? classFilter : undefined,
        cursor: proximo,
      });
      setLeads((prev) => [...prev, ...res.participants]);
      setProximo(res.proximo);
    } catch (e: any) {
      toast.error(e.message || 'Erro ao carregar mais participantes');
    } finally {
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    loadLeads();
  }, [launch.id, statusFilter, classFilter]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    loadLeads();
  };

  const handleEnrich = async () => {
    try {
      setEnriching(true);
      const res = await enrichLeads(launch.id);
      toast(`Sincronização com CRM concluída! ${res.matchedCount} leads encontrados na base.`);
      loadLeads();
    } catch (e: any) {
      toast.error(e.message || 'Erro ao sincronizar com CRM');
    } finally {
      setEnriching(false);
    }
  };

  const handleExportCsv = () => {
    window.open(`/api/launches/${launch.id}/leads/export.csv`, '_blank');
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
      {/* 5 KPI Mini Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 'var(--space-4)' }}>
        <div className="glass-panel" style={{ padding: 'var(--space-4)' }}>
          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)', textTransform: 'uppercase' }}>Total de Leads</div>
          <div style={{ fontSize: 'var(--fs-2xl)', fontWeight: 800, color: 'var(--white)', marginTop: 'var(--space-1)' }}>
            {(stats?.total ?? 0).toLocaleString('pt-BR')}
          </div>
        </div>

        <div className="glass-panel" style={{ padding: 'var(--space-4)' }}>
          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)', textTransform: 'uppercase' }}>Leads Ativos</div>
          <div style={{ fontSize: 'var(--fs-2xl)', fontWeight: 800, color: 'var(--accent-green)', marginTop: 'var(--space-1)' }}>
            {(stats?.active ?? 0).toLocaleString('pt-BR')}
          </div>
        </div>

        <div className="glass-panel" style={{ padding: 'var(--space-4)' }}>
          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)', textTransform: 'uppercase' }}>Leads que Saíram</div>
          <div style={{ fontSize: 'var(--fs-2xl)', fontWeight: 800, color: 'var(--accent-rose)', marginTop: 'var(--space-1)' }}>
            {(stats?.left ?? 0).toLocaleString('pt-BR')}
          </div>
        </div>

        <div className="glass-panel" style={{ padding: 'var(--space-4)' }}>
          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)', textTransform: 'uppercase' }}>Leads Quentes</div>
          <div style={{ fontSize: 'var(--fs-2xl)', fontWeight: 800, color: 'var(--accent-amber)', marginTop: 'var(--space-1)' }}>
            {(stats?.hot ?? 0).toLocaleString('pt-BR')}
          </div>
        </div>

        <div className="glass-panel" style={{ padding: 'var(--space-4)' }}>
          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)', textTransform: 'uppercase' }}>Enriquecidos CRM</div>
          <div style={{ fontSize: 'var(--fs-2xl)', fontWeight: 800, color: 'var(--accent-cyan)', marginTop: 'var(--space-1)' }}>
            {(stats?.enriched ?? 0).toLocaleString('pt-BR')}
          </div>
        </div>
      </div>

      {/* Filter and Action Bar */}
      <div
        className="glass-panel"
        style={{
          padding: 'var(--space-4) var(--space-5)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 'var(--space-4)',
        }}
      >
        <form onSubmit={handleSearchSubmit} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', flex: 1, minWidth: '260px', maxWidth: '420px' }}>
          <div style={{ position: 'relative', width: '100%' }}>
            <Search size={16} color="var(--text-dim)" style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)' }} />
            <input
              type="text"
              placeholder="Buscar por nome ou telefone..."
              className="gfb-input"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{ paddingLeft: '36px' }}
            />
          </div>
          <Button type="submit" style={{ height: '38px' }}>
            Buscar
          </Button>
        </form>

        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
          <select
            className="gfb-input"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            style={{ width: 'auto' }}
          >
            <option value="ALL">Status: Todos</option>
            <option value="ACTIVE">Apenas Ativos</option>
            <option value="LEFT">Apenas Saídas</option>
          </select>

          <select
            className="gfb-input"
            value={classFilter}
            onChange={(e) => setClassFilter(e.target.value)}
            style={{ width: 'auto' }}
          >
            <option value="ALL">Temperatura: Todas</option>
            <option value="HOT">🔥 Quente (HOT)</option>
            <option value="WARM">☀️ Morno (WARM)</option>
            <option value="COOL">❄️ Neutro (COOL)</option>
            <option value="COLD">🧊 Frio (COLD)</option>
          </select>

          <Button
            onClick={handleEnrich}
            disabled={enriching}
            style={{ display: 'flex', height: '38px' }}
          >
            <Database size={14} color="var(--accent-cyan)" />
            {enriching ? 'Cruzando com CRM...' : 'Sincronizar com CRM'}
          </Button>

          <Button
            onClick={handleExportCsv}
            disabled={!canManage}
            title={canManage ? undefined : `Exportar participantes: ${ATTENDANT_HINT}`}
            variant="primary"
            style={{ display: 'flex', height: '38px' }}
          >
            <Download size={14} /> Exportar CSV
          </Button>
        </div>
      </div>

      {/* Leads Table */}
      <div className="glass-panel" style={{ padding: '0', overflow: 'hidden' }}>
        {loading ? (
          <div style={{ padding: 'var(--space-8) 0', textAlign: 'center', color: 'var(--text-muted)' }}>
            Carregando lista de leads...
          </div>
        ) : leads.length === 0 ? (
          <div style={{ padding: '48px 24px', textAlign: 'center', color: 'var(--text-muted)' }}>
            Nenhum lead encontrado com os filtros aplicados.
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 'var(--fs-md)' }}>
<caption className="sr-only">Participantes do lançamento</caption>
              <thead>
                <tr style={{ background: 'rgba(255,255,255,0.02)', borderBottom: '1px solid var(--border-subtle)', textAlign: 'left', color: 'var(--text-dim)' }}>
                  <th scope="col" style={{ padding: 'var(--space-3) var(--space-4)' }}>Lead</th>
                  <th scope="col" style={{ padding: 'var(--space-3) var(--space-4)' }}>Temperatura</th>
                  <th scope="col" style={{ padding: 'var(--space-3) var(--space-4)' }}>CRM Graph</th>
                  <th scope="col" style={{ padding: 'var(--space-3) var(--space-4)' }}>Status</th>
                  <th scope="col" style={{ padding: 'var(--space-3) var(--space-4)' }}>Entrada</th>
                  <th scope="col" style={{ padding: 'var(--space-3) var(--space-4)', textAlign: 'right' }}>Ações</th>
                </tr>
              </thead>
              <tbody>
                {leads.map((lead) => {
                  const isHot = lead.classification === 'HOT';
                  const isWarm = lead.classification === 'WARM';
                  const classBadge =
                    isHot ? 'badge badge-rose' : isWarm ? 'badge badge-amber' : 'badge badge-cyan';

                  return (
                    <tr key={lead.id} style={{ borderBottom: '1px solid rgba(255,255,255,0.03)' }}>
                      <td style={{ padding: 'var(--space-3) var(--space-4)' }}>
                        <div style={{ fontWeight: 700, color: 'var(--white)' }}>{lead.name || lead.phone}</div>
                        {lead.name && (
                          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)' }}>{lead.phone}</div>
                        )}
                      </td>

                      <td style={{ padding: 'var(--space-3) var(--space-4)' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                          <span className={classBadge} style={{ fontSize: 'var(--fs-xs)' }}>
                            {lead.classification}
                          </span>
                          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)' }}>
                            {lead.engagementScore} pts
                          </span>
                        </div>
                      </td>

                      <td style={{ padding: 'var(--space-3) var(--space-4)' }}>
                        {lead.crmLead ? (
                          <div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                              <span className="badge badge-green" style={{ fontSize: 'var(--fs-xs)' }}>
                                {lead.crmLead.funnelStage || 'Cliente'}
                              </span>
                              {lead.crmLead.totalSpent && lead.crmLead.totalSpent > 0 && (
                                <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent-green)', fontWeight: 700 }}>
                                  R$ {Number(lead.crmLead.totalSpent || 0).toLocaleString('pt-BR')}
                                </span>
                              )}
                            </div>
                            {lead.crmLead.email && (
                              <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)', marginTop: '2px' }}>
                                {lead.crmLead.email}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)' }}>Não vinculado</span>
                        )}
                      </td>

                      <td style={{ padding: 'var(--space-3) var(--space-4)' }}>
                        <span className={lead.status === 'ACTIVE' ? 'badge badge-green' : 'badge badge-rose'} style={{ fontSize: 'var(--fs-xs)' }}>
                          {lead.status === 'ACTIVE' ? 'Ativo' : 'Saiu'}
                        </span>
                      </td>

                      <td style={{ padding: 'var(--space-3) var(--space-4)', color: 'var(--text-dim)', fontSize: 'var(--fs-sm)' }}>
                        {new Date(lead.joinedAt).toLocaleDateString('pt-BR')}
                      </td>

                      <td style={{ padding: 'var(--space-3) var(--space-4)', textAlign: 'right' }}>
                        {onOpenChatWithPhone && (
                          <Button
                            onClick={() => onOpenChatWithPhone(lead.phone, lead.name || undefined)}
                            title="Conversar no chat privado"
                            aria-label={`Conversar com ${lead.name || lead.phone} no chat privado`}
                            variant="ghost" iconOnly
                            style={{ background: 'rgba(255,255,255,0.05)', color: 'var(--accent-cyan)' }}
                          >
                            <MessageSquare size={14} />
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {proximo && (
              <div style={{ padding: '14px', textAlign: 'center' }}>
                <Button type="button" onClick={loadMore} disabled={loadingMore}>
                  {loadingMore ? 'Carregando…' : 'Carregar mais'}
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
