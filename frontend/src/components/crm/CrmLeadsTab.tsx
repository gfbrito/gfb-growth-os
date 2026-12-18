import { Search, MessageCircle, ChevronRight, Zap, Activity, Plus, Edit3, Download, Trash2, ChevronLeft } from 'lucide-react';
import { activateOnKey } from '../ui/clickable';
import type { LeadsData } from './useLeads';
import type { WebhookSimulatorData } from './useWebhookSimulator';
import type { LeadProfileData } from './useLeadProfile';
import { QualificacaoNaLista, QualificarLote } from './QualificacaoLead';
import type { ClientCrmProps, CrmUserRole } from './types';

interface CrmLeadsTabProps {
  clientId: string;
  leadsData: LeadsData;
  simulator: WebhookSimulatorData;
  profile: LeadProfileData;
  userRole: CrmUserRole;
  isAttendant: boolean;
  onOpenChat: ClientCrmProps['onOpenChat'];
}

/** Sub-aba Base de Leads: simulador (só agência), busca, filtros, tabela paginada e ações por lead. */
export function CrmLeadsTab({ clientId, leadsData, simulator, profile, userRole, isAttendant, onOpenChat }: CrmLeadsTabProps) {
  const { searchLead, setSearchLead, filterTemp, setFilterTemp, filterStage, setFilterStage, filterOrigin, setFilterOrigin, leadPage, setLeadPage, leadsTotal, debouncedSearch, setIsLeadModalOpen, setEditingLead, leadsPerPage, handleDeleteLead, handleExportLeadsCsv, totalPages, paginatedLeads } = leadsData;
  const { isSimulating, simulationStatus, handleRunSimulation } = simulator;
  const { handleOpenLeadProfile } = profile;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {/* Real-Time Webhook Simulator Banner (Apenas MASTER_AGENCY) */}
      {userRole === 'MASTER_AGENCY' && (
        <>
          <div
            className="glass-panel"
            style={{
              padding: '14px 20px',
              background: 'linear-gradient(90deg, rgba(6, 182, 212, 0.08) 0%, rgba(16, 185, 129, 0.08) 100%)',
              border: '1px solid rgba(6, 182, 212, 0.3)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '12px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
              <div
                style={{
                  width: '36px',
                  height: '36px',
                  borderRadius: '8px',
                  background: 'rgba(6, 182, 212, 0.2)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: 'var(--accent-cyan)',
                }}
              >
                <Zap size={20} />
              </div>
              <div>
                <div style={{ fontSize: '0.85rem', fontWeight: 800, color: 'var(--white)', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  Simulador de Webhooks & Cruzamento de Leads em Tempo Real
                  <span className="badge badge-cyan" style={{ fontSize: '0.62rem' }}>Identity Graph Ativo</span>
                </div>
                <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)' }}>
                  Teste em 1 clique: a venda simulada entra como TESTE (não soma em receita nem no LTV e não vai para a Meta).
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <button
                onClick={() => handleRunSimulation('PURCHASE')}
                disabled={isSimulating}
                className="btn btn-primary"
                style={{ fontSize: '0.75rem', padding: '6px 14px' }}
              >
                ⚡ Simular Compra Aprovada
              </button>
              <button
                onClick={() => handleRunSimulation('CART_ABANDON')}
                disabled={isSimulating}
                className="btn btn-secondary"
                style={{ fontSize: '0.75rem', padding: '6px 14px' }}
              >
                🛒 Simular Carrinho Abandonado
              </button>
            </div>
          </div>

          {simulationStatus && (
            <div
              style={{
                background: 'rgba(6, 182, 212, 0.1)',
                border: '1px solid rgba(6, 182, 212, 0.3)',
                color: 'var(--white)',
                padding: '8px 14px',
                borderRadius: '8px',
                fontSize: '0.78rem',
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
              }}
            >
              <Activity size={14} color="var(--accent-cyan)" />
              {simulationStatus}
            </div>
          )}
        </>
      )}

      {/* Action & Filter Bar */}
      <div className="glass-panel" style={{ padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
          {/* Search */}
          <div style={{ position: 'relative', flex: 1, minWidth: '240px', maxWidth: '420px' }}>
            <Search size={15} style={{ position: 'absolute', left: '12px', top: '11px', color: 'var(--text-dim)' }} />
            <input
              type="text"
              placeholder="Buscar por nome, e-mail, telefone ou CPF..."
              value={searchLead}
              onChange={(e) => {
                setSearchLead(e.target.value);
                setLeadPage(1);
              }}
              style={{
                width: '100%',
                background: 'rgba(255, 255, 255, 0.04)',
                border: '1px solid var(--border-subtle)',
                borderRadius: '8px',
                padding: '8px 12px 8px 36px',
                color: 'var(--white)',
                fontSize: '0.82rem',
              }}
            />
          </div>

          {/* Action Buttons */}
          <div style={{ display: 'flex', gap: '8px', alignItems: 'flex-start' }}>
            {!isAttendant && (filterOrigin === 'ALL' || filterOrigin === 'ADS') && (
              <QualificarLote clientId={clientId} filtro={{ temperature: filterTemp, stage: filterStage, search: debouncedSearch }} />
            )}
            {!isAttendant && (
            <button
              onClick={handleExportLeadsCsv}
              className="btn btn-secondary"
              style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem', padding: '7px 14px' }}
            >
              <Download size={14} /> Exportar CSV ({leadsTotal})
            </button>
            )}
            <button
              onClick={() => {
                setEditingLead(null);
                setIsLeadModalOpen(true);
              }}
              className="btn btn-primary"
              style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem', padding: '7px 16px' }}
            >
              <Plus size={15} /> Novo Lead
            </button>
          </div>
        </div>

        {/* Filter Pills */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap', paddingTop: '6px', borderTop: '1px solid rgba(255,255,255,0.04)' }}>
          {/* Temperatura */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span style={{ fontSize: '0.75rem', color: 'var(--text-dim)' }}>Temperatura:</span>
            {['ALL', 'HOT', 'WARM', 'COLD'].map((temp) => (
              <button
                key={temp}
                onClick={() => {
                  setFilterTemp(temp);
                  setLeadPage(1);
                }}
                style={{
                  background: filterTemp === temp ? 'rgba(255, 255, 255, 0.12)' : 'rgba(255, 255, 255, 0.03)',
                  border: filterTemp === temp ? '1px solid var(--border-highlight)' : '1px solid transparent',
                  color: filterTemp === temp ? 'var(--white)' : 'var(--text-dim)',
                  borderRadius: '6px',
                  padding: '3px 8px',
                  fontSize: '0.72rem',
                  cursor: 'pointer',
                  fontWeight: 600,
                }}
              >
                {temp === 'ALL' && 'Todos'}
                {temp === 'HOT' && '🔥 Quentes'}
                {temp === 'WARM' && '⚡ Mornos'}
                {temp === 'COLD' && '❄️ Frios'}
              </button>
            ))}
          </div>

          {/* Estágio */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span style={{ fontSize: '0.75rem', color: 'var(--text-dim)' }}>Estágio:</span>
            {['ALL', 'LEAD', 'BUYER', 'VIP'].map((stg) => (
              <button
                key={stg}
                onClick={() => {
                  setFilterStage(stg);
                  setLeadPage(1);
                }}
                style={{
                  background: filterStage === stg ? 'rgba(6, 182, 212, 0.15)' : 'rgba(255, 255, 255, 0.03)',
                  border: filterStage === stg ? '1px solid var(--accent-cyan)' : '1px solid transparent',
                  color: filterStage === stg ? 'var(--accent-cyan)' : 'var(--text-dim)',
                  borderRadius: '6px',
                  padding: '3px 8px',
                  fontSize: '0.72rem',
                  cursor: 'pointer',
                  fontWeight: 600,
                }}
              >
                {stg === 'ALL' && 'Todos'}
                {stg === 'LEAD' && 'Lead'}
                {stg === 'BUYER' && 'Comprador'}
                {stg === 'VIP' && 'VIP'}
              </button>
            ))}
          </div>

          {/* Origem */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span style={{ fontSize: '0.75rem', color: 'var(--text-dim)' }}>Origem:</span>
            {['ALL', 'ADS', 'ORGANIC', 'INDICATION', 'MANUAL'].map((orig) => (
              <button
                key={orig}
                onClick={() => {
                  setFilterOrigin(orig);
                  setLeadPage(1);
                }}
                style={{
                  background: filterOrigin === orig ? 'rgba(16, 185, 129, 0.15)' : 'rgba(255, 255, 255, 0.03)',
                  border: filterOrigin === orig ? '1px solid var(--accent-green)' : '1px solid transparent',
                  color: filterOrigin === orig ? 'var(--accent-green)' : 'var(--text-dim)',
                  borderRadius: '6px',
                  padding: '3px 8px',
                  fontSize: '0.72rem',
                  cursor: 'pointer',
                  fontWeight: 600,
                }}
              >
                {orig === 'ALL' && 'Todas'}
                {orig === 'ADS' && 'Anúncios'}
                {orig === 'ORGANIC' && 'Orgânico'}
                {orig === 'INDICATION' && 'Indicação'}
                {orig === 'MANUAL' && 'Manual'}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Leads Table */}
      <div className="glass-panel" style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', minWidth: '760px', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.85rem' }}>
<caption className="sr-only">Base de leads</caption>
          <thead>
            <tr style={{ background: 'rgba(255, 255, 255, 0.03)', borderBottom: '1px solid var(--border-subtle)', color: 'var(--text-dim)', fontSize: '0.75rem' }}>
              <th scope="col" style={{ padding: '12px 16px' }}>CLIENTE</th>
              <th scope="col" style={{ padding: '12px 16px' }}>WHATSAPP</th>
              <th scope="col" style={{ padding: '12px 16px' }}>TEMPERATURA</th>
              <th scope="col" style={{ padding: '12px 16px' }}>ESTÁGIO</th>
              <th scope="col" style={{ padding: '12px 16px' }}>ORIGEM</th>
              <th scope="col" style={{ padding: '12px 16px' }} title="Soma de pontos por evento (compra, cadastro). Não é um score RFM calculado.">PONTOS DE ENGAJAMENTO</th>
              <th scope="col" style={{ padding: '12px 16px' }}>TOTAL GASTO</th>
              <th scope="col" style={{ padding: '12px 16px', textAlign: 'right' }}>AÇÕES</th>
            </tr>
          </thead>
          <tbody>
            {paginatedLeads.map((lead) => (
              <tr tabIndex={0} onKeyDown={activateOnKey}
                key={lead.id}
                onClick={() => handleOpenLeadProfile(lead)}
                style={{
                  borderBottom: '1px solid rgba(255, 255, 255, 0.04)',
                  cursor: 'pointer',
                  transition: 'background 0.15s',
                }}
              >
                <td style={{ padding: '14px 16px' }}>
                  <div style={{ fontWeight: 700, color: 'var(--white)' }}>{lead.name}</div>
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)' }}>{lead.email}</div>
                  <QualificacaoNaLista lead={lead} />
                </td>
                <td style={{ padding: '14px 16px' }}>
                  {lead.phone ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenChat?.({
                          leadId: lead.id,
                          name: lead.name,
                          phone: lead.phone,
                          returnTo: { crmSubTab: 'leads', leadId: lead.id },
                        });
                      }}
                      style={{
                        background: 'none',
                        border: 'none',
                        padding: 0,
                        color: 'var(--accent-cyan)',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '4px',
                        fontSize: '0.82rem',
                      }}
                    >
                      <MessageCircle size={13} />
                      {lead.phone}
                    </button>
                  ) : (
                    <span
                      title="Lead sem WhatsApp cadastrado"
                      style={{ color: 'var(--text-dim)', opacity: 0.6, display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.8rem', cursor: 'not-allowed' }}
                    >
                      <MessageCircle size={13} /> Sem telefone
                    </span>
                  )}
                </td>
                <td style={{ padding: '14px 16px' }}>
                  {lead.temperature === 'HOT' && <span className="badge badge-rose">🔥 Quente</span>}
                  {lead.temperature === 'WARM' && <span className="badge badge-amber">⚡ Morno</span>}
                  {lead.temperature === 'COLD' && <span className="badge badge-cyan">❄️ Frio</span>}
                  {lead.temperature === 'INACTIVE' && <span className="badge" style={{ background: 'rgba(255,255,255,0.06)' }}>Inativo</span>}
                </td>
                <td style={{ padding: '14px 16px' }}>
                  <span className="badge badge-green">{lead.stage}</span>
                </td>
                <td style={{ padding: '14px 16px' }}>
                  <span className="badge badge-purple" style={{ fontSize: '0.7rem' }}>
                    {lead.origin || 'MANUAL'}
                  </span>
                </td>
                <td style={{ padding: '14px 16px' }}>
                  <span style={{ fontWeight: 800, color: 'var(--accent-green)' }}>{lead.rfmPoints} pts</span>
                </td>
                <td style={{ padding: '14px 16px' }}>
                  <span style={{ fontWeight: 700, color: 'var(--white)' }}>
                    R$ {Number(Number(lead.totalSpentCents) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                  </span>
                </td>
                <td style={{ padding: '14px 16px', textAlign: 'right' }}>
                  <div style={{ display: 'flex', gap: '6px', justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setEditingLead(lead);
                        setIsLeadModalOpen(true);
                      }}
                      className="btn btn-secondary"
                      style={{ padding: '4px 8px', fontSize: '0.72rem' }}
                      title="Editar Lead"
                    >
                      <Edit3 size={13} />
                    </button>
                    {!isAttendant && <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteLead(lead.id);
                      }}
                      className="btn btn-secondary"
                      style={{ padding: '4px 8px', fontSize: '0.72rem', color: '#f87171' }}
                      title="Remover Lead"
                    >
                      <Trash2 size={13} />
                    </button>}
                  </div>
                </td>
              </tr>
            ))}
            {paginatedLeads.length === 0 && (
              <tr>
                <td colSpan={8} style={{ padding: '36px', textAlign: 'center', color: 'var(--text-dim)' }}>
                  Nenhum lead encontrado com os filtros selecionados.
                </td>
              </tr>
            )}
          </tbody>
        </table>

        {/* Pagination Controls */}
        {totalPages > 1 && (
          <div
            style={{
              padding: '12px 18px',
              borderTop: '1px solid var(--border-subtle)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              fontSize: '0.8rem',
              color: 'var(--text-dim)',
            }}
          >
            <span>
              Mostrando {(leadPage - 1) * leadsPerPage + 1} a {Math.min(leadPage * leadsPerPage, leadsTotal)} de {leadsTotal} leads
            </span>
            <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
              <button
                disabled={leadPage <= 1}
                onClick={() => setLeadPage((p) => Math.max(1, p - 1))}
                className="btn btn-secondary"
                style={{ padding: '4px 10px', fontSize: '0.75rem' }}
              >
                <ChevronLeft size={14} /> Anterior
              </button>
              <span style={{ padding: '0 8px', color: 'var(--white)', fontWeight: 600 }}>
                {leadPage} / {totalPages}
              </span>
              <button
                disabled={leadPage >= totalPages}
                onClick={() => setLeadPage((p) => Math.min(totalPages, p + 1))}
                className="btn btn-secondary"
                style={{ padding: '4px 10px', fontSize: '0.75rem' }}
              >
                Próxima <ChevronRight size={14} />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
