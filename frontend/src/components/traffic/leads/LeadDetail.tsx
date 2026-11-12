import { Modal } from '../../organic/ui/Modal';
import { DataGate } from '../../organic/ui/StateViews';
import { PartialBadge } from '../../organic/ui/StateViews';
import { DASH, fmtDateTimeBRT } from '../../organic/ui/format';
import type { LeadDetalheResponse } from '../traffic.types';
import { useTrafficApi } from '../ui/api';
import { plataformaLabel } from './leadsApi';

function Campo(p: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
      <dt className="o-label">{p.label}</dt>
      <dd style={{ margin: 0, color: 'var(--o-text)', overflowWrap: 'anywhere' }}>{p.children}</dd>
    </div>
  );
}

const val = (s: string | null | undefined) => (s && s.trim() ? s : DASH);

/** Lead detail. Personal data is rendered as text only (no title attributes, no logging). */
export function LeadDetail(p: { leadId: string | null; onClose: () => void }) {
  const state = useTrafficApi<LeadDetalheResponse>(`leads/${encodeURIComponent(p.leadId ?? '')}`, undefined, {
    withPeriod: false,
    skip: !p.leadId,
  });

  return (
    <Modal open={!!p.leadId} onClose={p.onClose} title="Detalhes do lead" size="md">
      <DataGate state={state} loadingVariant="list">
        {(d) => {
          const l = d.lead;
          return (
            <div className="o-stack" style={{ gap: 'var(--o-s4)' }}>
              <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 200px), 1fr))', gap: 'var(--o-s3)' }}>
                <Campo label="Recebido em (Brasília)"><span className="o-num">{fmtDateTimeBRT(l.criado_em)}</span></Campo>
                <Campo label="Nome">{val(l.nome)}</Campo>
                <Campo label="E-mail">{l.email ? <a className="o-link" href={`mailto:${l.email}`}>{l.email}</a> : DASH}</Campo>
                <Campo label="Telefone">{l.telefone ? <a className="o-link" href={`tel:${l.telefone.replace(/[^\d+]/g, '')}`}>{l.telefone}</a> : DASH}</Campo>
                <Campo label="Formulário">{val(l.formulario)}</Campo>
                <Campo label="Origem">
                  {l.organico ? <PartialBadge tone="info">Orgânico (sem anúncio)</PartialBadge> : 'Anúncio pago'}
                </Campo>
                <Campo label="Plataforma">{plataformaLabel(l.plataforma)}</Campo>
                <Campo label="Campanha">{val(l.campanha)}</Campo>
                <Campo label="Conjunto">{val(l.conjunto)}</Campo>
                <Campo label="Anúncio">{val(l.anuncio)}</Campo>
              </dl>

              <section aria-labelledby="lead-campos-t">
                <h3 id="lead-campos-t" className="o-card-title" style={{ marginBottom: 8 }}>Respostas do formulário</h3>
                {l.campos.length === 0 ? (
                  <p className="o-muted" style={{ margin: 0 }}>A Meta não enviou campos para este lead.</p>
                ) : (
                  <div className="o-table-wrap" role="region" aria-label="Respostas do formulário" tabIndex={0}>
                    <table className="o-table">
                      <thead><tr><th scope="col">Pergunta</th><th scope="col">Resposta</th></tr></thead>
                      <tbody>
                        {l.campos.map((c, i) => (
                          <tr key={`${c.nome}-${i}`}>
                            <th scope="row" style={{ textTransform: 'none', letterSpacing: 0, fontSize: 'var(--o-fs-sm)', whiteSpace: 'normal' }}>{c.nome}</th>
                            <td style={{ overflowWrap: 'anywhere' }}>{val(c.valor)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              <section aria-labelledby="lead-tl-t">
                <h3 id="lead-tl-t" className="o-card-title" style={{ marginBottom: 8 }}>Linha do tempo</h3>
                {d.linha_tempo.length === 0 ? (
                  <p className="o-muted" style={{ margin: 0 }}>Sem eventos registrados.</p>
                ) : (
                  <ol style={{ listStyle: 'none', margin: 0, padding: 0, borderLeft: '2px solid var(--o-border-strong)' }}>
                    {[...d.linha_tempo].sort((a, b) => a.em.localeCompare(b.em)).map((e, i) => (
                      <li key={`${e.em}-${i}`} style={{ position: 'relative', padding: '0 0 12px 16px' }}>
                        <span aria-hidden="true" style={{ position: 'absolute', left: -6, top: 4, width: 10, height: 10, borderRadius: 5, background: 'var(--o-info)' }} />
                        <div className="o-xs o-muted o-num">{fmtDateTimeBRT(e.em)}</div>
                        <div>{e.texto}</div>
                      </li>
                    ))}
                  </ol>
                )}
              </section>
            </div>
          );
        }}
      </DataGate>
    </Modal>
  );
}
