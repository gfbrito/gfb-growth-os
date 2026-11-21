import { useEffect, useId, useState } from 'react';
import { Button } from '../ui/Button';
import type { ReportNote, SecaoKey } from './report.types';

/** Resposta de GET/PUT /api/reports/:clientId/notes/:mes?secao=X. */
interface NoteDTO {
  mes: string;
  secao?: SecaoKey | 'geral';
  texto: string;
  autor: string | null;
  atualizado_em: string | null;
  pode_editar: boolean;
}

const MAX = 4000;

export const SECAO_LABEL: Record<SecaoKey | 'geral', string> = {
  geral: 'Resumo do mês',
  resumo: 'Resumo executivo',
  metas: 'Metas',
  vendas: 'Vendas',
  trafego: 'Tráfego pago',
  funil: 'Funil',
  instagram: 'Instagram',
  linha_do_tempo: 'Linha do tempo',
  entregas: 'Entregas',
};

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
}

/** Texto do comentário, só leitura (link público e cliente). Sem texto, não renderiza nada. */
export function NoteText({ secao, note }: { secao: SecaoKey | 'geral'; note: ReportNote | null | undefined }) {
  if (!note?.texto) return null;
  return (
    <aside className="o-card rep-note" style={{ padding: 'var(--o-s4, 16px)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }} aria-label={`Comentário da agência: ${SECAO_LABEL[secao]}`}>
      <p className="o-label" style={{ margin: 0 }}>{secao === 'geral' ? 'Comentário da agência' : `Comentário da agência · ${SECAO_LABEL[secao]}`}</p>
      <p style={{ margin: 0, whiteSpace: 'pre-wrap', fontSize: 'var(--fs-md)', lineHeight: 1.5 }}>{note.texto}</p>
      {(note.autor || note.atualizado_em) && (
        <p className="o-muted" style={{ margin: 0, fontSize: 'var(--fs-sm)' }}>
          {[note.autor, fmtDate(note.atualizado_em)].filter(Boolean).join(' · ')}
        </p>
      )}
    </aside>
  );
}

/**
 * Comentário da agência numa seção do relatório (ou o geral, no topo). O texto inicial vem do payload (notas);
 * salvar usa PUT /api/reports/:clientId/notes/:mes?secao=X. Quem não pode editar só lê, e sem texto a seção não aparece.
 */
export function AgencyNote({ clientId, mes, secao, note, canEdit, onSaved }: {
  clientId: string;
  mes: string;
  secao: SecaoKey | 'geral';
  note: ReportNote | null | undefined;
  canEdit: boolean;
  onSaved?: (secao: SecaoKey | 'geral', note: ReportNote | null) => void;
}) {
  const ids = useId();
  const [saved, setSaved] = useState<ReportNote | null>(note ?? null);
  const [draft, setDraft] = useState(note?.texto ?? '');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setSaved(note ?? null);
    setDraft(note?.texto ?? '');
    setEditing(false);
  }, [note, mes, secao]);

  if (!canEdit) return <NoteText secao={secao} note={saved} />;

  const texto = saved?.texto ?? '';
  const url = `/api/reports/${encodeURIComponent(clientId)}/notes/${encodeURIComponent(mes)}?secao=${encodeURIComponent(secao)}`;
  const label = secao === 'geral' ? 'Comentário da agência' : `Comentário da agência · ${SECAO_LABEL[secao]}`;

  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await fetch(url, {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ texto: draft }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        const raw = j?.error;
        setErr(typeof raw === 'string' ? raw : raw?.message || 'Não foi possível salvar o comentário.');
        return;
      }
      const dto = j as NoteDTO;
      const next: ReportNote | null = dto.texto ? { texto: dto.texto, autor: dto.autor ?? null, atualizado_em: dto.atualizado_em ?? new Date().toISOString() } : null;
      setSaved(next);
      setDraft(next?.texto ?? '');
      setEditing(false);
      onSaved?.(secao, next);
    } catch {
      setErr('Sem conexão com o servidor.');
    } finally {
      setBusy(false);
    }
  };

  // Sem texto e fora de edição: só um botão discreto (não imprime).
  if (!texto && !editing) {
    return (
      <div className="no-print">
        <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(true)}>
          + Comentar {secao === 'geral' ? 'o mês' : `“${SECAO_LABEL[secao]}”`}
        </Button>
      </div>
    );
  }

  return (
    <section className="o-card rep-note" style={{ padding: 'var(--o-s4, 16px)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }} aria-labelledby={`${ids}-h`}>
      <h4 id={`${ids}-h`} className="o-label" style={{ margin: 0 }}>{label}</h4>
      {editing ? (
        <div className="no-print" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          <label htmlFor={`${ids}-t`} className="gfb-field__label">
            Aparece {secao === 'geral' ? 'no topo do relatório' : 'nesta seção'}, no PDF, no CSV e no link público. Deixe vazio para apagar.
          </label>
          <textarea
            id={`${ids}-t`}
            value={draft}
            maxLength={MAX}
            rows={5}
            onChange={(e) => setDraft(e.target.value)}
            className="gfb-input"
            style={{ resize: 'vertical' }}
          />
          <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center', flexWrap: 'wrap' }}>
            <Button type="button" variant="primary" onClick={save} disabled={busy}>
              {busy ? 'Salvando…' : 'Salvar comentário'}
            </Button>
            <Button type="button" disabled={busy} onClick={() => { setDraft(texto); setEditing(false); setErr(null); }}>
              Cancelar
            </Button>
            <span className="o-muted" style={{ fontSize: 'var(--fs-sm)' }}>{draft.length}/{MAX}</span>
          </div>
          {err && <p role="alert" style={{ margin: 0, color: 'var(--o-warn, #f59e0b)', fontSize: 'var(--fs-md)' }}>{err}</p>}
        </div>
      ) : (
        <>
          <p style={{ margin: 0, whiteSpace: 'pre-wrap', fontSize: 'var(--fs-md)', lineHeight: 1.5 }}>{texto}</p>
          {(saved?.autor || saved?.atualizado_em) && (
            <p className="o-muted" style={{ margin: 0, fontSize: 'var(--fs-sm)' }}>
              {[saved?.autor, fmtDate(saved?.atualizado_em)].filter(Boolean).join(' · ')}
            </p>
          )}
          <div className="no-print">
            <Button type="button" size="sm" onClick={() => setEditing(true)}>Editar comentário</Button>
          </div>
        </>
      )}
    </section>
  );
}
