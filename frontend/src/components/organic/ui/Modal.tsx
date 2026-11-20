import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

const FOCUSABLE = 'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

const modalStack: symbol[] = [];
let openCount = 0;
let savedOverflow = '';

/**
 * role=dialog, aria-modal, aria-labelledby, focus trap, Esc closes, restores focus,
 * locks body scroll, close button aria-label="Fechar", maxHeight 90dvh + overflow auto.
 */
export function Modal(p: {
  open: boolean; onClose: () => void; title: string; description?: string; size?: 'md' | 'lg' | 'xl';
  children: React.ReactNode; footer?: React.ReactNode; printable?: boolean;
}): React.JSX.Element | null {
  const titleId = useId();
  const descId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(p.onClose);
  onCloseRef.current = p.onClose;

  useEffect(() => {
    if (!p.open) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    if (openCount === 0) {
      savedOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }
    openCount++;
    const token = Symbol('modal');
    modalStack.push(token);

    const dialog = dialogRef.current;
    const focusFirst = () => {
      if (!dialog) return;
      const body = dialog.querySelector<HTMLElement>('.o-modal-body');
      const inBody = body?.querySelector<HTMLElement>(FOCUSABLE);
      (inBody ?? dialog.querySelector<HTMLElement>(FOCUSABLE) ?? dialog).focus();
    };
    const raf = requestAnimationFrame(focusFirst);

    const onKey = (e: KeyboardEvent) => {
      if (!dialog) return;
      if (modalStack[modalStack.length - 1] !== token) return; // only the topmost modal reacts
      // A menu/popover that owns Esc/Tab (portal marked data-esc-owner) handles its own keys.
      if (e.target instanceof Element && e.target.closest('[data-esc-owner]')) return;
      if (e.key === 'Escape') {
        e.stopImmediatePropagation();
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const items = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (items.length === 0) { e.preventDefault(); dialog.focus(); return; }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !dialog.contains(active))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (active === last || !dialog.contains(active))) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey, true);

    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('keydown', onKey, true);
      const idx = modalStack.indexOf(token);
      if (idx >= 0) modalStack.splice(idx, 1);
      openCount = Math.max(0, openCount - 1);
      if (openCount === 0) document.body.style.overflow = savedOverflow;
      if (previouslyFocused && typeof previouslyFocused.focus === 'function' && document.contains(previouslyFocused)) {
        previouslyFocused.focus();
      }
    };
  }, [p.open]);

  if (!p.open) return null;
  const size = p.size ?? 'lg';

  return createPortal(
    <div className="organic o-modal-root">
      <div
        className="o-modal-backdrop"
        onMouseDown={(e) => { if (e.target === e.currentTarget) p.onClose(); }}
      >
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          aria-describedby={p.description ? descId : undefined}
          tabIndex={-1}
          className={`o-modal o-modal--${size}`}
        >
          <div className="o-modal-head no-print">
            <div style={{ flex: '1 1 200px' }}>
              <h2 id={titleId} className="o-modal-title">{p.title}</h2>
              {p.description && <p id={descId} className="o-card-sub" style={{ marginTop: 'var(--space-1)' }}>{p.description}</p>}
            </div>
            <button type="button" className="o-btn o-btn--ghost o-btn--icon" aria-label="Fechar" onClick={p.onClose}>
              <X size={18} aria-hidden="true" />
            </button>
          </div>
          <div className={p.printable ? 'o-modal-body o-print-area' : 'o-modal-body'}>{p.children}</div>
          {p.footer !== undefined && <div className="o-modal-foot no-print">{p.footer}</div>}
        </div>
      </div>
    </div>,
    document.body,
  );
}
