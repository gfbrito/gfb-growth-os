import { useState } from 'react';
import { CheckCircle2, AlertTriangle, XCircle, Info, RefreshCw, CloudDownload } from 'lucide-react';
import type { DiagnosticoResponse, EtapaSync } from './organic.types';
import { Modal } from './ui/Modal';
import { useOrganic, useOrganicApi, organicRequest } from './ui/api';
import { DataGate } from './ui/StateViews';
import { fmtDateTimeBRT, fmtRelative } from './ui/format';
import { TokenStatusDetails } from './features/TokenBanner';
import { notifySyncStarted, syncErrorMessage } from './SyncStatusBar';

const ETAPA_UI: Record<EtapaSync['status'], { label: string; color: string; bg: string; Icon: typeof CheckCircle2 }> = {
  OK: { label: 'OK', color: 'var(--o-pos)', bg: 'var(--o-pos-bg)', Icon: CheckCircle2 },
  PARCIAL: { label: 'Parcial', color: 'var(--o-warn)', bg: 'var(--o-warn-bg)', Icon: AlertTriangle },
  ERRO: { label: 'Erro', color: 'var(--o-neg)', bg: 'var(--o-neg-bg)', Icon: XCircle },
};

function resumoGeral(d: DiagnosticoResponse) {
  const n = d.etapas.length;
  const erros = d.etapas.filter((e) => e.status === 'ERRO').length;
  const parciais = d.etapas.filter((e) => e.status === 'PARCIAL').length;
  if (d.status === 'NUNCA_SINCRONIZADO' || n === 0) {
    return { titulo: 'Ainda não sincronizado', color: 'var(--o-text-2)', bg: 'var(--o-card-inset)', Icon: Info };
  }
  if (erros > 0) {
    return { titulo: `${erros} de ${n} ${n === 1 ? 'etapa' : 'etapas'} com erro`, color: 'var(--o-neg)', bg: 'var(--o-neg-bg)', Icon: XCircle };
  }
  if (parciais > 0) {
    return {
      titulo: parciais === 1 ? '1 etapa parcial' : `${parciais} etapas parciais`,
      color: 'var(--o-warn)', bg: 'var(--o-warn-bg)', Icon: AlertTriangle,
    };
  }
  return {
    titulo: n === 1 ? 'A etapa está funcionando' : `Todas as ${n} etapas funcionando`,
    color: 'var(--o-pos)', bg: 'var(--o-pos-bg)', Icon: CheckCircle2,
  };
}

export function OrganicDiagnosticModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ctx = useOrganic();
  const state = useOrganicApi<DiagnosticoResponse>(open ? 'diagnostico' : null, { withPeriodo: false });
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState<{ tone: 'ok' | 'erro'; text: string } | null>(null);

  if (!open) return null;

  const sincronizar = async () => {
    setSyncing(true);
    setSyncMsg(null);
    const r = await organicRequest<{ started: true }>({ clientId: ctx.clientId, igUserId: ctx.igUserId }, 'sync', { method: 'POST' });
    setSyncing(false);
    if (r.ok) {
      notifySyncStarted(ctx.igUserId);
      setSyncMsg({ tone: 'ok', text: 'Sincronização iniciada. Acompanhe o progresso na barra de status; clique em "Atualizar" quando terminar.' });
    } else {
      setSyncMsg({ tone: 'erro', text: syncErrorMessage(r.error) });
    }
  };

  const footer = (
    <div style={{ display: 'flex', gap: 'var(--o-s2)', flexWrap: 'wrap', justifyContent: 'flex-end', width: '100%' }}>
      <button type="button" className="o-btn o-btn--ghost" onClick={() => state.reload()} disabled={state.loading}>
        <RefreshCw size={14} aria-hidden="true" className={state.loading ? 'animate-spin' : undefined} />
        Atualizar
      </button>
      {ctx.canTriggerSync && (
        <button type="button" className="o-btn o-btn--primary" onClick={sincronizar} disabled={syncing}>
          <CloudDownload size={14} aria-hidden="true" />
          {syncing ? 'Iniciando…' : 'Sincronizar agora'}
        </button>
      )}
    </div>
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Diagnóstico da conexão com o Instagram"
      description="Verifica se a conexão com o Instagram está funcionando"
      size="lg"
      footer={footer}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--o-s4)' }}>
        {syncMsg && (
          <div
            role={syncMsg.tone === 'erro' ? 'alert' : 'status'}
            className={`o-badge ${syncMsg.tone === 'erro' ? 'o-badge--warn' : 'o-badge--info'}`}
            style={{ display: 'block', padding: 'var(--space-2) var(--space-3)', whiteSpace: 'normal', fontSize: 'var(--fs-md)' }}
          >
            {syncMsg.text}
          </div>
        )}
        <DataGate state={state} loadingVariant="list">
          {(d) => {
            const g = resumoGeral(d);
            return (
              <>
                <div
                  style={{
                    padding: 'var(--space-3) var(--space-4)', borderRadius: 'var(--o-r-card)', background: g.bg,
                    border: '1px solid var(--o-border)', display: 'flex', alignItems: 'flex-start', gap: 'var(--space-3)',
                  }}
                >
                  <g.Icon size={20} color={g.color} aria-hidden="true" style={{ flexShrink: 0 }} />
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: 'var(--fs-lg)', color: g.color }}>{g.titulo}</div>
                    <div className="o-muted" style={{ fontSize: 'var(--fs-sm)', marginTop: 2 }}>
                      {d.ultimaSincronizacao
                        ? `Última sincronização: ${fmtDateTimeBRT(d.ultimaSincronizacao)} (${fmtRelative(d.ultimaSincronizacao)}), horário de Brasília`
                        : 'Os resultados aparecem aqui depois da primeira sincronização.'}
                    </div>
                    <div className="o-muted" style={{ fontSize: 'var(--fs-sm)' }}>
                      Stories: {d.ultimaSincronizacaoStories ? `${fmtDateTimeBRT(d.ultimaSincronizacaoStories)} (${fmtRelative(d.ultimaSincronizacaoStories)})` : 'ainda não coletados'}
                      {d.versaoApi ? ` · Meta Graph API ${d.versaoApi}` : ''}
                    </div>
                  </div>
                </div>

                <section aria-labelledby="diag-etapas">
                  <h3 id="diag-etapas" className="o-label" style={{ margin: '0 0 var(--space-2)' }}>Etapas da última sincronização</h3>
                  {d.etapas.length === 0 ? (
                    <p className="o-muted" style={{ margin: 0, fontSize: 'var(--fs-md)' }}>Nenhuma etapa registrada ainda.</p>
                  ) : (
                    <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                      {d.etapas.map((ep, idx) => {
                        const ui = ETAPA_UI[ep.status] ?? ETAPA_UI.PARCIAL;
                        return (
                          <li
                            key={`${ep.nome}-${idx}`}
                            style={{
                              background: 'var(--o-card-inset)', border: '1px solid var(--o-border)', borderRadius: 'var(--o-r-btn)',
                              padding: '10px 14px', display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 'var(--space-3)', flexWrap: 'wrap',
                            }}
                          >
                            <div style={{ minWidth: 0, flex: '1 1 200px' }}>
                              <div style={{ fontWeight: 600, fontSize: 'var(--fs-md)', color: 'var(--o-text)' }}>{ep.nome}</div>
                              {ep.detalhes && (
                                <div className="o-muted" style={{ fontSize: 'var(--fs-sm)', marginTop: 2, overflowWrap: 'anywhere' }}>{ep.detalhes}</div>
                              )}
                            </div>
                            <span
                              style={{
                                display: 'inline-flex', alignItems: 'center', gap: 'var(--space-1)', fontSize: 'var(--fs-sm)', fontWeight: 700,
                                color: ui.color, background: ui.bg, padding: '2px 8px', borderRadius: 'var(--o-r-chip)', whiteSpace: 'nowrap',
                              }}
                            >
                              <ui.Icon size={14} aria-hidden="true" /> {ui.label}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>

                <section aria-labelledby="diag-token">
                  <h3 id="diag-token" className="o-label" style={{ margin: '0 0 var(--space-2)' }}>Token de acesso</h3>
                  <TokenStatusDetails token={d.token} />
                </section>
              </>
            );
          }}
        </DataGate>
      </div>
    </Modal>
  );
}

export default OrganicDiagnosticModal;
