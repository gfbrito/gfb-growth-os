import { Search, Star, MapPin, UserPlus, Check, CheckCircle2 } from 'lucide-react';
import type { LeadRadarState } from './useLeadRadar';

interface LeadRadarTabProps {
  radar: LeadRadarState;
}

// Sub-aba "LeadRadar B2B": busca de empresas e importação para o CRM.
export function LeadRadarTab({ radar }: LeadRadarTabProps) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      {/* Search Header */}
      <div className="glass-panel" style={{ padding: '24px' }}>
        <div style={{ marginBottom: '14px' }}>
          <span className="badge badge-cyan" style={{ marginBottom: '6px' }}>Prospecção B2B Outbound</span>
          <h3 style={{ fontSize: '1.25rem', fontWeight: 800 }}>LeadRadar: Busca de Empresas & Enriquecimento WhatsApp</h3>
          <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
            Encontre clínicas, médicos e profissionais no OpenStreetMap com validação de número de WhatsApp para disparo seguro.
          </p>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px', alignItems: 'flex-end' }}>
          <div>
            <label htmlFor="clientwhat-2" style={{ fontSize: '0.75rem', color: 'var(--text-dim)', marginBottom: '4px', display: 'block' }}>Nicho / Especialidade</label>
            <input id="clientwhat-2"
              type="text"
              value={radar.radarNiche}
              onChange={(e) => radar.setRadarNiche(e.target.value)}
              placeholder="Ex: Acupuntura, Fisioterapia, Nutrologia"
              style={{
                width: '100%',
                background: 'rgba(255,255,255,0.05)',
                border: '1px solid var(--border-subtle)',
                borderRadius: '8px',
                padding: '8px 12px',
                color: 'var(--white)',
                fontSize: '0.85rem',
              }}
            />
          </div>

          <div>
            <label htmlFor="clientwhat-3" style={{ fontSize: '0.75rem', color: 'var(--text-dim)', marginBottom: '4px', display: 'block' }}>Cidade / Região</label>
            <input id="clientwhat-3"
              type="text"
              value={radar.radarLocation}
              onChange={(e) => radar.setRadarLocation(e.target.value)}
              placeholder="Ex: São Paulo, Curitiba, Belo Horizonte"
              style={{
                width: '100%',
                background: 'rgba(255,255,255,0.05)',
                border: '1px solid var(--border-subtle)',
                borderRadius: '8px',
                padding: '8px 12px',
                color: 'var(--white)',
                fontSize: '0.85rem',
              }}
            />
          </div>

          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              onClick={radar.handleSearchRadar}
              disabled={radar.isSearchingRadar}
              className="btn btn-primary"
              style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px', fontSize: '0.85rem' }}
            >
              <Search size={15} /> {radar.isSearchingRadar ? 'Varrendo Radar...' : 'Buscar no Radar'}
            </button>
            <button
              onClick={radar.handleImportAllRadar}
              disabled={!radar.radarConfigured || radar.radarResults.length === 0}
              className="btn btn-secondary"
              style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.85rem' }}
            >
              <UserPlus size={15} /> Importar Todos
            </button>
          </div>
        </div>

        {radar.radarMessage && (
          <div role="status" style={{ marginTop: '12px', padding: '10px', border: '1px solid var(--accent-amber)', borderRadius: '8px', color: 'var(--accent-amber)', fontSize: '0.8rem' }}>
            {radar.radarMessage}
          </div>
        )}

        {radar.radarFeedback && (
          <div style={{ marginTop: '12px', padding: '10px', background: 'rgba(16, 185, 129, 0.1)', border: '1px solid var(--accent-green)', borderRadius: '8px', color: 'var(--accent-green)', fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
            <CheckCircle2 size={16} /> {radar.radarFeedback}
          </div>
        )}
      </div>

      {/* Results Table */}
      <div className="glass-panel" style={{ padding: '20px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
          <h4 style={{ fontSize: '1rem', fontWeight: 800 }}>Resultados Encontrados ({radar.radarResults.length})</h4>
          <span style={{ fontSize: '0.72rem', color: 'var(--text-dim)' }}>{radar.radarConfigured ? 'Fonte de prospecção ativa' : 'Fonte de prospecção não configurada'}</span>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          {radar.radarResults.map((item) => {
            const isImported = item.isImported || radar.importedRadarIds.has(item.id);
            return (
              <div
                key={item.id}
                style={{
                  background: 'rgba(255,255,255,0.03)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: '10px',
                  padding: '16px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '12px',
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span style={{ fontWeight: 800, fontSize: '0.95rem' }}>{item.businessName}</span>
                    {item.hasWhatsApp && <span className="badge badge-green">✓ WhatsApp Válido</span>}
                    <span style={{ fontSize: '0.75rem', color: 'var(--accent-amber)', display: 'flex', alignItems: 'center', gap: '2px' }}>
                      <Star size={12} fill="currentColor" /> {item.rating} ({item.reviewCount})
                    </span>
                  </div>
                  <div style={{ fontSize: '0.78rem', color: 'var(--text-dim)' }}>
                    Contato: <strong>{item.contactName}</strong> • {item.category}
                  </div>
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: '4px' }}>
                    <MapPin size={12} /> {item.address}, {item.city} - {item.state} • {item.formattedPhone}
                  </div>
                </div>

                <div>
                  {isImported ? (
                    <span className="badge badge-green" style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                      <Check size={12} /> Importado no CRM
                    </span>
                  ) : (
                    <button
                      onClick={() => radar.handleImportRadarLead(item)}
                      className="btn btn-secondary"
                      style={{ fontSize: '0.78rem', display: 'flex', alignItems: 'center', gap: '6px' }}
                    >
                      <UserPlus size={13} /> Importar para CRM
                    </button>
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
