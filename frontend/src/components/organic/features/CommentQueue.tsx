import { useState } from 'react';
import { AlertOctagon, CheckCircle2, Clock, ExternalLink, Heart, MessageSquare } from 'lucide-react';
import type { ComentarioDTO, FilaResponse } from '../organic.types';
import { useOrganicApi } from '../ui/api';
import { Card } from '../ui/Card';
import { DataGate, EmptyState } from '../ui/StateViews';
import { CommentActions } from '../ui/CommentActions';
import { PostThumb } from '../ui/PostCard';
import { CATEGORY_LABELS, fmtDateTimeBRT, fmtHoras, fmtInt, fmtRelative, safeUrl } from '../ui/format';

const SLA: Record<'ok' | 'atencao' | 'atrasado', { label: string; cls: string; Icon: typeof Clock }> = {
  ok: { label: 'Menos de 2 h', cls: 'o-badge--pos', Icon: CheckCircle2 },
  atencao: { label: 'Entre 2 h e 24 h', cls: 'o-badge--warn', Icon: Clock },
  atrasado: { label: 'Mais de 24 h', cls: 'o-badge--neg', Icon: AlertOctagon },
};

const CAT_CLS: Record<string, string> = {
  possivel_lead: 'o-badge--pos', critica: 'o-badge--neg', pergunta: 'o-badge--info',
};

function plural(n: number, um: string, varios: string): string {
  return `${fmtInt(n)} ${n === 1 ? um : varios}`;
}

function QueueItem(p: { c: ComentarioDTO; podeResponder: boolean; onChanged: (c: ComentarioDTO) => void }) {
  const { c } = p;
  const sla = c.sla ? SLA[c.sla] : null;
  const link = safeUrl(c.midiaPermalink);
  return (
    <li className="o-post" style={{ flexDirection: 'column', gap: 'var(--space-3)' }}>
      <div className="o-row" style={{ gap: 'var(--space-2)' }}>
        {sla && (
          <span className={`o-badge ${sla.cls}`}>
            <sla.Icon size={14} aria-hidden="true" />
            <span className="o-sr-only">Prazo de resposta: </span>{sla.label}
          </span>
        )}
        <span className={`o-badge ${CAT_CLS[c.categoria] ?? ''}`}>{CATEGORY_LABELS[c.categoria]}</span>
        {c.sinais.critica && c.categoria !== 'critica' && <span className="o-badge o-badge--neg">Sinal de crítica</span>}
        {c.sinais.lead && c.categoria !== 'possivel_lead' && <span className="o-badge o-badge--pos">Sinal de lead</span>}
        <span className="o-xs o-muted o-num">{fmtRelative(c.timestamp)} · {fmtDateTimeBRT(c.timestamp)}</span>
      </div>
      <div style={{ display: 'flex', gap: 'var(--space-3)', minWidth: 0 }}>
        <PostThumb src={c.midiaThumbnail} alt={c.midiaLegenda || 'Publicação comentada'} size={48} />
        <div style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' }}>
          <div className="o-small" style={{ fontWeight: 700 }}>
            @{c.usuario}
            {c.likeCount > 0 && (
              <span className="o-xs o-muted" style={{ fontWeight: 500, marginLeft: 'var(--space-2)' }}>
                <Heart size={14} aria-hidden="true" style={{ verticalAlign: -1 }} /> {fmtInt(c.likeCount)} <span className="o-sr-only">curtidas</span>
              </span>
            )}
          </div>
          <p style={{ fontSize: 'var(--fs-md)', overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>{c.texto}</p>
          {c.sinais.termosLead.length > 0 && (
            <div className="o-xs o-muted">Termos de interesse: {c.sinais.termosLead.join(', ')}</div>
          )}
          <div className="o-xs o-dim o-clamp-2">
            No post: {c.midiaLegenda || 'sem legenda'}
            {link && (
              <>
                {' · '}
                <a className="o-link" href={link} target="_blank" rel="noopener noreferrer">
                  ver post <ExternalLink size={14} aria-hidden="true" style={{ verticalAlign: -1 }} />
                  <span className="o-sr-only"> (abre em nova aba)</span>
                </a>
              </>
            )}
          </div>
        </div>
      </div>
      <CommentActions comentario={c} podeResponderPeloPainel={p.podeResponder} onChanged={p.onChanged} compact />
    </li>
  );
}

/** GET fila; header counts + oldest age; items oldest-first with SLA badge, category, sinais, post thumb + link, CommentActions. */
export function CommentQueue(p: { onChanged?: () => void; maxItems?: number }) {
  const st = useOrganicApi<FilaResponse>('fila', { withPeriodo: false });
  const [resolvidos, setResolvidos] = useState<Set<string>>(() => new Set());
  const [showAll, setShowAll] = useState(false);

  const handleChanged = (c: ComentarioDTO) => {
    if (c.status !== 'PENDENTE') setResolvidos((s) => new Set(s).add(c.id));
    else setResolvidos((s) => { const n = new Set(s); n.delete(c.id); return n; });
    p.onChanged?.();
  };

  const d = st.data;
  const subtitle = d
    ? d.total === 0
      ? 'Nenhum comentário importante aguardando resposta.'
      : [
        plural(d.total, 'pendente', 'pendentes'),
        d.totalLeads > 0 ? plural(d.totalLeads, 'possível lead', 'possíveis leads') : null,
        d.totalCriticas > 0 ? plural(d.totalCriticas, 'crítica', 'críticas') : null,
        d.totalPerguntas > 0 ? plural(d.totalPerguntas, 'pergunta', 'perguntas') : null,
        d.maisAntigoHoras !== null ? `mais antigo há ${fmtHoras(d.maisAntigoHoras)}` : null,
        d.janelaDias ? `últimos ${d.janelaDias} dias` : null,
      ].filter(Boolean).join(' · ')
    : 'Possíveis leads, perguntas e críticas sem resposta, do mais antigo para o mais novo.';

  return (
    <Card
      title={<><MessageSquare size={16} aria-hidden="true" /> Fila de respostas</>}
      subtitle={subtitle}
      badge={d && d.total > 0 ? <span className="o-badge o-badge--warn">{fmtInt(d.total)}</span> : undefined}
    >
      <DataGate
        state={st}
        loadingVariant="list"
        isEmpty={(f) => f.itens.filter((c) => !resolvidos.has(c.id)).length === 0}
        empty={<EmptyState title="Fila em dia" description="Não há possíveis leads, perguntas ou críticas aguardando resposta." />}
      >
        {(f) => {
          const itens = f.itens.filter((c) => !resolvidos.has(c.id));
          const limit = p.maxItems && !showAll ? p.maxItems : itens.length;
          const visiveis = itens.slice(0, limit);
          return (
            <div className="o-stack">
              {!f.podeResponderPeloPainel && (
                <p className="o-xs o-muted">
                  Resposta direta pelo painel indisponível (falta a permissão de comentários no token). Responda no Instagram e marque aqui.
                </p>
              )}
              <ul style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }} aria-label="Comentários pendentes">
                {visiveis.map((c) => (
                  <QueueItem key={c.id} c={c} podeResponder={f.podeResponderPeloPainel} onChanged={handleChanged} />
                ))}
              </ul>
              {itens.length > limit && (
                <button type="button" className="o-btn" style={{ alignSelf: 'flex-start' }} onClick={() => setShowAll(true)}>
                  Mostrar todos ({fmtInt(itens.length)})
                </button>
              )}
              {f.total > f.itens.length && (
                <p className="o-xs o-muted">Mostrando {fmtInt(f.itens.length)} de {fmtInt(f.total)} pendentes.</p>
              )}
            </div>
          );
        }}
      </DataGate>
    </Card>
  );
}
