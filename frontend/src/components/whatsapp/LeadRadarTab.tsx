import { Search, Star, MapPin, UserPlus, Check, CheckCircle2 } from 'lucide-react';
import type { LeadRadarState } from './useLeadRadar';
import { Button } from '../ui/Button';
import { Field } from '../ui/Field';

interface LeadRadarTabProps {
  radar: LeadRadarState;
}

// Sub-aba "LeadRadar B2B": busca de empresas e importação para o CRM.
export function LeadRadarTab({ radar }: LeadRadarTabProps) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
      {/* Search Header */}
      <div className="glass-panel" style={{ padding: 'var(--space-6)' }}>
        <div style={{ marginBottom: '14px' }}>
          <span className="badge badge-cyan" style={{ marginBottom: '6px' }}>Prospecção B2B Outbound</span>
          <h3 style={{ fontSize: 'var(--fs-2xl)', fontWeight: 800 }}>LeadRadar: Busca de Empresas & Enriquecimento WhatsApp</h3>
          <p style={{ fontSize: 'var(--fs-md)', color: 'var(--text-muted)' }}>
            Encontre clínicas, médicos e profissionais no OpenStreetMap com validação de número de WhatsApp para disparo seguro.
          </p>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 'var(--space-3)', alignItems: 'flex-end' }}>
          <Field label="Nicho / Especialidade">
            <input id="clientwhat-2"
              type="text"
              value={radar.radarNiche}
              onChange={(e) => radar.setRadarNiche(e.target.value)}
              placeholder="Ex: Acupuntura, Fisioterapia, Nutrologia"
              className="gfb-input"
            />
          </Field>

          <Field label="Cidade / Região">
            <input id="clientwhat-3"
              type="text"
              value={radar.radarLocation}
              onChange={(e) => radar.setRadarLocation(e.target.value)}
              placeholder="Ex: São Paulo, Curitiba, Belo Horizonte"
              className="gfb-input"
            />
          </Field>

          <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
            <Button
              onClick={radar.handleSearchRadar}
              disabled={radar.isSearchingRadar}
              variant="primary"
              style={{ flex: 1, display: 'flex', justifyContent: 'center' }}
            >
              <Search size={16} /> {radar.isSearchingRadar ? 'Varrendo Radar...' : 'Buscar no Radar'}
            </Button>
            <Button
              onClick={radar.handleImportAllRadar}
              disabled={!radar.radarConfigured || radar.radarResults.length === 0}
              style={{ display: 'flex' }}
            >
              <UserPlus size={16} /> Importar Todos
            </Button>
          </div>
        </div>

        {radar.radarMessage && (
          <div role="status" style={{ marginTop: 'var(--space-3)', padding: '10px', border: '1px solid var(--accent-amber)', borderRadius: 'var(--radius-md)', color: 'var(--accent-amber)', fontSize: 'var(--fs-md)' }}>
            {radar.radarMessage}
          </div>
        )}

        {radar.radarFeedback && (
          <div style={{ marginTop: 'var(--space-3)', padding: '10px', background: 'rgba(16, 185, 129, 0.1)', border: '1px solid var(--accent-green)', borderRadius: 'var(--radius-md)', color: 'var(--accent-green)', fontSize: 'var(--fs-md)', display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
            <CheckCircle2 size={16} /> {radar.radarFeedback}
          </div>
        )}
      </div>

      {/* Results Table */}
      <div className="glass-panel" style={{ padding: 'var(--space-5)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
          <h4 style={{ fontSize: 'var(--fs-lg)', fontWeight: 800 }}>Resultados Encontrados ({radar.radarResults.length})</h4>
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)' }}>{radar.radarConfigured ? 'Fonte de prospecção ativa' : 'Fonte de prospecção não configurada'}</span>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          {radar.radarResults.map((item) => {
            const isImported = item.isImported || radar.importedRadarIds.has(item.id);
            return (
              <div
                key={item.id}
                style={{
                  background: 'rgba(255,255,255,0.03)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 'var(--radius-md)',
                  padding: 'var(--space-4)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 'var(--space-3)',
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                    <span style={{ fontWeight: 800, fontSize: 'var(--fs-lg)' }}>{item.businessName}</span>
                    {item.hasWhatsApp && <span className="badge badge-green"><Check size={14} aria-hidden="true" /> WhatsApp Válido</span>}
                    <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--accent-amber)', display: 'flex', alignItems: 'center', gap: '2px' }}>
                      <Star size={14} fill="currentColor" /> {item.rating} ({item.reviewCount})
                    </span>
                  </div>
                  <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-dim)' }}>
                    Contato: <strong>{item.contactName}</strong> • {item.category}
                  </div>
                  <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 'var(--space-1)' }}>
                    <MapPin size={14} /> {item.address}, {item.city} - {item.state} • {item.formattedPhone}
                  </div>
                </div>

                <div>
                  {isImported ? (
                    <span className="badge badge-green" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-1)' }}>
                      <Check size={14} /> Importado no CRM
                    </span>
                  ) : (
                    <Button
                      onClick={() => radar.handleImportRadarLead(item)}
                      style={{ display: 'flex' }}
                    >
                      <UserPlus size={14} /> Importar para CRM
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
