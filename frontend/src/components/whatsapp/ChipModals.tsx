import { Modal } from '../organic/ui/Modal';
import type { ChipActions } from './useChipActions';

interface ChipModalsProps {
  chips: ChipActions;
  activeInstanceKey: string;
}

// Modais da sub-aba Chips (QR Code e nova instância). Ficam montados no
// contêiner, fora da sub-aba, como no componente original.
export function ChipModals({ chips, activeInstanceKey }: ChipModalsProps) {
  return (
    <>
      {/* QR Code Reconnect Modal */}
      <Modal open={chips.showQrModal} onClose={() => chips.setShowQrModal(false)} title="Conectar chip do WhatsApp" size="md">
          <div style={{ textAlign: 'center' }}>
            <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '18px' }}>
              Instância: <strong>{activeInstanceKey}</strong>. Abra o WhatsApp &gt; Dispositivos Conectados &gt; Conectar:
            </p>

            <div style={{ background: 'var(--white)', padding: '16px', borderRadius: '12px', display: 'inline-block', marginBottom: '16px' }}>
              {chips.qrCodeData ? (
                <img src={chips.qrCodeData} alt="QR Code para conectar o WhatsApp" style={{ width: '180px', height: '180px', display: 'block' }} />
              ) : (
                <div role="alert" style={{ width: '180px', minHeight: '120px', color: '#7f1d1d', fontSize: '0.78rem', display: 'flex', alignItems: 'center' }}>
                  {chips.qrError || 'QR Code indisponível.'}
                </div>
              )}
            </div>

            {chips.qrCodeData && (
              <div style={{ fontSize: '0.72rem', color: 'var(--accent-green)', marginBottom: '18px' }}>
                Aguardando leitura do QR Code pelo WhatsApp...
              </div>
            )}

            <button className="btn btn-secondary" onClick={() => chips.setShowQrModal(false)} style={{ width: '100%' }}>
              Fechar
            </button>
          </div>
      </Modal>

      {/* Add Instance Modal */}
      <Modal
        open={chips.showAddInstanceModal}
        onClose={() => chips.setShowAddInstanceModal(false)}
        title="Nova instância de WhatsApp"
        description="Cadastre o chip; ele nasce desconectado até ser pareado no gateway."
        size="md"
      >

            <form onSubmit={chips.handleCreateInstance} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div>
                <label htmlFor="wa-new-instance-name" style={{ fontSize: '0.75rem', color: 'var(--text-dim)', marginBottom: '4px', display: 'block' }}>Nome do Chip / Instância</label>
                <input
                  id="wa-new-instance-name"
                  type="text"
                  placeholder="Ex: Atendimento Suporte #03"
                  value={chips.newInstanceName}
                  onChange={(e) => chips.setNewInstanceName(e.target.value)}
                  required
                  style={{
                    width: '100%',
                    background: 'rgba(255,255,255,0.05)',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: '8px',
                    padding: '8px 12px',
                    color: 'var(--white)',
                    fontSize: '0.85rem',
                  }}
                />
              </div>

              <div>
                <label htmlFor="wa-new-instance-phone" style={{ fontSize: '0.75rem', color: 'var(--text-dim)', marginBottom: '4px', display: 'block' }}>Telefone Internacional (E.164)</label>
                <input
                  id="wa-new-instance-phone"
                  type="tel"
                  placeholder="+55 11 98888-0003"
                  value={chips.newInstancePhone}
                  onChange={(e) => chips.setNewInstancePhone(e.target.value)}
                  style={{
                    width: '100%',
                    background: 'rgba(255,255,255,0.05)',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: '8px',
                    padding: '8px 12px',
                    color: 'var(--white)',
                    fontSize: '0.85rem',
                  }}
                />
              </div>

              <div style={{ display: 'flex', gap: '10px', marginTop: '10px' }}>
                <button type="button" className="btn btn-secondary" onClick={() => chips.setShowAddInstanceModal(false)} style={{ flex: 1 }}>
                  Cancelar
                </button>
                <button type="submit" className="btn btn-primary" style={{ flex: 1 }}>
                  Criar Instância
                </button>
              </div>
            </form>
      </Modal>
    </>
  );
}
