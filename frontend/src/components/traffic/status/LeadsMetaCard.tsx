import { AlertTriangle } from 'lucide-react';
import { Card } from '../../organic/ui/Card';
import { InfoTip } from '../../organic/ui/InfoTip';
import { DataGate } from '../../organic/ui/StateViews';
import { DASH, fmtDateTimeBRT, fmtInt, fmtRelative } from '../../organic/ui/format';
import { META_EVENT_LABEL } from '../leads/stages';
import type { LeadsMetaStatusResponse, MetaEventName } from '../traffic.types';
import { useTrafficApi } from '../ui/api';

const EVENTOS: readonly MetaEventName[] = ['Contact', 'QualifiedLead', 'Purchase', 'DisqualifiedLead'];
const DL: React.CSSProperties = { margin: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 150px), 1fr))', gap: 'var(--o-s3)' };

function Dado(p: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
      <dt className="o-label">{p.label}</dt>
      <dd style={{ margin: 0, overflowWrap: 'anywhere' }}>{p.children}</dd>
    </div>
  );
}

export function LeadsMetaCard() {
  const state = useTrafficApi<LeadsMetaStatusResponse>('leads-meta-status', undefined, { withPeriod: false });
  return (
    <Card
      title={<>Retorno para a Meta <InfoTip label="O que é o retorno para a Meta?" text="Quando você muda a etapa de um lead, o painel avisa a Meta (Contato, Lead qualificado, Compra...). Aqui você vê o que já foi enviado nos últimos 7 dias, o que está na fila e o que deu erro." /></>}
    >
      <DataGate<LeadsMetaStatusResponse> state={state}>
        {(d) => (
          <div className="o-stack" style={{ gap: 'var(--o-s3)' }}>
            {!d.dataset_id && (
              <p className="o-small" style={{ margin: 0, color: 'var(--o-warn)' }}>
                <AlertTriangle size={14} aria-hidden="true" /> A classificação dos leads não está indo para a Meta. Escolha o conjunto de dados em Configurações.
              </p>
            )}
            <dl style={DL}>
              <Dado label="Conjunto de dados"><span className="o-num">{d.dataset_id ?? 'Não configurado'}</span></Dado>
              <Dado label="Último envio">{d.ultimo_envio ? <>{fmtDateTimeBRT(d.ultimo_envio)} <span className="o-xs o-muted">({fmtRelative(d.ultimo_envio)})</span></> : DASH}</Dado>
              <Dado label="Pendentes"><span className="o-num">{fmtInt(d.pendentes)}</span></Dado>
              {(d.aguardando_valor ?? 0) > 0 && (
                <Dado label="Vendas aguardando valor"><span className="o-num" title="A compra só vai para a Meta quando o valor da venda for informado no lead.">{fmtInt(d.aguardando_valor)}</span></Dado>
              )}
              <Dado label="Com erro"><span className="o-num" style={{ color: d.erros > 0 ? 'var(--o-neg)' : undefined }}>{fmtInt(d.erros)}</span></Dado>
            </dl>
            <div>
              <span className="o-label">Enviados nos últimos 7 dias</span>
              <dl style={{ ...DL, marginTop: 6 }}>
                {EVENTOS.map((e) => <Dado key={e} label={META_EVENT_LABEL[e]}><span className="o-num">{fmtInt(d.enviados_7d[e] ?? 0)}</span></Dado>)}
              </dl>
            </div>
            {d.ultimos_erros.length > 0 && (
              <div>
                <span className="o-label">Últimos erros</span>
                <ul className="o-small" style={{ margin: '6px 0 0', paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' }}>
                  {d.ultimos_erros.map((x, i) => (
                    <li key={`${x.lead_id}-${x.em}-${i}`} style={{ overflowWrap: 'anywhere' }}>
                      <strong>{x.lead_nome ?? 'Lead sem nome'}</strong> ({META_EVENT_LABEL[x.evento]}): {x.erro}{' '}
                      <span className="o-muted">{fmtRelative(x.em)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </DataGate>
    </Card>
  );
}

export default LeadsMetaCard;
