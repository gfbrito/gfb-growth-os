import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, PauseCircle, PlayCircle } from 'lucide-react';
import { fetchWhatsAppStatus, setClientSendsPaused, type WhatsAppSendStatus } from '../launchApi';
import { confirmDialog } from '../../ui/ConfirmDialog';
import { Button } from '../../ui/Button';

/**
 * Aviso do estado real do envio de WhatsApp do cliente: gateway não configurado, freio global ou pausa do cliente.
 * A agência (OWNER/ADMIN) aciona e solta o freio daqui.
 */
export default function WhatsAppSendBanner({ clientId }: { clientId: string }) {
  const [status, setStatus] = useState<WhatsAppSendStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    fetchWhatsAppStatus(clientId).then(setStatus).catch(() => setStatus(null));
  }, [clientId]);

  useEffect(() => {
    load();
  }, [load]);

  if (!status) return null;

  const togglePause = async () => {
    const next = !status.clientPaused;
    if (next && !(await confirmDialog({ title: 'Pausar todos os envios?', message: 'Pausar TODOS os envios automáticos de WhatsApp deste cliente? Nada sai até soltar o freio.', confirmLabel: 'Pausar envios', tone: 'danger' }))) return;
    setBusy(true);
    setError(null);
    try {
      await setClientSendsPaused(clientId, next);
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const problems: string[] = [];
  if (!status.gatewayConfigured) problems.push('WhatsApp não configurado: nenhuma mensagem, ação ou grupo sai daqui até o gateway ser configurado.');
  if (status.globalDisabled) problems.push('Envios de WhatsApp desligados para todos os clientes (freio global).');
  if (status.clientPaused) problems.push('Envios deste cliente pausados (freio de emergência).');

  if (!problems.length && !status.canManage) return null;

  return (
    <div
      role="status"
      className="glass-panel"
      style={{
        padding: 'var(--space-3) var(--space-4)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 'var(--space-3)',
        flexWrap: 'wrap',
        borderColor: problems.length ? 'rgba(244, 63, 94, 0.35)' : undefined,
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)', fontSize: 'var(--fs-md)' }}>
        {problems.length ? (
          problems.map((p) => (
            <span key={p} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', color: 'var(--accent-rose)' }}>
              <AlertTriangle size={14} aria-hidden="true" /> {p}
            </span>
          ))
        ) : (
          <span style={{ color: 'var(--text-muted)' }}>
            Envio de WhatsApp ativo ({status.provider === 'evolution' ? 'Evolution API' : 'EvoGo'}).
          </span>
        )}
        {error && <span style={{ color: 'var(--accent-rose)' }}>{error}</span>}
      </div>
      {status.canManage && (
        <Button type="button" onClick={togglePause} disabled={busy} aria-pressed={status.clientPaused}>
          {status.clientPaused ? <PlayCircle size={16} aria-hidden="true" /> : <PauseCircle size={16} aria-hidden="true" />}{' '}
          {status.clientPaused ? 'Soltar freio de envios' : 'Pausar envios deste cliente'}
        </Button>
      )}
    </div>
  );
}
