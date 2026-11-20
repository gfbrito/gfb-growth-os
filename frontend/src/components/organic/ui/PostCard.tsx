import { useState } from 'react';
import { ExternalLink, ImageOff, Hourglass } from 'lucide-react';
import type { PostDTO } from '../organic.types';
import { DASH, FORMAT_LABELS, fmtCompact, fmtDateTimeBRT, fmtDec, fmtInt, fmtPct, safeUrl } from './format';
import { GLOSSARY } from './glossary';
import { FORMAT_COLORS } from './charts';

const VIDEO_EXT = /\.(mp4|mov|m4v|webm)(\?|$)/i;

/** loading=lazy decoding=async; neutral local icon placeholder on null/error; never external stock images. */
export function PostThumb(p: { src: string | null; alt: string; size?: number; className?: string }) {
  const size = p.size ?? 64;
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const url = safeUrl(p.src);
  const usable = url && !VIDEO_EXT.test(url) && failedSrc !== url ? url : null;
  const cls = `o-post-thumb${p.className ? ` ${p.className}` : ''}`;
  if (!usable) {
    return (
      <span className={cls} style={{ width: size, height: size }} role="img" aria-label={`${p.alt} (sem miniatura)`}>
        <ImageOff size={Math.max(14, Math.round(size / 3))} aria-hidden="true" />
      </span>
    );
  }
  return (
    <img
      className={cls}
      src={usable}
      alt={p.alt}
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      style={{ width: size, height: size }}
      onError={() => setFailedSrc(usable)}
    />
  );
}

function porMil(v: number | null, reach: number | null): number | null {
  if (v === null || reach === null || reach <= 0) return null;
  return (v / reach) * 1000;
}

function legendaCurta(s: string, max = 90): string {
  const t = s.replace(/\s+/g, ' ').trim();
  if (!t) return 'Publicação sem legenda';
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function RelTag(p: { valor: number | null; mediana?: number | null }) {
  if (p.valor === null || p.mediana === null || p.mediana === undefined || p.mediana <= 0) return null;
  const ratio = p.valor / p.mediana;
  if (Math.abs(ratio - 1) < 0.05) return <span className="o-xs o-muted"> · na mediana</span>;
  const up = ratio > 1;
  return (
    <span className={`o-xs ${up ? 'o-var--good' : 'o-muted'}`}>
      {' '}· {up ? '▲' : '▼'} {fmtDec(ratio, 1)}× a mediana
    </span>
  );
}

export function PostCard(p: {
  post: PostDTO; rank?: number; destaque?: 'intencao' | 'engajamento' | 'alcance';
  referencia?: { medianaIntencaoPorMil?: number | null; medianaTaxaEngajamento?: number | null } | null;
  onOpen?: (post: PostDTO) => void; compact?: boolean;
}) {
  const { post } = p;
  const link = safeUrl(post.permalink);
  const formato = FORMAT_LABELS[post.formato] ?? post.formato;
  const data = fmtDateTimeBRT(post.timestamp);
  const thumbSize = p.compact ? 48 : 72;
  const alt = legendaCurta(post.legenda, 80);
  const salvosMil = porMil(post.saved, post.reach);
  const compMil = porMil(post.shares, post.reach);
  const hl = (k: 'intencao' | 'engajamento' | 'alcance') => (p.destaque === k ? { color: 'var(--o-text)', fontSize: 'var(--fs-lg)' } : undefined);

  const header = (
    <>
      <div style={{ position: 'relative', flex: '0 0 auto' }}>
        <PostThumb src={post.thumbnailUrl} alt={alt} size={thumbSize} />
        {p.rank !== undefined && (
          <span
            className="o-badge"
            style={{ position: 'absolute', top: -6, left: -6, background: 'var(--bg-surface-elevated)', color: 'var(--o-text)' }}
            aria-label={`Posição ${p.rank}`}
          >
            {p.rank}º
          </span>
        )}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)', minWidth: 0, flex: 1 }}>
        <div className="o-row" style={{ gap: 'var(--space-2)' }}>
          <span className="o-badge" style={{ borderColor: FORMAT_COLORS[post.formato], color: 'var(--o-text)' }}>
            <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 2, background: FORMAT_COLORS[post.formato], display: 'inline-block' }} />
            {formato}
          </span>
          <span className="o-xs o-muted o-num">{data}</span>
          {post.maturando && (
            <span className="o-badge o-badge--info" title={GLOSSARY.maturando.tooltip}>
              <Hourglass size={11} aria-hidden="true" /> {GLOSSARY.maturando.label}
            </span>
          )}
          {post.impulsionado === true && <span className="o-badge">Impulsionado</span>}
        </div>
        <div className="o-small o-clamp-2" style={{ color: 'var(--o-text)' }}>{legendaCurta(post.legenda, p.compact ? 90 : 160)}</div>
      </div>
    </>
  );

  const metrics = (
    <dl className="o-post-metrics">
      <div className="o-post-metric">
        <dt>Alcance</dt>
        <dd style={hl('alcance')}>{fmtInt(post.reach)}</dd>
      </div>
      {!p.compact && (
        <>
          <div className="o-post-metric">
            <dt>Salvamentos</dt>
            <dd>{fmtInt(post.saved)}{salvosMil !== null && <span className="o-xs o-muted" style={{ fontWeight: 500 }}> · {fmtDec(salvosMil, 1)} por mil</span>}</dd>
          </div>
          <div className="o-post-metric">
            <dt>Compartilhamentos</dt>
            <dd>{fmtInt(post.shares)}{compMil !== null && <span className="o-xs o-muted" style={{ fontWeight: 500 }}> · {fmtDec(compMil, 1)} por mil</span>}</dd>
          </div>
        </>
      )}
      <div className="o-post-metric">
        <dt title={GLOSSARY.intencaoPorMil.tooltip}>{GLOSSARY.intencaoPorMil.label}</dt>
        <dd style={hl('intencao')}>
          {post.intencaoPorMil === null ? DASH : fmtDec(post.intencaoPorMil, 1)}
          {!p.compact && <RelTag valor={post.intencaoPorMil} mediana={p.referencia?.medianaIntencaoPorMil} />}
        </dd>
      </div>
      <div className="o-post-metric">
        <dt title={GLOSSARY.taxaEngajamentoPost.tooltip}>{GLOSSARY.taxaEngajamentoPost.label}</dt>
        <dd style={hl('engajamento')}>
          {fmtPct(post.taxaEngajamento, 2)}
          {!p.compact && <RelTag valor={post.taxaEngajamento} mediana={p.referencia?.medianaTaxaEngajamento} />}
        </dd>
      </div>
      {!p.compact && post.views !== null && (
        <div className="o-post-metric">
          <dt>Visualizações</dt>
          <dd>{fmtCompact(post.views)}</dd>
        </div>
      )}
      {!p.compact && (
        <>
          <div className="o-post-metric">
            <dt title={post.formato === 'REELS' ? 'A Meta não informa seguidores ganhos por Reels' : 'Contas que começaram a seguir o perfil a partir deste post'}>Seguidores ganhos</dt>
            <dd>{post.follows === null ? (post.formato === 'REELS' ? <span className="o-muted" title="A Meta não informa para Reels">n/d (Reels)</span> : DASH) : fmtInt(post.follows)}</dd>
          </div>
          <div className="o-post-metric">
            <dt title={post.formato === 'REELS' ? 'A Meta não informa visitas ao perfil por Reels' : 'Visitas ao perfil a partir deste post'}>Visitas ao perfil</dt>
            <dd>{post.profileVisits === null ? (post.formato === 'REELS' ? <span className="o-muted" title="A Meta não informa para Reels">n/d (Reels)</span> : DASH) : fmtInt(post.profileVisits)}</dd>
          </div>
        </>
      )}
    </dl>
  );

  return (
    <article className="o-post o-post--col" aria-label={`${formato} de ${data}`}>
      {p.onOpen ? (
        <button
          type="button"
          className="o-open-btn"
          onClick={() => p.onOpen?.(post)}
          aria-label={`Abrir detalhes: ${formato} de ${data}. ${alt}`}
        >
          {header}
        </button>
      ) : (
        <div style={{ display: 'flex', gap: 'var(--space-3)', minWidth: 0 }}>{header}</div>
      )}
      {metrics}
      {post.avisosPtPt.length > 0 && !p.compact && (
        <ul className="o-xs o-muted" style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 2 }}>
          {post.avisosPtPt.map((a, i) => <li key={i}>{a}</li>)}
        </ul>
      )}
      {link && (
        <a href={link} target="_blank" rel="noopener noreferrer" className="o-link o-small" style={{ alignSelf: 'flex-start', display: 'inline-flex', alignItems: 'center', gap: 'var(--space-1)', minHeight: 28 }}>
          Ver no Instagram <ExternalLink size={12} aria-hidden="true" />
          <span className="o-sr-only"> (abre em nova aba)</span>
        </a>
      )}
    </article>
  );
}
