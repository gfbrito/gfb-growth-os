import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Info } from 'lucide-react';

/** <button aria-describedby>, popover on hover/focus/tap; Esc closes. */
export function InfoTip(p: { text: string; label?: string }) {
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [align, setAlign] = useState<'center' | 'start' | 'end'>('center');
  const id = useId();
  const wrapRef = useRef<HTMLSpanElement>(null);
  const open = hover || focus || pinned;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setPinned(false); setHover(false); setFocus(false); }
    };
    const onDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) { setPinned(false); setHover(false); }
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown);
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('pointerdown', onDown); };
  }, [open]);

  useLayoutEffect(() => {
    if (!open || !wrapRef.current) return;
    const r = wrapRef.current.getBoundingClientRect();
    const vw = window.innerWidth;
    const half = Math.min(280, vw - 32) / 2;
    const cx = r.left + r.width / 2;
    if (cx - half < 8) setAlign('start');
    else if (cx + half > vw - 8) setAlign('end');
    else setAlign('center');
  }, [open]);

  return (
    <span
      className="o-infotip"
      ref={wrapRef}
      onPointerEnter={(e) => { if (e.pointerType === 'mouse') setHover(true); }}
      onPointerLeave={(e) => { if (e.pointerType === 'mouse') setHover(false); }}
    >
      <button
        type="button"
        className="o-infotip-btn"
        aria-label={p.label ?? 'O que é isso?'}
        aria-describedby={id}
        aria-expanded={open}
        onClick={() => { if (open) { setPinned(false); setHover(false); setFocus(false); } else setPinned(true); }}
        onFocus={() => setFocus(true)}
        onBlur={() => { setFocus(false); }}
      >
        <Info size={14} aria-hidden="true" />
      </button>
      <span id={id} role="tooltip" className="o-infotip-pop" data-align={align} hidden={!open}>
        {p.text}
      </span>
    </span>
  );
}
