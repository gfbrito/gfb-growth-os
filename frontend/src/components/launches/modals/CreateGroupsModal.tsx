import React, { useState } from 'react';
import { Modal } from '../../organic/ui/Modal';
import type { Launch } from '../launchTypes';
import { enqueueGroups } from '../launchApi';
import { Plus, Sparkles } from 'lucide-react';
import { toast } from '../../ui/Toast';
import { Button } from '../../ui/Button';

interface CreateGroupsModalProps {
  launch: Launch;
  currentGroupCount: number;
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

export function CreateGroupsModal({
  launch,
  currentGroupCount,
  isOpen,
  onClose,
  onSuccess,
}: CreateGroupsModalProps) {
  const [count, setCount] = useState<number>(3);
  const [loading, setLoading] = useState<boolean>(false);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setLoading(true);
      const r = await enqueueGroups(launch.id, count);
      if (r.message) toast(r.message);
      onSuccess();
      onClose();
    } catch (err: any) {
      toast.error(err.message || 'Erro ao criar grupos');
    } finally {
      setLoading(false);
    }
  };

  const previewNames = Array.from({ length: count }).map((_, idx) => {
    const num = currentGroupCount + idx + 1;
    return (launch.groupNamePattern || '{nome} - Grupo {n}')
      .replace('{nome}', launch.name)
      .replace('{n}', String(num));
  });

  return (
    <Modal open={isOpen} onClose={onClose} title="Criar Grupos em Lote" size="md">
        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
          <div>
            <div id="cg-grp-1" style={{ fontSize: 'var(--fs-md)', color: 'var(--text-dim)', marginBottom: '6px', display: 'block' }}>
              Quantidade de Grupos a Criar
            </div>
            <div role="group" aria-labelledby="cg-grp-1" style={{ display: 'flex', gap: 'var(--space-2)' }}>
              {[1, 3, 5, 10].map((num) => (
                <button
                  key={num}
                  type="button"
                  onClick={() => setCount(num)}
                  style={{
                    flex: 1,
                    padding: 'var(--space-2)',
                    borderRadius: 'var(--radius-md)',
                    background: count === num ? 'rgba(16, 185, 129, 0.2)' : 'rgba(255,255,255,0.05)',
                    border: count === num ? '1px solid var(--accent-green)' : '1px solid var(--border-subtle)',
                    color: count === num ? 'var(--accent-green)' : 'var(--white)',
                    fontWeight: count === num ? 750 : 500,
                    cursor: 'pointer',
                  }}
                >
                  +{num}
                </button>
              ))}
            </div>
            <input
              type="number"
              min={1}
              max={30}
              className="gfb-input"
              value={count}
              onChange={(e) => setCount(Math.max(1, Number(e.target.value)))}
              style={{ marginTop: 'var(--space-2)' }}
            />
          </div>

          <div style={{ background: 'rgba(0,0,0,0.25)', padding: '14px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-subtle)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 'var(--fs-sm)', color: 'var(--accent-cyan)', marginBottom: 'var(--space-2)' }}>
              <Sparkles size={14} /> Prévia dos nomes que serão gerados:
            </div>
            <ul style={{ margin: 0, paddingLeft: '18px', fontSize: 'var(--fs-md)', color: 'var(--text-muted)', lineHeight: 1.6 }}>
              {previewNames.slice(0, 4).map((name, i) => (
                <li key={i}>{name}</li>
              ))}
              {previewNames.length > 4 && <li>... e mais {previewNames.length - 4} grupos</li>}
            </ul>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-3)', marginTop: 'var(--space-2)' }}>
            <Button type="button" onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" disabled={loading} variant="primary" style={{ display: 'flex' }}>
              <Plus size={16} /> {loading ? 'Criando...' : `Criar ${count} Grupo(s)`}
            </Button>
          </div>
        </form>
    </Modal>
  );
}
