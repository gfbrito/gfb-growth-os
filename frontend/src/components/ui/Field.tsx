import { cloneElement, isValidElement, useId } from 'react';

type ControlProps = { id?: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean };
const CONTROLS = new Set(['input', 'select', 'textarea']);

/**
 * Campo de formulário com label associado (UI-2): <label htmlFor> + controle + dica/erro ligados por aria-describedby.
 * O controle (input, select, textarea) herda o estilo único de campo do index.css; use className="gfb-input" para
 * ocupar a largura toda.
 *
 *   <Field label="Nome"><input className="gfb-input" value={v} onChange={...} /></Field>
 */
export function Field({ label, hint, error, children, className, style }: {
  label: React.ReactNode;
  hint?: React.ReactNode;
  error?: React.ReactNode;
  /** O controle. input/select/textarea ou um componente que repasse id e aria-describedby ao campo. */
  children: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
}): React.JSX.Element {
  const autoId = useId();
  // Só injeta id em controle nativo ou em componente (que repasse o id); um <div> de agrupamento fica como está.
  const child = isValidElement<ControlProps>(children) && (typeof children.type !== 'string' || CONTROLS.has(children.type)) ? children : null;
  const id = child?.props.id ?? autoId;
  const labelFor = child ? id : undefined;
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [child?.props['aria-describedby'], hintId, errorId].filter(Boolean).join(' ') || undefined;
  return (
    <div className={className ? `gfb-field ${className}` : 'gfb-field'} style={style}>
      <label htmlFor={labelFor} className="gfb-field__label">{label}</label>
      {child ? cloneElement(child, { id, 'aria-describedby': describedBy, ...(error ? { 'aria-invalid': true } : {}) }) : children}
      {hint && <p id={hintId} className="gfb-field__hint">{hint}</p>}
      {error && <p id={errorId} className="gfb-field__error" role="alert">{error}</p>}
    </div>
  );
}
