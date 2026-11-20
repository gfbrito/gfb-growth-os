import { Plus } from 'lucide-react';
import type { SalesData } from './useSales';

/** Sub-aba Gestão de Vendas & Pedidos: KPIs, filtros de período e status e a tabela de pedidos. */
export function CrmSalesTab({ sales }: { sales: SalesData }) {
  const { salesList, salesMetrics, salePeriod, setSalePeriod, saleStatusFilter, setSaleStatusFilter, setIsSaleModalOpen } = sales;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {/* Sales KPIs */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '14px' }}>
        <div className="glass-panel" style={{ padding: '18px' }}>
          <div style={{ fontSize: '0.75rem', color: 'var(--text-dim)', marginBottom: '4px' }}>Faturamento Aprovado</div>
          <div style={{ fontSize: '1.6rem', fontWeight: 800, color: 'var(--accent-green)' }}>
            R$ {salesMetrics.totalRevenue.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
          </div>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '4px' }}>
            {salesMetrics.totalCount} pedidos aprovados
          </div>
        </div>

        <div className="glass-panel" style={{ padding: '18px' }}>
          <div style={{ fontSize: '0.75rem', color: 'var(--text-dim)', marginBottom: '4px' }}>Ticket Médio</div>
          <div style={{ fontSize: '1.6rem', fontWeight: 800, color: 'var(--accent-cyan)' }}>
            R$ {salesMetrics.averageTicket.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
          </div>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '4px' }}>
            Média por compra
          </div>
        </div>

        <div className="glass-panel" style={{ padding: '18px' }}>
          <div style={{ fontSize: '0.75rem', color: 'var(--text-dim)', marginBottom: '4px' }}>Pedidos no período</div>
          <div style={{ fontSize: '1.6rem', fontWeight: 800, color: 'var(--white)' }}>
            {(salesMetrics as any).ordersInPeriod ?? salesList.length}
          </div>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '4px' }}>
            Aprovados, pendentes, reembolsados e cancelados
          </div>
        </div>

        <div className="glass-panel" style={{ padding: '18px' }}>
          <div style={{ fontSize: '0.75rem', color: 'var(--text-dim)', marginBottom: '4px' }}>Taxa de Aprovação</div>
          <div style={{ fontSize: '1.6rem', fontWeight: 800, color: 'var(--accent-amber)' }}>
            {salesMetrics.approvalRatePct === null ? '—' : `${salesMetrics.approvalRatePct}%`}
          </div>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '4px' }}>
            Pedidos aprovados ÷ pedidos criados no período (não muda com o filtro de status)
          </div>
        </div>
      </div>

      {/* Filters & Action Bar */}
      <div className="glass-panel" style={{ padding: '14px 20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
          {/* Period */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span style={{ fontSize: '0.75rem', color: 'var(--text-dim)' }}>Período:</span>
            {[
              { id: 'ALL', label: 'Todos' },
              { id: 'TODAY', label: 'Hoje' },
              { id: '7D', label: '7 Dias' },
              { id: '30D', label: '30 Dias' },
              { id: 'THIS_MONTH', label: 'Este Mês' },
            ].map((p) => (
              <button
                key={p.id}
                onClick={() => setSalePeriod(p.id)}
                style={{
                  background: salePeriod === p.id ? 'rgba(255, 255, 255, 0.12)' : 'rgba(255, 255, 255, 0.03)',
                  border: salePeriod === p.id ? '1px solid var(--border-highlight)' : '1px solid transparent',
                  color: salePeriod === p.id ? 'var(--white)' : 'var(--text-dim)',
                  borderRadius: '6px',
                  padding: '4px 10px',
                  fontSize: '0.72rem',
                  cursor: 'pointer',
                  fontWeight: 600,
                }}
              >
                {p.label}
              </button>
            ))}
          </div>

          {/* Status */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span style={{ fontSize: '0.75rem', color: 'var(--text-dim)' }}>Status:</span>
            {[
              { id: 'ALL', label: 'Todos' },
              { id: 'CONFIRMED', label: 'Aprovados' },
              { id: 'PENDING', label: 'Pendentes' },
              { id: 'REFUNDED', label: 'Reembolsados' },
            ].map((s) => (
              <button
                key={s.id}
                onClick={() => setSaleStatusFilter(s.id)}
                style={{
                  background: saleStatusFilter === s.id ? 'rgba(6, 182, 212, 0.15)' : 'rgba(255, 255, 255, 0.03)',
                  border: saleStatusFilter === s.id ? '1px solid var(--accent-cyan)' : '1px solid transparent',
                  color: saleStatusFilter === s.id ? 'var(--accent-cyan)' : 'var(--text-dim)',
                  borderRadius: '6px',
                  padding: '4px 10px',
                  fontSize: '0.72rem',
                  cursor: 'pointer',
                  fontWeight: 600,
                }}
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>

        <button
          onClick={() => setIsSaleModalOpen(true)}
          className="btn btn-primary"
          style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem', padding: '7px 16px' }}
        >
          <Plus size={15} /> Nova Venda Manual / Balcão
        </button>
      </div>

      {/* Sales Table */}
      <div className="glass-panel" style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', minWidth: '760px', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.85rem' }}>
<caption className="sr-only">Vendas</caption>
          <thead>
            <tr style={{ background: 'rgba(255, 255, 255, 0.03)', borderBottom: '1px solid var(--border-subtle)', color: 'var(--text-dim)', fontSize: '0.75rem' }}>
              <th scope="col" style={{ padding: '12px 16px' }}>DATA</th>
              <th scope="col" style={{ padding: '12px 16px' }}>CLIENTE</th>
              <th scope="col" style={{ padding: '12px 16px' }}>PRODUTO</th>
              <th scope="col" style={{ padding: '12px 16px' }}>VALOR</th>
              <th scope="col" style={{ padding: '12px 16px' }}>PLATAFORMA</th>
              <th scope="col" style={{ padding: '12px 16px' }}>ATRIBUIÇÃO</th>
              <th scope="col" style={{ padding: '12px 16px' }}>STATUS</th>
            </tr>
          </thead>
          <tbody>
            {salesList.map((order) => (
              <tr key={order.id} style={{ borderBottom: '1px solid rgba(255, 255, 255, 0.04)' }}>
                <td style={{ padding: '14px 16px', fontSize: '0.78rem', color: 'var(--text-dim)' }}>
                  {new Date(order.createdAt).toLocaleDateString('pt-BR')} {new Date(order.createdAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
                </td>
                <td style={{ padding: '14px 16px' }}>
                  <div style={{ fontWeight: 700, color: 'var(--white)' }}>{order.leadName}</div>
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)' }}>{order.leadEmail}</div>
                </td>
                <td style={{ padding: '14px 16px', fontWeight: 600 }}>{order.productName}</td>
                <td style={{ padding: '14px 16px', fontWeight: 800, color: 'var(--accent-green)' }}>
                  R$ {Number(Number(order.grossAmountCents) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                </td>
                <td style={{ padding: '14px 16px' }}>
                  <span className="badge badge-purple">{order.platform}</span>
                </td>
                <td style={{ padding: '14px 16px', fontSize: '0.75rem' }}>
                  {order.isAttributedToAds ? (
                    <span className="badge badge-cyan">Meta CAPI ({order.adCampaignName || 'Ads'})</span>
                  ) : (
                    <span style={{ color: 'var(--text-dim)' }}>Orgânico / Balcão</span>
                  )}
                </td>
                <td style={{ padding: '14px 16px' }}>
                  {order.status === 'CONFIRMED' && <span className="badge badge-green">🟢 Aprovada</span>}
                  {order.status === 'PENDING' && <span className="badge badge-amber">🟡 Pendente</span>}
                  {order.status === 'REFUNDED' && <span className="badge badge-rose">🔴 Reembolsada</span>}
                  {order.status === 'CHARGEBACK' && <span className="badge badge-rose">⚠️ Chargeback</span>}
                </td>
              </tr>
            ))}
            {salesList.length === 0 && (
              <tr>
                <td colSpan={7} style={{ padding: '36px', textAlign: 'center', color: 'var(--text-dim)' }}>
                  Nenhuma venda registrada com os filtros selecionados.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
