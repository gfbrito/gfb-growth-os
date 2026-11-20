import { MessageCircle } from 'lucide-react';
import type { RecoveryData } from './useRecovery';
import type { ClientCrmProps } from './types';

/** Sub-aba Recuperação de Vendas (carrinho abandonado, Pix/boleto pendente, cartão recusado, reembolso). */
export function CrmRecoveryTab({ recovery, onOpenChat }: { recovery: RecoveryData; onOpenChat: ClientCrmProps['onOpenChat'] }) {
  const { recoveryItems, recoveryFilter, setRecoveryFilter, filteredRecovery, handleUpdateRecovery } = recovery;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
        <div style={{ display: 'flex', gap: '8px' }}>
          {[
            { id: 'ALL', label: 'Todos' },
            { id: 'ABANDONED_CART', label: '🛒 Carrinhos' },
            { id: 'PENDING_PIX_BOLETO', label: '⚡ PIX Pendente' },
            { id: 'PAYMENT_REFUSED', label: '💳 Recusados' },
            { id: 'REFUND', label: '🔄 Reembolsos' },
          ].map((f) => (
            <button
              key={f.id}
              onClick={() => setRecoveryFilter(f.id as any)}
              className={recoveryFilter === f.id ? 'btn btn-primary' : 'btn btn-secondary'}
              style={{ padding: '6px 12px', fontSize: '0.75rem' }}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div style={{ fontSize: '0.82rem', color: 'var(--text-dim)' }}>
          Total recuperável:{' '}
          <strong style={{ color: 'var(--accent-green)' }}>
            R$ {(recoveryItems.reduce((acc, c) => acc + Number(c.amountCents), 0) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
          </strong>
        </div>
      </div>

      <div className="glass-panel" style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', minWidth: '760px', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.85rem' }}>
<caption className="sr-only">Recuperação de vendas</caption>
          <thead>
            <tr style={{ background: 'rgba(255, 255, 255, 0.03)', borderBottom: '1px solid var(--border-subtle)', color: 'var(--text-dim)', fontSize: '0.75rem' }}>
              <th scope="col" style={{ padding: '12px 16px' }}>CLIENTE</th>
              <th scope="col" style={{ padding: '12px 16px' }}>PRODUTO</th>
              <th scope="col" style={{ padding: '12px 16px' }}>VALOR</th>
              <th scope="col" style={{ padding: '12px 16px' }}>TIPO</th>
              <th scope="col" style={{ padding: '12px 16px' }}>STATUS</th>
              <th scope="col" style={{ padding: '12px 16px', textAlign: 'right' }}>ABORDAGEM</th>
            </tr>
          </thead>
          <tbody>
            {filteredRecovery.map((item) => (
              <tr key={item.id} style={{ borderBottom: '1px solid rgba(255, 255, 255, 0.04)' }}>
                <td style={{ padding: '14px 16px' }}>
                  <div style={{ fontWeight: 700, color: 'var(--white)' }}>{item.customerName}</div>
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)' }}>{item.customerPhone}</div>
                </td>
                <td style={{ padding: '14px 16px', fontWeight: 600 }}>{item.productName}</td>
                <td style={{ padding: '14px 16px', fontWeight: 800, color: 'var(--accent-amber)' }}>
                  R$ {(Number(item.amountCents) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                </td>
                <td style={{ padding: '14px 16px' }}>
                  {item.type === 'ABANDONED_CART' && <span className="badge badge-amber">🛒 Carrinho</span>}
                  {item.type === 'PAYMENT_REFUSED' && <span className="badge badge-rose">💳 Negado</span>}
                  {item.type === 'PENDING_PIX_BOLETO' && <span className="badge badge-cyan">⚡ PIX Pendente</span>}
                  {item.type === 'REFUND' && <span className="badge" style={{ background: 'rgba(255,255,255,0.08)' }}>🔄 Reembolso</span>}
                </td>
                <td style={{ padding: '14px 16px' }}>
                  <select
                    value={item.status}
                    onChange={(e) => handleUpdateRecovery(item.id, e.target.value)}
                    style={{
                      background: 'rgba(255, 255, 255, 0.08)',
                      color: 'var(--white)',
                      border: '1px solid var(--border-subtle)',
                      borderRadius: '6px',
                      padding: '4px 8px',
                      fontSize: '0.75rem',
                      cursor: 'pointer',
                    }}
                  >
                    <option value="PENDING">🟡 Pendente</option>
                    <option value="CONTACTED">🔵 Em Contato</option>
                    <option value="RECOVERED">🟢 Recuperado</option>
                    <option value="LOST">🔴 Perdido</option>
                  </select>
                </td>
                <td style={{ padding: '14px 16px', textAlign: 'right' }}>
                  <button
                    type="button"
                    onClick={() => {
                      const firstName = item.customerName.split(' ')[0] || item.customerName;
                      const formattedValue = (Number(item.amountCents) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                      let text = '';
                      if (item.type === 'ABANDONED_CART') {
                        text = `Olá ${firstName}, vi que você deixou o ${item.productName} no carrinho. Posso te ajudar a concluir sua inscrição?`;
                      } else if (item.type === 'PENDING_PIX_BOLETO') {
                        text = `Olá ${firstName}, vi que seu pedido do ${item.productName} de R$ ${formattedValue} gerou um PIX/boleto pendente. Posso te enviar a chave ou tirar dúvidas?`;
                      } else if (item.type === 'PAYMENT_REFUSED') {
                        text = `Olá ${firstName}, notamos que o pagamento do ${item.productName} não foi aprovado. Gostaria de tentar outro método ou PIX parcelado?`;
                      } else {
                        text = `Olá ${firstName}, vi seu contato referente ao ${item.productName}. Como posso te ajudar hoje?`;
                      }

                      onOpenChat?.({
                        name: item.customerName,
                        phone: item.customerPhone,
                        prefillText: text,
                        returnTo: { crmSubTab: 'recovery' },
                      });
                    }}
                    disabled={!item.customerPhone}
                    title={!item.customerPhone ? 'Lead sem WhatsApp cadastrado' : undefined}
                    className="btn btn-secondary"
                    style={{
                      padding: '4px 10px',
                      fontSize: '0.72rem',
                      color: item.customerPhone ? 'var(--accent-green)' : 'var(--text-dim)',
                      borderColor: item.customerPhone ? 'rgba(16, 185, 129, 0.3)' : 'rgba(255,255,255,0.1)',
                      cursor: item.customerPhone ? 'pointer' : 'not-allowed',
                      opacity: item.customerPhone ? 1 : 0.6,
                    }}
                  >
                    <MessageCircle size={13} />
                    Abordar no chat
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
