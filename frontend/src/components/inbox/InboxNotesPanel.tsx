import { useEffect, useRef, useState } from 'react';
import type React from 'react';
import { X } from 'lucide-react';
import { Button } from '../ui/Button';
import { formatarHoraNota, NOTA_MAX, validarNota, type InboxNote } from './inboxRegras';

interface InboxNotesPanelProps {
  notes: readonly InboxNote[];
  loading: boolean;
  saving: boolean;
  onCreateNote: (text: string) => Promise<boolean>;
  onClose: () => void;
}

export function InboxNotesPanel({
  notes,
  loading,
  saving,
  onCreateNote,
  onClose,
}: InboxNotesPanelProps) {
  const [draft, setDraft] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const valid = validarNota(draft);
    if (!valid.ok) {
      setLocalError(valid.erro);
      return;
    }
    setLocalError(null);
    const saved = await onCreateNote(valid.texto);
    if (saved) setDraft('');
  };

  return (
    <section
      className="gfb-inbox__notes"
      aria-label="Notas internas"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="gfb-inbox__notes-head">
        <div>
          <strong style={{ fontSize: 'var(--fs-md)', color: 'var(--text-main)' }}>Notas internas</strong>
          <div className="gfb-inbox__notes-hint">Só a equipe vê estas notas. O contato não recebe.</div>
        </div>
        <Button type="button" variant="ghost" onClick={onClose} aria-label="Fechar notas">
          <X size={16} aria-hidden="true" /> Fechar notas
        </Button>
      </div>

      <div className="gfb-inbox__notes-list">
        {loading ? (
          <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' }}>Carregando notas</div>
        ) : notes.length === 0 ? (
          <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' }}>Nenhuma nota ainda.</div>
        ) : (
          notes.map((note) => (
            <div key={note.id} className="gfb-inbox__note-item">
              <div className="gfb-inbox__note-meta">
                <span>{note.author?.name || 'Equipe'}</span>
                <span>{formatarHoraNota(note.createdAt)}</span>
              </div>
              <div style={{ color: 'var(--text-main)', whiteSpace: 'pre-wrap' }}>{note.text}</div>
            </div>
          ))
        )}
      </div>

      {localError && (
        <div role="alert" style={{ fontSize: 'var(--fs-sm)', color: 'var(--accent-rose)' }}>
          {localError}
        </div>
      )}

      <form className="gfb-inbox__notes-form" onSubmit={handleSubmit}>
        <label htmlFor="inbox-note-input" className="sr-only">
          Escreva uma nota interna
        </label>
        <input
          ref={inputRef}
          id="inbox-note-input"
          type="text"
          className="gfb-inbox__notes-input"
          placeholder="Escreva uma nota interna"
          maxLength={NOTA_MAX}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            if (localError) setLocalError(null);
          }}
        />
        <Button type="submit" variant="primary" loading={saving}>
          Salvar nota
        </Button>
      </form>
    </section>
  );
}
