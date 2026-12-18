import { AjudaPapel } from '../ui/AjudaPapel';
import { useState } from 'react';
import { AlertTriangle, ExternalLink, Flame, Snowflake, X, Zap } from 'lucide-react';
import { Button } from '../ui/Button';
import { DialogBehavior } from '../ui/DialogBehavior';
import type { InboxConversation, InboxLead } from './inboxRegras';

interface LeadDrawerProps {
  open: boolean;
  onClose: () => void;
  conversation: InboxConversation | undefined;
  linkedLead: InboxLead | null | undefined;
  allLeads: readonly InboxLead[];
  onLinkLead: (leadId: string) => void;
  onNavigateToCrmLead?: (leadId?: string, crmSubTab?: string) => void;
}

const DRAWER_ID = 'dlg-inbox-lead';

function valorTotalGasto(lead: InboxLead): string {
  const valor = Number(lead.totalSpent ?? (lead.totalSpentCents ? Number(lead.totalSpentCents) / 100 : 0));
  const seguro = Number.isFinite(valor) ? valor : 0;
  return `R$ ${seguro.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`;
}

export function LeadDrawer({
  open,
  onClose,
  conversation,
  linkedLead,
  allLeads,
  onLinkLead,
  onNavigateToCrmLead,
}: LeadDrawerProps) {
  const [linkingOpen, setLinkingOpen] = useState(false);

  if (!open) return null;

  return (
    <div className="gfb-drawer-backdrop" onClick={onClose}>
      <DialogBehavior targetId={DRAWER_ID} onClose={onClose} />
      <aside
        id={DRAWER_ID}
        role="dialog"
        aria-modal="true"
        aria-labelledby="inbox-lead-drawer-title"
        tabIndex={-1}
        className="gfb-inbox-drawer"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="gfb-inbox-drawer__head">
          <h3 id="inbox-lead-drawer-title" className="gfb-inbox-drawer__title">
            Dados do lead
          </h3>
          <Button type="button" variant="ghost" onClick={onClose} aria-label="Fechar dados do lead">
            <X size={16} aria-hidden="true" /> Fechar
          </Button>
        </div>
        <div className="gfb-inbox__ajuda-linha">
          <AjudaPapel tela="lead" />
        </div>

        {linkedLead ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', fontSize: 'var(--fs-md)' }}>
            {onNavigateToCrmLead && (
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  onClose();
                  onNavigateToCrmLead(linkedLead.id, 'leads');
                }}
              >
                Ver no CRM <ExternalLink size={14} aria-hidden="true" />
              </Button>
            )}

            <div>
              <div className="gfb-inbox-drawer__field-label">Nome</div>
              <div style={{ fontWeight: 700, color: 'var(--text-main)' }}>{linkedLead.name || 'Sem nome'}</div>
            </div>

            {linkedLead.email && (
              <div>
                <div className="gfb-inbox-drawer__field-label">E-mail</div>
                <div style={{ color: 'var(--text-muted)' }}>{linkedLead.email}</div>
              </div>
            )}

            {linkedLead.phone && (
              <div>
                <div className="gfb-inbox-drawer__field-label">Telefone</div>
                <div style={{ color: 'var(--text-main)', fontFamily: 'var(--font-mono)' }}>{linkedLead.phone}</div>
              </div>
            )}

            <div>
              <div className="gfb-inbox-drawer__field-label">Temperatura e etapa</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)', marginTop: 'var(--space-1)' }}>
                {linkedLead.temperature === 'HOT' && (
                  <span className="badge badge-rose">
                    <Flame size={14} aria-hidden="true" /> Quente
                  </span>
                )}
                {linkedLead.temperature === 'WARM' && (
                  <span className="badge badge-amber">
                    <Zap size={14} aria-hidden="true" /> Morno
                  </span>
                )}
                {linkedLead.temperature === 'COLD' && (
                  <span className="badge">
                    <Snowflake size={14} aria-hidden="true" /> Frio
                  </span>
                )}
                {linkedLead.temperature === 'INACTIVE' && <span className="badge">Inativo</span>}
                {linkedLead.stage && <span className="badge badge-green">{linkedLead.stage}</span>}
              </div>
            </div>

            <div className="gfb-inbox-drawer__grid">
              <div>
                <div className="gfb-inbox-drawer__field-label">Pontos</div>
                <div className="tabular-nums" style={{ fontSize: 'var(--fs-xl)', fontWeight: 800, color: 'var(--accent-green)' }}>
                  {linkedLead.rfmPoints ?? 0}
                </div>
              </div>
              <div>
                <div className="gfb-inbox-drawer__field-label">Total gasto</div>
                <div className="tabular-nums" style={{ fontSize: 'var(--fs-xl)', fontWeight: 800, color: 'var(--text-main)' }}>
                  {valorTotalGasto(linkedLead)}
                </div>
              </div>
            </div>

            {Array.isArray(linkedLead.tags) && linkedLead.tags.length > 0 && (
              <div>
                <div className="gfb-inbox-drawer__field-label">Etiquetas</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-1)', marginTop: 'var(--space-1)' }}>
                  {linkedLead.tags.map((tag) => (
                    <span key={tag} className="badge">
                      {tag}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {linkedLead.attributionSource && (
              <div>
                <div className="gfb-inbox-drawer__field-label">Origem</div>
                <div style={{ color: 'var(--text-muted)' }}>{linkedLead.attributionSource}</div>
              </div>
            )}
          </div>
        ) : conversation ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', fontSize: 'var(--fs-md)' }}>
            <div
              style={{
                background: 'var(--accent-amber-bg)',
                border: '1px solid var(--accent-amber-border)',
                padding: 'var(--space-3)',
                borderRadius: 'var(--radius-md)',
                color: 'var(--text-main)',
                display: 'flex',
                alignItems: 'flex-start',
                gap: 'var(--space-2)',
              }}
            >
              <AlertTriangle size={16} aria-hidden="true" color="var(--accent-amber)" style={{ flex: '0 0 auto', marginTop: '2px' }} />
              <span>Contato sem lead vinculado no CRM.</span>
            </div>

            <div>
              <div className="gfb-inbox-drawer__field-label">Contato</div>
              <div style={{ fontWeight: 700, color: 'var(--text-main)' }}>{conversation.contactName || 'Contato'}</div>
              <div style={{ color: 'var(--text-muted)' }}>{conversation.contactPhone || conversation.phone || ''}</div>
            </div>

            {!linkingOpen ? (
              <Button type="button" variant="secondary" onClick={() => setLinkingOpen(true)}>
                Vincular a um lead
              </Button>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                <label htmlFor="inbox-link-lead-select" className="gfb-inbox-drawer__field-label">
                  Selecione um lead da base
                </label>
                <select
                  id="inbox-link-lead-select"
                  className="gfb-inbox__select"
                  defaultValue=""
                  onChange={(e) => {
                    const id = e.target.value;
                    if (!id) return;
                    onLinkLead(id);
                    setLinkingOpen(false);
                  }}
                >
                  <option value="">Selecione um lead</option>
                  {allLeads.map((lead) => (
                    <option key={lead.id} value={lead.id}>
                      {lead.name || 'Sem nome'} ({lead.phone || lead.email || lead.id})
                    </option>
                  ))}
                </select>
                <Button type="button" variant="ghost" onClick={() => setLinkingOpen(false)}>
                  Cancelar
                </Button>
              </div>
            )}
          </div>
        ) : (
          <div style={{ color: 'var(--text-muted)', fontSize: 'var(--fs-md)' }}>
            Selecione uma conversa para ver os dados do lead.
          </div>
        )}
      </aside>
    </div>
  );
}
