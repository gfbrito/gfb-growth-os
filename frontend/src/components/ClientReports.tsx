import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { Download, FileText, LayoutGrid, Printer, Settings } from 'lucide-react';
import { buildCsv, monthOptions, payloadCsvRows } from './reports/reportModel';
import type { ReportNote, ReportPayload, SecaoKey } from './reports/report.types';
import { AgencyNote } from './reports/AgencyNote';
import { toast } from './ui/Toast';
import { confirmDialog } from './ui/ConfirmDialog';
import { Button } from './ui/Button';

// Carregados sob demanda: o relatório reaproveita componentes pesados (gráficos, boletim orgânico).
const ReportView = lazy(() => import('./reports/view/ReportView'));
const ReportBuilder = lazy(() => import('./reports/builder/ReportBuilder'));
const ReportSettings = lazy(() => import('./reports/ReportSettings').then((m) => ({ default: m.ReportSettings })));

interface ClientReportsProps {
  clientId?: string;
  clientName?: string;
  /** Mantido por compatibilidade com o App (as contas de Instagram agora vêm no payload). */
  igAccounts?: Array<{ id: string; username?: string; name?: string }>;
  /** Equipe da agência com o módulo de tarefas: pode concluir a tarefa de relatório ao exportar. */
  canManageTasks?: boolean;
}

type Load = { status: 'loading' } | { status: 'error'; message: string; code: number } | { status: 'ok'; payload: ReportPayload };

/**
 * Miniatura de criativo pela rota do tráfego (exige ?conta=). A chave pode vir como "act_X|<key>";
 * sem conta na chave, usa a única conta do relatório (ou a primeira).
 */
export function internalThumbUrl(clientId: string, payload: ReportPayload) {
  return (key: string) => {
    let conta = payload.trafego?.contas[0]?.id ?? '';
    let k = key;
    const bar = key.indexOf('|');
    if (bar > 0) {
      conta = key.slice(0, bar);
      k = key.slice(bar + 1);
    }
    return `/api/traffic/${encodeURIComponent(clientId)}/midia/${encodeURIComponent(k)}/thumb?conta=${encodeURIComponent(conta)}`;
  };
}

/**
 * Relatório do mês (v2): GET /api/reports/:clientId/:mes/completo → <ReportView>. Comentário da agência por seção,
 * configurações (seções, layout, links públicos, envio automático) e construtor para quem pode editar.
 */
export function ClientReports({ clientId = '', clientName = '', canManageTasks = false }: ClientReportsProps = {}) {
  const months = useMemo(() => monthOptions(), []);
  const [monthKey, setMonthKey] = useState<string>(months[0].value);
  const month = months.find((m) => m.value === monthKey) ?? months[0];
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [reloadKey, setReloadKey] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [builderOpen, setBuilderOpen] = useState(false);

  const reload = useCallback(() => setReloadKey((k) => k + 1), []);

  useEffect(() => {
    if (!clientId) return;
    const ctrl = new AbortController();
    setLoad({ status: 'loading' });
    fetch(`/api/reports/${encodeURIComponent(clientId)}/${month.value}/completo`, {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      signal: ctrl.signal,
    })
      .then(async (r) => {
        const j = await r.json().catch(() => ({}));
        if (!r.ok) {
          const raw = j?.error;
          setLoad({ status: 'error', code: r.status, message: typeof raw === 'string' ? raw : raw?.message || j?.message || `Erro ${r.status}.` });
          return;
        }
        setLoad({ status: 'ok', payload: j as ReportPayload });
      })
      .catch((e) => {
        if (e?.name !== 'AbortError') setLoad({ status: 'error', code: 0, message: 'Sem conexão com o servidor.' });
      });
    return () => ctrl.abort();
  }, [clientId, month.value, reloadKey]);

  const payload = load.status === 'ok' ? load.payload : null;
  const canEdit = payload?.pode_editar ?? false;

  const onNoteSaved = useCallback((secao: SecaoKey | 'geral', note: ReportNote | null) => {
    setLoad((cur) => {
      if (cur.status !== 'ok') return cur;
      const notas = { ...cur.payload.notas };
      if (note) notas[secao] = note;
      else delete notas[secao];
      return { status: 'ok', payload: { ...cur.payload, notas } };
    });
  }, []);

  const renderNote = useCallback(
    (secao: SecaoKey | 'geral') =>
      payload ? (
        <AgencyNote clientId={clientId} mes={payload.mes} secao={secao} note={payload.notas[secao]} canEdit={payload.pode_editar} onSaved={onNoteSaved} />
      ) : null,
    [payload, clientId, onNoteSaved],
  );
  const thumbUrl = useMemo(() => (payload ? internalThumbUrl(clientId, payload) : () => ''), [clientId, payload]);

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
    if (!payload) {
      setNotice('O relatório ainda não carregou.');
      return;
    }
    const body = payloadCsvRows(payload);
    if (body.length === 0) {
      setNotice('Não há dados neste mês para exportar.');
      return;
    }
    const csv = buildCsv([
      ['Relatório do mês', payload.rotulo_mes + (payload.parcial ? ' (parcial)' : '')],
      ['Cliente', payload.cliente.nome || clientName],
      ['Emitido em', new Date(payload.emitido_em).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }) + ' (horário de Brasília)'],
      [],
      ['Seção', 'Indicador', 'Valor', 'Mês anterior', 'Mesmo mês do ano anterior'],
      ...body,
    ]);
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `relatorio_${payload.mes}.csv`;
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

  if (builderOpen && clientId) {
    return (
      <Suspense fallback={<div role="status" style={{ color: 'var(--text-muted)' }}>Carregando o construtor…</div>}>
        <ReportBuilder mode="cliente" clientId={clientId} onClose={() => { setBuilderOpen(false); reload(); }} />
      </Suspense>
    );
  }

  return (
    <div className="organic o-print-area" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--o-s4, 16px)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 'var(--space-4)' }}>
        <div>
          <h2 style={{ fontSize: 'var(--fs-2xl)', fontWeight: 800, letterSpacing: '-0.02em', margin: 0 }}>Relatório do mês</h2>
          <p style={{ fontSize: 'var(--fs-base)', color: 'var(--text-muted)', margin: 'var(--space-1) 0 0' }}>
            {clientName ? `${clientName} · ` : ''}
            {month.label}. Números das integrações do cliente; nada é estimado.
          </p>
        </div>

        <div className="no-print" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 'var(--fs-base)' }}>
            Mês
            <select
              value={monthKey}
              onChange={(e) => {
                setNotice(null);
                setMonthKey(e.target.value);
              }}
              style={{ minHeight: 36, background: 'var(--o-card-inset, transparent)', color: 'inherit', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-md)', padding: 'var(--space-1) var(--space-2)' }}
            >
              {months.map((m) => (
                <option key={m.value} value={m.value}>{m.label}</option>
              ))}
            </select>
          </label>
          <Button type="button" onClick={handlePrint} disabled={!payload} style={{ display: 'flex' }}>
            <Printer size={14} aria-hidden="true" /> Imprimir / salvar PDF
          </Button>
          <Button type="button" onClick={handleCsv} disabled={!payload} style={{ display: 'flex' }}>
            <Download size={14} aria-hidden="true" /> Exportar CSV
          </Button>
          <Button type="button" onClick={handleSales} disabled={busy === 'sales' || !clientId} style={{ display: 'flex' }}>
            <FileText size={14} aria-hidden="true" /> {busy === 'sales' ? 'Gerando…' : 'Extrato de vendas (CSV)'}
          </Button>
          {canEdit && (
            <>
              <Button type="button" onClick={() => setBuilderOpen(true)} style={{ display: 'flex' }}>
                <LayoutGrid size={14} aria-hidden="true" /> Montar relatório (arrastar e soltar)
              </Button>
              <Button type="button" onClick={() => setSettingsOpen(true)} style={{ display: 'flex' }} aria-haspopup="dialog">
                <Settings size={14} aria-hidden="true" /> Configurar
              </Button>
            </>
          )}
        </div>
      </div>

      {notice && (
        <div role="status" className="no-print" style={{ fontSize: 'var(--fs-base)', color: 'var(--accent-amber)' }}>{notice}</div>
      )}

      {clientId && load.status === 'loading' && (
        <div role="status" aria-live="polite" style={{ color: 'var(--text-muted)' }}>Carregando o relatório…</div>
      )}
      {clientId && load.status === 'error' && (
        <div role="alert" className="o-card" style={{ padding: 'var(--o-s4, 16px)', display: 'flex', gap: 'var(--space-3)', alignItems: 'center', flexWrap: 'wrap' }}>
          <span>{load.code === 403 ? 'Você não tem acesso ao relatório deste cliente.' : `Não foi possível carregar o relatório. ${load.message}`}</span>
          {load.code !== 403 && <Button type="button" size="sm" onClick={reload}>Tentar de novo</Button>}
        </div>
      )}
      {payload && (
        <Suspense fallback={<div role="status" aria-live="polite" style={{ color: 'var(--text-muted)' }}>Carregando o relatório…</div>}>
          <ReportView payload={payload} thumbUrl={thumbUrl} renderNote={renderNote} />
        </Suspense>
      )}

      {settingsOpen && (
        <Suspense fallback={null}>
          <ReportSettings
            clientId={clientId}
            clientName={payload?.cliente.nome || clientName}
            months={months}
            currentMes={month.value}
            onClose={() => setSettingsOpen(false)}
            onChanged={reload}
          />
        </Suspense>
      )}
    </div>
  );
}
