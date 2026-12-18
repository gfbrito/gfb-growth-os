import { MessageCircle, ShieldCheck, Zap, Activity, Globe, Edit3, Download } from 'lucide-react';
import { DialogBehavior } from '../ui/DialogBehavior';
import type { CrmSubTab, Lead } from '../../types/crm';
import { handleExportSubject } from './leadExport';
import type { LeadProfileData } from './useLeadProfile';
import type { ClientCrmProps, CrmUserRole } from './types';
import { QualificacaoNaFicha } from './QualificacaoLead';

interface LeadProfileDrawerProps {
  profile: LeadProfileData;
  userRole: CrmUserRole;
  currentTab: CrmSubTab;
  onOpenChat: ClientCrmProps['onOpenChat'];
  setEditingLead: (lead: Lead | null) => void;
  setIsLeadModalOpen: (open: boolean) => void;
  handleRunSimulation: (eventType: 'PURCHASE' | 'CART_ABANDON') => void;
}

/** Drawer da Ficha 360° do lead (Identity Graph): origem, pedidos com status CAPI, timeline e atalho para o chat. */
export function LeadProfileDrawer({ profile, userRole, currentTab, onOpenChat, setEditingLead, setIsLeadModalOpen, handleRunSimulation }: LeadProfileDrawerProps) {
  const { selectedLead, leadProfileData, isProfileLoading, handleCloseLeadProfile } = profile;
  if (!selectedLead) return null;
  return (
    <div
      className="gfb-safe-overlay"
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0, 0, 0, 0.75)',
        backdropFilter: 'blur(8px)',
        display: 'flex',
        justifyContent: 'flex-end',
        zIndex: 100,
      }}
      onClick={handleCloseLeadProfile}
    >
      <DialogBehavior targetId="dlg-lead" onClose={handleCloseLeadProfile} />
      <div
        id="dlg-lead"
        role="dialog"
        aria-modal="true"
        aria-label={`Ficha do lead ${selectedLead.name}`}
        tabIndex={-1}
        style={{
          width: '540px',
          maxWidth: '95vw',
          height: '100%',
          background: '#0B101D',
          borderLeft: '1px solid var(--border-highlight)',
          padding: '24px',
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
          gap: '18px',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
              <span className="badge badge-cyan" style={{ fontSize: '0.65rem' }}>
                <ShieldCheck size={12} /> IDENTITY GRAPH UNIFICADO
              </span>
              <span className={`badge ${selectedLead.temperature === 'HOT' ? 'badge-rose' : selectedLead.temperature === 'WARM' ? 'badge-amber' : 'badge-cyan'}`}>
                {selectedLead.temperature === 'HOT' ? '🔥 Quente' : selectedLead.temperature === 'WARM' ? '⚡ Morno' : '❄️ Frio'}
              </span>
              <span className="badge badge-purple">{selectedLead.stage}</span>
            </div>
            <h3 style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--white)' }}>{selectedLead.name}</h3>
            <div style={{ fontSize: '0.78rem', color: 'var(--text-dim)' }}>{selectedLead.email}</div>
          </div>
          <div style={{ display: 'flex', gap: '6px' }}>
            <button
              type="button"
              onClick={() => {
                setEditingLead(selectedLead);
                setIsLeadModalOpen(true);
              }}
              className="btn btn-secondary"
              style={{ padding: '6px 10px', fontSize: '0.75rem', gap: '4px' }}
            >
              <Edit3 size={13} /> Editar
            </button>
            {userRole === 'MASTER_AGENCY' && (
              <button
                type="button"
                onClick={() => handleExportSubject(selectedLead.id)}
                className="btn btn-secondary"
                style={{ padding: '6px 10px', fontSize: '0.75rem', gap: '4px' }}
                title="Exportar todos os dados deste titular (LGPD)"
              >
                <Download size={13} /> Dados (LGPD)
              </button>
            )}
            <button
              onClick={handleCloseLeadProfile}
              className="btn btn-secondary"
              style={{ padding: '6px 10px', fontSize: '0.75rem' }}
            >
              Fechar
            </button>
          </div>
        </div>

        {/* Lead Stats Card */}
        <div style={{ background: 'rgba(255, 255, 255, 0.03)', padding: '16px', borderRadius: '10px', border: '1px solid var(--border-subtle)', display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '10px', textAlign: 'center' }}>
          <div>
            <div style={{ fontSize: '0.7rem', color: 'var(--text-dim)' }}>Pontos de engajamento</div>
            <div style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--accent-green)' }}>{selectedLead.rfmPoints} pts</div>
          </div>
          <div>
            <div style={{ fontSize: '0.7rem', color: 'var(--text-dim)' }}>Total Gasto</div>
            <div style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--white)' }}>
              R$ {(Number(selectedLead.totalSpentCents) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
            </div>
          </div>
          <div>
            <div style={{ fontSize: '0.7rem', color: 'var(--text-dim)' }}>Compras</div>
            <div style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--accent-cyan)' }}>{selectedLead.purchaseCount} un</div>
          </div>
        </div>

        {/* Additional Info: Phone, CPF, BirthDate, Address */}
        <div style={{ background: 'rgba(255, 255, 255, 0.02)', padding: '14px', borderRadius: '8px', display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '0.8rem' }}>
          <div>
            <span style={{ color: 'var(--text-dim)' }}>Telefone / WhatsApp:</span>{' '}
            <strong style={{ color: 'var(--accent-cyan)' }}>{selectedLead.phone}</strong>
          </div>
          {selectedLead.cpf && (
            <div>
              <span style={{ color: 'var(--text-dim)' }}>CPF:</span> <span>{selectedLead.cpf}</span>
            </div>
          )}
          {selectedLead.birthDate && (
            <div>
              <span style={{ color: 'var(--text-dim)' }}>Data de Nascimento:</span> <span>{selectedLead.birthDate}</span>
            </div>
          )}
          {selectedLead.address?.city && (
            <div>
              <span style={{ color: 'var(--text-dim)' }}>Localização:</span>{' '}
              <span>
                {selectedLead.address.city} - {selectedLead.address.state || 'UF'}
                {selectedLead.address.street && ` (${selectedLead.address.street}, ${selectedLead.address.number || 'S/N'})`}
              </span>
            </div>
          )}
          {selectedLead.tags && selectedLead.tags.length > 0 && (
            <div>
              <span style={{ color: 'var(--text-dim)' }}>Tags:</span>
              <div style={{ display: 'flex', gap: '4px', marginTop: '4px', flexWrap: 'wrap' }}>
                {selectedLead.tags.map((t) => (
                  <span key={t} className="badge badge-green">{t}</span>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* 6.5/2: nota de IA aprovada (ou aguardando aprovação); só com a chave ligada e para quem aprova */}
        <QualificacaoNaFicha
          lead={{ ...selectedLead, ...(leadProfileData?.lead?.id === selectedLead.id ? { qualificacao: leadProfileData.lead.qualificacao, qualificacaoPendente: leadProfileData.lead.qualificacaoPendente } : {}) }}
        />

        {/* Bloco 1: Rastreamento de Origem */}
        <div style={{ background: 'rgba(6, 182, 212, 0.05)', border: '1px solid rgba(6, 182, 212, 0.2)', padding: '14px', borderRadius: '10px', display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '0.8rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontWeight: 800, color: 'var(--accent-cyan)', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Globe size={15} /> Rastreamento de Origem do Lead
            </span>
            <span
              style={{
                fontSize: '0.7rem',
                padding: '2px 8px',
                borderRadius: '4px',
                fontWeight: 700,
                background: (selectedLead as any).ctwaClid
                  ? 'rgba(34, 197, 94, 0.2)'
                  : (selectedLead as any).fbc
                  ? 'rgba(56, 189, 248, 0.2)'
                  : 'rgba(148, 163, 184, 0.2)',
                color: (selectedLead as any).ctwaClid
                  ? '#4ade80'
                  : (selectedLead as any).fbc
                  ? '#38bdf8'
                  : '#94a3b8',
              }}
            >
              {(selectedLead as any).originType || ((selectedLead as any).ctwaClid ? 'CLICK_TO_WHATSAPP' : 'UNTRACKED')}
            </span>
          </div>

          {(selectedLead as any).ctwaClid && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', color: '#cbd5e1' }}>
              <div><strong>CTWA Click ID:</strong> <code style={{ color: '#a5f3fc' }}>{(selectedLead as any).ctwaClid}</code></div>
              {(selectedLead as any).adId && <div><strong>ID do Anúncio:</strong> {(selectedLead as any).adId}</div>}
              {(selectedLead as any).adTitle && <div><strong>Título:</strong> {(selectedLead as any).adTitle}</div>}
              {(selectedLead as any).adBody && <div><strong>Corpo:</strong> {(selectedLead as any).adBody}</div>}
            </div>
          )}

          {(selectedLead as any).fbc && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', color: '#cbd5e1' }}>
              <div><strong>Meta Click ID (_fbc):</strong> <code style={{ color: '#a5f3fc' }}>{(selectedLead as any).fbc}</code></div>
              {(selectedLead as any).fbp && <div><strong>Meta Browser ID (_fbp):</strong> {(selectedLead as any).fbp}</div>}
              {(selectedLead as any).clickTrackingCode && <div><strong>Código de Match:</strong> {(selectedLead as any).clickTrackingCode}</div>}
            </div>
          )}

          {!(selectedLead as any).ctwaClid && !(selectedLead as any).fbc && (
            <div style={{ color: '#94a3b8', fontStyle: 'italic' }}>
              Origem: <strong>Sem identificador</strong> (contato direto sem link rastreado).
            </div>
          )}
        </div>

        {/* Bloco 2: Eventos de Conversão CAPI */}
        <div style={{ background: 'rgba(30, 41, 59, 0.5)', border: '1px solid rgba(255, 255, 255, 0.08)', padding: '14px', borderRadius: '10px', display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '0.8rem' }}>
          <div style={{ fontWeight: 800, color: '#f8fafc', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <Zap size={15} color="#eab308" /> Compras enviadas à Meta (API de Conversões)
          </div>
          {/* Status real de envio de cada pedido (fila capi_outbox), sem eventos fixos */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {(leadProfileData?.orders || []).length === 0 && (
              <div style={{ fontSize: '0.75rem', color: '#94a3b8' }}>{isProfileLoading ? 'Carregando...' : 'Nenhum pedido deste contato.'}</div>
            )}
            {(leadProfileData?.orders || []).map((o: any) => (
              <div key={o.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '6px 10px', background: 'rgba(255, 255, 255, 0.03)', borderRadius: '6px', gap: '8px' }}>
                <div>
                  <strong style={{ color: '#34d399' }}>Purchase</strong>
                  <div style={{ fontSize: '0.7rem', color: '#94a3b8' }}>
                    {o.productName} · {(Number(o.grossAmountCents) / 100).toLocaleString('pt-BR', { style: 'currency', currency: o.currency || 'BRL' })} · {o.status}
                  </div>
                </div>
                <span style={{ fontSize: '0.7rem', fontWeight: 700, color: o.capiStatus === 'SENT' ? '#4ade80' : o.capiStatus === 'PENDING' ? '#facc15' : '#f87171' }}>
                  {o.capiStatus === 'SENT' ? 'ENVIADO À META' : o.capiStatus === 'PENDING' ? 'NA FILA' : o.capiStatus === 'FAILED' ? 'FALHOU' : 'NÃO ENVIADO'}
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Identity Graph Timeline */}
        <div>
          <h4 style={{ fontSize: '0.85rem', fontWeight: 800, color: 'var(--accent-cyan)', marginBottom: '12px', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <Activity size={16} /> Linha do Tempo & Atribuição de Conversão
          </h4>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            {leadProfileData?.timeline?.length > 0 ? (
              leadProfileData.timeline.map((event: any) => (
                <div
                  key={event.id}
                  style={{
                    background: 'rgba(255, 255, 255, 0.03)',
                    borderLeft: '3px solid var(--accent-cyan)',
                    borderRadius: '0 8px 8px 0',
                    padding: '10px 14px',
                    fontSize: '0.78rem',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '4px' }}>
                    <span style={{ fontWeight: 700, color: 'var(--white)' }}>{event.title}</span>
                    <span className="badge badge-cyan" style={{ fontSize: '0.62rem' }}>{event.type}</span>
                  </div>
                  <div style={{ color: 'var(--text-muted)' }}>{event.description}</div>
                  <div style={{ fontSize: '0.68rem', color: 'var(--text-dim)', marginTop: '6px' }}>
                    {new Date(event.timestamp).toLocaleString('pt-BR')}
                  </div>
                </div>
              ))
            ) : (
              <div style={{ background: 'rgba(255,255,255,0.02)', padding: '16px', borderRadius: '8px', textAlign: 'center', color: 'var(--text-dim)', fontSize: '0.78rem' }}>
                {isProfileLoading ? 'Carregando eventos do Identity Graph...' : 'Sem eventos registrados ainda para este contato.'}
              </div>
            )}
          </div>
        </div>

        {/* Bottom Actions */}
        <div style={{ marginTop: 'auto', paddingTop: '14px', borderTop: '1px solid var(--border-subtle)', display: 'flex', gap: '8px' }}>
          <button
            type="button"
            disabled={!selectedLead.phone}
            title={!selectedLead.phone ? 'Lead sem WhatsApp cadastrado' : undefined}
            onClick={() => {
              if (!selectedLead.phone) return;
              onOpenChat?.({
                leadId: selectedLead.id,
                name: selectedLead.name,
                phone: selectedLead.phone,
                returnTo: { crmSubTab: currentTab, leadId: selectedLead.id },
              });
            }}
            className="btn btn-primary"
            style={{
              flex: 1,
              justifyContent: 'center',
              opacity: !selectedLead.phone ? 0.5 : 1,
              cursor: !selectedLead.phone ? 'not-allowed' : 'pointer',
            }}
          >
            <MessageCircle size={15} /> Conversar no chat
          </button>

          <button
            onClick={() => handleRunSimulation('PURCHASE')}
            className="btn btn-secondary"
            title="Simular nova compra deste lead"
            style={{ fontSize: '0.75rem', padding: '0 12px' }}
          >
            ⚡ Testar Compra
          </button>
        </div>
      </div>
    </div>
  );
}
