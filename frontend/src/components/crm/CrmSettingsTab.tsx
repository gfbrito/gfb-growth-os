import { useCapabilities } from '../../auth';
import { SalesWebhooksPanel } from './SalesWebhooksPanel';
import type { CrmSettingsData } from './useCrmSettings';

/** Sub-aba Configurações do CRM: aviso ao atendente; para os demais, o painel de webhooks de venda. */
export function CrmSettingsTab({ clientId, isAttendant, settings }: { clientId: string; isAttendant: boolean; settings: CrmSettingsData }) {
  const { isFullAccess } = useCapabilities();
  const { crmSettings, settingsFeedback, handleSaveSettings } = settings;
  return (
    <>
      {isAttendant && (
        <div className="glass-panel" style={{ padding: '22px', fontSize: '0.85rem', color: 'var(--text-dim)' }}>As configurações do CRM são feitas pela agência ou pelo dono da conta.</div>
      )}
      {crmSettings && !isAttendant && (
        <form onSubmit={handleSaveSettings} style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          {settingsFeedback && (
            <div style={{ background: 'rgba(16, 185, 129, 0.1)', border: '1px solid rgba(16, 185, 129, 0.3)', color: 'var(--accent-green)', padding: '10px 14px', borderRadius: '8px', fontSize: '0.82rem' }}>
              {settingsFeedback}
            </div>
          )}

          {/* Pesos de RFM e dias de temperatura saíram da tela: nenhum cálculo do sistema os usava (KPI-7, DRIFT-9). */}
          <div className="glass-panel" style={{ padding: '16px 22px', fontSize: '0.78rem', color: 'var(--text-dim)' }}>
            A coluna "Pontos de engajamento" soma pontos por evento (ex.: +50 por compra, −50 no reembolso). A temperatura muda por evento (compra = quente). Não há cálculo automático de RFM nem esfriamento por tempo.
          </div>

          {/* Section 3: Webhook Endpoints (URL com segredo do cliente + token oficial de cada plataforma) */}
          {clientId && (isFullAccess
            ? <SalesWebhooksPanel clientId={clientId} />
            : <div className="glass-panel" style={{ padding: '18px', fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                Os webhooks de venda (URL com segredo e tokens das plataformas) são configurados pelo dono ou por um administrador da agência.
              </div>)}
        </form>
      )}
    </>
  );
}
