import { ArrowDownRight, ArrowRight, ArrowUpRight, Minus } from 'lucide-react';
import type { Variacao } from '../organic.types';
import { fmtVariacao } from './format';
import { InfoTip } from './InfoTip';

/** Arrow + sign + text, never color-only. */
export function VarTag(p: { variacao: Variacao | null; positiveIsGood?: boolean; neutral?: boolean; comparadoCom?: string | null; motivo?: string | null }) {
  const { texto, direcao } = fmtVariacao(p.variacao);
  const positiveIsGood = p.positiveIsGood ?? true;
  if (direcao === 'none') {
    return (
      <span className="o-var o-var--none">
        <Minus size={12} aria-hidden="true" />
        {texto}
        {p.motivo && <span className="o-var-cmp" style={{ whiteSpace: 'normal' }} title={p.motivo}>: {p.motivo}</span>}
      </span>
    );
  }
  let tone = 'neutral';
  if (!p.neutral && direcao !== 'flat') {
    const good = direcao === 'up' ? positiveIsGood : !positiveIsGood;
    tone = good ? 'good' : 'bad';
  }
  const Icon = direcao === 'up' ? ArrowUpRight : direcao === 'down' ? ArrowDownRight : ArrowRight;
  const dirWord = direcao === 'up' ? 'aumento' : direcao === 'down' ? 'queda' : 'estável';
  return (
    <span className={`o-var o-var--${tone}`}>
      <Icon size={13} aria-hidden="true" />
      <span className="o-sr-only">{dirWord}: </span>
      <span className="o-num">{texto}</span>
      {p.comparadoCom && <span className="o-var-cmp">vs {p.comparadoCom}</span>}
    </span>
  );
}

export function KpiCard(p: {
  label: string; tooltip: string; value: string; variacao?: Variacao | null; positiveIsGood?: boolean;
  neutral?: boolean; comparadoCom?: string | null; motivo?: string | null; sub?: React.ReactNode; badge?: React.ReactNode;
}) {
  return (
    <div className="o-kpi">
      <div className="o-kpi-head">
        <span className="o-label">{p.label}</span>
        <InfoTip text={p.tooltip} label={`O que é ${p.label}?`} />
      </div>
      <div className="o-kpi-value">{p.value}</div>
      {p.variacao !== undefined && (
        <VarTag variacao={p.variacao} positiveIsGood={p.positiveIsGood} neutral={p.neutral} comparadoCom={p.comparadoCom} motivo={p.motivo} />
      )}
      {p.sub !== undefined && <div className="o-kpi-sub">{p.sub}</div>}
      {p.badge !== undefined && <div className="o-row">{p.badge}</div>}
    </div>
  );
}
