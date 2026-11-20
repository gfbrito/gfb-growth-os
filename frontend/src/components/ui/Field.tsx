import { cloneElement, isValidElement, useId } from 'react';

type ControlProps = { id?: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean };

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
  children: React.ReactElement<ControlProps>;
  className?: string;
  style?: React.CSSProperties;
}): React.JSX.Element {
  const autoId = useId();
  const child = isValidElement(children) ? children : null;
  const id = child?.props.id ?? autoId;
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [child?.props['aria-describedby'], hintId, errorId].filter(Boolean).join(' ') || undefined;
  return (
    <div className={className ? `gfb-field ${className}` : 'gfb-field'} style={style}>
      <label htmlFor={id} className="gfb-field__label">{label}</label>
      {child ? cloneElement(child, { id, 'aria-describedby': describedBy, ...(error ? { 'aria-invalid': true } : {}) }) : children}
      {hint && <p id={hintId} className="gfb-field__hint">{hint}</p>}
      {error && <p id={errorId} className="gfb-field__error" role="alert">{error}</p>}
    </div>
  );
}
