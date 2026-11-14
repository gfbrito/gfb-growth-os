import type { LeadStage } from '../traffic.types';
import { STAGE_LABEL, STAGE_TONE } from './stages';

/** Etiqueta colorida da etapa do lead. O texto sempre aparece (a cor nunca é a única pista). */
export function StageBadge(props: { etapa: LeadStage; size?: 'sm' | 'md' }): React.JSX.Element {
  const tone = STAGE_TONE[props.etapa];
  return (
    <span
      className={`t-stage-badge t-stage-badge--${props.size ?? 'md'}`}
      style={{ color: tone.fg, background: tone.bg }}
      data-etapa={props.etapa}
    >
      <span className="t-stage-dot" aria-hidden="true" />
      {STAGE_LABEL[props.etapa]}
    </span>
  );
}
