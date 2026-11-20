import { useSyncExternalStore } from 'react';
import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';

/**
 * Toast acessível único (substitui window.alert). Duas regiões vivas sempre montadas:
 * "polite" (role=status) para sucesso/informação e "assertive" (role=alert) para erro.
 * Uso fora de componentes: `toast.error('...')`, `toast.success('...')`, `toast('...')`.
 * Monte <ToastRegion /> uma vez (main.tsx).
 */
export type ToastKind = 'success' | 'error' | 'info';
interface ToastItem { id: number; kind: ToastKind; text: string }

let items: ToastItem[] = [];
let seq = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const snapshot = () => items;

const ERROR_RE = /erro|não foi possível|falha|inválid|obrigat|digite|informe|escolha|não entregue|não é aceito|não pode/i;
const SUCCESS_RE = /sucesso|conclu[íi]d|copiad|entregue|salv|atualizad/i;

function dismiss(id: number) {
  items = items.filter((t) => t.id !== id);
  emit();
}

function push(text: string, kind: ToastKind): void {
  const clean = String(text ?? '').trim();
  if (!clean) return;
  const id = ++seq;
  // Mesma mensagem repetida não empilha
  items = [...items.filter((t) => !(t.text === clean && t.kind === kind)), { id, kind, text: clean }].slice(-4);
  emit();
  setTimeout(() => dismiss(id), kind === 'error' ? 10_000 : 6_000);
}

/** `kind` omitido: deduzido do texto (erro / sucesso / informação). */
export function toast(text: string, kind?: ToastKind): void {
  push(text, kind ?? (ERROR_RE.test(text) ? 'error' : SUCCESS_RE.test(text) ? 'success' : 'info'));
}
toast.error = (text: string) => push(text, 'error');
toast.success = (text: string) => push(text, 'success');
toast.info = (text: string) => push(text, 'info');

const ICON = { success: CheckCircle2, error: AlertTriangle, info: Info } as const;
const COLOR = { success: 'var(--accent-green)', error: 'var(--accent-rose)', info: 'var(--accent-cyan)' } as const;

function Item({ t }: { t: ToastItem }) {
  const Icon = ICON[t.kind];
  return (
    <div
      className="gfb-toast"
      style={{ borderColor: COLOR[t.kind] }}
    >
      <Icon size={16} color={COLOR[t.kind]} aria-hidden="true" style={{ flex: '0 0 auto', marginTop: 2 }} />
      <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{t.text}</span>
      <button type="button" className="gfb-toast__close" aria-label="Dispensar aviso" onClick={() => dismiss(t.id)}>
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}

export function ToastRegion(): React.JSX.Element {
  const list = useSyncExternalStore(subscribe, snapshot, snapshot);
  const errors = list.filter((t) => t.kind === 'error');
  const others = list.filter((t) => t.kind !== 'error');
  return (
    <div className="gfb-toast-region">
      <div role="status" aria-live="polite" aria-atomic="false" className="gfb-toast-stack">
        {others.map((t) => <Item key={t.id} t={t} />)}
      </div>
      <div role="alert" aria-live="assertive" aria-atomic="false" className="gfb-toast-stack">
        {errors.map((t) => <Item key={t.id} t={t} />)}
      </div>
    </div>
  );
}
