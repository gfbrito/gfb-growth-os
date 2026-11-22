import { CheckCircle, MessageCircle, Smartphone, RefreshCw, X, CheckCheck, Smile, Paperclip, Mic } from 'lucide-react';
import { DialogBehavior } from '../ui/DialogBehavior';
import { ATTENDANT_HINT } from '../../auth';
import { formatWhatsAppText, getTriggerMeta, formatAutomationDate } from './automationFormat';
import type { AutomationsData } from './useAutomations';

/** Modal de detalhes da automação: métricas, editor do template e prévia formatada do WhatsApp. */
export function AutomationDetailModal({ automations, clientName, isAttendant }: { automations: AutomationsData; clientName: string; isAttendant: boolean }) {
  const { selectedAutomation, setSelectedAutomation, editDelay, setEditDelay, editTemplate, setEditTemplate, editIsActive, setEditIsActive, automationSaveFeedback, isSavingAutomation, handleSaveAutomationDetail } = automations;
  if (!selectedAutomation) return null;
  return (
    <div
      className="gfb-safe-overlay gfb-safe-overlay--20"
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0, 0, 0, 0.82)',
        backdropFilter: 'blur(10px)',
        zIndex: 100,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '20px',
      }}
      onClick={() => setSelectedAutomation(null)}
    >
      <DialogBehavior targetId="dlg-automation" onClose={() => setSelectedAutomation(null)} />
      <div
        id="dlg-automation"
        role="dialog"
        aria-modal="true"
        aria-label="Detalhes da automação"
        tabIndex={-1}
        className="glass-panel"
        style={{
          width: '100%',
          maxWidth: '1060px',
          maxHeight: '92vh',
          display: 'flex',
          flexDirection: 'column',
          borderRadius: '16px',
          border: '1px solid rgba(6, 182, 212, 0.4)',
          boxShadow: '0 20px 60px rgba(0, 0, 0, 0.8)',
          overflow: 'hidden',
          background: '#0D1322',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Top Bar */}
        <div
          style={{
            padding: '16px 22px',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            background: 'rgba(255, 255, 255, 0.03)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            {(() => {
              const tMeta = getTriggerMeta(selectedAutomation.triggerType);
              const Icon = tMeta.icon;
              return (
                <div
                  style={{
                    width: '36px',
                    height: '36px',
                    borderRadius: '10px',
                    background: tMeta.bg,
                    border: `1px solid ${tMeta.border}`,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: tMeta.badgeColor,
                  }}
                >
                  <Icon size={18} />
                </div>
              );
            })()}
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <h3 style={{ fontSize: '1.15rem', fontWeight: 800, color: 'var(--white)', margin: 0 }}>
                  {selectedAutomation.title}
                </h3>
                <span
                  className={`badge ${editIsActive ? 'badge-green' : 'badge-gray'}`}
                  style={{ fontSize: '0.68rem', padding: '2px 8px' }}
                >
                  {editIsActive ? '● Ativa no Motor' : '○ Pausada'}
                </span>
              </div>
              <div style={{ fontSize: '0.74rem', color: 'var(--text-dim)', marginTop: '2px' }}>
                Criada em {formatAutomationDate(selectedAutomation.createdAt)} · ID: {selectedAutomation.id}
              </div>
            </div>
          </div>

          <button
            onClick={() => setSelectedAutomation(null)}
            style={{
              background: 'rgba(255, 255, 255, 0.08)',
              border: 'none',
              borderRadius: '8px',
              color: 'var(--text-muted)',
              padding: '8px',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
            title="Fechar"
          >
            <X size={18} />
          </button>
        </div>

        {/* Modal Content: 2 Columns (Editor vs WhatsApp Live Preview) */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '1.1fr 0.9fr',
            gap: '24px',
            padding: '24px',
            overflowY: 'auto',
            flex: 1,
          }}
        >
          {/* Left Column: Rules & Editor */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
            {/* Performance Metrics Cards */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '10px' }}>
              <div style={{ background: 'rgba(255, 255, 255, 0.03)', border: '1px solid var(--border-subtle)', borderRadius: '10px', padding: '12px' }}>
                <div style={{ fontSize: '0.68rem', color: 'var(--text-dim)', textTransform: 'uppercase' }}>Enviados</div>
                <div style={{ fontSize: '1.2rem', fontWeight: 800, color: 'var(--white)', marginTop: '2px' }}>
                  {selectedAutomation.sentCount}
                </div>
              </div>
              <div style={{ background: 'rgba(16, 185, 129, 0.08)', border: '1px solid rgba(16, 185, 129, 0.25)', borderRadius: '10px', padding: '12px' }}>
                <div style={{ fontSize: '0.68rem', color: 'var(--accent-green)', textTransform: 'uppercase' }}>Convertidos</div>
                <div style={{ fontSize: '1.2rem', fontWeight: 800, color: 'var(--accent-green)', marginTop: '2px' }}>
                  {selectedAutomation.convertedCount}
                </div>
              </div>
              <div style={{ background: 'rgba(139, 92, 246, 0.08)', border: '1px solid rgba(139, 92, 246, 0.25)', borderRadius: '10px', padding: '12px' }}>
                <div style={{ fontSize: '0.68rem', color: '#A78BFA', textTransform: 'uppercase' }}>Taxa Conversão</div>
                <div style={{ fontSize: '1.2rem', fontWeight: 800, color: '#A78BFA', marginTop: '2px' }}>
                  {selectedAutomation.sentCount > 0
                    ? ((selectedAutomation.convertedCount / selectedAutomation.sentCount) * 100).toFixed(1)
                    : '0.0'}%
                </div>
              </div>
            </div>

            {/* Trigger Event Info */}
            <div style={{ background: 'rgba(255, 255, 255, 0.02)', border: '1px solid var(--border-subtle)', borderRadius: '10px', padding: '14px' }}>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', textTransform: 'uppercase', fontWeight: 700, marginBottom: '6px' }}>
                Gatilho do Evento
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                {(() => {
                  const tMeta = getTriggerMeta(selectedAutomation.triggerType);
                  return (
                    <>
                      <span
                        style={{
                          padding: '2px 8px',
                          borderRadius: '6px',
                          fontSize: '0.75rem',
                          fontWeight: 700,
                          background: tMeta.bg,
                          color: tMeta.badgeColor,
                          border: `1px solid ${tMeta.border}`,
                        }}
                      >
                        {tMeta.label}
                      </span>
                      <span style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                        {tMeta.desc}
                      </span>
                    </>
                  );
                })()}
              </div>
            </div>

            {/* Delay & Status Setting */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px' }}>
              <div>
                <label htmlFor="clientcrm-1" style={{ fontSize: '0.74rem', color: 'var(--text-dim)', display: 'block', marginBottom: '6px', fontWeight: 600 }}>
                  Delay de Disparo (Minutos)
                </label>
                <input id="clientcrm-1"
                  type="number"
                  min="0"
                  value={editDelay}
                  onChange={(e) => setEditDelay(parseInt(e.target.value) || 0)}
                  style={{
                    width: '100%',
                    background: 'rgba(255, 255, 255, 0.05)',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: '8px',
                    padding: '9px 12px',
                    color: 'var(--white)',
                    fontSize: '0.85rem',
                  }}
                />
                <span style={{ fontSize: '0.68rem', color: 'var(--text-dim)', marginTop: '4px', display: 'block' }}>
                  0 = disparo imediato após o evento
                </span>
              </div>

              <div>
                <label style={{ fontSize: '0.74rem', color: 'var(--text-dim)', display: 'block', marginBottom: '6px', fontWeight: 600 }}>
                  Status da Régua
                </label>
                <button
                  type="button"
                  onClick={() => setEditIsActive(!editIsActive)}
                  className={editIsActive ? 'btn btn-primary' : 'btn btn-secondary'}
                  style={{
                    width: '100%',
                    padding: '9px 14px',
                    fontSize: '0.82rem',
                    borderRadius: '8px',
                    fontWeight: 700,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px',
                  }}
                >
                  {editIsActive ? '🟢 Régua Ativa no Motor' : '⚪ Régua Pausada'}
                </button>
                <span style={{ fontSize: '0.68rem', color: 'var(--text-dim)', marginTop: '4px', display: 'block' }}>
                  Pausada impede qualquer envio automático
                </span>
              </div>
            </div>

            {/* Template Editor */}
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                <label style={{ fontSize: '0.74rem', color: 'var(--text-dim)', fontWeight: 600 }}>
                  Template da Mensagem WhatsApp
                </label>
                <span style={{ fontSize: '0.7rem', color: 'var(--text-dim)' }}>
                  {editTemplate.length} caracteres
                </span>
              </div>

              {/* Clickable Variable Tags */}
              <div style={{ display: 'flex', gap: '6px', marginBottom: '8px', flexWrap: 'wrap' }}>
                {[
                  { tag: '{primeiro_nome}', label: '+ {primeiro_nome}' },
                  { tag: '{produto}', label: '+ {produto}' },
                  { tag: '{valor}', label: '+ {valor}' },
                  { tag: '{link}', label: '+ {link}' },
                ].map((v) => (
                  <button
                    key={v.tag}
                    type="button"
                    onClick={() => setEditTemplate((prev) => prev + ` ${v.tag}`)}
                    style={{
                      background: 'rgba(6, 182, 212, 0.12)',
                      border: '1px solid rgba(6, 182, 212, 0.3)',
                      borderRadius: '6px',
                      padding: '3px 8px',
                      color: 'var(--accent-cyan)',
                      fontSize: '0.72rem',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {v.label}
                  </button>
                ))}
              </div>

              <textarea
                rows={6}
                value={editTemplate}
                onChange={(e) => setEditTemplate(e.target.value)}
                placeholder="Escreva a mensagem que o lead receberá..."
                style={{
                  width: '100%',
                  background: 'rgba(255, 255, 255, 0.05)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: '8px',
                  padding: '10px 12px',
                  color: 'var(--white)',
                  fontSize: '0.82rem',
                  lineHeight: '1.45',
                  resize: 'vertical',
                  fontFamily: 'inherit',
                }}
              />

              <div style={{ fontSize: '0.7rem', color: 'var(--text-dim)', marginTop: '6px' }}>
                💡 Formatação WhatsApp aceita: <code>*negrito*</code>, <code>_itálico_</code>, <code>~tachado~</code>. As quebras de linha são preservadas.
              </div>
            </div>

            {/* Save Action Feedback */}
            {automationSaveFeedback && (
              <div
                style={{
                  padding: '8px 12px',
                  borderRadius: '8px',
                  background: 'rgba(16, 185, 129, 0.15)',
                  border: '1px solid rgba(16, 185, 129, 0.4)',
                  color: 'var(--accent-green)',
                  fontSize: '0.78rem',
                  fontWeight: 600,
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                }}
              >
                <CheckCircle size={14} /> {automationSaveFeedback}
              </div>
            )}

            {/* Bottom Save Button */}
            <div style={{ display: 'flex', gap: '10px', marginTop: 'auto', paddingTop: '10px' }}>
              <button
                onClick={handleSaveAutomationDetail}
                disabled={isSavingAutomation || isAttendant}
                title={isAttendant ? `Configurar automações: ${ATTENDANT_HINT}` : undefined}
                className="btn btn-primary"
                style={{
                  flex: 1,
                  padding: '10px 20px',
                  fontSize: '0.85rem',
                  fontWeight: 700,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                }}
              >
                {isSavingAutomation ? <RefreshCw size={15} className="animate-spin" /> : <CheckCircle size={15} />}
                {isSavingAutomation ? 'Salvando...' : 'Salvar Alterações na Régua'}
              </button>

              <button
                onClick={() => setSelectedAutomation(null)}
                className="btn btn-secondary"
                style={{ padding: '10px 16px', fontSize: '0.85rem' }}
              >
                Fechar
              </button>
            </div>
          </div>

          {/* Right Column: Realistic WhatsApp Phone Mockup Live Preview */}
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <div style={{ fontSize: '0.74rem', color: 'var(--text-dim)', textTransform: 'uppercase', fontWeight: 700, marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Smartphone size={14} color="var(--accent-green)" />
              Prévia Formatada no WhatsApp (Tempo Real)
            </div>

            {/* WhatsApp Phone Mockup Card */}
            <div
              style={{
                background: '#0B141A',
                borderRadius: '14px',
                border: '1px solid rgba(255, 255, 255, 0.1)',
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
                boxShadow: '0 12px 30px rgba(0, 0, 0, 0.6)',
                flex: 1,
                minHeight: '440px',
              }}
            >
              {/* WhatsApp Mock Header */}
              <div
                style={{
                  background: '#1F2C34',
                  padding: '10px 14px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  borderBottom: '1px solid rgba(255, 255, 255, 0.06)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <img
                    src={`https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(clientName || 'Cliente')}`}
                    alt={clientName || 'Cliente'}
                    style={{ width: '34px', height: '34px', borderRadius: '50%', border: '1px solid #10B981' }}
                  />
                  <div>
                    <div style={{ color: '#E9EDEF', fontSize: '0.82rem', fontWeight: 700, lineHeight: '1.2' }}>
                      {clientName || 'Atendimento Oficial'}
                    </div>
                    <div style={{ color: 'var(--accent-green)', fontSize: '0.68rem', display: 'flex', alignItems: 'center', gap: '4px' }}>
                      <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: 'var(--accent-green)' }} />
                      online
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '12px', color: '#8696A0' }}>
                  <Smartphone size={15} />
                  <MessageCircle size={15} />
                </div>
              </div>

              {/* WhatsApp Mock Chat Area */}
              <div
                style={{
                  flex: 1,
                  padding: '18px 14px',
                  background: '#0B141A',
                  backgroundImage: 'radial-gradient(rgba(255, 255, 255, 0.03) 1px, transparent 1px)',
                  backgroundSize: '16px 16px',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'flex-start',
                  gap: '12px',
                  overflowY: 'auto',
                }}
              >
                {/* Date Chip */}
                <div style={{ textAlign: 'center' }}>
                  <span
                    style={{
                      background: '#182229',
                      color: '#8696A0',
                      fontSize: '0.65rem',
                      padding: '3px 10px',
                      borderRadius: '6px',
                      fontWeight: 600,
                      boxShadow: '0 1px 2px rgba(0,0,0,0.3)',
                    }}
                  >
                    HOJE
                  </span>
                </div>

                {/* Outgoing Message Bubble (WhatsApp Green #005c4b) */}
                <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '6px' }}>
                  <div
                    style={{
                      maxWidth: '85%',
                      background: '#005C4B',
                      color: '#E9EDEF',
                      borderRadius: '8px 8px 0 8px',
                      padding: '9px 12px 6px 12px',
                      fontSize: '0.82rem',
                      lineHeight: '1.45',
                      boxShadow: '0 1px 2px rgba(0,0,0,0.4)',
                      position: 'relative',
                      wordBreak: 'break-word',
                    }}
                  >
                    {/* Formatted Text Content */}
                    <div>
                      {formatWhatsAppText(editTemplate) || (
                        <span style={{ opacity: 0.5, fontStyle: 'italic' }}>
                          (Mensagem vazia)
                        </span>
                      )}
                    </div>

                    {/* Message Timestamp & Blue Double Check */}
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'flex-end',
                        gap: '4px',
                        marginTop: '4px',
                        fontSize: '0.65rem',
                        color: '#8696A0',
                      }}
                    >
                      <span>10:42</span>
                      <CheckCheck size={14} color="#53BDEB" />
                    </div>
                  </div>
                </div>
              </div>

              {/* WhatsApp Mock Input Bar */}
              <div
                style={{
                  background: '#1F2C34',
                  padding: '8px 12px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  borderTop: '1px solid rgba(255, 255, 255, 0.05)',
                }}
              >
                <Smile size={18} color="#8696A0" />
                <Paperclip size={18} color="#8696A0" />
                <div
                  style={{
                    flex: 1,
                    background: '#2A3942',
                    borderRadius: '8px',
                    padding: '6px 12px',
                    color: '#8696A0',
                    fontSize: '0.78rem',
                  }}
                >
                  Mensagem
                </div>
                <div
                  style={{
                    width: '32px',
                    height: '32px',
                    borderRadius: '50%',
                    background: '#00A884',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: 'var(--white)',
                  }}
                >
                  <Mic size={16} />
                </div>
              </div>
            </div>

            <div style={{ fontSize: '0.7rem', color: 'var(--text-dim)', marginTop: '10px', lineHeight: '1.4' }}>
              ℹ️ <strong>Simulação em tempo real</strong>: As variáveis como <code>{'{primeiro_nome}'}</code> foram preenchidas com <code>Camila</code>, <code>{'{produto}'}</code> com <code>Programa Primeira Página</code> e <code>{'{valor}'}</code> com <code>R$ 997,00</code>.
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
