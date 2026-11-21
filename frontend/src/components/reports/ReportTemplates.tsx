import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { LayoutTemplate, Plus } from 'lucide-react';
import { Button } from '../ui/Button';
import type { ReportTemplate } from './report.types';

const ReportBuilder = lazy(() => import('./builder/ReportBuilder'));

/**
 * Área da agência: lista os modelos de relatório da organização e abre o construtor (mode="modelo")
 * para editar um modelo ou criar um novo (templateId=null).
 */
export function ReportTemplates({ canEdit }: { canEdit: boolean }) {
  const [list, setList] = useState<ReportTemplate[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<{ id: string | null } | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    fetch('/api/reports/templates', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(async (r) => {
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(typeof j?.error === 'string' ? j.error : j?.error?.message || `Erro ${r.status}.`);
        setList(Array.isArray(j) ? j : (j.modelos ?? j.templates ?? []));
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Sem conexão com o servidor.'))
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);

  if (open) {
    return (
      <Suspense fallback={<p role="status">Carregando o construtor…</p>}>
        <ReportBuilder mode="modelo" templateId={open.id} onClose={() => { setOpen(null); load(); }} />
      </Suspense>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
        <div>
          <h2 style={{ fontSize: 'var(--fs-2xl)', fontWeight: 800, margin: 0 }}>Modelos de relatório</h2>
          <p style={{ margin: 'var(--space-1) 0 0', color: 'var(--text-muted)', fontSize: 'var(--fs-base)' }}>
            Monte o layout uma vez e aplique a vários clientes na aba Relatórios de cada um.
          </p>
        </div>
        {canEdit && (
          <Button type="button" variant="primary" onClick={() => setOpen({ id: null })}>
            <Plus size={14} aria-hidden="true" /> Novo modelo
          </Button>
        )}
      </div>
      {loading && <p role="status" style={{ color: 'var(--text-muted)' }}>Carregando modelos…</p>}
      {error && (
        <div role="alert" style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center' }}>
          <span style={{ color: 'var(--accent-amber)' }}>{error}</span>
          <Button type="button" size="sm" onClick={load}>Tentar de novo</Button>
        </div>
      )}
      {list && list.length === 0 && <p style={{ color: 'var(--text-muted)' }}>Nenhum modelo ainda.{canEdit ? ' Clique em "Novo modelo" para criar o primeiro.' : ''}</p>}
      {list && list.length > 0 && (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 'var(--space-3)' }}>
          {list.map((t) => (
            <li key={t.id} className="glass-panel" style={{ padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
              <strong style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                <LayoutTemplate size={16} aria-hidden="true" /> {t.nome}
              </strong>
              {t.descricao && <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' }}>{t.descricao}</span>}
              <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' }}>
                {t.layout.blocos.length} blocos · atualizado em {new Date(t.atualizado_em).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}
              </span>
              {canEdit && (
                <div>
                  <Button type="button" size="sm" onClick={() => setOpen({ id: t.id })}>Editar modelo</Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
