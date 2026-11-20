import { Suspense, lazy, useCallback, useMemo, useRef, useState } from 'react';
import { Download, FileText, Printer } from 'lucide-react';
// Carregado sob demanda: o relatório reaproveita componentes do painel orgânico (pesados) e só a aba Relatórios precisa deles.
const MonthlyReport = lazy(() => import('./reports/MonthlyReport').then((m) => ({ default: m.MonthlyReport })));
import { buildCsv, monthOptions } from './reports/reportModel';
import { toast } from './ui/Toast';
import { confirmDialog } from './ui/ConfirmDialog';

interface ClientReportsProps {
  clientId?: string;
  clientName?: string;
  /** Contas do Instagram do cliente (selectedInstagramAccounts). */
  igAccounts?: Array<{ id: string; username?: string; name?: string }>;
  /** Equipe da agência com o módulo de tarefas: pode concluir a tarefa de relatório ao exportar. */
  canManageTasks?: boolean;
}

/**
 * Relatório do mês: tráfego pago (APIs de traffic), boletim orgânico e tarefas entregues.
 * Só mostra o que existe de verdade; seção sem dado explica o motivo. Abre no mês atual; o seletor oferece os últimos 12 meses.
 */
export function ClientReports({ clientId = '', clientName = '', igAccounts = [], canManageTasks = false }: ClientReportsProps = {}) {
  const months = useMemo(() => monthOptions(), []);
  const [monthKey, setMonthKey] = useState<string>(months[0].value);
  const month = months.find((m) => m.value === monthKey) ?? months[0];
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Cada seção entrega as linhas de CSV dela; ref evita re-render a cada atualização.
  const sectionRows = useRef(new Map<string, Array<Array<unknown>>>());
  const onSectionRows = useCallback((key: string, rows: Array<Array<unknown>> | undefined) => {
    if (rows) sectionRows.current.set(key, rows);
    else sectionRows.current.delete(key);
  }, []);

  /** Spec 10.2: ao exportar, oferece concluir a tarefa de relatório aberta do cliente (só quem edita tarefas). */
  const offerCompleteReportTask = async () => {
    if (!canManageTasks || !clientId) return;
    try {
      const tasksRes = await fetch(`/api/tasks?clientId=${encodeURIComponent(clientId)}`).then((r) => (r.ok ? r.json() : { tasks: [] }));
      const isReportTask = (t: any) => {
        const title = String(t.title || '').toLowerCase();
        return title.includes('relatório') || title.includes('relatorio');
      };
      const open = (tasksRes.tasks || []).filter((t: any) => t.status !== 'DONE' && isReportTask(t));
      open.sort(
        (a: any, b: any) =>
          (a.source === 'ROUTINE' ? 0 : 1) - (b.source === 'ROUTINE' ? 0 : 1) ||
          String(a.dueDate || '9999').localeCompare(String(b.dueDate || '9999')),
      );
      const reportTask = open[0];
      if (reportTask && (await confirmDialog({ title: 'Concluir tarefa?', message: `Marcar a tarefa '${reportTask.title}' como concluída?`, confirmLabel: 'Concluir' }))) {
        const res = await fetch(`/api/tasks/${reportTask.id}/status`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'DONE' }),
        });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          toast.error(body.error || 'Não foi possível concluir a tarefa.');
        }
      }
    } catch (e) {
      console.error(e);
    }
  };

  const handlePrint = async () => {
    setNotice(null);
    window.print();
    await offerCompleteReportTask();
  };

  const handleCsv = async () => {
    setNotice(null);
    // O comentário da agência abre o arquivo
    const note = sectionRows.current.get('note') ?? [];
    const body = [...note, ...[...sectionRows.current.entries()].filter(([k]) => k !== 'note').flatMap(([, v]) => v)];
    if (body.length === 0) {
      setNotice('Ainda não há dados carregados para exportar neste mês.');
      return;
    }
    const csv = buildCsv([
      ['Relatório do mês', month.label],
      ['Cliente', clientName],
      ['Emitido em', new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }) + ' (horário de Brasília)'],
      [],
      ['Seção', 'Indicador', 'Valor'],
      ...body,
    ]);
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `relatorio_${month.value}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    await offerCompleteReportTask();
  };

  /** Extrato de vendas confirmadas do mês (backend). Sem venda no mês, o servidor responde 409 com o motivo. */
  const handleSales = async () => {
    setNotice(null);
    setBusy('sales');
    try {
      const r = await fetch(`/api/reports/export/csv?clientId=${encodeURIComponent(clientId)}&mes=${month.value}`, { credentials: 'same-origin' });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        setNotice(typeof j.error === 'string' ? j.error : 'Não foi possível gerar o extrato de vendas.');
        return;
      }
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = `vendas_${month.value}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="organic o-print-area" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--o-s4, 16px)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 14 }}>
        <div>
          <h2 style={{ fontSize: '1.4rem', fontWeight: 800, letterSpacing: '-0.02em', margin: 0 }}>Relatório do mês</h2>
          <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)', margin: '4px 0 0' }}>
            {clientName ? `${clientName} · ` : ''}
            {month.label}. Números das integrações do cliente; nada é estimado.
          </p>
        </div>

        <div className="no-print" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: '0.85rem' }}>
            Mês
            <select
              value={monthKey}
              onChange={(e) => {
                sectionRows.current.clear();
                setNotice(null);
                setMonthKey(e.target.value);
              }}
              style={{ minHeight: 36, background: 'var(--o-card-inset, transparent)', color: 'inherit', border: '1px solid var(--border-default)', borderRadius: 8, padding: '4px 8px' }}
            >
              {months.map((m) => (
                <option key={m.value} value={m.value}>{m.label}</option>
              ))}
            </select>
          </label>
          <button type="button" onClick={handlePrint} className="btn btn-secondary" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.78rem' }}>
            <Printer size={14} aria-hidden="true" /> Imprimir / salvar PDF
          </button>
          <button type="button" onClick={handleCsv} className="btn btn-secondary" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.78rem' }}>
            <Download size={14} aria-hidden="true" /> Exportar CSV
          </button>
          <button type="button" onClick={handleSales} disabled={busy === 'sales' || !clientId} className="btn btn-secondary" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.78rem' }}>
            <FileText size={14} aria-hidden="true" /> {busy === 'sales' ? 'Gerando…' : 'Extrato de vendas (CSV)'}
          </button>
        </div>
      </div>

      {notice && (
        <div role="status" className="no-print" style={{ fontSize: '0.85rem', color: 'var(--accent-amber)' }}>{notice}</div>
      )}

      {clientId ? (
        <Suspense fallback={<div role="status" aria-live="polite" style={{ color: 'var(--text-muted)' }}>Carregando o relatório…</div>}>
        <MonthlyReport
          key={`${clientId}:${month.value}`}
          clientId={clientId}
          clientName={clientName}
          igAccounts={igAccounts}
          month={month}
          onSectionRows={onSectionRows}
        />
        </Suspense>
      ) : null}
    </div>
  );
}
