import { useEffect, useRef } from 'react';

const FOCUSABLE = 'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Comportamento de diálogo para gaveta/painel com layout próprio (que não cabe no Modal compartilhado):
 * Esc fecha, foco entra no painel, Tab fica preso nele e o foco volta ao elemento de origem.
 * O painel precisa de id, role="dialog", aria-modal e aria-label/aria-labelledby (ver chamadas).
 * Uso: <DialogBehavior targetId="dlg-lead" onClose={fechar} /> dentro do mesmo bloco condicional do painel.
 */
export function DialogBehavior({ targetId, onClose }: { targetId: string; onClose: () => void }): null {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const panel = () => document.getElementById(targetId);
    const raf = requestAnimationFrame(() => {
      const el = panel();
      if (!el) return;
      (el.querySelector<HTMLElement>(FOCUSABLE) ?? el).focus();
    });
    const onKey = (e: KeyboardEvent) => {
      const el = panel();
      if (!el) return;
      if (e.key === 'Escape') {
        // não fecha por cima de um diálogo/confirmação mais novo
        if (document.querySelector('.o-modal-root')) return;
        // o Esc da ajuda "?" (AjudaPapel) fecha só a ajuda, não a gaveta
        if (document.querySelector('.gfb-ajuda[data-aberta="1"]')) return;
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const items = Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((n) => n.offsetParent !== null);
      if (items.length === 0) { e.preventDefault(); el.focus(); return; }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !el.contains(active))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (active === last || !el.contains(active))) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('keydown', onKey, true);
      if (previous && typeof previous.focus === 'function' && document.contains(previous)) previous.focus();
    };
  }, [targetId]);

  return null;
}
