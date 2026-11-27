import { useEffect, useState } from 'react';
import { ChipGroup } from './ChipGroup';

/** Período personalizado: "AAAA-MM-DD~AAAA-MM-DD" (início~fim, BRT, inclusivo). */
export type CustomPeriod = `${string}~${string}`;

const CUSTOM = '__custom__';

/** Hoje no fuso de Brasília (AAAA-MM-DD). */
export function todayBRT(): string {
  return new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
}

function addDays(d: string, n: number): string {
  const t = new Date(`${d}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}

export function parseCustomPeriod(k: string): { de: string; ate: string } | null {
  const m = /^(\d{4}-\d{2}-\d{2})~(\d{4}-\d{2}-\d{2})$/.exec(k);
  return m ? { de: m[1], ate: m[2] } : null;
}

const fmt = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(2, 4)}`;

/**
 * Seletor de período: os atalhos de sempre + "Personalizado" (início e fim escolhidos à mão).
 * O valor personalizado é a string "AAAA-MM-DD~AAAA-MM-DD", aceita pelo backend em ?periodo=.
 */
export function PeriodPicker<K extends string>(p: {
  presets: Array<{ value: K; label: string }>;
  value: K | CustomPeriod;
  onChange: (v: K | CustomPeriod) => void;
  /** Maior intervalo aceito (dias). */
  maxDays?: number;
}) {
  const maxDays = p.maxDays ?? 731;
  const atual = parseCustomPeriod(p.value);
  const hoje = todayBRT();
  const [aberto, setAberto] = useState(!!atual);
  const [de, setDe] = useState(atual?.de ?? addDays(hoje, -29));
  const [ate, setAte] = useState(atual?.ate ?? hoje);

  useEffect(() => {
    const c = parseCustomPeriod(p.value);
    if (c) { setDe(c.de); setAte(c.ate); setAberto(true); }
  }, [p.value]);

  const erro = !de || !ate ? 'Escolha as duas datas.'
    : de > ate ? 'A data inicial é depois da final.'
    : ate > hoje ? 'A data final não pode ser depois de hoje.'
    : (Date.parse(ate) - Date.parse(de)) / 86_400_000 + 1 > maxDays ? `Escolha no máximo ${maxDays} dias.`
    : null;
  const novo = `${de}~${ate}` as CustomPeriod;
  const mudou = novo !== p.value;

  const chipValue = (atual || aberto ? CUSTOM : p.value) as K;
  const options = [
    ...p.presets,
    { value: CUSTOM as K, label: atual ? `${fmt(atual.de)} – ${fmt(atual.ate)}` : 'Personalizado' },
  ];

  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--o-s2, 8px)', minWidth: 0 }}>
      <ChipGroup<K>
        ariaLabel="Período"
        size="sm"
        options={options}
        value={chipValue}
        onChange={(v) => {
          if (v === CUSTOM) { setAberto(true); return; }
          setAberto(false);
          p.onChange(v);
        }}
      />
      {(aberto || atual) && (
        <form
          style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}
          onSubmit={(e) => { e.preventDefault(); if (!erro && mudou) p.onChange(novo); }}
        >
          <label className="o-xs o-muted" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            de
            <input type="date" className="o-input" style={{ width: 'auto' }} value={de} max={ate || hoje} onChange={(e) => setDe(e.target.value)} aria-label="Data inicial" />
          </label>
          <label className="o-xs o-muted" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            até
            <input type="date" className="o-input" style={{ width: 'auto' }} value={ate} min={de} max={hoje} onChange={(e) => setAte(e.target.value)} aria-label="Data final" />
          </label>
          <button type="submit" className="o-btn o-btn--primary" disabled={!!erro || !mudou}>Aplicar</button>
          {erro && <span className="o-xs o-neg" role="alert">{erro}</span>}
        </form>
      )}
    </div>
  );
}
