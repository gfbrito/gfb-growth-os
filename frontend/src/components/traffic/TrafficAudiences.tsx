import { useMemo, useState } from 'react';
import { Card } from '../organic/ui/Card';
import { ChipGroup } from '../organic/ui/ChipGroup';
import { InfoTip } from '../organic/ui/InfoTip';
import { CHART_COLORS } from '../organic/ui/charts';
import { DataGate, EmptyState } from '../organic/ui/StateViews';
import { DASH, fmtDateTimeBRT, fmtInt, fmtPct } from '../organic/ui/format';
import type { PublicoLinha, PublicosResponse, Recorte, ResultadoInfo } from './traffic.types';
import { fmtMoney, useTraffic, useTrafficApi } from './ui/api';

const RECORTES: Array<{ value: Recorte; label: string }> = [
  { value: 'estado', label: 'Estado' },
  { value: 'posicionamento', label: 'Posicionamento' },
  { value: 'idade_genero', label: 'Idade e gênero' },
];

const COR_INV = CHART_COLORS.primary;
const COR_RES = CHART_COLORS.negative;

/** Pair of horizontal bars: share of spend vs share of results. Values are percentages (0–100). */
function BarPair(p: { inv: number; res: number | null; max: number; label: string; resLabel: string }) {
  const w = (v: number) => (p.max > 0 ? `${Math.max(0, Math.min(100, (v / p.max) * 100))}%` : '0%');
  return (
    <div role="img" aria-label={`${p.label}: ${fmtPct(p.inv)} do investimento e ${p.res === null ? 'sem dado de' : fmtPct(p.res) + ' dos'} ${p.resLabel.toLowerCase()}`}>
      <div aria-hidden="true" style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) 52px', gap: '3px 8px', alignItems: 'center' }}>
        <div className="o-bar-track" style={{ height: 8 }}><div style={{ width: w(p.inv), height: '100%', background: COR_INV }} /></div>
        <span className="o-xs o-num" style={{ textAlign: 'right' }}>{fmtPct(p.inv)}</span>
        <div className="o-bar-track" style={{ height: 8 }}>
          {p.res !== null && <div style={{ width: w(p.res), height: '100%', background: COR_RES, backgroundImage: 'repeating-linear-gradient(135deg, rgba(0,0,0,.18) 0 3px, transparent 3px 6px)' }} />}
        </div>
        <span className="o-xs o-num" style={{ textAlign: 'right' }}>{p.res === null ? DASH : fmtPct(p.res)}</span>
      </div>
    </div>
  );
}

function Legenda({ r }: { r: ResultadoInfo }) {
  return (
    <div className="o-legend" aria-hidden="true">
      <span><span className="o-legend-swatch" style={{ background: COR_INV }} />% do investimento</span>
      <span>
        <span className="o-legend-swatch" style={{ background: COR_RES, backgroundImage: 'repeating-linear-gradient(135deg, rgba(0,0,0,.18) 0 3px, transparent 3px 6px)' }} />
        % dos {r.label.toLowerCase()}
      </span>
    </div>
  );
}

/** Efficiency hint vs the account average cost — derived from the same rows, never color-only. */
function Eficiencia({ l }: { l: PublicoLinha }) {
  if (l.pct_resultados === null || l.pct_investimento < 1) return null;
  const diff = l.pct_resultados - l.pct_investimento;
  if (Math.abs(diff) < 3) return null;
  return diff > 0
    ? <span className="o-badge o-badge--pos">rende acima da média</span>
    : <span className="o-badge o-badge--warn">rende abaixo da média</span>;
}

function BarList({ linhas, r, max }: { linhas: PublicoLinha[]; r: ResultadoInfo; max: number }) {
  return (
    <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
      {linhas.map((l) => (
        <li key={l.chave}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-2)', flexWrap: 'wrap', marginBottom: 'var(--space-1)' }}>
            <span style={{ color: 'var(--o-text)', fontWeight: 600 }}>{l.label}</span>
            <Eficiencia l={l} />
          </div>
          <BarPair inv={l.pct_investimento} res={l.pct_resultados} max={max} label={l.label} resLabel={r.label} />
        </li>
      ))}
    </ul>
  );
}

interface Agg { investimento: number; resultados: number; impressoes: number; cliquesPond: number; ctrValido: boolean; }
function agg(ls: PublicoLinha[]): Agg {
  let investimento = 0, resultados = 0, impressoes = 0, cliquesPond = 0, ctrValido = true;
  for (const l of ls) {
    investimento += l.investimento; resultados += l.resultados; impressoes += l.impressoes;
    if (l.ctr === null) ctrValido = false; else cliquesPond += l.ctr * l.impressoes;
  }
  return { investimento, resultados, impressoes, cliquesPond, ctrValido };
}

function MetricCells({ l, moeda }: { l: { investimento: number; resultados: number; custo: number | null; impressoes: number; ctr: number | null }; moeda: string }) {
  return (
    <>
      <td className="o-r o-num">{fmtMoney(l.investimento, moeda)}</td>
      <td className="o-r o-num">{fmtInt(l.resultados)}</td>
      <td className="o-r o-num">{fmtMoney(l.custo, moeda)}</td>
      <td className="o-r o-num">{fmtInt(l.impressoes)}</td>
      <td className="o-r o-num">{fmtPct(l.ctr, 2)}</td>
    </>
  );
}

function TableHead({ r, first }: { r: ResultadoInfo; first: string }) {
  return (
    <thead>
      <tr>
        <th scope="col">{first}</th>
        <th scope="col" className="o-r">Investimento</th>
        <th scope="col" className="o-r">{r.label}</th>
        <th scope="col" className="o-r">{r.custo_label}</th>
        <th scope="col" className="o-r">Impressões</th>
        <th scope="col" className="o-r">CTR</th>
        <th scope="col" className="o-r">% invest.</th>
        <th scope="col" className="o-r">% {r.label.toLowerCase()}</th>
      </tr>
    </thead>
  );
}

// ---- idade_genero grouping ----
const GENERO: Array<{ re: RegExp; key: string; label: string }> = [
  { re: /\b(female|mulher(es)?|feminino|f)\b/i, key: 'f', label: 'Mulheres' },
  { re: /\b(male|hom(em|ens)|masculino|m)\b/i, key: 'm', label: 'Homens' },
  { re: /\b(unknown|desconhecido|indefinido|n[aã]o informado|outros?)\b/i, key: 'u', label: 'Não informado' },
];
const IDADE_RE = /(\d{2}\s*[-–]\s*\d{2}|\d{2}\s*\+)/;

function parseIdadeGenero(l: PublicoLinha): { idade: string; genero: string; generoKey: string } | null {
  for (const src of [l.chave, l.label]) {
    const m = IDADE_RE.exec(src);
    const rest = m ? src.replace(m[0], ' ') : src;
    const g = GENERO.find((x) => x.re.test(rest.replace(/[|:/_·,]/g, ' ')));
    if (m && g) return { idade: m[1].replace(/\s/g, '').replace('-', '–'), genero: g.label, generoKey: g.key };
    if (!m && /unknown|desconhecid/i.test(src) && g) return { idade: 'Idade não informada', genero: g.label, generoKey: g.key };
  }
  return null;
}

function IdadeGenero({ d, moeda, max }: { d: PublicosResponse; moeda: string; max: number }) {
  const r = d.resultado;
  const grupos = useMemo(() => {
    const map = new Map<string, Array<{ l: PublicoLinha; genero: string; generoKey: string }>>();
    for (const l of d.linhas) {
      const p = parseIdadeGenero(l);
      if (!p) return null; // unknown key format → flat view
      const arr = map.get(p.idade) ?? [];
      arr.push({ l, genero: p.genero, generoKey: p.generoKey });
      map.set(p.idade, arr);
    }
    return [...map.entries()]
      .sort(([a], [b]) => (parseInt(a, 10) || 999) - (parseInt(b, 10) || 999))
      .map(([idade, itens]) => ({ idade, itens: itens.sort((a, b) => a.generoKey.localeCompare(b.generoKey)) }));
  }, [d.linhas]);

  if (!grupos) return <Flat d={d} moeda={moeda} max={max} first="Idade e gênero" />;

  const subtotal = (itens: Array<{ l: PublicoLinha }>) => {
    const a = agg(itens.map((i) => i.l));
    const pctInv = itens.reduce((s, i) => s + i.l.pct_investimento, 0);
    const pctRes = itens.some((i) => i.l.pct_resultados === null) ? null : itens.reduce((s, i) => s + (i.l.pct_resultados ?? 0), 0);
    return {
      ...a,
      custo: a.resultados > 0 ? a.investimento / a.resultados : null,
      ctr: a.ctrValido && a.impressoes > 0 ? a.cliquesPond / a.impressoes : null,
      pctInv, pctRes,
    };
  };
  const maxGrupo = Math.max(0, ...grupos.map((g) => { const s = subtotal(g.itens); return Math.max(s.pctInv, s.pctRes ?? 0); }));

  return (
    <div className="o-stack" style={{ gap: 'var(--o-s4)' }}>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 300px), 1fr))', gap: 'var(--o-s4)' }}>
        {grupos.map((g) => {
          const s = subtotal(g.itens);
          return (
            <li key={g.idade} style={{ border: '1px solid var(--o-border)', borderRadius: 'var(--o-r-card)', padding: 'var(--space-3)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-2)' }}>
                <strong>{g.idade}</strong>
                <span className="o-xs o-muted o-num">{fmtMoney(s.investimento, moeda)} · {fmtInt(s.resultados)} {r.label.toLowerCase()}</span>
              </div>
              <BarPair inv={s.pctInv} res={s.pctRes} max={maxGrupo} label={`${g.idade}, total`} resLabel={r.label} />
              {g.itens.map((i) => (
                <div key={i.l.chave} style={{ paddingLeft: 10, borderLeft: '2px solid var(--o-border)' }}>
                  <div className="o-xs o-muted" style={{ marginBottom: 2 }}>{i.genero}</div>
                  <BarPair inv={i.l.pct_investimento} res={i.l.pct_resultados} max={maxGrupo} label={`${g.idade}, ${i.genero}`} resLabel={r.label} />
                </div>
              ))}
            </li>
          );
        })}
      </ul>
      <div className="o-table-wrap" role="region" aria-label="Tabela por idade e gênero" tabIndex={0}>
        <table className="o-table">
          <TableHead r={r} first="Idade / gênero" />
          <tbody>
            {grupos.map((g) => {
              const s = subtotal(g.itens);
              return [
                <tr key={`${g.idade}-t`} style={{ background: 'var(--o-card-inset)' }}>
                  <th scope="rowgroup" style={{ textTransform: 'none', fontSize: 'var(--fs-sm)', color: 'var(--o-text)' }}>{g.idade}</th>
                  <MetricCells l={{ investimento: s.investimento, resultados: s.resultados, custo: s.custo, impressoes: s.impressoes, ctr: s.ctr }} moeda={moeda} />
                  <td className="o-r o-num">{fmtPct(s.pctInv)}</td>
                  <td className="o-r o-num">{fmtPct(s.pctRes)}</td>
                </tr>,
                ...g.itens.map((i) => (
                  <tr key={i.l.chave}>
                    <th scope="row" style={{ textTransform: 'none', fontWeight: 400, fontSize: 'var(--fs-sm)', paddingLeft: 22 }}>{i.genero}</th>
                    <MetricCells l={i.l} moeda={moeda} />
                    <td className="o-r o-num">{fmtPct(i.l.pct_investimento)}</td>
                    <td className="o-r o-num">{fmtPct(i.l.pct_resultados)}</td>
                  </tr>
                )),
              ];
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Flat({ d, moeda, max, first }: { d: PublicosResponse; moeda: string; max: number; first: string }) {
  const r = d.resultado;
  return (
    <div className="o-stack" style={{ gap: 'var(--o-s4)' }}>
      <BarList linhas={d.linhas} r={r} max={max} />
      <div className="o-table-wrap" role="region" aria-label={`Tabela por ${first.toLowerCase()}`} tabIndex={0}>
        <table className="o-table">
          <TableHead r={r} first={first} />
          <tbody>
            {d.linhas.map((l) => (
              <tr key={l.chave}>
                <th scope="row" style={{ textTransform: 'none', letterSpacing: 0, fontWeight: 600, fontSize: 'var(--fs-sm)', color: 'var(--o-text)', whiteSpace: 'normal' }}>{l.label}</th>
                <MetricCells l={l} moeda={moeda} />
                <td className="o-r o-num">{fmtPct(l.pct_investimento)}</td>
                <td className="o-r o-num">{fmtPct(l.pct_resultados)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function TrafficAudiences() {
  const ctx = useTraffic();
  const [recorte, setRecorte] = useState<Recorte>('estado');
  const state = useTrafficApi<PublicosResponse>('publicos', { recorte });
  const recLabel = RECORTES.find((x) => x.value === recorte)?.label ?? '';

  return (
    <div className="o-stack" style={{ gap: 'var(--o-s4)' }}>
      <div className="o-row">
        <span className="o-label">Ver por</span>
        <ChipGroup<Recorte> ariaLabel="Recorte de público" options={RECORTES} value={recorte} onChange={setRecorte} />
      </div>
      <DataGate<PublicosResponse>
        state={state}
        loadingVariant="chart"
        isEmpty={(d) => d.linhas.length === 0}
        empty={<EmptyState title="Sem dados de público no período" description="A Meta não retornou investimento para este recorte no período escolhido." />}
      >
        {(d) => {
          const r = d.resultado;
          const linhas = [...d.linhas].sort((a, b) => b.investimento - a.investimento);
          const dd = { ...d, linhas };
          const max = Math.max(0, ...linhas.map((l) => Math.max(l.pct_investimento, l.pct_resultados ?? 0)));
          const tot = agg(linhas);
          const custoMedio = tot.resultados > 0 ? tot.investimento / tot.resultados : null;
          return (
            <Card
              title={
                <>
                  Investimento e {r.label.toLowerCase()} por {recLabel.toLowerCase()}
                  <InfoTip
                    label="Como ler este gráfico"
                    text={`Para cada ${recLabel.toLowerCase()}, a barra azul é a parte do investimento total gasta ali e a barra laranja listrada é a parte dos ${r.label.toLowerCase()} que veio dali. Quando a laranja é maior que a azul, esse público traz ${r.label.toLowerCase()} mais barato que a média da conta (${r.custo_label} = investimento ÷ ${r.label.toLowerCase()}). CTR = cliques no link ÷ impressões.`}
                  />
                </>
              }
              subtitle={`${d.periodo.label} · ${r.custo_label} médio da conta neste recorte: ${fmtMoney(custoMedio, ctx.moeda)}`}
              actions={<Legenda r={r} />}
            >
              {recorte === 'idade_genero'
                ? <IdadeGenero d={dd} moeda={ctx.moeda} max={max} />
                : <Flat d={dd} moeda={ctx.moeda} max={max} first={recLabel} />}
              <p className="o-muted o-small" style={{ margin: 0 }}>
                {d.nota}
                {d.atualizado_em ? ` Dados da Meta de ${fmtDateTimeBRT(d.atualizado_em)} (horário de Brasília).` : ''}
                {r.auto && r.motivo ? ` ${r.motivo}` : ''}
              </p>
            </Card>
          );
        }}
      </DataGate>
    </div>
  );
}

export default TrafficAudiences;
