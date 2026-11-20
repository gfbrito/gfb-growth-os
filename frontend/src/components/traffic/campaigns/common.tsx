import { useEffect, useState } from 'react';
import { AlertTriangle, CircleDot, GraduationCap, ImageOff } from 'lucide-react';
import type { ApiState } from '../../organic/ui/api';
import { EmptyState, ErrorState, LoadingState } from '../../organic/ui/StateViews';
import { InfoTip } from '../../organic/ui/InfoTip';
import { DASH, fmtDec, fmtInt } from '../../organic/ui/format';
import type { Aprendizado, EntidadeLinha, EntityStatus, FadigaStatus, MetricasLinha, ResultadoInfo } from '../traffic.types';

/**
 * Shared helpers for the F2 tabs (Campanhas, Criativos, detalhe do criativo).
 * Only F2 imports this file.
 */

const isNum = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n);

/**
 * Rates in the API (CTR, gancho, retenção) are percentages (0–100), like the organic panel.
 * Kept in one place so a scale change is a one-line fix.
 */
export function fmtRate(v: number | null | undefined, digits = 2): string {
  if (!isNum(v)) return DASH;
  return `${fmtDec(v, digits)}%`;
}

export function fmtFreq(v: number | null | undefined): string {
  if (!isNum(v)) return DASH;
  return fmtDec(v, 2);
}

export function fmtRoas(v: number | null | undefined): string {
  if (!isNum(v)) return DASH;
  return `${fmtDec(v, 2)}×`;
}

export function fmtCount(v: number | null | undefined): string {
  return isNum(v) ? fmtInt(v) : DASH;
}

/** Below 720 px the tabs switch to stacked cards. */
export function useIsNarrow(maxWidth = 719): boolean {
  const q = `(max-width: ${maxWidth}px)`;
  const [narrow, setNarrow] = useState<boolean>(() => typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia(q).matches);
  useEffect(() => {
    if (!window.matchMedia) return;
    const mq = window.matchMedia(q);
    const on = () => setNarrow(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [q]);
  return narrow;
}

/** Loading / error+retry / empty wrapper with traffic wording (organic DataGate says "Instagram"). */
export function TrafficGate<T>(p: {
  state: ApiState<T>; isEmpty?: (d: T) => boolean; empty?: React.ReactNode;
  loadingVariant?: 'kpis' | 'chart' | 'list' | 'block'; children: (d: T) => React.ReactNode;
}) {
  const { data, error, loading, stale, reload } = p.state;
  if (error && !loading) return <ErrorState error={error} onRetry={reload} />;
  if (data === null || data === undefined) {
    if (loading) return <LoadingState variant={p.loadingVariant} label="Carregando dados de anúncios…" />;
    return <>{p.empty ?? <EmptyState />}</>;
  }
  const body = p.isEmpty && p.isEmpty(data) ? (p.empty ?? <EmptyState />) : p.children(data);
  return (
    <div className={stale ? 'o-stale' : undefined} aria-busy={stale || undefined}>
      {stale && <span role="status" className="o-sr-only">Atualizando…</span>}
      {body}
    </div>
  );
}

// ---------- status ----------

const STATUS_META: Record<EntityStatus, { label: string; tone: 'pos' | 'neg' | 'warn' | 'info' | 'none' }> = {
  ativo: { label: 'Ativo', tone: 'pos' },
  pausado: { label: 'Pausado', tone: 'none' },
  arquivado: { label: 'Arquivado', tone: 'none' },
  reprovado: { label: 'Reprovado', tone: 'neg' },
  em_revisao: { label: 'Em análise', tone: 'info' },
  com_problema: { label: 'Com problema', tone: 'warn' },
  concluido: { label: 'Concluído', tone: 'none' },
  outro: { label: 'Outro', tone: 'none' },
};

export function statusLabel(s: EntityStatus): string {
  return STATUS_META[s]?.label ?? s;
}

/** Text + color + dot shape; never color-only. */
export function StatusPill(p: { status: EntityStatus; statusMeta?: string | null; entregando?: boolean }) {
  const m = STATUS_META[p.status] ?? STATUS_META.outro;
  const semEntrega = p.status === 'ativo' && p.entregando === false;
  const cls = m.tone === 'none' ? 'o-badge' : `o-badge o-badge--${m.tone}`;
  const title = p.statusMeta ? `Status na Meta: ${p.statusMeta}` : undefined;
  return (
    <span className="o-row" style={{ gap: 'var(--space-1)', display: 'inline-flex' }}>
      <span className={cls} title={title}>
        <CircleDot size={14} aria-hidden="true" />
        {m.label}
      </span>
      {semEntrega && (
        <span className="o-badge o-badge--warn" title="Está ativo, mas a Meta não está veiculando (conjunto/campanha pausado, sem orçamento ou fora do horário).">
          sem entrega
        </span>
      )}
    </span>
  );
}

export function LearningBadge(p: { aprendizado: Aprendizado }) {
  if (p.aprendizado === 'aprendendo') {
    return (
      <span className="o-row" style={{ gap: 2, display: 'inline-flex' }}>
        <span className="o-badge o-badge--info"><GraduationCap size={14} aria-hidden="true" />Aprendendo</span>
        <InfoTip label="O que é fase de aprendizado?" text="A Meta ainda está aprendendo a entregar este conjunto (normalmente até cerca de 50 resultados em 7 dias). Os custos oscilam mais; evite mudanças grandes nesse período." />
      </span>
    );
  }
  if (p.aprendizado === 'limitado') {
    return (
      <span className="o-row" style={{ gap: 2, display: 'inline-flex' }}>
        <span className="o-badge o-badge--warn"><GraduationCap size={14} aria-hidden="true" />Aprendizado limitado</span>
        <InfoTip label="O que é aprendizado limitado?" text="O conjunto não junta resultados suficientes para sair da fase de aprendizado. Costuma pedir mais orçamento, público maior ou juntar conjuntos parecidos." />
      </span>
    );
  }
  return null;
}

export function ProblemsBadge(p: { problemas: string[] }) {
  if (!p.problemas || p.problemas.length === 0) return null;
  const n = p.problemas.length;
  return (
    <span className="o-row" style={{ gap: 2, display: 'inline-flex' }}>
      <span className="o-badge o-badge--neg"><AlertTriangle size={14} aria-hidden="true" />{n === 1 ? '1 problema' : `${n} problemas`}</span>
      <InfoTip label="Ver problemas informados pela Meta" text={p.problemas.join(' • ')} />
    </span>
  );
}

export function budgetText(o: EntidadeLinha['orcamento'], money: (v: number | null) => string): string {
  if (!o) return DASH;
  switch (o.tipo) {
    case 'diario': return o.valor === null ? 'Diário: —' : `${money(o.valor)}/dia`;
    case 'total': return o.valor === null ? 'Total: —' : `${money(o.valor)} total`;
    case 'no_conjunto': return 'No conjunto';
    case 'na_campanha': return 'Na campanha';
    default: return DASH;
  }
}

export const BUDGET_TIP =
  'Diário: valor por dia. Total: valor para toda a vida da campanha/conjunto. "Na campanha" quer dizer que o orçamento é da campanha (a Meta distribui entre os conjuntos); "No conjunto", que cada conjunto tem o próprio orçamento.';

// ---------- thumbnails ----------

/** Lazy thumbnail from the API path (`midia/:key/thumb`), with a local icon fallback on null/404. */
export function CreativeThumb(p: { src: string | null; alt: string; size?: number; width?: number | string; height?: number | string; className?: string; style?: React.CSSProperties }) {
  const [failed, setFailed] = useState<string | null>(null);
  const w = p.width ?? p.size ?? 48;
  const h = p.height ?? p.size ?? 48;
  const usable = p.src && failed !== p.src ? p.src : null;
  const cls = `o-post-thumb${p.className ? ` ${p.className}` : ''}`;
  if (!usable) {
    return (
      <span className={cls} style={{ width: w, height: h, ...p.style }} role="img" aria-label={`${p.alt} (sem miniatura)`}>
        <ImageOff size={typeof w === 'number' ? Math.max(14, Math.round(w / 3)) : 22} aria-hidden="true" />
      </span>
    );
  }
  return (
    <img
      className={cls}
      src={usable}
      alt={p.alt}
      loading="lazy"
      decoding="async"
      style={{ width: w, height: h, ...p.style }}
      onError={() => setFailed(usable)}
    />
  );
}

// ---------- result wording ----------

export function resultadoTipos(linhas: Array<{ resultado: ResultadoInfo }>): ResultadoInfo[] {
  const seen = new Map<string, ResultadoInfo>();
  for (const l of linhas) if (!seen.has(l.resultado.tipo)) seen.set(l.resultado.tipo, l.resultado);
  return [...seen.values()];
}

export function resultCount(n: number | null | undefined, r: ResultadoInfo): string {
  if (!isNum(n)) return DASH;
  return `${fmtInt(n)} ${n === 1 ? r.label_singular : r.label.toLowerCase()}`;
}

// ---------- formulas (InfoTips) ----------

export const TIPS = {
  investimento: 'Valor gasto no período, na moeda da conta (soma do gasto diário informado pela Meta).',
  resultados: (r: ResultadoInfo | null) => r
    ? `${r.label} no período, conforme o objetivo da campanha. Cada campanha conta o próprio tipo de resultado (leads, mensagens, compras, cadastros, cliques ou alcance).`
    : 'Resultados no período, conforme o objetivo de cada campanha (leads, mensagens, compras, cadastros, cliques ou alcance).',
  custo: (r: ResultadoInfo | null) => r
    ? r.tipo === 'alcance'
      ? `${r.custo_label} = investimento ÷ pessoas alcançadas × 1.000. Calculado sobre as somas do período, não pela média dos dias.`
      : `${r.custo_label} = investimento ÷ ${r.label.toLowerCase()}. Calculado sobre as somas do período, não pela média dos dias.`
    : 'Custo por resultado = investimento ÷ resultados, sobre as somas do período.',
  ctr: 'CTR = cliques no link ÷ impressões × 100. Mostra quantas pessoas que viram o anúncio clicaram no link.',
  cpm: 'CPM = investimento ÷ impressões × 1.000. Quanto custa mostrar o anúncio mil vezes.',
  frequencia: 'Frequência = impressões ÷ alcance. Quantas vezes, em média, cada pessoa viu o anúncio no período.',
  cpc: 'CPC = investimento ÷ cliques no link.',
  receita: 'Valor das compras atribuídas pela Meta (pixel/API de conversões) no período.',
  roas: 'ROAS = receita ÷ investimento. Ex.: 3× quer dizer R$ 3 de receita para cada R$ 1 investido.',
  impressoes: 'Quantas vezes os anúncios foram exibidos.',
  custoQualificado: 'Custo por qualificado = investimento ÷ leads marcados como Qualificado ou Venda na aba Leads, pela data do lead. Calculado sobre as somas do período.',
  taxaQualificacao: 'Taxa de qualificação = leads marcados como Qualificado ou Venda na aba Leads ÷ leads do formulário, pela data do lead, no mesmo recorte.',
  gancho: 'Gancho = visualizações de 3 segundos ÷ impressões × 100. Mede quantas pessoas pararam para assistir o começo do vídeo.',
  thruplays: 'ThruPlays: reproduções de pelo menos 15 segundos (ou do vídeo inteiro, se for mais curto).',
  retencao: 'Retenção = reproduções que chegaram a 25%, 50%, 75% e 100% do vídeo ÷ reproduções iniciadas × 100.',
  fadiga: 'Fadiga: compara o CTR dos 7 primeiros dias ativos do criativo com os 7 dias mais recentes. Se o CTR caiu com segurança estatística e a frequência subiu, o público está cansando do criativo.',
};

export const FADIGA_META: Record<FadigaStatus, { label: string; tone: 'pos' | 'neg' | 'warn' | 'info' | 'none'; texto: string }> = {
  sem_sinal: { label: 'Sem sinal de fadiga', tone: 'none', texto: 'O CTR recente não caiu de forma relevante em relação ao início do criativo.' },
  atencao: { label: 'Atenção', tone: 'warn', texto: 'O CTR recente caiu mais de 20% em relação ao início, mas a diferença ainda pode ser variação normal.' },
  fadiga: { label: 'Fadiga', tone: 'neg', texto: 'O CTR caiu de forma consistente (intervalos de confiança não se sobrepõem) e a frequência subiu: o público está cansando deste criativo.' },
  pouco_volume: { label: 'Fadiga: pouco dado', tone: 'info', texto: 'Ainda não há dados suficientes para avaliar fadiga (precisa de pelo menos 3.000 impressões e 7 dias ativos).' },
};

export function FadigaBadge(p: { status: FadigaStatus; motivo?: string | null; withTip?: boolean }) {
  const m = FADIGA_META[p.status] ?? FADIGA_META.sem_sinal;
  const cls = m.tone === 'none' ? 'o-badge' : `o-badge o-badge--${m.tone}`;
  return (
    <span className="o-row" style={{ gap: 2, display: 'inline-flex' }}>
      <span className={cls}>{p.status === 'fadiga' && <AlertTriangle size={14} aria-hidden="true" />}{m.label}</span>
      {p.withTip !== false && <InfoTip label={`O que significa "${m.label}"?`} text={`${p.motivo || m.texto} ${TIPS.fadiga}`} />}
    </span>
  );
}

export function hasRevenue(rows: Array<{ metricas: MetricasLinha; resultado?: ResultadoInfo }>, totais?: MetricasLinha | null): boolean {
  if (totais && totais.receita !== null) return true;
  return rows.some((r) => r.resultado?.tipo === 'compras' || r.metricas.receita !== null);
}

/** Há algum lead qualificado no recorte? Só então as colunas do funil aparecem. */
export function hasQualificados(rows: Array<{ metricas: MetricasLinha }>, totais?: MetricasLinha | null): boolean {
  if (totais && (totais.qualificados ?? 0) > 0) return true;
  return rows.some((r) => (r.metricas.qualificados ?? 0) > 0);
}
