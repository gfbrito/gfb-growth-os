import { Plus, QrCode, Radio, RefreshCw, Power } from 'lucide-react';
import { ATTENDANT_HINT } from '../../auth';
import type { WhatsAppInstance } from './types';
import type { ChipActions } from './useChipActions';
import type { SpintaxPreviewState } from './useSpintaxPreview';
import { Button } from '../ui/Button';
import { reservasDeHoje } from './chipCota';
import type { avisoPainel } from './posse';

interface ChipsTabProps {
  instances: WhatsAppInstance[];
  canManage: boolean;
  chips: ChipActions;
  spintax: SpintaxPreviewState;
  /** 1C.7: de quem são o número e as conversas. null = não mostra. */
  posse?: ReturnType<typeof avisoPainel>;
}

// Sub-aba "Chips": instâncias do WhatsApp, "Atualizar status", marcação manual
// e o simulador de Spintax & Pacing do SendGate.
export function ChipsTab({ instances, canManage, chips, spintax, posse }: ChipsTabProps) {
  const agora = new Date();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
      {/* Header Action Bar */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <h3 style={{ fontSize: 'var(--fs-2xl)', fontWeight: 800 }}>Números do WhatsApp e reputação anti-ban</h3>
          <p style={{ fontSize: 'var(--fs-md)', color: 'var(--text-muted)' }}>
            Controle o ciclo de vida dos seus números, conexão por QR Code e pausas preventivas automáticas.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
        <Button
          onClick={chips.handleRefreshStatus}
          disabled={!canManage || chips.refreshingStatus}
          title={canManage ? 'Consulta o gateway agora (também roda sozinho a cada 5 minutos)' : `Atualizar status: ${ATTENDANT_HINT}`}
          style={{ display: 'flex' }}
        >
          <RefreshCw size={16} /> {chips.refreshingStatus ? 'Atualizando…' : 'Atualizar status'}
        </Button>
        <Button
          onClick={() => chips.setShowAddInstanceModal(true)}
          disabled={!canManage}
          title={canManage ? undefined : `Conectar números: ${ATTENDANT_HINT}`}
          variant="primary"
          style={{ display: 'flex' }}
        >
          <Plus size={16} /> Conectar número
        </Button>
        </div>
      </div>
      {chips.statusMsg && (
        <div role="status" style={{ fontSize: 'var(--fs-md)', color: 'var(--text-muted)' }}>{chips.statusMsg}</div>
      )}

      {posse && (
        <div role="note" className="glass-panel" style={{ padding: 'var(--space-4)', fontSize: 'var(--fs-md)', lineHeight: 1.6 }}>
          <h4 style={{ fontSize: 'var(--fs-base)', margin: '0 0 var(--space-1)' }}>{posse.titulo}</h4>
          <ul style={{ margin: 0, paddingLeft: '18px', color: 'var(--text-muted)' }}>
            {posse.itens.map((item) => <li key={item}>{item}</li>)}
          </ul>
        </div>
      )}

      {/* Active Chips Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 'var(--space-4)' }}>
        {instances.map((inst) => {
          const isConnected = inst.status === 'CONNECTED';
          return (
            <div
              key={inst.id}
              className="glass-panel"
              style={{
                padding: '22px',
                border: isConnected ? '1px solid var(--border-subtle)' : '1px solid rgba(245, 158, 11, 0.4)',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-2)' }}>
                <span className={isConnected ? 'badge badge-green' : 'badge badge-amber'}>
                  {isConnected ? 'Conectado · Ativo' : inst.status}
                </span>
                {inst.proxy && <span className="badge badge-cyan">{inst.proxy}</span>}
              </div>
              <h4 style={{ fontSize: 'var(--fs-xl)', fontWeight: 800 }}>{inst.name}</h4>
              <div style={{ fontSize: 'var(--fs-md)', color: 'var(--text-dim)', marginBottom: 'var(--space-4)' }}>
                Código: {inst.instanceKey} ({inst.phone || 'telefone não informado'})
              </div>
              {posse?.chavesProprias.includes(inst.instanceKey) && (
                <p style={{ fontSize: 'var(--fs-sm)', fontWeight: 700, margin: '0 0 var(--space-4)' }}>{posse.deQuem}</p>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--space-3)', marginBottom: 'var(--space-4)' }}>
                <div style={{ background: 'rgba(255,255,255,0.03)', padding: '10px', borderRadius: 'var(--radius-md)' }}>
                  <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)' }}>Reservas do dia</div>
                  <div style={{ fontSize: 'var(--fs-2xl)', fontWeight: 800, color: 'var(--accent-cyan)' }}>
                    {reservasDeHoje(inst, agora)}
                  </div>
                </div>
                <div style={{ background: 'rgba(255,255,255,0.03)', padding: '10px', borderRadius: 'var(--radius-md)' }}>
                  <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)' }}>Limite por dia</div>
                  <div style={{ fontSize: 'var(--fs-2xl)', fontWeight: 800, color: 'var(--accent-cyan)' }}>
                    {inst.dailySendCap ?? '—'}
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
                {!isConnected && (
                  <Button
                    onClick={() => chips.handleOpenQrModal(inst.instanceKey)}
                    disabled={!canManage}
                    title={canManage ? undefined : `Conectar números: ${ATTENDANT_HINT}`}
                    variant="primary"
                    style={{ flex: 1 }}
                  >
                    <QrCode size={14} /> Ler QR Code
                  </Button>
                )}
                {inst.statusSource === 'gateway' ? (
                  <Button
                    onClick={chips.handleRefreshStatus}
                    disabled={!canManage || chips.refreshingStatus}
                    title={canManage ? 'O status deste número vem do gateway' : `Atualizar status: ${ATTENDANT_HINT}`}
                    style={{ flex: 1 }}
                  >
                    <RefreshCw size={14} /> Atualizar status
                  </Button>
                ) : (
                <Button
                  onClick={() => chips.handleToggleInstanceStatus(inst.instanceKey)}
                  disabled={!canManage}
                  title={canManage ? 'O gateway não informa o status deste número: marcação manual' : `Alterar números: ${ATTENDANT_HINT}`}
                  style={{ flex: 1, color: isConnected ? 'var(--accent-amber)' : 'var(--accent-green)' }}
                >
                  <Power size={14} /> {isConnected ? 'Marcar como desconectado' : 'Marcar como conectado'}
                </Button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* SendGate Interactive Spintax & Gaussian Pacing Simulator */}
      <div className="glass-panel" style={{ padding: 'var(--space-6)', border: '1px solid rgba(6, 182, 212, 0.3)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
            <Radio size={20} color="var(--accent-cyan)" />
            <h4 style={{ fontSize: 'var(--fs-xl)', fontWeight: 700 }}>Simulador de Spintax & Pacing Anti-Ban SendGate</h4>
          </div>
          <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
            <span className="badge badge-green">Horário Comercial: 08h-21h</span>
            <span className="badge badge-cyan">Gaussiano: 15s-45s</span>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', marginBottom: '14px' }}>
          <label htmlFor="clientwhat-sim-chip" className="gfb-field__label">
            Número usado na simulação:
          </label>
          <select
            id="clientwhat-sim-chip"
            value={spintax.simInstanceKey}
            onChange={(e) => spintax.setSimInstanceKey(e.target.value)}
            disabled={instances.length === 0}
          >
            {instances.length === 0 && <option value="">Nenhum número. Use Conectar número.</option>}
            {instances.map((inst) => (
              <option key={inst.instanceKey} value={inst.instanceKey}>
                {inst.name} ({inst.instanceKey})
              </option>
            ))}
          </select>
          <label htmlFor="clientwhat-1" className="gfb-field__label">
            Template com Spintax aninhado e variáveis:
          </label>
          <textarea id="clientwhat-1"
            value={spintax.spintaxInput}
            onChange={(e) => spintax.setSpintaxInput(e.target.value)}
            rows={2}
            className="gfb-input" style={{ fontFamily: 'monospace' }}
          />
        </div>

        <Button
          onClick={spintax.handleTestSpintax}
          disabled={spintax.isTestingSpintax}
          variant="primary"
          style={{ display: 'flex', marginBottom: '14px' }}
        >
          <Radio size={14} /> {spintax.isTestingSpintax ? 'Processando Pacing...' : 'Testar Resolução & Jitter Gaussiano'}
        </Button>

        {spintax.spintaxResult && (
          <div
            style={{
              background: 'rgba(6, 182, 212, 0.06)',
              border: '1px solid rgba(6, 182, 212, 0.25)',
              borderRadius: 'var(--radius-md)',
              padding: '14px',
              display: 'flex',
              flexDirection: 'column',
              gap: 'var(--space-2)',
              fontSize: 'var(--fs-sm)',
            }}
          >
            <div>
              <span style={{ color: 'var(--text-dim)' }}>Variação Resolvida:</span>
              <div style={{ color: 'var(--accent-green)', fontWeight: 700, marginTop: '2px', fontSize: 'var(--fs-base)' }}>
                "{spintax.spintaxResult.parsedMessage}"
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 'var(--space-3)', marginTop: '6px' }}>
              <div style={{ background: 'rgba(255,255,255,0.03)', padding: '8px 10px', borderRadius: 'var(--radius-sm)' }}>
                <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)' }}>Jitter Gaussiano</div>
                <div style={{ fontSize: 'var(--fs-lg)', fontWeight: 800, color: 'var(--accent-cyan)' }}>
                  {spintax.spintaxResult.gaussianDelaySeconds} segundos
                </div>
              </div>
              <div style={{ background: 'rgba(255,255,255,0.03)', padding: '8px 10px', borderRadius: 'var(--radius-sm)' }}>
                <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)' }}>Diagnóstico Anti-Ban</div>
                <div style={{ fontSize: 'var(--fs-sm)', fontWeight: 600, color: 'var(--white)' }}>
                  {spintax.spintaxResult.diagnostic}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
