import { useState } from 'react';
import type { CSSProperties } from 'react';
import type { DemografiaFatia, PublicoResponse } from './organic.types';
import { useOrganicApi } from './ui/api';
import { Card } from './ui/Card';
import { DataGate, EmptyState } from './ui/StateViews';
import { CHART_COLORS } from './ui/charts';
import { fmtInt, fmtPct, fmtDayMonth, fmtDateTimeBRT, DASH } from './ui/format';

const GRID: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))',
  gap: 'var(--o-s4)',
};

const GENERO_CORES: Record<string, string> = {
  F: '#E69F00',
  M: '#0072B2',
  U: CHART_COLORS.neutral,
};

function generoCor(chave: string, idx: number): string {
  return GENERO_CORES[chave] ?? [CHART_COLORS.primary, CHART_COLORS.tertiary, CHART_COLORS.neutral][idx % 3];
}

function GeneroBar({ fatias }: { fatias: DemografiaFatia[] }) {
  const total = fatias.reduce((s, f) => s + (f.pct > 0 ? f.pct : 0), 0);
  if (fatias.length === 0 || total <= 0) return <EmptyState title="Sem dados de gênero" />;
  return (
    <div>
      <div
        aria-hidden="true"
        style={{ display: 'flex', height: 16, borderRadius: 'var(--o-r-chip)', overflow: 'hidden', background: 'var(--o-card-inset)' }}
      >
        {fatias.map((f, i) =>
          f.pct > 0 ? (
            <div
              key={f.chave}
              style={{ width: `${(f.pct / total) * 100}%`, background: generoCor(f.chave, i), borderRight: '2px solid var(--o-card)' }}
            />
          ) : null,
        )}
      </div>
      <ul style={{ listStyle: 'none', padding: 0, margin: 'var(--space-3) 0 0', display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2) var(--space-4)' }}>
        {fatias.map((f, i) => (
          <li key={f.chave} style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 'var(--fs-md)' }}>
            <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: 2, background: generoCor(f.chave, i), flexShrink: 0 }} />
            <span style={{ color: 'var(--o-text)' }}>{f.rotulo}</span>
            <strong style={{ color: 'var(--o-text)' }}>{fmtPct(f.pct, 1)}</strong>
            <span className="o-muted">({fmtInt(f.valor)})</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function BarList({ fatias, cor, vazio }: { fatias: DemografiaFatia[]; cor: string; vazio: string }) {
  if (fatias.length === 0) return <EmptyState title={vazio} />;
  const max = Math.max(...fatias.map((f) => f.valor), 0);
  return (
    <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
      {fatias.map((f) => (
        <li key={f.chave}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-2)', fontSize: 'var(--fs-md)', marginBottom: 'var(--space-1)' }}>
            <span style={{ color: 'var(--o-text)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={f.rotulo}>
              {f.rotulo}
            </span>
            <span style={{ whiteSpace: 'nowrap' }}>
              <strong style={{ color: 'var(--o-text)' }}>{fmtPct(f.pct, 1)}</strong>{' '}
              <span className="o-muted">({fmtInt(f.valor)})</span>
            </span>
          </div>
          <div aria-hidden="true" style={{ height: 8, borderRadius: 4, background: 'var(--o-card-inset)', overflow: 'hidden' }}>
            <div style={{ width: max > 0 ? `${(f.valor / max) * 100}%` : '0%', height: '100%', background: cor, borderRadius: 4 }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

function faixaHora(h: number): string {
  return `${String(h).padStart(2, '0')}h–${String((h + 1) % 24).padStart(2, '0')}h`;
}

function OnlineChart({ online }: { online: NonNullable<PublicoResponse['online']> }) {
  const horas = [...online.horas].sort((a, b) => a.hora - b.hora);
  const [sel, setSel] = useState<number | null>(null);
  const max = Math.max(...horas.map((h) => h.valor), 0);
  const pico = online.horaPico;
  const selItem = sel != null ? horas.find((h) => h.hora === sel) : null;
  const picoItem = pico != null ? horas.find((h) => h.hora === pico) : null;
  const H = 150;

  return (
    <div>
      <p style={{ margin: '0 0 var(--space-2)', fontSize: 'var(--fs-md)', color: 'var(--o-text-2)' }} aria-live="polite">
        {selItem
          ? <>Às <strong style={{ color: 'var(--o-text)' }}>{faixaHora(selItem.hora)}</strong>: {fmtInt(selItem.valor)} seguidores online</>
          : picoItem
          ? <>Pico: <strong style={{ color: 'var(--o-text)' }}>{faixaHora(picoItem.hora)}</strong>, {fmtInt(picoItem.valor)} seguidores online</>
          : 'Passe o mouse ou use Tab nas barras para ver cada hora.'}
      </p>
      <div
        role="group"
        aria-label="Seguidores online por hora, horário de Brasília"
        style={{ display: 'grid', gridTemplateColumns: `repeat(${horas.length}, minmax(0, 1fr))`, gap: 2, alignItems: 'end', height: H + 18 }}
      >
        {horas.map((h) => {
          const isPico = h.hora === pico;
          const altura = max > 0 ? Math.max(2, (h.valor / max) * H) : 2;
          return (
            <div
              key={h.hora}
              tabIndex={0}
              role="img"
              aria-label={`${faixaHora(h.hora)}: ${fmtInt(h.valor)} seguidores online${isPico ? ' (pico)' : ''}`}
              onMouseEnter={() => setSel(h.hora)}
              onMouseLeave={() => setSel(null)}
              onFocus={() => setSel(h.hora)}
              onBlur={() => setSel(null)}
              onClick={() => setSel(h.hora)}
              style={{ display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', alignItems: 'center', height: '100%', cursor: 'default', minWidth: 0 }}
            >
              {isPico && (
                <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--o-text)', whiteSpace: 'nowrap', marginBottom: 2 }}>
                  {fmtInt(h.valor)}
                </span>
              )}
              <div
                style={{
                  width: '100%',
                  height: altura,
                  borderRadius: '3px 3px 0 0',
                  background: isPico ? CHART_COLORS.primaryStrong : CHART_COLORS.primary,
                  opacity: sel == null || sel === h.hora ? 1 : 0.55,
                }}
              />
            </div>
          );
        })}
      </div>
      <div
        aria-hidden="true"
        style={{ display: 'grid', gridTemplateColumns: `repeat(${horas.length}, minmax(0, 1fr))`, gap: 2, marginTop: 'var(--space-1)', borderTop: `1px solid ${CHART_COLORS.grid}` }}
      >
        {horas.map((h) => (
          <span key={h.hora} style={{ fontSize: 'var(--fs-xs)', color: 'var(--o-text-3)', textAlign: 'center', overflow: 'visible', whiteSpace: 'nowrap' }}>
            {h.hora % 3 === 0 ? `${h.hora}h` : ''}
          </span>
        ))}
      </div>
      <details style={{ marginTop: 'var(--space-2)' }}>
        <summary style={{ fontSize: 'var(--fs-sm)', color: 'var(--o-text-2)', cursor: 'pointer' }}>Ver dados</summary>
        <div className="o-table-wrap" role="region" aria-label="Tabela de seguidores online por hora" tabIndex={0}>
          <table className="o-table">
            <thead><tr><th scope="col">Hora (Brasília)</th><th scope="col">Seguidores online</th></tr></thead>
            <tbody>
              {horas.map((h) => (
                <tr key={h.hora}><td>{faixaHora(h.hora)}</td><td>{fmtInt(h.valor)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

export function OrganicAudience() {
  const state = useOrganicApi<PublicoResponse>('publico', { withPeriodo: false });

  return (
    <DataGate
      state={state}
      loadingVariant="chart"
      isEmpty={(d) => !d.demografia && !d.online}
      empty={<EmptyState title="Sem dados de público" description="A Meta ainda não retornou dados demográficos nem horários online para esta conta. Contas com menos de 100 seguidores não recebem esses dados." />}
    >
      {(d) => (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--o-s4)' }}>
          <p className="o-muted" style={{ margin: 0, fontSize: 'var(--fs-sm)' }}>
            Últimos dados informados pela Meta. Esta aba não depende do período selecionado.
            {d.demografia?.coletadoEm ? ` Coletado em ${fmtDateTimeBRT(d.demografia.coletadoEm)} (horário de Brasília).` : ''}
          </p>

          {d.demografia ? (
            <>
              <div style={GRID}>
                <Card title="Gênero dos seguidores">
                  <GeneroBar fatias={d.demografia.genero} />
                </Card>
                <Card title="Faixa etária dos seguidores">
                  <BarList fatias={d.demografia.faixasEtarias} cor={CHART_COLORS.primary} vazio="Sem dados de faixa etária" />
                </Card>
              </div>
              <div style={GRID}>
                <Card title="Principais cidades" subtitle="Até 10 cidades com mais seguidores">
                  <BarList fatias={d.demografia.cidades} cor={CHART_COLORS.primaryStrong} vazio="Sem dados de cidades" />
                </Card>
                <Card title="Principais países" subtitle="Até 10 países com mais seguidores">
                  <BarList fatias={d.demografia.paises} cor={CHART_COLORS.tertiary} vazio="Sem dados de países" />
                </Card>
              </div>
            </>
          ) : (
            <Card title="Perfil dos seguidores">
              <EmptyState title="Sem dados demográficos" description="A Meta não retornou gênero, idade ou localização dos seguidores desta conta." />
            </Card>
          )}

          <Card
            title="Quando seus seguidores estão online"
            subtitle={
              d.online?.diaReferencia
                ? `Dia de referência ${fmtDayMonth(d.online.diaReferencia)}, horário de Brasília`
                : 'Horário de Brasília'
            }
          >
            {d.online && d.online.horas.length > 0 ? (
              <OnlineChart online={d.online} />
            ) : (
              <EmptyState
                title="A Meta não retornou horários online para esta conta"
                description="Veja a melhor janela calculada a partir dos seus próprios posts no mapa de melhor horário, na aba Desempenho."
              />
            )}
            {d.online && d.online.horas.length > 0 && d.online.horaPico == null && (
              <p className="o-muted" style={{ margin: 'var(--space-2) 0 0', fontSize: 'var(--fs-sm)' }}>Pico: {DASH}</p>
            )}
          </Card>
        </div>
      )}
    </DataGate>
  );
}

export default OrganicAudience;
