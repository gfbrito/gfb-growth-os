import { useMemo, useState } from 'react';
import { Printer } from 'lucide-react';
import type { BoletimResponse } from './organic.types';
import { Modal } from './ui/Modal';
import { useOrganic, useOrganicApi } from './ui/api';
import { DataGate, PartialBadge } from './ui/StateViews';
import { KpiCard } from './ui/KpiCard';
import { PostCard } from './ui/PostCard';
import { kpiLabel } from './ui/glossary';
import { TZ, fmtDec, fmtInt, fmtPct, fmtSigned, fmtDateTimeBRT, DASH } from './ui/format';

interface MesOpcao { value: string; label: string; }

/** Mês corrente em Brasília como {ano, mes(1-12)}. */
function mesAtualBRT(): { ano: number; mes: number } {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit' }).formatToParts(new Date());
  const ano = Number(parts.find((p) => p.type === 'year')?.value);
  const mes = Number(parts.find((p) => p.type === 'month')?.value);
  return { ano, mes };
}

function ultimos12Meses(): MesOpcao[] {
  const { ano, mes } = mesAtualBRT();
  const nomeMes = new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC', month: 'long', year: 'numeric' });
  const out: MesOpcao[] = [];
  for (let i = 0; i < 12; i++) {
    const d = new Date(Date.UTC(ano, mes - 1 - i, 15));
    const value = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    const label = nomeMes.format(d) + (i === 0 ? ' (em andamento)' : '');
    out.push({ value, label });
  }
  return out;
}

function capitalizarPrimeira(t: string): string {
  return t ? t.charAt(0).toLocaleUpperCase('pt-BR') + t.slice(1) : t;
}

function plural(n: number, um: string, varios: string) {
  return n === 1 ? um : varios;
}

export function BoletimBody({ b, clientName }: { b: BoletimResponse; clientName: string }) {
  const k = b.kpis;
  const comp = b.periodo.comparacao?.label ?? null;
  const seg = kpiLabel('seguidores');
  // saldo do período de comparação (a variação dos seguidores é absoluta sobre o saldo)
  const saldoAnt = k.seguidores.saldo != null && k.seguidores.variacao?.tipo === 'abs' ? k.seguidores.saldo - k.seguidores.variacao.valor : null;
  const alc = kpiLabel('alcance', k.alcance.metodo);
  const ce = kpiLabel('contasEngajadas', k.contasEngajadas.metodo);
  const inter = kpiLabel('interacoes');
  const taxa = kpiLabel('taxaEngajamento', k.taxaEngajamento.metodo);
  const fora = kpiLabel('foraDaBolhaPct', k.foraDaBolhaPct.metodo);
  const views = kpiLabel('views');
  const toques = kpiLabel('toquesPerfil');
  const cob = b.periodo.cobertura;
  const s = b.semanas;

  return (
    <article style={{ display: 'flex', flexDirection: 'column', gap: 'var(--o-s4)' }}>
      <header style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--o-s3)', flexWrap: 'wrap', borderBottom: '1px solid var(--o-border)', paddingBottom: 'var(--o-s3)' }}>
        <div style={{ minWidth: 0 }}>
          <div className="o-label">Boletim mensal do Instagram</div>
          <h3 style={{ margin: 'var(--space-1) 0 0', fontSize: 'var(--fs-xl)', color: 'var(--o-text)' }}>{capitalizarPrimeira(b.rotuloMes)}</h3>
          <div style={{ fontSize: 'var(--fs-md)', color: 'var(--o-text-2)' }}>
            {clientName ? `${clientName} · ` : ''}@{b.perfil}
          </div>
        </div>
        <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--o-text-2)', textAlign: 'right' }}>
          <div>Período: {b.periodo.label}</div>
          <div>Comparado com: {comp ?? `sem comparação${k.motivoSemComparacao ? ` (${k.motivoSemComparacao.texto})` : ''}`}</div>
          <div>Emitido em {fmtDateTimeBRT(b.emitidoEm)} (horário de Brasília)</div>
        </div>
      </header>

      {(cob.diasComDados < cob.diasNoPeriodo || b.periodo.incluiProvisorios) && (
        <div style={{ display: 'flex', gap: 'var(--o-s2)', flexWrap: 'wrap' }}>
          {cob.diasComDados < cob.diasNoPeriodo && (
            <PartialBadge tone="warn">Dados em {cob.diasComDados} de {cob.diasNoPeriodo} dias do mês</PartialBadge>
          )}
          {b.periodo.incluiProvisorios && <PartialBadge tone="info">Inclui dias com números provisórios</PartialBadge>}
        </div>
      )}

      {b.extras.avisos.length > 0 && (
        <div className="o-stack">
          {b.extras.avisos.map((a) => <PartialBadge key={a} tone="warn">{a}</PartialBadge>)}
        </div>
      )}

      <section aria-labelledby="bol-kpis">
        <h4 id="bol-kpis" className="o-label" style={{ margin: '0 0 var(--space-2)' }}>Resultados do mês</h4>
        <div className="o-grid">
          <KpiCard
            label={seg.label}
            tooltip={seg.tooltip}
            value={fmtInt(k.seguidores.total)}
            // A variação dos seguidores compara o SALDO do mês com o saldo do período anterior (não o total):
            // "+169" com saldo +970 = ganhou 169 a mais que em out. O rótulo deixa isso explícito.
            variacao={k.seguidores.variacao}
            comparadoCom={comp ? `${comp} no saldo` : null}
            sub={`Saldo ${fmtSigned(k.seguidores.saldo)}${saldoAnt != null ? ` (${fmtSigned(saldoAnt)} no período anterior)` : ''} · novos ${fmtInt(k.seguidores.ganhos)} · deixaram de seguir ${fmtInt(k.seguidores.perdidos)}`}
          />
          <KpiCard
            label={alc.label}
            tooltip={alc.tooltip}
            value={fmtInt(k.alcance.valor)}
            variacao={k.alcance.variacao}
            comparadoCom={comp}
            sub={k.alcance.medianaPorPost != null ? `Mediana por post: ${fmtInt(k.alcance.medianaPorPost)} (n=${fmtInt(k.alcance.nPosts)})` : undefined}
          />
          <KpiCard label={ce.label} tooltip={ce.tooltip} value={fmtInt(k.contasEngajadas.valor)} variacao={k.contasEngajadas.variacao} comparadoCom={comp} />
          <KpiCard label={inter.label} tooltip={inter.tooltip} value={fmtInt(k.interacoes.valor)} variacao={k.interacoes.variacao} comparadoCom={comp} />
          <KpiCard
            label="Engajamento por seguidores"
            tooltip="Interações ÷ média de seguidores no período; referência de mercado de 1% a 3%."
            value={fmtPct(k.taxaPorSeguidores.valor, 2)}
            variacao={k.taxaPorSeguidores.variacao}
            comparadoCom={comp}
          />
          <KpiCard label={taxa.label} tooltip={taxa.tooltip} value={fmtPct(k.taxaEngajamento.valor, 2)} variacao={k.taxaEngajamento.variacao} comparadoCom={comp} />
          <KpiCard label={fora.label} tooltip={fora.tooltip} value={fmtPct(k.foraDaBolhaPct.valor, 1)} variacao={k.foraDaBolhaPct.variacao} comparadoCom={comp} />
          <KpiCard label={views.label} tooltip={views.tooltip} value={fmtInt(k.views.valor)} variacao={k.views.variacao} comparadoCom={comp} />
          <KpiCard label={toques.label} tooltip={toques.tooltip} value={fmtInt(k.toquesPerfil.valor)} variacao={k.toquesPerfil.variacao} comparadoCom={comp} />
        </div>
      </section>

      <section aria-labelledby="bol-top3">
        <h4 id="bol-top3" className="o-label" style={{ margin: '0 0 var(--space-2)' }}>Melhores publicações do mês</h4>
        <p className="o-muted" style={{ margin: '0 0 var(--space-2)', fontSize: 'var(--fs-sm)' }}>
          Por salvos + compartilhamentos por mil contas alcançadas, entre posts fora da maturação.
        </p>
        {b.top3.length === 0 ? (
          <p className="o-muted" style={{ margin: 0, fontSize: 'var(--fs-md)' }}>Nenhuma publicação elegível no mês.</p>
        ) : (
          <div className="o-grid">
            {b.top3.map((p, i) => <PostCard key={p.id} post={p} rank={i + 1} destaque="intencao" compact />)}
          </div>
        )}
      </section>

      <section aria-labelledby="bol-extras">
        <h4 id="bol-extras" className="o-label" style={{ margin: '0 0 var(--space-2)' }}>Reels, Stories e melhor horário</h4>
        <div className="o-grid">
          <div className="o-card" style={{ padding: 'var(--o-s4)' }}>
            <div className="o-label">Reels</div>
            {b.extras.reels ? (
              <div style={{ fontSize: 'var(--fs-md)', color: 'var(--o-text-2)' }}>
                {fmtInt(b.extras.reels.n)} {plural(b.extras.reels.n, 'Reel', 'Reels')} · {fmtInt(b.extras.reels.viewsTotal)} views
                {b.extras.reels.tempoMedioAssistidoS != null ? ` · tempo médio assistido ${fmtDec(b.extras.reels.tempoMedioAssistidoS, 1)} s` : ''}
                {b.extras.reels.maisViews ? ` · mais visto: ${fmtInt(b.extras.reels.maisViews.views)} views` : ''}
              </div>
            ) : <div className="o-muted">Nenhum Reel no mês.</div>}
          </div>
          <div className="o-card" style={{ padding: 'var(--o-s4)' }}>
            <div className="o-label">Stories</div>
            {b.extras.stories ? (
              <div style={{ fontSize: 'var(--fs-md)', color: 'var(--o-text-2)' }}>
                {fmtInt(b.extras.stories.n)} {plural(b.extras.stories.n, 'Story', 'Stories')} · alcance médio {fmtInt(b.extras.stories.alcanceMedio)}
                {b.extras.stories.saidaPct != null ? ` · taxa de saída ${fmtPct(b.extras.stories.saidaPct, 1)}` : ''}
                {b.extras.stories.retencaoPct != null ? ` · retenção ${fmtPct(b.extras.stories.retencaoPct, 0)} (último ÷ primeiro story do dia, média de ${fmtInt(b.extras.stories.sequenciasRetencao)} ${plural(b.extras.stories.sequenciasRetencao, 'dia', 'dias')})` : ''}
              </div>
            ) : <div className="o-muted">Sem Stories guardados no mês.</div>}
          </div>
          <div className="o-card" style={{ padding: 'var(--o-s4)' }}>
            <div className="o-label">Melhor horário (últimos 90 dias)</div>
            {b.extras.melhorHorario ? (
              <div style={{ fontSize: 'var(--fs-md)', color: 'var(--o-text-2)' }}>{b.extras.melhorHorario.descricao} (correlação, não causa)</div>
            ) : <div className="o-muted">Amostra pequena demais para indicar um horário.</div>}
          </div>
        </div>
        {b.extras.topAlcance.length > 0 && (
          <>
            <p className="o-muted" style={{ margin: 'var(--space-3) 0 var(--space-2)', fontSize: 'var(--fs-sm)' }}>Publicações com maior alcance no mês.</p>
            <div className="o-grid">
              {b.extras.topAlcance.map((p, i) => <PostCard key={p.id} post={p} rank={i + 1} destaque="alcance" compact />)}
            </div>
          </>
        )}
      </section>

      <div className="o-grid">
        <section aria-labelledby="bol-tema" className="o-card" style={{ padding: 'var(--o-s4)' }}>
          <h4 id="bol-tema" className="o-label" style={{ margin: '0 0 var(--space-2)' }}>Tema com melhor alcance mediano</h4>
          {b.temaCampeao ? (
            <>
              <div style={{ fontSize: 'var(--fs-lg)', fontWeight: 700, color: 'var(--o-text)' }}>{b.temaCampeao.tema}</div>
              <div style={{ fontSize: 'var(--fs-md)', color: 'var(--o-text-2)' }}>
                Alcance mediano de {fmtInt(b.temaCampeao.medianaAlcance)} contas em {fmtInt(b.temaCampeao.n)} {plural(b.temaCampeao.n, 'post', 'posts')}. Entre temas com 3 ou mais posts no mês.
              </div>
            </>
          ) : (
            <div style={{ fontSize: 'var(--fs-md)', color: 'var(--o-text-2)' }}>{b.motivoSemTema ?? DASH}</div>
          )}
        </section>
        <section aria-labelledby="bol-semanas" className="o-card" style={{ padding: 'var(--o-s4)' }}>
          <h4 id="bol-semanas" className="o-label" style={{ margin: '0 0 var(--space-2)' }}>Metas semanais de publicação</h4>
          {s.completas > 0 ? (
            <>
              <div style={{ fontSize: 'var(--fs-lg)', fontWeight: 700, color: 'var(--o-text)' }}>
                {s.cumpridas} de {s.completas} {plural(s.completas, 'semana', 'semanas')}
              </div>
              <div style={{ fontSize: 'var(--fs-md)', color: 'var(--o-text-2)' }}>
                Semanas completas (segunda a domingo) dentro do mês que atingiram todas as metas.
              </div>
            </>
          ) : (
            <div style={{ fontSize: 'var(--fs-md)', color: 'var(--o-text-2)' }}>Nenhuma semana completa (segunda a domingo) dentro deste mês.</div>
          )}
        </section>
      </div>
    </article>
  );
}

export function OrganicReportModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { clientName } = useOrganic();
  const meses = useMemo(() => (open ? ultimos12Meses() : []), [open]);
  const [mes, setMes] = useState<string | null>(null);
  const mesSel = mes ?? meses[1]?.value ?? null;
  const state = useOrganicApi<BoletimResponse>(open && mesSel ? `boletim/${mesSel}` : null, { withPeriodo: false });

  if (!open) return null;

  const footer = (
    <div className="no-print" style={{ display: 'flex', gap: 'var(--o-s2)', flexWrap: 'wrap', justifyContent: 'flex-end', width: '100%' }}>
      <button type="button" className="o-btn o-btn--ghost" onClick={onClose}>Fechar</button>
      <button type="button" className="o-btn o-btn--primary" onClick={() => window.print()} disabled={!state.data || state.loading}>
        <Printer size={14} aria-hidden="true" /> Imprimir
      </button>
    </div>
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Boletim mensal"
      description="Resumo do mês para imprimir ou salvar em PDF"
      size="xl"
      printable
      footer={footer}
    >
      <div className="no-print" style={{ marginBottom: 'var(--o-s4)' }}>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 'var(--fs-md)', color: 'var(--o-text-2)', flexWrap: 'wrap' }}>
          Mês
          <select
            value={mesSel ?? ''}
            onChange={(e) => setMes(e.target.value)}
            style={{ minHeight: 36, background: 'var(--o-card-inset)', color: 'var(--o-text)', border: '1px solid var(--o-border)', borderRadius: 'var(--o-r-btn)', padding: 'var(--space-1) var(--space-2)', maxWidth: '100%' }}
          >
            {meses.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
          </select>
        </label>
      </div>
      <DataGate state={state} loadingVariant="kpis">
        {(b) => <BoletimBody b={b} clientName={clientName} />}
      </DataGate>
    </Modal>
  );
}

export default OrganicReportModal;
