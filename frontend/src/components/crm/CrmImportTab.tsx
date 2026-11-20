import { Upload, Check } from 'lucide-react';
import type { CsvImportData } from './useCsvImport';
import type { ClientCrmProps } from './types';

/** Sub-aba Importador de CSV: aviso ao atendente; para os demais, o assistente em 4 etapas. */
export function CrmImportTab({ isAttendant, csvImport, onChangeSubTab }: { isAttendant: boolean; csvImport: CsvImportData; onChangeSubTab: ClientCrmProps['onChangeSubTab'] }) {
  if (isAttendant) {
    return (
      <div className="glass-panel" style={{ padding: '22px', fontSize: '0.85rem', color: 'var(--text-dim)' }}>A importação de leads é feita pela agência ou pelo dono da conta.</div>
    );
  }
  const { importStep, setImportStep, csvRawText, setCsvRawText, parsedRows, columnMapping, setColumnMapping, importSuccessResult, importLegalBasis, setImportLegalBasis, handleParseCsv, handleExecuteImport } = csvImport;
  return (
    <div className="glass-panel" style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '20px' }}>
      <div style={{ display: 'flex', gap: '12px', borderBottom: '1px solid var(--border-subtle)', paddingBottom: '14px' }}>
        {[
          { num: 1, title: 'Upload CSV' },
          { num: 2, title: 'Mapeamento de Colunas' },
          { num: 3, title: 'Processando' },
          { num: 4, title: 'Concluído' },
        ].map((st) => (
          <div
            key={st.num}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              color: importStep === st.num ? 'var(--accent-cyan)' : importStep > st.num ? 'var(--accent-green)' : 'var(--text-dim)',
              fontWeight: importStep === st.num ? 700 : 500,
              fontSize: '0.85rem',
            }}
          >
            <div
              style={{
                width: '24px',
                height: '24px',
                borderRadius: '50%',
                background: importStep === st.num ? 'var(--accent-cyan)' : importStep > st.num ? 'var(--accent-green)' : 'rgba(255,255,255,0.1)',
                color: 'var(--white)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '0.75rem',
              }}
            >
              {importStep > st.num ? <Check size={14} /> : st.num}
            </div>
            {st.title}
          </div>
        ))}
      </div>

      {importStep === 1 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <label htmlFor="clientcrm-5" style={{ fontSize: '0.8rem', color: 'var(--text-dim)' }}>
            Cole o conteúdo CSV bruto ou selecione as linhas exportadas da sua plataforma (Hotmart, Kiwify, Eduzz):
          </label>
          <textarea id="clientcrm-5"
            rows={8}
            value={csvRawText}
            onChange={(e) => setCsvRawText(e.target.value)}
            placeholder={'Nome,Email,WhatsApp,Produto,Valor,Data\nMaria Silva,maria@gmail.com,11999998888,Curso MTC,497.00,2026-09-25\nJoao Souza,joao@gmail.com,21988887777,Mentoria VIP,997.00,2026-09-24'}
            style={{
              width: '100%',
              background: 'rgba(255,255,255,0.04)',
              border: '1px solid var(--border-subtle)',
              borderRadius: '10px',
              padding: '12px',
              color: 'var(--white)',
              fontFamily: 'monospace',
              fontSize: '0.8rem',
            }}
          />
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button
              disabled={!csvRawText.trim()}
              onClick={handleParseCsv}
              className="btn btn-primary"
              style={{ padding: '8px 20px', fontSize: '0.85rem' }}
            >
              Avançar para Mapeamento →
            </button>
          </div>
        </div>
      )}

      {importStep === 2 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
            Identificamos <strong>{parsedRows.length} linhas</strong>. Mapeie as colunas detectadas para os campos do GFB Growth OS:
          </p>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '14px' }}>
            {Object.keys(columnMapping).map((key) => (
              <div key={key}>
                <label htmlFor="clientcrm-6" style={{ fontSize: '0.75rem', color: 'var(--text-dim)', display: 'block', marginBottom: '4px', textTransform: 'capitalize' }}>
                  Campo {key}
                </label>
                <select id="clientcrm-6"
                  value={(columnMapping as any)[key]}
                  onChange={(e) => setColumnMapping({ ...columnMapping, [key]: e.target.value })}
                  style={{
                    width: '100%',
                    background: 'rgba(255,255,255,0.06)',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: '8px',
                    padding: '6px 10px',
                    color: 'var(--white)',
                    fontSize: '0.8rem',
                  }}
                >
                  {Object.keys(parsedRows[0] || {}).map((col) => (
                    <option key={col} value={col}>
                      {col}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>

          <div>
            <label htmlFor="import-legal-basis" style={{ fontSize: '0.75rem', color: 'var(--text-dim)', display: 'block', marginBottom: '4px' }}>
              Base legal destes contatos (LGPD) *
            </label>
            <select
              id="import-legal-basis"
              value={importLegalBasis}
              onChange={(e) => setImportLegalBasis(e.target.value as any)}
              style={{ width: '100%', maxWidth: '420px', background: 'rgba(255,255,255,0.06)', border: '1px solid var(--border-subtle)', borderRadius: '8px', padding: '6px 10px', color: 'var(--white)', fontSize: '0.8rem' }}
            >
              <option value="">Escolha...</option>
              <option value="CONTRATO">Compradores (execução de contrato)</option>
              <option value="CONSENTIMENTO">Consentimento (cadastro/opt-in)</option>
              <option value="LEGITIMO_INTERESSE">Legítimo interesse</option>
            </select>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '10px' }}>
            <button onClick={() => setImportStep(1)} className="btn btn-secondary" style={{ padding: '8px 16px', fontSize: '0.82rem' }}>
              ← Voltar
            </button>
            <button onClick={handleExecuteImport} disabled={!importLegalBasis} className="btn btn-primary" style={{ padding: '8px 24px', fontSize: '0.85rem' }}>
              Iniciar Importação Segura
            </button>
          </div>
        </div>
      )}

      {importStep === 3 && (
        <div style={{ padding: '40px', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px' }}>
          <div className="spinning" style={{ width: '32px', height: '32px', border: '3px solid rgba(6,182,212,0.2)', borderTopColor: 'var(--accent-cyan)', borderRadius: '50%' }} />
          <div style={{ fontWeight: 800, fontSize: '1rem', color: 'var(--white)' }}>Cruzando Identity Graph e Processando Leads...</div>
          <div style={{ fontSize: '0.75rem', color: 'var(--text-dim)' }}>Normalizando telefones E.164, e gravando contatos e pedidos.</div>
        </div>
      )}

      {importStep === 4 && (
        <div style={{ padding: '30px', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '14px' }}>
          <div style={{ width: '48px', height: '48px', borderRadius: '50%', background: 'rgba(16,185,129,0.2)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--accent-green)' }}>
            <Check size={28} />
          </div>
          <h3 style={{ fontSize: '1.2rem', fontWeight: 800, color: 'var(--white)' }}>Importação Concluída com Sucesso!</h3>
          <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>
            Foram processados <strong>{importSuccessResult?.importedLeads || 0} leads</strong> e vinculados com sucesso à base do cliente.
          </p>
          <button
            onClick={() => {
              setImportStep(1);
              setCsvRawText('');
              onChangeSubTab?.('leads');
            }}
            className="btn btn-primary"
            style={{ padding: '8px 24px', fontSize: '0.85rem' }}
          >
            Ver Leads Atualizados no CRM →
          </button>
        </div>
      )}
    </div>
  );
}
