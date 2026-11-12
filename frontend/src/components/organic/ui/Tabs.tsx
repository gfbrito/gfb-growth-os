import { useEffect, useRef } from 'react';

const tabId = (prefix: string, key: string) => `${prefix}-tab-${key}`;
const panelId = (prefix: string, key: string) => `${prefix}-panel-${key}`;

/** role=tablist/tab/tabpanel, roving tabindex, ←/→/Home/End, scrollIntoView on activate. */
export function Tabs<K extends string>(p: {
  tabs: Array<{ key: K; label: string; badge?: string | number }>;
  active: K; onChange: (k: K) => void; ariaLabel: string; idPrefix: string;
}) {
  const refs = useRef(new Map<string, HTMLButtonElement>());
  const firstRender = useRef(true);

  useEffect(() => {
    const el = refs.current.get(p.active);
    if (!el) return;
    if (firstRender.current) { firstRender.current = false; return; }
    const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ block: 'nearest', inline: 'center', behavior: reduce ? 'auto' : 'smooth' });
  }, [p.active]);

  const activate = (k: K) => {
    if (k !== p.active) p.onChange(k);
    refs.current.get(k)?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent, idx: number) => {
    const n = p.tabs.length;
    let next = -1;
    if (e.key === 'ArrowRight') next = (idx + 1) % n;
    else if (e.key === 'ArrowLeft') next = (idx - 1 + n) % n;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = n - 1;
    if (next >= 0) {
      e.preventDefault();
      activate(p.tabs[next].key);
    }
  };

  return (
    <div role="tablist" aria-label={p.ariaLabel} className="o-tabs">
      {p.tabs.map((t, i) => {
        const selected = t.key === p.active;
        return (
          <button
            key={t.key}
            ref={(el) => { if (el) refs.current.set(t.key, el); else refs.current.delete(t.key); }}
            type="button"
            role="tab"
            id={tabId(p.idPrefix, t.key)}
            aria-selected={selected}
            aria-controls={selected ? panelId(p.idPrefix, t.key) : undefined}
            tabIndex={selected ? 0 : -1}
            className="o-tab"
            onClick={() => activate(t.key)}
            onKeyDown={(e) => onKeyDown(e, i)}
          >
            {t.label}
            {t.badge !== undefined && t.badge !== null && t.badge !== '' && (
              <span className="o-badge o-badge--warn">{t.badge}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function TabPanel(p: { idPrefix: string; tabKey: string; children: React.ReactNode }) {
  return (
    <div
      role="tabpanel"
      id={panelId(p.idPrefix, p.tabKey)}
      aria-labelledby={tabId(p.idPrefix, p.tabKey)}
      tabIndex={0}
      style={{ outlineOffset: 4 }}
    >
      {p.children}
    </div>
  );
}
