import { Plus, QrCode, Radio, RefreshCw, Power } from 'lucide-react';
import { ATTENDANT_HINT } from '../../auth';
import type { WhatsAppInstance } from './types';
import type { ChipActions } from './useChipActions';
import type { SpintaxPreviewState } from './useSpintaxPreview';

interface ChipsTabProps {
  instances: WhatsAppInstance[];
  canManage: boolean;
  chips: ChipActions;
  spintax: SpintaxPreviewState;
}

// Sub-aba "Chips": instâncias do WhatsApp, "Atualizar status", marcação manual
// e o simulador de Spintax & Pacing do SendGate.
export function ChipsTab({ instances, canManage, chips, spintax }: ChipsTabProps) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      {/* Header Action Bar */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <h3 style={{ fontSize: '1.25rem', fontWeight: 800 }}>Multi-Instância WhatsApp & Reputação Anti-Ban</h3>
          <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
            Controle o ciclo de vida dos seus números, conexão por QR Code e pausas preventivas automáticas.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
        <button
          onClick={chips.handleRefreshStatus}
          disabled={!canManage || chips.refreshingStatus}
          title={canManage ? 'Consulta o gateway agora (também roda sozinho a cada 5 minutos)' : `Atualizar status: ${ATTENDANT_HINT}`}
          className="btn btn-secondary"
          style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.85rem' }}
        >
          <RefreshCw size={16} /> {chips.refreshingStatus ? 'Atualizando…' : 'Atualizar status'}
        </button>
        <button
          onClick={() => chips.setShowAddInstanceModal(true)}
          disabled={!canManage}
          title={canManage ? undefined : `Cadastrar chips: ${ATTENDANT_HINT}`}
          className="btn btn-primary"
          style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.85rem' }}
        >
          <Plus size={16} /> Adicionar Nova Instância
        </button>
        </div>
      </div>
      {chips.statusMsg && (
        <div role="status" style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>{chips.statusMsg}</div>
      )}

      {/* Active Chips Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '16px' }}>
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
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                <span className={isConnected ? 'badge badge-green' : 'badge badge-amber'}>
                  {isConnected ? 'Conectado · Ativo' : inst.status}
                </span>
                {inst.proxy && <span className="badge badge-cyan">{inst.proxy}</span>}
              </div>
              <h4 style={{ fontSize: '1.1rem', fontWeight: 800 }}>{inst.name}</h4>
              <div style={{ fontSize: '0.8rem', color: 'var(--text-dim)', marginBottom: '16px' }}>
                Instância: {inst.instanceKey} ({inst.phone || 'telefone não informado'})
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '16px' }}>
                <div style={{ background: 'rgba(255,255,255,0.03)', padding: '10px', borderRadius: '8px' }}>
                  <div style={{ fontSize: '0.7rem', color: 'var(--text-dim)' }}>Risco de Ban</div>
                  <div style={{ fontSize: '1.4rem', fontWeight: 800, color: 'var(--accent-cyan)' }}>
                    {inst.banRiskScore ?? 0}%
                  </div>
                </div>
              </div>

              <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '14px' }}>
                Envios hoje: <strong>{inst.sentTodayCount ?? 0} / {inst.dailySendCap ?? '—'}</strong>
              </div>

              <div style={{ display: 'flex', gap: '8px' }}>
                {!isConnected && (
                  <button
                    onClick={() => chips.handleOpenQrModal(inst.instanceKey)}
                    disabled={!canManage}
                    title={canManage ? undefined : `Conectar chips: ${ATTENDANT_HINT}`}
                    className="btn btn-primary"
                    style={{ flex: 1, fontSize: '0.78rem' }}
                  >
                    <QrCode size={14} /> Ler QR Code
                  </button>
                )}
                {inst.statusSource === 'gateway' ? (
                  <button
                    onClick={chips.handleRefreshStatus}
                    disabled={!canManage || chips.refreshingStatus}
                    title={canManage ? 'O status deste chip vem do gateway' : `Atualizar status: ${ATTENDANT_HINT}`}
                    className="btn btn-secondary"
                    style={{ flex: 1, fontSize: '0.78rem' }}
                  >
                    <RefreshCw size={14} /> Atualizar status
                  </button>
                ) : (
                <button
                  onClick={() => chips.handleToggleInstanceStatus(inst.instanceKey)}
                  disabled={!canManage}
                  title={canManage ? 'O gateway não informa o status deste chip: marcação manual' : `Alterar chips: ${ATTENDANT_HINT}`}
                  className="btn btn-secondary"
                  style={{
                    flex: 1,
                    fontSize: '0.78rem',
                    color: isConnected ? 'var(--accent-amber)' : 'var(--accent-green)',
                  }}
                >
                  <Power size={14} /> {isConnected ? 'Marcar como desconectado' : 'Marcar como conectado'}
                </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* SendGate Interactive Spintax & Gaussian Pacing Simulator */}
      <div className="glass-panel" style={{ padding: '24px', border: '1px solid rgba(6, 182, 212, 0.3)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '8px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Radio size={18} color="var(--accent-cyan)" />
            <h4 style={{ fontSize: '1.05rem', fontWeight: 700 }}>Simulador de Spintax & Pacing Anti-Ban SendGate</h4>
          </div>
          <div style={{ display: 'flex', gap: '6px' }}>
            <span className="badge badge-green">Horário Comercial: 08h-21h</span>
            <span className="badge badge-cyan">Gaussiano: 15s-45s</span>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginBottom: '14px' }}>
          <label htmlFor="clientwhat-sim-chip" style={{ fontSize: '0.78rem', color: 'var(--text-dim)' }}>
            Chip usado na simulação:
          </label>
          <select
            id="clientwhat-sim-chip"
            value={spintax.simInstanceKey}
            onChange={(e) => spintax.setSimInstanceKey(e.target.value)}
            disabled={instances.length === 0}
            style={{
              background: 'rgba(0,0,0,0.5)',
              border: '1px solid var(--border-subtle)',
              color: 'var(--white)',
              borderRadius: '6px',
              padding: '6px 8px',
              fontSize: '0.78rem',
            }}
          >
            {instances.length === 0 && <option value="">Nenhum chip cadastrado</option>}
            {instances.map((inst) => (
              <option key={inst.instanceKey} value={inst.instanceKey}>
                {inst.name} ({inst.instanceKey})
              </option>
            ))}
          </select>
          <label htmlFor="clientwhat-1" style={{ fontSize: '0.78rem', color: 'var(--text-dim)' }}>
            Template com Spintax aninhado e variáveis:
          </label>
          <textarea id="clientwhat-1"
            value={spintax.spintaxInput}
            onChange={(e) => spintax.setSpintaxInput(e.target.value)}
            rows={2}
            style={{
              width: '100%',
              background: 'rgba(255, 255, 255, 0.04)',
              border: '1px solid var(--border-subtle)',
              borderRadius: '8px',
              padding: '10px 12px',
              color: 'var(--white)',
              fontSize: '0.82rem',
              fontFamily: 'monospace',
            }}
          />
        </div>

        <button
          onClick={spintax.handleTestSpintax}
          disabled={spintax.isTestingSpintax}
          className="btn btn-primary"
          style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.82rem', marginBottom: '14px' }}
        >
          <Radio size={14} /> {spintax.isTestingSpintax ? 'Processando Pacing...' : 'Testar Resolução & Jitter Gaussiano'}
        </button>

        {spintax.spintaxResult && (
          <div
            style={{
              background: 'rgba(6, 182, 212, 0.06)',
              border: '1px solid rgba(6, 182, 212, 0.25)',
              borderRadius: '10px',
              padding: '14px',
              display: 'flex',
              flexDirection: 'column',
              gap: '8px',
              fontSize: '0.78rem',
            }}
          >
            <div>
              <span style={{ color: 'var(--text-dim)' }}>Variação Resolvida:</span>
              <div style={{ color: 'var(--accent-green)', fontWeight: 700, marginTop: '2px', fontSize: '0.85rem' }}>
                "{spintax.spintaxResult.parsedMessage}"
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px', marginTop: '6px' }}>
              <div style={{ background: 'rgba(255,255,255,0.03)', padding: '8px 10px', borderRadius: '6px' }}>
                <div style={{ fontSize: '0.68rem', color: 'var(--text-dim)' }}>Jitter Gaussiano</div>
                <div style={{ fontSize: '1rem', fontWeight: 800, color: 'var(--accent-cyan)' }}>
                  {spintax.spintaxResult.gaussianDelaySeconds} segundos
                </div>
              </div>
              <div style={{ background: 'rgba(255,255,255,0.03)', padding: '8px 10px', borderRadius: '6px' }}>
                <div style={{ fontSize: '0.68rem', color: 'var(--text-dim)' }}>Diagnóstico Anti-Ban</div>
                <div style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--white)' }}>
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
