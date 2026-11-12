import { useId } from 'react';

export function Card(p: {
  title?: React.ReactNode; subtitle?: React.ReactNode; actions?: React.ReactNode; badge?: React.ReactNode;
  children: React.ReactNode; id?: string; className?: string; padded?: boolean;
}) {
  const autoId = useId();
  const titleId = `${p.id ?? autoId}-title`;
  const hasHead = p.title !== undefined || p.subtitle !== undefined || p.actions !== undefined || p.badge !== undefined;
  const padded = p.padded ?? true;
  return (
    <section
      id={p.id}
      className={`o-card${p.className ? ` ${p.className}` : ''}`}
      aria-labelledby={p.title !== undefined ? titleId : undefined}
    >
      {hasHead && (
        <header className="o-card-head">
          <div className="o-card-head-text">
            {p.title !== undefined && (
              <h3 className="o-card-title" id={titleId}>
                {p.title}
                {p.badge}
              </h3>
            )}
            {p.title === undefined && p.badge}
            {p.subtitle !== undefined && <div className="o-card-sub">{p.subtitle}</div>}
          </div>
          {p.actions !== undefined && <div className="o-card-actions">{p.actions}</div>}
        </header>
      )}
      <div className={padded ? 'o-card-body' : 'o-card-body o-card-body--flush'}>{p.children}</div>
    </section>
  );
}
