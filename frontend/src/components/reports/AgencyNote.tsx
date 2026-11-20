import { useEffect, useState } from 'react';
import { useJson } from './useJson';

interface NoteDTO {
  mes: string;
  texto: string;
  autor: string | null;
  atualizado_em: string | null;
  pode_editar: boolean;
}

const MAX = 4000;

/**
 * Comentário da agência sobre o mês, no topo do relatório (e no PDF/CSV). Agência escreve; cliente só lê.
 * Sem comentário e sem permissão de editar, a seção some.
 */
export function AgencyNote({ clientId, month, onRows }: {
  clientId: string;
  month: string;
  onRows: (rows: Array<Array<unknown>> | undefined) => void;
}) {
  const url = `/api/reports/${encodeURIComponent(clientId)}/notes/${month}`;
  const s = useJson<NoteDTO>(url);
  const [saved, setSaved] = useState<NoteDTO | null>(null);
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (s.data) {
      setSaved(s.data);
      setDraft(s.data.texto);
    }
  }, [s.data]);

  const texto = saved?.texto ?? '';
  useEffect(() => {
    onRows(texto ? [['Comentário da agência', 'Texto', texto]] : undefined);
    return () => onRows(undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [texto]);

  const canEdit = saved?.pode_editar ?? false;
  if (s.loading && !saved) return null;
  if (!saved || (!texto && !canEdit)) return null;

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
        setErr(typeof j.error === 'string' ? j.error : 'Não foi possível salvar o comentário.');
        return;
      }
      setSaved(j as NoteDTO);
      setDraft((j as NoteDTO).texto);
      setEditing(false);
    } catch {
      setErr('Sem conexão com o servidor.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="o-card" style={{ padding: 'var(--o-s4, 16px)', display: 'flex', flexDirection: 'column', gap: 10 }} aria-labelledby="rep-note">
      <h4 id="rep-note" className="o-label" style={{ margin: 0 }}>Comentário da agência</h4>
      {editing ? (
        <div className="no-print" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <label htmlFor="rep-note-text" className="o-muted" style={{ fontSize: 'var(--o-fs-sm, 0.8rem)' }}>
            Texto do mês (aparece no topo do relatório, no PDF e no CSV). Deixe vazio para apagar.
          </label>
          <textarea
            id="rep-note-text"
            value={draft}
            maxLength={MAX}
            rows={6}
            onChange={(e) => setDraft(e.target.value)}
            style={{ width: '100%', boxSizing: 'border-box', resize: 'vertical', background: 'var(--o-card-inset, transparent)', color: 'inherit', border: '1px solid var(--border-default)', borderRadius: 8, padding: 8, font: 'inherit' }}
          />
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-primary" onClick={save} disabled={busy} style={{ fontSize: '0.78rem' }}>
              {busy ? 'Salvando…' : 'Salvar comentário'}
            </button>
            <button type="button" className="btn btn-secondary" disabled={busy} style={{ fontSize: '0.78rem' }} onClick={() => { setDraft(texto); setEditing(false); setErr(null); }}>
              Cancelar
            </button>
            <span className="o-muted" style={{ fontSize: 'var(--o-fs-sm, 0.8rem)' }}>{draft.length}/{MAX}</span>
          </div>
          {err && <p role="alert" style={{ margin: 0, color: 'var(--o-warn, #f59e0b)', fontSize: 'var(--o-fs-md, 0.9rem)' }}>{err}</p>}
        </div>
      ) : (
        <>
          {texto ? (
            <p style={{ margin: 0, whiteSpace: 'pre-wrap', fontSize: 'var(--o-fs-md, 0.9rem)', lineHeight: 1.5 }}>{texto}</p>
          ) : (
            <p className="o-muted no-print" style={{ margin: 0, fontSize: 'var(--o-fs-md, 0.9rem)' }}>Nenhum comentário neste mês ainda.</p>
          )}
          {texto && saved.autor && (
            <p className="o-muted" style={{ margin: 0, fontSize: 'var(--o-fs-sm, 0.8rem)' }}>
              {saved.autor}
              {saved.atualizado_em ? ` · ${new Date(saved.atualizado_em).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}` : ''}
            </p>
          )}
          {canEdit && (
            <div className="no-print">
              <button type="button" className="btn btn-secondary" style={{ fontSize: '0.78rem' }} onClick={() => setEditing(true)}>
                {texto ? 'Editar comentário' : 'Escrever comentário'}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
