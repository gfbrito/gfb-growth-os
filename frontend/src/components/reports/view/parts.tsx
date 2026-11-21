/**
 * Peças do relatório, todas puras (só props). Usadas tanto pelas seções padrão
 * quanto pelos blocos do construtor (ReportBlockView), então cada uma funciona sozinha.
 */
import { useState } from 'react';
import {
  AlertTriangle, ArrowDownRight, ArrowRight, ArrowUpRight, CalendarCheck, CheckCircle2, Flag, ImageOff, Info,
  ListChecks, Minus, TrendingDown, TrendingUp,
} from 'lucide-react';
import { InfoTip } from '../../organic/ui/InfoTip';
import { BoletimBody } from '../../organic/OrganicReportModal';
import type { BoletimResponse } from '../../organic/organic.types';
import type { Insight, MetaItem, Metric, ReportData, ReportNote, ReportPayload, SecaoKey } from '../report.types';
import { SerieDiaria } from './charts';
import {
  DASH, fmtData, fmtDataFlex, fmtDataHora, fmtDelta, fmtValor, isNum, plural, progresso, rotulosComparacao,
  textoAjuda, tomDaVariacao, variacao, type Variacao,
} from './format';

/* ------------------------------------------------------------------ métricas */

function LinhaVariacao(p: { v: Variacao; polaridade: Metric['polaridade']; rotulo: string; rotuloLongo: string }) {
  if (p.v.estado !== 'ok') {
    return (
      <span className="rv-var rv-var--none">
        <Minus size={14} aria-hidden="true" />
        <span>{p.v.estado === 'sem_dado' ? 'sem dado' : 'sem histórico'}</span>
        <span className="rv-var-cmp">vs {p.rotulo}</span>
      </span>
    );
  }
  const tom = tomDaVariacao(p.v.direcao, p.polaridade);
  const Icon = p.v.direcao === 'up' ? ArrowUpRight : p.v.direcao === 'down' ? ArrowDownRight : ArrowRight;
  const palavra = p.v.direcao === 'up' ? 'aumento' : p.v.direcao === 'down' ? 'queda' : 'estável';
  const juizo = tom === 'good' ? ', melhora' : tom === 'bad' ? ', piora' : '';
  return (
    <span className={`rv-var rv-var--${tom}`}>
      <Icon size={14} aria-hidden="true" />
      <span className="o-sr-only">{palavra}{juizo} de </span>
      <span className="o-num">{fmtDelta(p.v)}</span>
      <span className="rv-var-cmp"><span aria-hidden="true">vs {p.rotulo}</span><span className="o-sr-only">em relação a {p.rotuloLongo}</span></span>
    </span>
  );
}

/** Card de uma métrica: número grande, variação vs mês anterior e vs ano anterior, "?" com ajuda. */
export function MetricCard(p: { m: Metric; mes: string; destaque?: boolean }) {
  const { m } = p;
  const r = rotulosComparacao(p.mes);
  const valorTxt = m.valor === null ? 'sem dado' : fmtValor(m.valor, m.formato);
  return (
    <div className={`rv-metric${p.destaque ? ' rv-metric--big' : ''}`}>
      <div className="rv-metric-head">
        <span className="rv-metric-label">{m.rotulo}</span>
        <span className="rv-noprint"><InfoTip text={textoAjuda(m)} label={`O que é ${m.rotulo}?`} /></span>
      </div>
      <div className="rv-metric-value o-num" style={{ '--rv-len': Math.max(valorTxt.length, 4) } as React.CSSProperties} title={valorTxt}>
        {m.valor === null ? <span className="rv-metric-null">sem dado</span> : valorTxt}
      </div>
      <div className="rv-metric-vars">
        <LinhaVariacao v={variacao(m.valor, m.anterior, m.formato)} polaridade={m.polaridade} rotulo={r.anterior} rotuloLongo={r.anteriorLongo} />
        <LinhaVariacao v={variacao(m.valor, m.ano_anterior, m.formato)} polaridade={m.polaridade} rotulo={r.anoAnterior} rotuloLongo={r.anoAnteriorLongo} />
      </div>
    </div>
  );
}

export function MetricGrid(p: { metricas: Metric[]; mes: string }) {
  if (p.metricas.length === 0) return <p className="rv-empty">Nenhum indicador disponível neste mês.</p>;
  return (
    <div className="rv-metric-grid">
      {p.metricas.map((m) => <MetricCard key={m.chave} m={m} mes={p.mes} />)}
    </div>
  );
}

/* ------------------------------------------------------------------ destaques */

const INSIGHT_ICON = { positivo: TrendingUp, negativo: TrendingDown, neutro: Info } as const;
const INSIGHT_SR = { positivo: 'Ponto positivo', negativo: 'Ponto de atenção', neutro: 'Observação' } as const;

export function Destaques(p: { itens: Insight[] }) {
  if (p.itens.length === 0) return <p className="rv-empty">Sem destaques automáticos neste mês.</p>;
  return (
    <ul className="rv-insights">
      {p.itens.map((it, i) => {
        const Icon = INSIGHT_ICON[it.tipo] ?? Info;
        return (
          <li key={i} className={`rv-insight rv-insight--${it.tipo}`}>
            <span className="rv-insight-icon" aria-hidden="true"><Icon size={16} /></span>
            <span><span className="o-sr-only">{INSIGHT_SR[it.tipo]}: </span>{it.texto}</span>
          </li>
        );
      })}
    </ul>
  );
}

/* ------------------------------------------------------------------ metas */

const STATUS_ROTULO: Record<MetaItem['status'], string> = { verde: 'No caminho', amarelo: 'Atenção', vermelho: 'Fora do ritmo' };

export function Metas(p: { itens: MetaItem[] }) {
  if (p.itens.length === 0) return <p className="rv-empty">Nenhuma meta cadastrada para este cliente.</p>;
  return (
    <ul className="rv-metas">
      {p.itens.map((it, i) => {
        const prog = progresso(it.atual, it.alvo);
        const esp = progresso(it.esperado_ate_hoje, it.alvo);
        const pctTxt = prog === null ? DASH : `${Math.round(prog * 100)}%`;
        return (
          <li key={i} className={`rv-meta rv-meta--${it.status}`}>
            <div className="rv-meta-head">
              <span className="rv-meta-label">{it.rotulo}</span>
              <span className="rv-status"><span className="rv-status-dot" aria-hidden="true" />{STATUS_ROTULO[it.status]}</span>
            </div>
            <div className="rv-meta-nums">
              <b className="o-num">{it.atual === null ? 'sem dado' : fmtValor(it.atual, it.formato)}</b>
              <span className="o-muted"> de {fmtValor(it.alvo, it.formato)} ({pctTxt})</span>
            </div>
            <div
              className="rv-bar"
              role="progressbar"
              aria-label={it.rotulo}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={prog === null ? undefined : Math.min(100, Math.round(prog * 100))}
              aria-valuetext={`${pctTxt} da meta${esp !== null ? `; esperado até hoje ${Math.round(esp * 100)}%` : ''}. ${STATUS_ROTULO[it.status]}.`}
            >
              <span className="rv-bar-fill" style={{ width: `${Math.min(100, (prog ?? 0) * 100)}%` }} />
              {esp !== null && <span className="rv-bar-mark" style={{ left: `${Math.min(100, esp * 100)}%` }} aria-hidden="true" />}
            </div>
            {it.esperado_ate_hoje !== null && (
              <div className="rv-meta-hint">
                <span className="rv-bar-mark-legend" aria-hidden="true" /> Esperado até hoje: {fmtValor(it.esperado_ate_hoje, it.formato)}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/* ------------------------------------------------------------------ funil */

export function Funil(p: { funil: NonNullable<ReportData['funil']> }) {
  const etapas = p.funil.etapas;
  if (etapas.length === 0) return <p className="rv-empty">Funil sem etapas neste mês.</p>;
  const max = Math.max(1, ...etapas.map((e) => e.valor ?? 0));
  return (
    <ol className="rv-funil">
      {etapas.map((e, i) => (
        <li key={e.chave} className="rv-funil-step">
          {i > 0 && (
            <div className="rv-funil-rate">
              <ArrowDownRight size={14} aria-hidden="true" />
              {isNum(e.taxa_da_anterior)
                ? <span><b className="o-num">{fmtValor(e.taxa_da_anterior, 'pct')}</b> da etapa anterior</span>
                : <span className="o-muted">taxa sem dado</span>}
            </div>
          )}
          <div className="rv-funil-row">
            <span className="rv-funil-label">
              {e.rotulo}
              {e.ajuda && <span className="rv-noprint"><InfoTip text={e.ajuda} label={`O que é ${e.rotulo}?`} /></span>}
            </span>
            <span className="rv-funil-value o-num">{e.valor === null ? 'sem dado' : fmtValor(e.valor, 'numero')}</span>
          </div>
          <div className="rv-funil-track" aria-hidden="true">
            <span className="rv-funil-fill" style={{ width: `${e.valor === null ? 0 : Math.max(1.5, (e.valor / max) * 100)}%` }} />
          </div>
        </li>
      ))}
    </ol>
  );
}

/* ------------------------------------------------------------------ tabelas */

function Tabela(p: { titulo: string; colunas: string[]; linhas: React.ReactNode[][]; vazio: string }) {
  if (p.linhas.length === 0) return <p className="rv-empty">{p.vazio}</p>;
  return (
    <div className="o-table-wrap rv-table-wrap" role="region" aria-label={p.titulo} tabIndex={0}>
      <table className="o-table rv-table">
        <caption className="o-sr-only">{p.titulo}</caption>
        <thead>
          <tr>{p.colunas.map((c, i) => <th key={i} scope="col" className={i > 0 ? 'o-r' : undefined}>{c}</th>)}</tr>
        </thead>
        <tbody>
          {p.linhas.map((l, i) => (
            <tr key={i}>
              {l.map((c, j) => (j === 0 ? <th key={j} scope="row" className="rv-table-name">{c}</th> : <td key={j} className="o-r o-num">{c}</td>))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function TabelaCampanhas(p: { trafego: NonNullable<ReportData['trafego']> }) {
  const t = p.trafego;
  return (
    <Tabela
      titulo="Campanhas do mês"
      colunas={['Campanha', 'Investimento', t.tipo_resultado || 'Resultados', 'Custo por resultado', 'CTR']}
      linhas={t.campanhas.map((c) => [c.nome, fmtValor(c.investimento, 'moeda'), fmtValor(c.resultados, 'numero'), fmtValor(c.custo_por_resultado, 'moeda'), fmtValor(c.ctr, 'pct')])}
      vazio="Nenhuma campanha com investimento neste mês."
    />
  );
}

export function TabelaProdutos(p: { vendas: NonNullable<ReportData['vendas']> }) {
  return (
    <Tabela
      titulo="Produtos mais vendidos"
      colunas={['Produto', 'Faturamento', 'Pedidos']}
      linhas={p.vendas.top_produtos.map((x) => [x.nome, fmtValor(x.valor, 'moeda'), fmtValor(x.pedidos, 'numero')])}
      vazio="Nenhum produto vendido neste mês."
    />
  );
}

/* ------------------------------------------------------------------ criativos */

function Miniatura(p: { src: string | null; alt: string }) {
  const [erro, setErro] = useState(false);
  if (!p.src || erro) {
    return (
      <div className="rv-thumb rv-thumb--none" role="img" aria-label="Sem miniatura">
        <ImageOff size={20} aria-hidden="true" />
      </div>
    );
  }
  return <img className="rv-thumb" src={p.src} alt={p.alt} loading="lazy" decoding="async" onError={() => setErro(true)} />;
}

export function GradeCriativos(p: { trafego: NonNullable<ReportData['trafego']>; thumbUrl: (key: string) => string }) {
  const t = p.trafego;
  if (t.criativos.length === 0) return <p className="rv-empty">Nenhum criativo com investimento neste mês.</p>;
  return (
    <ul className="rv-creatives">
      {t.criativos.map((c) => (
        <li key={c.key} className="rv-creative">
          <Miniatura src={c.thumb_key ? p.thumbUrl(c.thumb_key) : null} alt={`Miniatura do criativo ${c.titulo}`} />
          <div className="rv-creative-body">
            <div className="rv-creative-title" title={c.titulo}>{c.titulo || 'Sem título'}</div>
            {c.tipo && <div className="rv-creative-type">{c.tipo}</div>}
            <dl className="rv-creative-metrics">
              <div><dt>Investimento</dt><dd className="o-num">{fmtValor(c.investimento, 'moeda')}</dd></div>
              <div><dt>{t.tipo_resultado || 'Resultados'}</dt><dd className="o-num">{fmtValor(c.resultados, 'numero')}</dd></div>
              <div><dt>Custo por resultado</dt><dd className="o-num">{fmtValor(c.custo_por_resultado, 'moeda')}</dd></div>
              <div><dt>CTR</dt><dd className="o-num">{fmtValor(c.ctr, 'pct')}</dd></div>
            </dl>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function AvisoReprocessamento(p: { texto: string }) {
  return (
    <div className="rv-alert" role="note">
      <AlertTriangle size={16} aria-hidden="true" />
      <span>{p.texto}</span>
    </div>
  );
}

/* ------------------------------------------------------------------ vendas */

export function GraficoVendas(p: { vendas: NonNullable<ReportData['vendas']> }) {
  const d = p.vendas.diario;
  if (d.length === 0 || !d.some((x) => x.valor > 0)) return <p className="rv-empty">Sem faturamento diário registrado no mês.</p>;
  const total = d.reduce((s, x) => s + x.valor, 0);
  const melhor = d.reduce((a, b) => (b.valor > a.valor ? b : a));
  return (
    <SerieDiaria
      titulo="Faturamento por dia"
      resumo={`Total de ${fmtValor(total, 'moeda')} no mês; melhor dia ${fmtData(melhor.data)} com ${fmtValor(melhor.valor, 'moeda')}.`}
      pontos={d.map((x) => ({ data: x.data, valor: x.valor, extra: `${fmtValor(x.pedidos, 'numero')} ${plural(x.pedidos, 'pedido', 'pedidos')}` }))}
      formato="moeda"
      tipo="barras"
      rotuloValor="Faturamento"
      rotuloExtra="Pedidos"
    />
  );
}

export function Pendentes(p: { n: number }) {
  if (p.n <= 0) return null;
  return (
    <p className="rv-hint">
      {fmtValor(p.n, 'numero')} {plural(p.n, 'pedido pendente ainda não conta', 'pedidos pendentes ainda não contam')} no faturamento.
    </p>
  );
}

/* ------------------------------------------------------------------ instagram */

type ContaIG = NonNullable<ReportData['instagram']>['contas'][number];

function boletimValido(b: unknown): b is BoletimResponse {
  if (!b || typeof b !== 'object') return false;
  const o = b as Partial<BoletimResponse>;
  return !!o.kpis && !!o.periodo && Array.isArray(o.top3) && !!o.extras;
}

export function CurvaSeguidores(p: { conta: ContaIG }) {
  const s = p.conta.seguidores_diario;
  if (s.length < 2) return <p className="rv-empty">Poucos dias registrados para desenhar a curva de seguidores.</p>;
  const ini = s[0];
  const fim = s[s.length - 1];
  const saldo = fim.seguidores - ini.seguidores;
  return (
    <SerieDiaria
      titulo={`Seguidores de @${p.conta.username} por dia`}
      resumo={`De ${fmtValor(ini.seguidores, 'numero')} em ${fmtData(ini.data)} para ${fmtValor(fim.seguidores, 'numero')} em ${fmtData(fim.data)} (${saldo >= 0 ? '+' : '−'}${fmtValor(Math.abs(saldo), 'numero')}). O eixo não começa em zero.`}
      pontos={s.map((x) => ({ data: x.data, valor: x.seguidores }))}
      formato="numero"
      tipo="linha"
      rotuloValor="Seguidores"
      altura={160}
    />
  );
}

export function InstagramConta(p: { conta: ContaIG; clientName: string; curva?: boolean }) {
  const { conta } = p;
  return (
    <div className="rv-ig">
      {boletimValido(conta.boletim)
        ? <BoletimBody b={conta.boletim} clientName={p.clientName} />
        : <p className="rv-empty">@{conta.username}: boletim do mês indisponível.</p>}
      {p.curva !== false && (
        <div className="rv-ig-curve">
          <h4 className="rv-h4">Curva de seguidores</h4>
          <CurvaSeguidores conta={conta} />
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ listas */

export function LinhaDoTempo(p: { itens: ReportData['linha_do_tempo'] }) {
  if (p.itens.length === 0) return <p className="rv-empty">Nenhum marco registrado no mês.</p>;
  const itens = [...p.itens].sort((a, b) => a.data.localeCompare(b.data));
  return (
    <ol className="rv-timeline">
      {itens.map((it, i) => (
        <li key={i} className={`rv-tl-item rv-tl-item--${it.origem}`}>
          <span className="rv-tl-icon" aria-hidden="true">{it.origem === 'marco' ? <Flag size={14} /> : <CheckCircle2 size={14} />}</span>
          <time className="rv-tl-date o-num" dateTime={it.data}>{fmtDataFlex(it.data)}</time>
          <span className="rv-tl-text"><span className="o-sr-only">{it.origem === 'marco' ? 'Marco' : 'Tarefa'}: </span>{it.texto}</span>
        </li>
      ))}
    </ol>
  );
}

export function Entregas(p: { itens: ReportData['entregas'] }) {
  if (p.itens.length === 0) return <p className="rv-empty">Nenhuma entrega concluída neste mês.</p>;
  const itens = [...p.itens].sort((a, b) => a.concluida_em.localeCompare(b.concluida_em));
  return (
    <>
      <p className="rv-count"><ListChecks size={16} aria-hidden="true" /> {itens.length} {plural(itens.length, 'entrega concluída', 'entregas concluídas')}</p>
      <ul className="rv-deliveries">
        {itens.map((it, i) => (
          <li key={i}>
            <CalendarCheck size={14} aria-hidden="true" className="rv-deliv-icon" />
            <span className="rv-deliv-title">{it.titulo}</span>
            <time className="rv-deliv-date o-num" dateTime={it.concluida_em}>{fmtDataFlex(it.concluida_em)}</time>
          </li>
        ))}
      </ul>
    </>
  );
}

/* ------------------------------------------------------------------ notas */

/** Nota do analista em modo leitura. */
export function NotaLeitura(p: { nota: ReportNote; geral?: boolean }) {
  return (
    <aside className={`rv-note${p.geral ? ' rv-note--geral' : ''}`} aria-label={p.geral ? 'Comentário do analista sobre o mês' : 'Comentário do analista'}>
      <div className="rv-note-head">{p.geral ? 'Comentário do analista' : 'Comentário'}</div>
      <p className="rv-note-text">{p.nota.texto}</p>
      <div className="rv-note-meta">{p.nota.autor ? `${p.nota.autor} · ` : ''}atualizado em {fmtDataHora(p.nota.atualizado_em)}</div>
    </aside>
  );
}

/**
 * Slot de nota de uma seção: renderNote (editor da aba interna) se vier; senão a nota salva em leitura;
 * senão nada (sem bloco vazio).
 */
export function NotaSlot(p: { payload: ReportPayload; secao: SecaoKey | 'geral'; renderNote?: (s: SecaoKey | 'geral') => React.ReactNode }) {
  if (p.renderNote) {
    const n = p.renderNote(p.secao);
    return n == null || n === false ? null : <div className="rv-note-slot">{n}</div>;
  }
  const nota = p.payload.notas[p.secao];
  if (!nota || !nota.texto.trim()) return null;
  return <NotaLeitura nota={nota} geral={p.secao === 'geral'} />;
}

