import { useId, useState, useSyncExternalStore } from 'react';
import { Modal } from '../organic/ui/Modal';

/**
 * Confirmação e pergunta acessíveis (substituem window.confirm e window.prompt).
 * Usam o Modal compartilhado (role=dialog, foco preso, Esc cancela, devolve o foco).
 * Uso: `if (!(await confirmDialog({ title: 'Excluir lead?', message: '...', tone: 'danger' }))) return;`
 * Monte <DialogHost /> uma vez (main.tsx).
 */
export interface ConfirmOptions {
  title: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'default' | 'danger';
}
export interface PromptOptions {
  title: string;
  label: string;
  message?: string;
  confirmLabel?: string;
  required?: boolean;
  initialValue?: string;
}

type Pending =
  | { kind: 'confirm'; opts: ConfirmOptions; resolve: (v: boolean) => void }
  | { kind: 'prompt'; opts: PromptOptions; resolve: (v: string | null) => void };

let pending: Pending | null = null;
const queue: Pending[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const snapshot = () => pending;

function show(p: Pending) {
  if (pending) queue.push(p); else { pending = p; emit(); }
}
function next() {
  pending = queue.shift() ?? null;
  emit();
}

export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => show({ kind: 'confirm', opts, resolve }));
}

/** Devolve o texto digitado, ou null se cancelou. */
export function promptDialog(opts: PromptOptions): Promise<string | null> {
  return new Promise((resolve) => show({ kind: 'prompt', opts, resolve }));
}

function ConfirmBody({ p }: { p: Extract<Pending, { kind: 'confirm' }> }) {
  const close = (v: boolean) => { p.resolve(v); next(); };
  const danger = p.opts.tone === 'danger';
  return (
    <Modal open onClose={() => close(false)} title={p.opts.title} size="md">
      {/* Botões no corpo: o Modal foca o primeiro controle do corpo (Cancelar, a opção segura) */}
      {p.opts.message && <p style={{ whiteSpace: 'pre-line', fontSize: '0.88rem', lineHeight: 1.5, color: 'var(--text-muted)', margin: '0 0 16px' }}>{p.opts.message}</p>}
      <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-secondary" onClick={() => close(false)}>{p.opts.cancelLabel ?? 'Cancelar'}</button>
        <button
          type="button"
          className={danger ? 'btn btn-secondary' : 'btn btn-primary'}
          style={danger ? { color: 'var(--accent-rose)', borderColor: 'var(--accent-rose-border)', background: 'var(--accent-rose-bg)' } : undefined}
          onClick={() => close(true)}
        >
          {p.opts.confirmLabel ?? (danger ? 'Excluir' : 'Confirmar')}
        </button>
      </div>
    </Modal>
  );
}

function PromptBody({ p }: { p: Extract<Pending, { kind: 'prompt' }> }) {
  const [value, setValue] = useState(p.opts.initialValue ?? '');
  const id = useId();
  const close = (v: string | null) => { p.resolve(v); next(); };
  const submit = () => {
    const v = value.trim();
    if (p.opts.required && !v) return;
    close(v);
  };
  return (
    <Modal open onClose={() => close(null)} title={p.opts.title} size="md">
      <form onSubmit={(e) => { e.preventDefault(); submit(); }} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {p.opts.message && <p style={{ fontSize: '0.88rem', color: 'var(--text-muted)', margin: 0 }}>{p.opts.message}</p>}
        <label htmlFor={id} style={{ fontSize: '0.82rem', fontWeight: 600 }}>
          {p.opts.label}{p.opts.required ? ' (obrigatório)' : ''}
        </label>
        <input id={id} className="gfb-input" value={value} onChange={(e) => setValue(e.target.value)} required={p.opts.required} />
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
          <button type="button" className="btn btn-secondary" onClick={() => close(null)}>Cancelar</button>
          <button type="submit" className="btn btn-primary" disabled={p.opts.required && !value.trim()}>{p.opts.confirmLabel ?? 'Confirmar'}</button>
        </div>
      </form>
    </Modal>
  );
}

export function DialogHost(): React.JSX.Element | null {
  const p = useSyncExternalStore(subscribe, snapshot, snapshot);
  if (!p) return null;
  // key: cada diálogo da fila remonta (estado e foco novos)
  return p.kind === 'confirm' ? <ConfirmBody key={p.opts.title + queue.length} p={p} /> : <PromptBody key={p.opts.title + queue.length} p={p} />;
}
