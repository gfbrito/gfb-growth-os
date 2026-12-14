import { Modal } from '../organic/ui/Modal';
import type { ChipActions } from './useChipActions';
import { Button } from '../ui/Button';
import { Field } from '../ui/Field';

interface ChipModalsProps {
  chips: ChipActions;
  activeInstanceKey: string;
}

// Modais da sub-aba Chips (QR Code e novo número). Ficam montados fora da sub-aba.
export function ChipModals({ chips, activeInstanceKey }: ChipModalsProps) {
  return (
    <>
      {/* QR Code Reconnect Modal */}
      <Modal open={chips.showQrModal} onClose={() => chips.setShowQrModal(false)} title="Conectar número do WhatsApp" size="md">
          <div style={{ textAlign: 'center' }}>
            <p style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)', marginBottom: '18px' }}>
              Código: <strong>{activeInstanceKey}</strong>. Abra o WhatsApp &gt; Dispositivos Conectados &gt; Conectar:
            </p>

            <div style={{ background: 'var(--white)', padding: 'var(--space-4)', borderRadius: 'var(--radius-lg)', display: 'inline-block', marginBottom: 'var(--space-4)' }}>
              {chips.qrCodeData ? (
                <img src={chips.qrCodeData} alt="QR Code para conectar o WhatsApp" style={{ width: '180px', height: '180px', display: 'block' }} />
              ) : (
                <div role="alert" style={{ width: '180px', minHeight: '120px', color: '#7f1d1d', fontSize: 'var(--fs-sm)', display: 'flex', alignItems: 'center' }}>
                  {chips.qrError || 'O QR Code não carregou. Feche esta janela e tente conectar de novo. Se repetir, fale com a agência.'}
                </div>
              )}
            </div>

            {chips.qrCodeData && (
              <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent-green)', marginBottom: '18px' }}>
                Aguardando leitura do QR Code pelo WhatsApp...
              </div>
            )}

            <Button onClick={() => chips.setShowQrModal(false)} style={{ width: '100%' }}>
              Fechar
            </Button>
          </div>
      </Modal>

      {/* Add Instance Modal */}
      <Modal
        open={chips.showAddInstanceModal}
        onClose={() => chips.setShowAddInstanceModal(false)}
        title="Novo número de WhatsApp"
        description="O número começa desconectado. Depois de criar, leia o QR Code para conectar."
        size="md"
      >

            <form onSubmit={chips.handleCreateInstance} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
              <Field label="Nome do número">
                <input
                  id="wa-new-instance-name"
                  type="text"
                  placeholder="Ex: Atendimento Suporte #03"
                  value={chips.newInstanceName}
                  onChange={(e) => chips.setNewInstanceName(e.target.value)}
                  required
                  className="gfb-input"
                />
              </Field>

              <Field label="Telefone Internacional (E.164)">
                <input
                  id="wa-new-instance-phone"
                  type="tel"
                  placeholder="+55 11 98888-0003"
                  value={chips.newInstancePhone}
                  onChange={(e) => chips.setNewInstancePhone(e.target.value)}
                  className="gfb-input"
                />
              </Field>

              <div style={{ display: 'flex', gap: 'var(--space-3)', marginTop: '10px' }}>
                <Button type="button" onClick={() => chips.setShowAddInstanceModal(false)} style={{ flex: 1 }}>
                  Cancelar
                </Button>
                <Button type="submit" variant="primary" style={{ flex: 1 }}>
                  Criar número
                </Button>
              </div>
            </form>
      </Modal>
    </>
  );
}
