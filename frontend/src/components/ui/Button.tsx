import { forwardRef } from 'react';
import { Loader2 } from 'lucide-react';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  /** primary: ação principal da tela; secondary (padrão): demais ações; ghost: ação discreta ou só ícone; danger: ação destrutiva. */
  variant?: ButtonVariant;
  /** md (padrão, 34px) ou sm (28px, para tabelas, cartões e barras compactas). */
  size?: ButtonSize;
  /** Mostra o spinner, desabilita o botão e marca aria-busy. O texto continua o que vier em children. */
  loading?: boolean;
  /** Botão quadrado só com ícone (dê um aria-label). */
  iconOnly?: boolean;
  /** Ocupa a largura do contêiner. */
  block?: boolean;
}

/**
 * Botão único do app (UI-2). Usa as classes .o-btn do index.css, as mesmas do orgânico e do tráfego.
 * Não define `type`: sem a prop, vale o padrão do HTML (submit dentro de <form>), como no <button> nativo.
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', loading = false, iconOnly = false, block = false, className, disabled, children, ...rest },
  ref,
) {
  const cls = [
    'o-btn',
    variant !== 'secondary' ? `o-btn--${variant}` : '',
    size === 'sm' ? 'o-btn--sm' : '',
    iconOnly ? 'o-btn--icon' : '',
    block ? 'o-btn--block' : '',
    className ?? '',
  ].filter(Boolean).join(' ');
  return (
    <button ref={ref} className={cls} disabled={disabled || loading} aria-busy={loading || undefined} {...rest}>
      {loading && <Loader2 size={size === 'sm' ? 14 : 16} className="animate-spin" aria-hidden="true" />}
      {children}
    </button>
  );
});
