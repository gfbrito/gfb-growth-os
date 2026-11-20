
/** Sub-aba Produtos & Catálogo (somente leitura). */
export function CrmProductsTab({ products }: { products: any[] }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: '16px' }}>
        {products.map((prod) => (
          <div key={prod.id} className="glass-panel" style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <div>
                <span className="badge badge-purple" style={{ marginBottom: '6px' }}>{prod.type}</span>
                <h3 style={{ fontSize: '1.05rem', fontWeight: 800, color: 'var(--white)' }}>{prod.name}</h3>
              </div>
              <span className={prod.status === 'ACTIVE' ? 'badge badge-green' : 'badge badge-amber'}>
                {prod.status === 'ACTIVE' ? 'Ativo' : 'Inativo'}
              </span>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'rgba(255,255,255,0.02)', padding: '10px 14px', borderRadius: '8px' }}>
              <div>
                <div style={{ fontSize: '0.7rem', color: 'var(--text-dim)' }}>Preço Final</div>
                <div style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--accent-green)' }}>
                  R$ {prod.price.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                </div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: '0.7rem', color: 'var(--text-dim)' }}>Vendas Registradas</div>
                <div style={{ fontSize: '1.1rem', fontWeight: 800, color: 'var(--white)' }}>{prod.salesCount} un</div>
              </div>
            </div>

            {prod.externalPlatform && (
              <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                Plataforma Checkout: <span className="badge badge-cyan">{prod.externalPlatform}</span>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
