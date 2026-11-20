import { RefreshCw } from 'lucide-react';
import type { CrmSubTab } from '../../types/crm';
import { subTabTitles } from './subTabTitles';

interface CrmHeaderProps {
  currentTab: CrmSubTab;
  loadError: string | null;
  onRetry: () => void;
  onReload: () => void;
}

/** Aviso de erro de carregamento (com "Tentar de novo") e cabeçalho da sub-aba com "Atualizar Dados". */
export function CrmHeader({ currentTab, loadError, onRetry, onReload }: CrmHeaderProps) {
  return (
    <>
      {loadError && (
        <div role="alert" style={{ background: 'rgba(239, 68, 68, 0.1)', border: '1px solid rgba(239, 68, 68, 0.3)', color: '#F87171', padding: '10px 14px', borderRadius: '8px', fontSize: '0.82rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <span>Não foi possível carregar os dados: {loadError}</span>
          <button type="button" className="btn btn-secondary" style={{ padding: '4px 10px', fontSize: '0.75rem' }} onClick={onRetry}>
            Tentar de novo
          </button>
        </div>
      )}

      {/* Sub-Screen Header */}
      <div
        className="glass-panel"
        style={{
          padding: '18px 24px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '12px',
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <h2 style={{ fontSize: '1.35rem', fontWeight: 800, color: 'var(--white)', margin: 0 }}>
              {subTabTitles[currentTab]?.title || 'CRM'}
            </h2>
            <span className="badge badge-cyan" style={{ fontSize: '0.68rem', fontWeight: 700 }}>
              {subTabTitles[currentTab]?.tag || 'CRM'}
            </span>
          </div>
          <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)', margin: '4px 0 0 0' }}>
            {subTabTitles[currentTab]?.desc || ''}
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <button
            onClick={onReload}
            className="btn btn-secondary"
            style={{ padding: '6px 12px', fontSize: '0.75rem', display: 'flex', alignItems: 'center', gap: '6px' }}
          >
            <RefreshCw size={13} />
            Atualizar Dados
          </button>
        </div>
      </div>
    </>
  );
}
