export function ChipGroup<K extends string>(p: {
  options: Array<{ value: K; label: string; disabled?: boolean }>;
  value: K; onChange: (v: K) => void; ariaLabel: string; size?: 'sm' | 'md';
}) {
  const cls = p.size === 'sm' ? 'o-chip o-chip--sm' : 'o-chip';
  return (
    <div role="group" aria-label={p.ariaLabel} className="o-chip-group">
      {p.options.map((o) => (
        <button
          key={o.value}
          type="button"
          className={cls}
          aria-pressed={o.value === p.value}
          disabled={o.disabled}
          onClick={() => { if (o.value !== p.value) p.onChange(o.value); }}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
