import { useId, useState } from 'react';
import { Check, EyeOff, ExternalLink, Send, Sparkles, Undo2 } from 'lucide-react';
import { ApiError, apiFetch } from '../../../api';
import { comentarioIaLigada } from '../../automations/sugestoes';
import type { ComentarioDTO, ComentarioStatus, ResponderResponse, StatusComentarioResponse } from '../organic.types';
import { organicRequest, useOrganic } from './api';
import type { ApiFailure } from './api';
import { fmtDateTimeBRT, safeUrl } from './format';

const MAX_LEN = 2200;

const FONTE_LABEL: Record<string, string> = {
  meta: 'respondido no Instagram', manual: 'marcado como respondido', painel: 'respondido pelo painel', legado: 'marcado como respondido',
};

/**
 * podeResponderPeloPainel: textarea + "Publicar resposta" → POST responder {texto};
 * otherwise "Responder no Instagram" link + "Marcar como respondido" → POST responder {}.
 * "Ignorar" → IGNORADO; "Desfazer" when status ≠ PENDENTE and fonteResposta ≠ 'meta' → PENDENTE.
 */
export function CommentActions(p: {
  comentario: ComentarioDTO; podeResponderPeloPainel: boolean; onChanged: (c: ComentarioDTO) => void; compact?: boolean;
}) {
  const ctx = useOrganic();
  const c = p.comentario;
  const [texto, setTexto] = useState('');
  const [busy, setBusy] = useState<null | 'publicar' | 'marcar' | 'status' | 'ia'>(null);
  const [error, setError] = useState<ApiFailure | null>(null);
  const [showReply, setShowReply] = useState(!p.compact);
  const [ok, setOk] = useState<string | null>(null);
  const textareaId = useId();
  const counterId = useId();
  const permalink = safeUrl(c.midiaPermalink);

  const done = (novo: ComentarioDTO, msg: string) => {
    setOk(msg);
    setError(null);
    p.onChanged(novo);
    ctx.requestRefresh();
  };

  const responder = async (comTexto: boolean) => {
    const body = comTexto ? { texto: texto.trim() } : {};
    setBusy(comTexto ? 'publicar' : 'marcar');
    setError(null);
    setOk(null);
    const r = await organicRequest<ResponderResponse>(ctx, `comentarios/${encodeURIComponent(c.id)}/responder`, { method: 'POST', body });
    setBusy(null);
    if (!r.ok) { setError(r.error); return; }
    if (comTexto) setTexto('');
    done(r.data.comentario, r.data.publicadoNoInstagram ? 'Resposta publicada no Instagram.' : 'Marcado como respondido.');
  };

  const setStatus = async (status: ComentarioStatus) => {
    setBusy('status');
    setError(null);
    setOk(null);
    const r = await organicRequest<StatusComentarioResponse>(ctx, `comentarios/${encodeURIComponent(c.id)}/status`, { method: 'POST', body: { status } });
    setBusy(null);
    if (!r.ok) { setError(r.error); return; }
    done(r.data.comentario, status === 'IGNORADO' ? 'Comentário ignorado.' : 'Comentário voltou para pendentes.');
  };

  // 6.7: a IA sugere; a resposta só sai depois da aprovação na tela de Sugestões da IA (aba Automações).
  const pedirSugestao = async () => {
    setBusy('ia');
    setError(null);
    setOk(null);
    try {
      // A IA pode levar até o tempo limite dela (30 s); a tela espera um pouco mais.
      await apiFetch('/api/ai/comment-replies', { method: 'POST', body: { clientId: ctx.clientId, ig: ctx.igUserId, commentId: c.id }, timeoutMs: 45_000 });
      setOk('Sugestão criada. Revise e aprove em Automações, Sugestões da IA. Nada foi publicado.');
    } catch (e) {
      const ae = e instanceof ApiError ? e : null;
      setError({ status: ae?.status ?? 0, code: ae?.code ?? 'NETWORK', message: ae && ae.status > 0 && ae.message ? ae.message : 'Não foi possível pedir a sugestão. Tente de novo.' });
    } finally {
      setBusy(null);
    }
  };

  const pendente = c.status === 'PENDENTE';
  const podePedirIa = pendente && ctx.userRole === 'MASTER_AGENCY' && comentarioIaLigada();
  const podeDesfazer = !pendente && c.fonteResposta !== 'meta';
  const trimmed = texto.trim();
  const btnCls = p.compact ? 'o-btn' : 'o-btn';

  return (
    <div className="o-stack" style={{ gap: 'var(--space-2)' }}>
      {!pendente && (
        <div className="o-xs o-muted">
          {c.status === 'IGNORADO'
            ? 'Ignorado.'
            : `${c.fonteResposta ? FONTE_LABEL[c.fonteResposta] ?? 'respondido' : 'respondido'}${c.respondidoEm ? ` em ${fmtDateTimeBRT(c.respondidoEm)}` : ''}`.replace(/^./, (m) => m.toUpperCase())}
        </div>
      )}

      {pendente && p.podeResponderPeloPainel && showReply && (
        <form
          className="o-stack"
          style={{ gap: 'var(--space-2)' }}
          onSubmit={(e) => { e.preventDefault(); if (trimmed && !busy) void responder(true); }}
        >
          <label htmlFor={textareaId} className="o-small o-muted">Sua resposta para @{c.usuario}</label>
          <textarea
            id={textareaId}
            className="o-input"
            rows={p.compact ? 2 : 3}
            maxLength={MAX_LEN}
            value={texto}
            onChange={(e) => setTexto(e.target.value)}
            aria-describedby={counterId}
            disabled={busy !== null}
            style={{ resize: 'vertical' }}
          />
          <div className="o-row" style={{ justifyContent: 'space-between' }}>
            <span id={counterId} className="o-xs o-dim o-num">{texto.length}/{MAX_LEN}</span>
            <button type="submit" className={`${btnCls} o-btn--primary`} disabled={!trimmed || busy !== null}>
              <Send size={14} aria-hidden="true" /> {busy === 'publicar' ? 'Publicando…' : 'Publicar resposta'}
            </button>
          </div>
        </form>
      )}

      <div className="o-row" style={{ gap: 'var(--space-2)' }}>
        {pendente && p.podeResponderPeloPainel && !showReply && (
          <button type="button" className={`${btnCls} o-btn--primary`} onClick={() => setShowReply(true)}>
            <Send size={14} aria-hidden="true" /> Responder
          </button>
        )}
        {pendente && !p.podeResponderPeloPainel && permalink && (
          <a className={btnCls} href={permalink} target="_blank" rel="noopener noreferrer">
            <ExternalLink size={14} aria-hidden="true" /> Responder no Instagram
            <span className="o-sr-only"> (abre em nova aba)</span>
          </a>
        )}
        {podePedirIa && (
          <button type="button" className={btnCls} disabled={busy !== null} onClick={() => void pedirSugestao()}>
            <Sparkles size={14} aria-hidden="true" /> {busy === 'ia' ? 'Pedindo sugestão…' : 'Sugerir resposta com IA'}
          </button>
        )}
        {pendente && (
          <button type="button" className={btnCls} disabled={busy !== null} onClick={() => void responder(false)}>
            <Check size={14} aria-hidden="true" /> {busy === 'marcar' ? 'Salvando…' : 'Marcar como respondido'}
          </button>
        )}
        {pendente && (
          <button type="button" className={`${btnCls} o-btn--ghost`} disabled={busy !== null} onClick={() => void setStatus('IGNORADO')}>
            <EyeOff size={14} aria-hidden="true" /> Ignorar
          </button>
        )}
        {podeDesfazer && (
          <button type="button" className={`${btnCls} o-btn--ghost`} disabled={busy !== null} onClick={() => void setStatus('PENDENTE')}>
            <Undo2 size={14} aria-hidden="true" /> {busy === 'status' ? 'Salvando…' : 'Desfazer'}
          </button>
        )}
      </div>

      {error && (
        <div role="alert" className="o-small" style={{ color: 'var(--o-neg)' }}>
          {error.message}
          {error.retryAfterS ? ` Tente de novo em ${Math.ceil(error.retryAfterS)} s.` : ''}
        </div>
      )}
      {ok && !error && <div role="status" className="o-xs o-muted">{ok}</div>}
    </div>
  );
}
