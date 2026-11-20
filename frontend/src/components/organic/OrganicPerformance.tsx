import { CheckCircle2, AlertTriangle, Clock } from 'lucide-react';
import type { DesempenhoResponse, SemanaDTO } from './organic.types';
import { useOrganicApi } from './ui/api';
import { Card } from './ui/Card';
import { DataGate, EmptyState } from './ui/StateViews';
import { KpiCard } from './ui/KpiCard';
import { kpiLabel } from './ui/glossary';
import { fmtDec, fmtInt, fmtPct, fmtDayMonth, DASH } from './ui/format';
import { BestTimeHeatmap } from './features/BestTimeHeatmap';
import { ScrollTable } from './OrganicReelsStories';

type MetaKey = 'feed' | 'reels' | 'carrossel' | 'stories';
const METAS: Array<{ key: MetaKey; label: string }> = [
  { key: 'feed', label: 'Feed' },
  { key: 'reels', label: 'Reels' },
  { key: 'carrossel', label: 'Carrossel' },
  { key: 'stories', label: 'Stories' },
];

function plural(n: number, um: string, varios: string): string {
  return n === 1 ? um : varios;
}

function MetaCell({ feito, meta, emAndamento }: { feito: number | null; meta: number; emAndamento: boolean }) {
  if (feito == null) {
    return <span className="o-muted" title="Sem histórico de stories nesta semana">{DASH}</span>;
  }
  if (meta <= 0) {
    return <span style={{ color: 'var(--o-text-2)' }}>{fmtInt(feito)} <span className="o-muted">(sem meta)</span></span>;
  }
  const atingiu = feito >= meta;
  const faltam = Math.max(0, Math.ceil(meta - feito));
  const pct = Math.min(100, (feito / meta) * 100);
  const ui = atingiu
    ? { color: 'var(--o-pos)', Icon: CheckCircle2, texto: 'meta atingida' }
    : emAndamento
    ? { color: 'var(--o-info)', Icon: Clock, texto: `faltam ${fmtInt(faltam)}` }
    : { color: 'var(--o-warn)', Icon: AlertTriangle, texto: `faltaram ${fmtInt(faltam)}` };
  return (
    <div style={{ minWidth: 92 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-1)', color: 'var(--o-text)', fontWeight: 600 }}>
        <ui.Icon size={14} color={ui.color} aria-hidden="true" />
        {fmtInt(feito)} / {fmtDec(meta, Number.isInteger(meta) ? 0 : 1)}
      </div>
      <div aria-hidden="true" style={{ height: 4, borderRadius: 2, background: 'var(--o-card-inset)', margin: '4px 0 2px', overflow: 'hidden' }}>
        <div style={{ width: `${pct}%`, height: '100%', background: ui.color }} />
      </div>
      <div style={{ fontSize: 'var(--fs-xs)', color: ui.color }}>{ui.texto}</div>
    </div>
  );
}

function StatusSemana({ s }: { s: SemanaDTO }) {
  if (s.cumpriu === true) {
    return <span className="o-badge o-badge--pos"><CheckCircle2 size={14} aria-hidden="true" /> No alvo</span>;
  }
  if (s.cumpriu === false) {
    return <span className="o-badge o-badge--warn"><AlertTriangle size={14} aria-hidden="true" /> Abaixo da meta</span>;
  }
  if (s.emAndamento) {
    return <span className="o-badge o-badge--info"><Clock size={14} aria-hidden="true" /> Em andamento</span>;
  }
  return <span className="o-badge">Sem histórico de stories</span>;
}

export function OrganicPerformance() {
  const state = useOrganicApi<DesempenhoResponse>('desempenho');
  const segLbl = kpiLabel('seguidoresPorMilConta');
  const toqLbl = kpiLabel('toquesPerfilPorMilConta');
  const acimaLbl = kpiLabel('postsAcimaDoNormal');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--o-s5)', minWidth: 0, maxWidth: '100%' }}>
      <DataGate state={state} loadingVariant="kpis">
        {(d) => {
          const pan = d.postsAcimaDoNormal;
          const metodoNota = d.conversaoPerfil.metodoAlcance === 'unico'
            ? 'Base: contas alcançadas (cada conta conta uma vez).'
            : 'Base: alcance diário somado (a mesma conta pode contar em mais de um dia).';
          const { cumpridas, completas } = d.resumoSemanas;
          const m = d.metasSemanais;
          return (
            <>
              <div className="o-grid">
                <KpiCard
                  label={acimaLbl.label}
                  tooltip={acimaLbl.tooltip}
                  value={fmtPct(pan.pct, 1)}
                  sub={
                    <>
                      {fmtInt(pan.acima)} de {fmtInt(pan.n)} {plural(pan.n, 'post elegível', 'posts elegíveis')}.{' '}
                      {pan.nReferencia >= 5
                        ? `Referência: mediana de ${fmtDec(pan.medianaReferencia, 1)} por mil em ${fmtInt(pan.nReferencia)} posts (${fmtDayMonth(pan.janelaReferencia.de)} a ${fmtDayMonth(pan.janelaReferencia.ate)}).`
                        : `Poucos posts de referência (${fmtInt(pan.nReferencia)}) entre ${fmtDayMonth(pan.janelaReferencia.de)} e ${fmtDayMonth(pan.janelaReferencia.ate)}; são necessários 5.`}
                    </>
                  }
                />
                <KpiCard label={segLbl.label} tooltip={segLbl.tooltip} value={fmtDec(d.conversaoPerfil.seguidoresPorMil, 1)} sub={metodoNota} />
                <KpiCard label={toqLbl.label} tooltip={toqLbl.tooltip} value={fmtDec(d.conversaoPerfil.toquesPerfilPorMil, 1)} sub={metodoNota} />
              </div>

              <Card
                title="Metas semanais de publicação"
                subtitle={`Meta por semana: ${fmtInt(m.feed)} feed · ${fmtInt(m.reels)} reels · ${fmtInt(m.carrossel)} ${plural(m.carrossel, 'carrossel', 'carrosséis')} · ${fmtDec(m.storiesPorDia, Number.isInteger(m.storiesPorDia) ? 0 : 1)} stories por dia. Últimas 4 semanas (segunda a domingo), independentes do período selecionado.`}
                badge={
                  completas > 0
                    ? <span className={`o-badge ${cumpridas === completas ? 'o-badge--pos' : 'o-badge--info'}`}>
                        {cumpridas} de {completas} {plural(completas, 'semana completa', 'semanas completas')} no alvo
                      </span>
                    : undefined
                }
              >
                {d.semanas.length === 0 ? (
                  <EmptyState title="Sem semanas para mostrar" description="As metas aparecem depois da primeira sincronização." />
                ) : (
                  <>
                    <ScrollTable label="Metas semanais">
                      <table className="o-table">
                        <thead>
                          <tr>
                            <th scope="col">Semana</th>
                            {METAS.map((c) => <th key={c.key} scope="col">{c.label}</th>)}
                            <th scope="col">Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {d.semanas.map((s) => (
                            <tr key={s.inicio}>
                              <th scope="row" style={{ textAlign: 'left', fontWeight: 600, whiteSpace: 'normal', textTransform: 'none', letterSpacing: 'normal', fontSize: 'var(--fs-sm)', minWidth: 120 }}>
                                <div style={{ color: 'var(--o-text)' }}>{s.rotulo}</div>
                                <div className="o-muted" style={{ fontSize: 'var(--fs-xs)', fontWeight: 400 }}>
                                  {fmtDayMonth(s.inicio)} a {fmtDayMonth(s.fim)}
                                  {s.emAndamento ? ` · ${s.diasDecorridos} de 7 dias; meta proporcional` : ''}
                                </div>
                              </th>
                              {METAS.map((c) => (
                                <td key={c.key}>
                                  <MetaCell feito={s.feitos[c.key]} meta={s.metas[c.key]} emAndamento={s.emAndamento} />
                                </td>
                              ))}
                              <td><StatusSemana s={s} /></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </ScrollTable>
                    <p className="o-muted" style={{ margin: 'var(--space-2) 0 0', fontSize: 'var(--fs-sm)' }}>
                      {completas > 0
                        ? `${cumpridas} de ${completas} ${plural(completas, 'semana completa', 'semanas completas')} no alvo.`
                        : 'Nenhuma semana completa no histórico ainda.'}
                    </p>
                  </>
                )}
              </Card>
            </>
          );
        }}
      </DataGate>

      <div style={{ width: 0, minWidth: '100%' }}>
        <BestTimeHeatmap />
      </div>
    </div>
  );
}

export default OrganicPerformance;
