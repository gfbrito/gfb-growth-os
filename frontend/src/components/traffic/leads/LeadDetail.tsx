import { useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock } from 'lucide-react';
import { Modal } from '../../organic/ui/Modal';
import { DataGate } from '../../organic/ui/StateViews';
import { PartialBadge } from '../../organic/ui/StateViews';
import { DASH, fmtDateTimeBRT } from '../../organic/ui/format';
import type { LeadDTO, LeadDetalheResponse, LeadEtapaEventoDTO } from '../traffic.types';
import { fmtMoney, trafficRequest, useTraffic, useTrafficApi } from '../ui/api';
import { asFailure, plataformaLabel } from './leadsApi';
import { REASON_LABEL, STAGE_LABEL } from './stages';
import { StageChanger, useStageChange } from './StageChanger';

function Campo(p: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
      <dt className="o-label">{p.label}</dt>
      <dd style={{ margin: 0, color: 'var(--o-text)', overflowWrap: 'anywhere' }}>{p.children}</dd>
    </div>
  );
}

function dataCurta(iso: string): string {
  const t = fmtDateTimeBRT(iso); // 14/11/2026 15:32
  const m = /^(\d{2}\/\d{2})\/\d{4} (\d{2}:\d{2})$/.exec(t);
  return m ? `${m[1]} ${m[2]}` : t;
}

function MetaStatus({ e }: { e: LeadEtapaEventoDTO }) {
  switch (e.meta_status) {
    case 'ENVIADO':
      return <span className="t-lead-meta t-lead-meta--ok"><CheckCircle2 size={14} aria-hidden="true" />Enviado para a Meta</span>;
    case 'PENDENTE':
      return <span className="t-lead-meta t-lead-meta--wait"><Clock size={14} aria-hidden="true" />Pendente de envio para a Meta</span>;
    case 'ERRO':
      return <span className="t-lead-meta t-lead-meta--err"><AlertTriangle size={14} aria-hidden="true" />⚠ Erro no envio{e.meta_erro ? `: ${e.meta_erro}` : ''} (o sistema tenta de novo automaticamente, se for possível)</span>;
    case 'NAO_ENVIA':
      return e.meta_evento ? <span className="o-xs o-muted">não enviado (sem conjunto de dados)</span> : null;
    case 'AGUARDANDO_VALOR':
      return <span className="t-lead-meta t-lead-meta--wait"><Clock size={14} aria-hidden="true" />Aguardando o valor da venda: use “Editar valor” para enviar a compra à Meta</span>;
    default:
      return <span className="o-xs o-muted">{e.meta_erro ?? 'já enviado antes'}</span>;
  }
}

function MetaStatusSep({ e }: { e: LeadEtapaEventoDTO }) {
  if (e.meta_status === 'NAO_ENVIA' && !e.meta_evento) return null;
  return <>· <MetaStatus e={e} /></>;
}

/** Corrige valor da venda / motivo da desqualificação na mesma etapa (PATCH da mesma etapa). */
function Correcao(p: { lead: LeadDTO; onDone: (l: LeadDTO) => void }) {
  const ctx = useTraffic();
  const { perguntar, dialogs } = useStageChange();
  const [busy, setBusy] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const etapa = p.lead.etapa;
  if (etapa !== 'VENDA' && etapa !== 'DESQUALIFICADO') return null;

  const editar = async () => {
    if (busy) return;
    setErro(null);
    const x = await perguntar(etapa);
    if (!x) return;
    setBusy(true);
    try {
      const body: Record<string, unknown> = { etapa };
      if (etapa === 'VENDA') body.valor = x.valor ?? null;
      else { if (x.motivo) body.motivo = x.motivo; if (x.nota) body.nota = x.nota; }
      const r = await trafficRequest<{ lead: LeadDTO }>(ctx.clientId, `leads/${encodeURIComponent(p.lead.id)}/etapa`, { method: 'PATCH', body, conta: ctx.conta });
      p.onDone(r.lead);
    } catch (e) {
      setErro(`Não foi possível salvar a correção. ${asFailure(e).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button type="button" className="o-btn o-btn--ghost" disabled={busy} onClick={() => void editar()}>
        {etapa === 'VENDA' ? 'Editar valor' : 'Editar motivo'}
      </button>
      {erro && <span className="o-xs" role="alert" style={{ color: 'var(--o-danger, #b00020)' }}>{erro}</span>}
      {dialogs}
    </>
  );
}

function Historico({ itens }: { itens: LeadEtapaEventoDTO[] }) {
  const ord = [...itens].sort((a, b) => b.em.localeCompare(a.em));
  return (
    <section aria-labelledby="lead-hist-t">
      <h3 id="lead-hist-t" className="o-card-title" style={{ marginBottom: 'var(--space-2)' }}>Histórico</h3>
      {ord.length === 0 ? (
        <p className="o-muted" style={{ margin: 0 }}>Este lead ainda não mudou de etapa.</p>
      ) : (
        <ol className="t-lead-hist">
          {ord.map((e) => (
            <li key={e.id}>
              <div style={{ overflowWrap: 'anywhere' }}>
                <span className="o-num o-muted">{dataCurta(e.em)}</span> · {e.por?.trim() || 'Sistema'} · {e.de === e.para
                  ? <strong>{e.para === 'VENDA' ? `Correção: valor ${e.valor !== null ? fmtMoney(e.valor, e.moeda ?? 'BRL') : 'removido'}` : e.para === 'DESQUALIFICADO' ? `Correção: motivo${e.motivo ? ` ${REASON_LABEL[e.motivo]}` : ''}` : 'Correção'}</strong>
                  : <>{STAGE_LABEL[e.de]} → <strong>{STAGE_LABEL[e.para]}</strong></>} <MetaStatusSep e={e} />
              </div>
              {(e.motivo || e.nota || e.valor !== null) && (
                <div className="o-small o-muted" style={{ overflowWrap: 'anywhere' }}>
                  {e.motivo && <>Motivo: {REASON_LABEL[e.motivo]}{e.nota ? ` — ${e.nota}` : ''}</>}
                  {!e.motivo && e.nota && <>Observação: {e.nota}</>}
                  {e.valor !== null && <>Valor da venda: {fmtMoney(e.valor, e.moeda ?? 'BRL')}</>}
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

const val = (s: string | null | undefined) => (s && s.trim() ? s : DASH);

/** Lead detail. Personal data is rendered as text only (no title attributes, no logging). */
export function LeadDetail(p: { leadId: string | null; onClose: () => void; onChanged?: (lead: LeadDTO) => void }) {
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
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-2)' }}>
                <span className="o-label">Etapa</span>
                <StageChanger
                  lead={l}
                  disabled={!d.pode_mover}
                  onChanged={(nl) => { p.onChanged?.(nl); state.reload(); }}
                />
                {d.pode_mover && <Correcao lead={l} onDone={(nl) => { p.onChanged?.(nl); state.reload(); }} />}
                {!d.pode_mover && <span className="o-xs o-muted">Você não tem permissão para mudar a etapa.</span>}
                {l.etapa === 'DESQUALIFICADO' && l.motivo && (
                  <span className="o-small o-muted">Motivo: {REASON_LABEL[l.motivo]}{l.motivo_nota ? ` — ${l.motivo_nota}` : ''}</span>
                )}
                {l.etapa === 'VENDA' && l.valor_venda !== null && (
                  <span className="o-small o-muted">Valor: {fmtMoney(l.valor_venda, l.moeda_venda ?? 'BRL')}</span>
                )}
              </div>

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
                <h3 id="lead-campos-t" className="o-card-title" style={{ marginBottom: 'var(--space-2)' }}>Respostas do formulário</h3>
                {l.campos.length === 0 ? (
                  <p className="o-muted" style={{ margin: 0 }}>A Meta não enviou campos para este lead.</p>
                ) : (
                  <div className="o-table-wrap" role="region" aria-label="Respostas do formulário" tabIndex={0}>
                    <table className="o-table">
                      <thead><tr><th scope="col">Pergunta</th><th scope="col">Resposta</th></tr></thead>
                      <tbody>
                        {l.campos.map((c, i) => (
                          <tr key={`${c.nome}-${i}`}>
                            <th scope="row" style={{ textTransform: 'none', letterSpacing: 0, fontSize: 'var(--fs-sm)', whiteSpace: 'normal' }}>{c.nome}</th>
                            <td style={{ overflowWrap: 'anywhere' }}>{val(c.valor)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              <Historico itens={d.historico ?? []} />

              <section aria-labelledby="lead-tl-t">
                <h3 id="lead-tl-t" className="o-card-title" style={{ marginBottom: 'var(--space-2)' }}>Linha do tempo</h3>
                {d.linha_tempo.length === 0 ? (
                  <p className="o-muted" style={{ margin: 0 }}>Sem eventos registrados.</p>
                ) : (
                  <ol style={{ listStyle: 'none', margin: 0, padding: 0, borderLeft: '2px solid var(--o-border-strong)' }}>
                    {[...d.linha_tempo].sort((a, b) => a.em.localeCompare(b.em)).map((e, i) => (
                      <li key={`${e.em}-${i}`} style={{ position: 'relative', padding: '0 0 var(--space-3) var(--space-4)' }}>
                        <span aria-hidden="true" style={{ position: 'absolute', left: -6, top: 4, width: 10, height: 10, borderRadius: 'var(--radius-sm)', background: 'var(--o-info)' }} />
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
