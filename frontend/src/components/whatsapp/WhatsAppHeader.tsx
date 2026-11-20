import { Radio, ShieldCheck } from 'lucide-react';
import type { WhatsAppSubTab } from '../../types/crm';
import type { WhatsAppInstance } from './types';
import { SUBTAB_EYEBROW, SUBTAB_TITLE } from './helpers';

interface WhatsAppHeaderProps {
  waSubTab: WhatsAppSubTab;
  instances: WhatsAppInstance[];
}

// Sub-view Header (navegação orientada pelo Sidebar)
export function WhatsAppHeader({ waSubTab, instances }: WhatsAppHeaderProps) {
  return (
    <div
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        paddingBottom: '14px',
        borderBottom: '1px solid var(--border-subtle)',
        flexWrap: 'wrap',
        gap: '12px',
      }}
    >
      <div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span className="badge badge-green">WHATSAPP</span>
          <span style={{ color: 'var(--text-dim)', fontSize: '0.8rem' }}>•</span>
          <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)', fontWeight: 600 }}>
            {SUBTAB_EYEBROW[waSubTab]}
          </span>
        </div>
        <h2 style={{ fontSize: '1.35rem', fontWeight: 800, color: 'var(--white)', marginTop: '4px', letterSpacing: '-0.02em' }}>
          {SUBTAB_TITLE[waSubTab]}
        </h2>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
        <div className="badge badge-green" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <Radio size={12} className="animate-pulse" />
          {instances.filter((i) => i.status === 'CONNECTED').length} Chip(s) Conectado(s)
        </div>
        <div className="badge badge-cyan" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <ShieldCheck size={12} />
          SendGate Protegido
        </div>
      </div>
    </div>
  );
}
