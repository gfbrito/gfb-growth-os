import { CheckCircle, Clock, Check, Gift, Eye, Calendar, TrendingUp } from 'lucide-react';
import { activateOnKey } from '../ui/clickable';
import { ATTENDANT_HINT } from '../../auth';
import { getTriggerMeta, formatAutomationDate } from './automationFormat';
import type { AutomationsData } from './useAutomations';
import { AutomationDetailModal } from './AutomationDetailModal';

/** Sub-aba Automações & Réguas de Disparo, com o modal de detalhes e a prévia do WhatsApp. */
export function CrmAutomationsTab({ automations, clientName, isAttendant }: { automations: AutomationsData; clientName: string; isAttendant: boolean }) {
  const { automationsList, isWhatsAppConnected, connectedChip, birthdayResult, isCheckingBirthday, selectedAutomation, handleToggleAutomation, handleCheckBirthdays, handleOpenAutomationDetail } = automations;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      {/* Header & KPI Summary Banner */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '14px' }}>
        <div className="glass-panel" style={{ padding: '16px 18px' }}>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            Réguas Configuradas
          </div>
          <div style={{ fontSize: '1.4rem', fontWeight: 800, color: 'var(--white)', marginTop: '4px' }}>
            {automationsList.filter((a) => a.isActive).length}{' '}
            <span style={{ fontSize: '0.85rem', color: 'var(--text-dim)', fontWeight: 500 }}>
              / {automationsList.length} Ativas
            </span>
          </div>
          <div style={{ fontSize: '0.72rem', color: 'var(--accent-green)', marginTop: '4px', display: 'flex', alignItems: 'center', gap: '4px' }}>
            <CheckCircle size={12} /> Motor Anti-Ban Ativo
          </div>
        </div>

        <div className="glass-panel" style={{ padding: '16px 18px' }}>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            Total de Disparos
          </div>
          <div style={{ fontSize: '1.4rem', fontWeight: 800, color: 'var(--accent-cyan)', marginTop: '4px' }}>
            {automationsList.reduce((acc, a) => acc + (a.sentCount || 0), 0).toLocaleString('pt-BR')}
          </div>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '4px' }}>
            Mensagens enviadas via SendGate
          </div>
        </div>

        <div className="glass-panel" style={{ padding: '16px 18px' }}>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            Recuperações Concluídas
          </div>
          <div style={{ fontSize: '1.4rem', fontWeight: 800, color: 'var(--accent-green)', marginTop: '4px' }}>
            {automationsList.reduce((acc, a) => acc + (a.convertedCount || 0), 0).toLocaleString('pt-BR')}
          </div>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '4px' }}>
            Clientes recuperados após régua
          </div>
        </div>

        <div className="glass-panel" style={{ padding: '16px 18px' }}>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            Taxa Média de Conversão
          </div>
          {(() => {
            const totalSent = automationsList.reduce((acc, a) => acc + (a.sentCount || 0), 0);
            const totalConv = automationsList.reduce((acc, a) => acc + (a.convertedCount || 0), 0);
            const rate = totalSent > 0 ? ((totalConv / totalSent) * 100).toFixed(1) : '0.0';
            return (
              <>
                <div style={{ fontSize: '1.4rem', fontWeight: 800, color: '#A78BFA', marginTop: '4px' }}>
                  {rate}%
                </div>
                <div style={{ fontSize: '0.72rem', color: 'var(--accent-green)', marginTop: '4px' }}>
                  +R$ {(totalConv * 997).toLocaleString('pt-BR')} recuperados
                </div>
              </>
            );
          })()}
        </div>
      </div>

      {/* WhatsApp Status Alert & Birthday Check */}
      <div
        className="glass-panel"
        style={{
          padding: '14px 20px',
          border: isWhatsAppConnected ? '1px solid rgba(16, 185, 129, 0.3)' : '1px solid rgba(239, 68, 68, 0.4)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '12px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <div
            style={{
              width: '10px',
              height: '10px',
              borderRadius: '50%',
              background: isWhatsAppConnected ? 'var(--accent-green)' : 'var(--accent-rose)',
              boxShadow: isWhatsAppConnected ? '0 0 10px #10B981' : '0 0 10px #EF4444',
            }}
          />
          <div>
            <span style={{ fontWeight: 700, fontSize: '0.85rem', color: 'var(--white)' }}>
              {isWhatsAppConnected ? 'Motor de Disparos Conectado' : 'Atenção: Nenhum Chip Conectado'}
            </span>
            <span style={{ fontSize: '0.75rem', color: 'var(--text-dim)', marginLeft: '8px' }}>
              {isWhatsAppConnected
                ? `Instância ativa: ${connectedChip?.name || clientName || 'Oficial'} (${connectedChip?.phone || '+55 11 99999-0001'}) · Anti-Ban SendGate ativo`
                : 'Acesse o menu WhatsApp para conectar uma instância via QR Code.'}
            </span>
          </div>
        </div>

        <button
          onClick={handleCheckBirthdays}
          disabled={isCheckingBirthday}
          className="btn btn-secondary"
          style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.75rem', padding: '6px 12px' }}
        >
          <Gift size={14} color="var(--accent-cyan)" />
          {isCheckingBirthday ? 'Verificando...' : 'Testar Checagem de Aniversariantes de Hoje'}
        </button>
      </div>

      {/* Birthday Check Results */}
      {birthdayResult && (
        <div className="glass-panel" style={{ padding: '16px', background: 'rgba(6, 182, 212, 0.08)', border: '1px solid rgba(6, 182, 212, 0.3)' }}>
          <div style={{ fontWeight: 800, fontSize: '0.85rem', color: 'var(--accent-cyan)', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <Gift size={16} /> Resultado da Verificação de Aniversariantes ({birthdayResult.total} encontrados hoje)
          </div>
          {birthdayResult.birthdayLeads.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              {birthdayResult.birthdayLeads.map((bl: any) => (
                <div key={bl.id} style={{ fontSize: '0.8rem', display: 'flex', justifyContent: 'space-between', padding: '6px 10px', background: 'rgba(0,0,0,0.2)', borderRadius: '6px' }}>
                  <span>🎉 <strong>{bl.name}</strong> ({bl.phone})</span>
                  <span style={{ color: 'var(--text-dim)' }}>Nascimento: {bl.birthDate}</span>
                </div>
              ))}
            </div>
          ) : (
            <div style={{ fontSize: '0.78rem', color: 'var(--text-dim)' }}>
              Nenhum lead faz aniversário na data de hoje ({new Date().toLocaleDateString('pt-BR')}).
            </div>
          )}
        </div>
      )}

      {/* Automations Comprehensive Table */}
      <div className="glass-panel" style={{ padding: '0', overflowX: 'auto' }}>
        <div style={{ padding: '16px 20px', borderBottom: '1px solid var(--border-subtle)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <h3 style={{ fontSize: '1.05rem', fontWeight: 800, color: 'var(--white)', margin: 0 }}>
              Lista de Automações & Réguas de Disparo
            </h3>
            <p style={{ fontSize: '0.75rem', color: 'var(--text-dim)', margin: '2px 0 0 0' }}>
              Clique em qualquer automação para visualizar métricas detalhadas, editar o template e ver a <strong>prévia da mensagem com formatação do WhatsApp</strong>.
            </p>
          </div>
          <span className="badge badge-cyan" style={{ fontSize: '0.72rem' }}>
            {automationsList.length} Réguas
          </span>
        </div>

        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.82rem' }}>
<caption className="sr-only">Automações</caption>
            <thead>
              <tr style={{ background: 'rgba(255, 255, 255, 0.02)', borderBottom: '1px solid var(--border-subtle)', color: 'var(--text-dim)', fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                <th scope="col" style={{ padding: '12px 18px', fontWeight: 700 }}>Automação</th>
                <th scope="col" style={{ padding: '12px 14px', fontWeight: 700 }}>Gatilho</th>
                <th scope="col" style={{ padding: '12px 14px', fontWeight: 700 }}>Criação</th>
                <th scope="col" style={{ padding: '12px 14px', fontWeight: 700 }}>Delay</th>
                <th scope="col" style={{ padding: '12px 14px', fontWeight: 700 }}>Disparos / Conv.</th>
                <th scope="col" style={{ padding: '12px 14px', fontWeight: 700 }}>Taxa Conv.</th>
                <th scope="col" style={{ padding: '12px 14px', fontWeight: 700 }}>Status</th>
                <th scope="col" style={{ padding: '12px 18px', fontWeight: 700, textAlign: 'right' }}>Ação</th>
              </tr>
            </thead>
            <tbody>
              {automationsList.map((auto) => {
                const triggerMeta = getTriggerMeta(auto.triggerType);
                const TriggerIcon = triggerMeta.icon;
                const convRate = auto.sentCount > 0 ? ((auto.convertedCount / auto.sentCount) * 100).toFixed(1) : '0.0';

                return (
                  <tr tabIndex={0} onKeyDown={activateOnKey}
                    key={auto.id}
                    onClick={() => handleOpenAutomationDetail(auto)}
                    style={{
                      borderBottom: '1px solid rgba(255, 255, 255, 0.04)',
                      cursor: 'pointer',
                      transition: 'background 0.15s ease',
                    }}
                    onMouseEnter={(e) => (e.currentTarget.style.background = 'rgba(6, 182, 212, 0.06)')}
                    onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                  >
                    {/* Title & Description */}
                    <td style={{ padding: '14px 18px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                        <div
                          style={{
                            width: '32px',
                            height: '32px',
                            borderRadius: '8px',
                            background: triggerMeta.bg,
                            border: `1px solid ${triggerMeta.border}`,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            color: triggerMeta.badgeColor,
                            flexShrink: 0,
                          }}
                        >
                          <TriggerIcon size={16} />
                        </div>
                        <div>
                          <div style={{ fontWeight: 700, color: 'var(--white)', fontSize: '0.85rem' }}>
                            {auto.title}
                          </div>
                          <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', maxWidth: '340px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {auto.description || triggerMeta.desc}
                          </div>
                        </div>
                      </div>
                    </td>

                    {/* Trigger Badge */}
                    <td style={{ padding: '14px 14px' }}>
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '5px',
                          padding: '3px 8px',
                          borderRadius: '6px',
                          fontSize: '0.72rem',
                          fontWeight: 700,
                          background: triggerMeta.bg,
                          color: triggerMeta.badgeColor,
                          border: `1px solid ${triggerMeta.border}`,
                          whiteSpace: 'nowrap',
                        }}
                      >
                        <TriggerIcon size={12} />
                        {triggerMeta.label}
                      </span>
                    </td>

                    {/* Creation Date */}
                    <td style={{ padding: '14px 14px', color: 'var(--text-muted)', fontSize: '0.78rem', whiteSpace: 'nowrap' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                        <Calendar size={13} color="var(--text-dim)" />
                        {formatAutomationDate(auto.createdAt)}
                      </div>
                    </td>

                    {/* Delay */}
                    <td style={{ padding: '14px 14px', whiteSpace: 'nowrap' }}>
                      <span
                        className="badge badge-gray"
                        style={{ fontSize: '0.72rem', padding: '2px 8px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                      >
                        <Clock size={11} />
                        {auto.delayMinutes === 0 ? 'Imediato' : `${auto.delayMinutes} min`}
                      </span>
                    </td>

                    {/* Sent / Converted */}
                    <td style={{ padding: '14px 14px', whiteSpace: 'nowrap' }}>
                      <div style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--white)' }}>
                        {auto.sentCount} <span style={{ fontSize: '0.7rem', color: 'var(--text-dim)' }}>envios</span>
                      </div>
                      <div style={{ fontSize: '0.72rem', color: 'var(--accent-green)', fontWeight: 600 }}>
                        {auto.convertedCount} convertidos
                      </div>
                    </td>

                    {/* Conversion Rate */}
                    <td style={{ padding: '14px 14px', whiteSpace: 'nowrap' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <div style={{ fontWeight: 800, color: '#A78BFA', fontSize: '0.85rem' }}>
                          {convRate}%
                        </div>
                        <TrendingUp size={12} color="#A78BFA" />
                      </div>
                    </td>

                    {/* Status Toggle */}
                    <td style={{ padding: '14px 14px', whiteSpace: 'nowrap' }}>
                      <button
                        type="button"
                        disabled={isAttendant}
                        title={isAttendant ? `Configurar automações: ${ATTENDANT_HINT}` : undefined}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleToggleAutomation(auto.id, auto.isActive);
                        }}
                        className={auto.isActive ? 'btn btn-primary' : 'btn btn-secondary'}
                        style={{
                          padding: '4px 10px',
                          fontSize: '0.72rem',
                          borderRadius: '6px',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '5px',
                          fontWeight: 700,
                        }}
                      >
                        {auto.isActive ? '🟢 Ativa' : '⚪ Pausada'}
                      </button>
                    </td>

                    {/* Action Details Button */}
                    <td style={{ padding: '14px 18px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenAutomationDetail(auto);
                        }}
                        className="btn btn-secondary"
                        style={{
                          padding: '4px 10px',
                          fontSize: '0.72rem',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '5px',
                        }}
                      >
                        <Eye size={13} color="var(--accent-cyan)" />
                        Prévia & Config
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* ======================================================== */}
      {/* DETALHES DA AUTOMAÇÃO COM PRÉVIA FORMATADA DO WHATSAPP */}
      {/* ======================================================== */}
      {selectedAutomation && <AutomationDetailModal automations={automations} clientName={clientName} isAttendant={isAttendant} />}
    </div>
  );
}
