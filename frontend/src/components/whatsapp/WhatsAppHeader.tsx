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
        gap: 'var(--space-3)',
      }}
    >
      <div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
          <span className="badge badge-green">WHATSAPP</span>
          <span style={{ color: 'var(--text-dim)', fontSize: 'var(--fs-md)' }}>•</span>
          <span style={{ fontSize: 'var(--fs-base)', color: 'var(--text-muted)', fontWeight: 600 }}>
            {SUBTAB_EYEBROW[waSubTab]}
          </span>
        </div>
        <h2 style={{ fontSize: 'var(--fs-2xl)', fontWeight: 800, color: 'var(--white)', marginTop: 'var(--space-1)', letterSpacing: '-0.02em' }}>
          {SUBTAB_TITLE[waSubTab]}
        </h2>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
        <div className="badge badge-green" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
          <Radio size={12} className="animate-pulse" />
          {instances.filter((i) => i.status === 'CONNECTED').length} Chip(s) Conectado(s)
        </div>
        <div className="badge badge-cyan" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
          <ShieldCheck size={12} />
          SendGate Protegido
        </div>
      </div>
    </div>
  );
}
