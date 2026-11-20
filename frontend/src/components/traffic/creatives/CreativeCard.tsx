import { Film, Image as ImageIcon, Images, Layers, Shapes } from 'lucide-react';
import type { CriativoCard, ResultadoInfo } from '../traffic.types';
import { CreativeThumb, FadigaBadge, fmtCount, fmtRate, fmtRoas } from '../campaigns/common';

export const TIPO_LABEL: Record<CriativoCard['tipo'], string> = {
  video: 'Vídeo', imagem: 'Imagem', carrossel: 'Carrossel', outro: 'Outro formato',
};

export function TipoIcon(p: { tipo: CriativoCard['tipo']; size?: number }) {
  const s = p.size ?? 11;
  if (p.tipo === 'video') return <Film size={s} aria-hidden="true" />;
  if (p.tipo === 'imagem') return <ImageIcon size={s} aria-hidden="true" />;
  if (p.tipo === 'carrossel') return <Images size={s} aria-hidden="true" />;
  return <Shapes size={s} aria-hidden="true" />;
}

export function creativeTitle(c: { titulo: string | null; tipo: CriativoCard['tipo'] }): string {
  const t = (c.titulo ?? '').replace(/\s+/g, ' ').trim();
  return t || `${TIPO_LABEL[c.tipo]} sem título`;
}

export function DynamicBadge(p: { n: number }) {
  return (
    <span className="o-badge o-badge--info" title={p.n > 1 ? `Anúncio dinâmico com ${p.n} vídeos/imagens: os números deste cartão juntam todos eles.` : 'Anúncio dinâmico (a Meta varia textos/formatos) com um único arquivo de mídia.'}>
      <Layers size={14} aria-hidden="true" />{p.n > 1 ? `Dinâmico · ${p.n} ativos` : 'Dinâmico'}
    </span>
  );
}

export function UsageText(p: { anuncios: number; campanhas: number }) {
  return (
    <span className="o-xs o-muted">
      em {p.anuncios} {p.anuncios === 1 ? 'anúncio' : 'anúncios'} · {p.campanhas} {p.campanhas === 1 ? 'campanha' : 'campanhas'}
    </span>
  );
}

export function CreativeCardView(p: { c: CriativoCard; resultado: ResultadoInfo; money: (v: number | null) => string; onOpen: (key: string) => void; compact?: boolean }) {
  const { c, resultado } = p;
  const title = creativeTitle(c);
  const m = c.metricas;
  return (
    <article className="tf-cr-card" aria-label={`${TIPO_LABEL[c.tipo]}: ${title}`}>
      <button type="button" className="tf-cr-open" onClick={() => p.onOpen(c.key)} aria-label={`Abrir detalhes do criativo: ${title}`}>
        <div className="tf-cr-media" style={p.compact ? { aspectRatio: '16 / 9' } : undefined}>
          <CreativeThumb src={c.thumb} alt="" width="100%" height="100%" />
          <div className="tf-cr-badges">
            <span className="o-badge"><TipoIcon tipo={c.tipo} />{TIPO_LABEL[c.tipo]}</span>
            {c.dinamico && <DynamicBadge n={c.ativos_no_criativo} />}
            <span className={c.ativo ? 'o-badge o-badge--pos' : 'o-badge'}>{c.ativo ? 'Veiculando' : 'Parado'}</span>
          </div>
        </div>
        <div className="tf-cr-body">
          <div className="tf-cr-title o-clamp-2">{title}</div>
          <dl className="tf-card-metrics">
            <div><dt>Investimento</dt><dd>{p.money(m.investimento)}</dd></div>
            <div><dt>{resultado.label}</dt><dd>{fmtCount(m.resultados)}</dd></div>
            <div><dt>{resultado.custo_label}</dt><dd>{p.money(m.custo)}</dd></div>
            <div><dt>CTR</dt><dd>{fmtRate(m.ctr)}</dd></div>
            {c.tipo === 'video' && <div><dt>Gancho</dt><dd>{fmtRate(m.gancho, 1)}</dd></div>}
            {m.roas !== null && <div><dt>ROAS</dt><dd>{fmtRoas(m.roas)}</dd></div>}
          </dl>
        </div>
      </button>
      <div className="tf-cr-foot">
        <FadigaBadge status={c.fadiga} />
        <UsageText anuncios={c.anuncios} campanhas={c.campanhas} />
      </div>
    </article>
  );
}
