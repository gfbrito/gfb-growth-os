import { MessageCircle } from 'lucide-react';
import type { CrmSubscriptionsData } from './useCrmSubscriptions';
import type { ClientCrmProps } from './types';

/** Sub-aba Assinaturas & Recorrência. */
export function CrmSubscriptionsTab({ subscriptions, onOpenChat }: { subscriptions: CrmSubscriptionsData; onOpenChat: ClientCrmProps['onOpenChat'] }) {
  const { subscriptionsList, subMetrics } = subscriptions;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {/* Subscriptions Metrics */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '14px' }}>
        <div className="glass-panel" style={{ padding: '18px' }}>
          <div style={{ fontSize: '0.75rem', color: 'var(--text-dim)', marginBottom: '4px' }}>MRR (Recorrência Mensal)</div>
          <div style={{ fontSize: '1.6rem', fontWeight: 800, color: 'var(--accent-green)' }}>
            R$ {subMetrics.mrr.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
          </div>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '4px' }}>
            Base ativa com faturamento regular
          </div>
        </div>

        <div className="glass-panel" style={{ padding: '18px' }}>
          <div style={{ fontSize: '0.75rem', color: 'var(--text-dim)', marginBottom: '4px' }}>Assinantes Ativos</div>
          <div style={{ fontSize: '1.6rem', fontWeight: 800, color: 'var(--accent-cyan)' }}>
            {subMetrics.totalActive}
          </div>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '4px' }}>
            Alunos com acesso vigente
          </div>
        </div>

        <div className="glass-panel" style={{ padding: '18px' }}>
          <div style={{ fontSize: '0.75rem', color: 'var(--text-dim)', marginBottom: '4px' }}>Renovações em 7 Dias</div>
          <div style={{ fontSize: '1.6rem', fontWeight: 800, color: 'var(--accent-amber)' }}>
            {subMetrics.renewalDueCount}
          </div>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '4px' }}>
            Oportunidades de contato proativo
          </div>
        </div>

        <div className="glass-panel" style={{ padding: '18px' }}>
          <div style={{ fontSize: '0.75rem', color: 'var(--text-dim)', marginBottom: '4px' }}>Expiradas / Canceladas</div>
          <div style={{ fontSize: '1.6rem', fontWeight: 800, color: '#f87171' }}>
            {subMetrics.expiredCount}
          </div>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '4px' }}>
            Alvos de recuperação de churn
          </div>
        </div>
      </div>

      {/* Subscriptions Table */}
      <div className="glass-panel" style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', minWidth: '760px', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.85rem' }}>
<caption className="sr-only">Assinaturas</caption>
          <thead>
            <tr style={{ background: 'rgba(255, 255, 255, 0.03)', borderBottom: '1px solid var(--border-subtle)', color: 'var(--text-dim)', fontSize: '0.75rem' }}>
              <th scope="col" style={{ padding: '12px 16px' }}>CLIENTE</th>
              <th scope="col" style={{ padding: '12px 16px' }}>PLANO / PRODUTO</th>
              <th scope="col" style={{ padding: '12px 16px' }}>VALOR</th>
              <th scope="col" style={{ padding: '12px 16px' }}>TÉRMINO DO PERÍODO</th>
              <th scope="col" style={{ padding: '12px 16px' }}>STATUS</th>
              <th scope="col" style={{ padding: '12px 16px', textAlign: 'right' }}>AÇÃO</th>
            </tr>
          </thead>
          <tbody>
            {subscriptionsList.map((sub) => (
              <tr key={sub.id} style={{ borderBottom: '1px solid rgba(255, 255, 255, 0.04)' }}>
                <td style={{ padding: '14px 16px' }}>
                  <div style={{ fontWeight: 700, color: 'var(--white)' }}>{sub.customerName}</div>
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)' }}>{sub.customerPhone}</div>
                </td>
                <td style={{ padding: '14px 16px', fontWeight: 600 }}>{sub.planName}</td>
                <td style={{ padding: '14px 16px', fontWeight: 800, color: 'var(--accent-green)' }}>
                  R$ {(Number(sub.amountCents) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                </td>
                <td style={{ padding: '14px 16px', fontSize: '0.78rem', color: 'var(--text-dim)' }}>
                  {sub.currentPeriodEnd}
                </td>
                <td style={{ padding: '14px 16px' }}>
                  {sub.status === 'ACTIVE' && <span className="badge badge-green">🟢 Ativa</span>}
                  {sub.status === 'RENEWAL_DUE' && <span className="badge badge-amber">⚡ Renovação Próxima</span>}
                  {sub.status === 'EXPIRED' && <span className="badge badge-rose">🔴 Vencida</span>}
                  {sub.status === 'CANCELED' && <span className="badge" style={{ background: 'rgba(255,255,255,0.06)' }}>Cancelada</span>}
                </td>
                <td style={{ padding: '14px 16px', textAlign: 'right' }}>
                  <button
                    type="button"
                    onClick={() => {
                      const firstName = sub.customerName.split(' ')[0];
                      const msg = `Olá ${firstName}, seu acesso ao ${sub.planName} vence em breve (${sub.currentPeriodEnd}). Deseja renovar com desconto de continuidade?`;
                      onOpenChat?.({
                        leadId: sub.leadId,
                        name: sub.customerName,
                        phone: sub.customerPhone,
                        prefillText: msg,
                        returnTo: { crmSubTab: 'subscriptions' },
                      });
                    }}
                    className="btn btn-secondary"
                    style={{ padding: '4px 10px', fontSize: '0.72rem', color: 'var(--accent-cyan)' }}
                  >
                    <MessageCircle size={13} /> Abordar Renovação
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
