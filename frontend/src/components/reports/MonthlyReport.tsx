import { useEffect, useMemo } from 'react';
import type { ContasResponse, KpisDTO, Metric, VisaoGeralResponse } from '../traffic/traffic.types';
import type { BoletimResponse } from '../organic/organic.types';
import { BoletimBody } from '../organic/OrganicReportModal';
import { fmtDateTimeBRT } from '../organic/ui/format';
import { BRT, TRAFFIC_REPROCESS_NOTE, tasksDeliveredInMonth, trafficMayChange, type DeliveredTask, type MonthOption } from './reportModel';
import { AgencyNote } from './AgencyNote';
import { useJson } from './useJson';

interface Props {
  clientId: string;
  clientName: string;
  igAccounts: Array<{ id: string; username?: string; name?: string }>;
  month: MonthOption;
  /** Cada seção reporta as linhas de CSV que tem; undefined = sem dado. */
  onSectionRows: (key: string, rows: Array<Array<unknown>> | undefined) => void;
}

const sectionStyle = { padding: 'var(--o-s4, 16px)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' } as const;

function Msg({ children, tone }: { children: React.ReactNode; tone?: 'warn' }) {
  return (
    <p role="status" className="o-muted" style={{ margin: 0, fontSize: 'var(--fs-md)', color: tone === 'warn' ? 'var(--o-warn, #f59e0b)' : undefined }}>
      {children}
    </p>
  );
}

const nf = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });

function money(n: number | null | undefined, moeda: string | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  try {
    return n.toLocaleString('pt-BR', { style: 'currency', currency: moeda || 'BRL' });
  } catch {
    return n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }
}

function variation(m: Metric | null | undefined): string {
  if (!m || m.variacao_pct === null || m.variacao_pct === undefined) return 'sem comparação';
  const v = m.variacao_pct;
  return `${v > 0 ? '+' : ''}${v.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% vs período anterior`;
}

function Kpi({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="o-kpi">
      <div className="o-kpi-head"><span className="o-label">{label}</span></div>
      <div className="o-kpi-value">{value}</div>
      {sub && <div className="o-kpi-sub">{sub}</div>}
    </div>
  );
}

function TrafficAccount({ clientId, conta, moeda, nome, month, onRows }: {
  clientId: string; conta: string; moeda: string | null; nome: string; month: MonthOption;
  onRows: (rows: Array<Array<unknown>> | undefined) => void;
}) {
  const url = `/api/traffic/${encodeURIComponent(clientId)}/visao-geral?conta=${encodeURIComponent(conta)}&periodo=${month.trafficPeriod}`;
  const s = useJson<VisaoGeralResponse>(url);
  const d = s.data;

  useEffect(() => {
    if (!d) return onRows(undefined);
    const k: KpisDTO = d.kpis;
    onRows([
      [`Tráfego pago · ${nome}`, 'Período', d.periodo.label],
      [`Tráfego pago · ${nome}`, 'Investimento', k.investimento.valor],
      [`Tráfego pago · ${nome}`, d.resultado.label, k.resultados.valor],
      [`Tráfego pago · ${nome}`, d.resultado.custo_label, k.custo_por_resultado.valor],
    ]);
    return () => onRows(undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d, nome]);

  if (s.loading) return <Msg>Carregando {nome}…</Msg>;
  if (s.error) return <Msg tone="warn">{nome}: {s.error.status === 403 ? 'sem permissão para ver o tráfego.' : s.error.message}</Msg>;
  if (!d) return null;
  const k = d.kpis;
  const semGasto = (k.investimento.valor ?? 0) === 0 && (k.resultados.valor ?? 0) === 0;
  return (
    <div>
      <div className="o-label" style={{ marginBottom: 'var(--space-2)' }}>{nome} · {d.periodo.label}</div>
      {semGasto ? (
        <Msg>Sem investimento nem resultados registrados neste período.</Msg>
      ) : (
        <div className="o-grid">
          <Kpi label="Investimento" value={money(k.investimento.valor, moeda)} sub={variation(k.investimento)} />
          <Kpi label={d.resultado.label} value={k.resultados.valor === null ? '—' : nf.format(k.resultados.valor)} sub={variation(k.resultados)} />
          <Kpi label={d.resultado.custo_label} value={money(k.custo_por_resultado.valor, moeda)} sub={variation(k.custo_por_resultado)} />
        </div>
      )}
      <p className="o-muted" style={{ margin: 'var(--space-2) 0 0', fontSize: 'var(--fs-sm)' }}>
        Resultado considerado: {d.resultado.label.toLowerCase()} ({d.resultado.motivo}).
      </p>
    </div>
  );
}

function TrafficSection({ clientId, month, onSectionRows }: Pick<Props, 'clientId' | 'month' | 'onSectionRows'>) {
  const contas = useJson<ContasResponse>(`/api/traffic/${encodeURIComponent(clientId)}/contas`);
  const mayChange = trafficMayChange(month.value);
  useEffect(() => {
    onSectionRows('traffic-note', mayChange ? [['Tráfego pago', 'Aviso', TRAFFIC_REPROCESS_NOTE]] : undefined);
    return () => onSectionRows('traffic-note', undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mayChange]);
  const synced = (contas.data?.contas ?? []).filter((c) => c.sincronizada);
  return (
    <section className="o-card" style={sectionStyle} aria-labelledby="rep-traffic">
      <h4 id="rep-traffic" className="o-label" style={{ margin: 0 }}>Tráfego pago</h4>
      <Msg tone={mayChange ? 'warn' : undefined}>{TRAFFIC_REPROCESS_NOTE}</Msg>
      {contas.loading && <Msg>Carregando contas de anúncios…</Msg>}
      {contas.error && <Msg tone="warn">{contas.error.status === 403 ? 'Sem permissão para ver o tráfego.' : contas.error.message}</Msg>}
      {contas.data && contas.data.contas.length === 0 && <Msg>Nenhuma conta de anúncios vinculada a este cliente.</Msg>}
      {contas.data && contas.data.contas.length > 0 && synced.length === 0 && <Msg>As contas de anúncios ainda não foram sincronizadas.</Msg>}
      {synced.map((c) => (
        <TrafficAccount
          key={c.id}
          clientId={clientId}
          conta={c.id}
          moeda={c.moeda}
          nome={c.nome || c.id}
          month={month}
          onRows={(rows) => onSectionRows(`traffic:${c.id}`, rows)}
        />
      ))}
    </section>
  );
}

function OrganicAccount({ clientId, clientName, ig, label, month, onRows }: {
  clientId: string; clientName: string; ig: string; label: string; month: MonthOption;
  onRows: (rows: Array<Array<unknown>> | undefined) => void;
}) {
  const s = useJson<BoletimResponse>(`/api/organic/${encodeURIComponent(clientId)}/boletim/${month.value}?ig=${encodeURIComponent(ig)}`);
  const b = s.data;
  useEffect(() => {
    if (!b) return onRows(undefined);
    const k = b.kpis;
    const sec = `Instagram · @${b.perfil}`;
    onRows([
      [sec, 'Período', b.periodo.label],
      [sec, 'Seguidores (saldo no mês)', k.seguidores.saldo],
      [sec, 'Alcance', k.alcance.valor],
      [sec, 'Interações', k.interacoes.valor],
      [sec, 'Visualizações', k.views.valor],
    ]);
    return () => onRows(undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [b]);
  if (s.loading) return <Msg>Carregando o boletim de {label}…</Msg>;
  if (s.error) return <Msg tone="warn">{label}: {s.error.status === 403 ? 'sem permissão para ver o Instagram.' : s.error.message}</Msg>;
  if (!b) return null;
  return <BoletimBody b={b} clientName={clientName} />;
}

function OrganicSection({ clientId, clientName, igAccounts, month, onSectionRows }: Pick<Props, 'clientId' | 'clientName' | 'igAccounts' | 'month' | 'onSectionRows'>) {
  return (
    <section className="o-card" style={sectionStyle} aria-labelledby="rep-organic">
      <h4 id="rep-organic" className="o-label" style={{ margin: 0 }}>Instagram (orgânico)</h4>
      {igAccounts.length === 0 ? (
        <Msg>Nenhuma conta do Instagram vinculada a este cliente.</Msg>
      ) : (
        igAccounts.map((a) => (
          <OrganicAccount
            key={a.id}
            clientId={clientId}
            clientName={clientName}
            ig={a.id}
            label={a.username ? `@${a.username}` : a.name || a.id}
            month={month}
            onRows={(rows) => onSectionRows(`organic:${a.id}`, rows)}
          />
        ))
      )}
    </section>
  );
}

function TasksSection({ clientId, month, onSectionRows }: Pick<Props, 'clientId' | 'month' | 'onSectionRows'>) {
  const s = useJson<{ tasks: Array<Record<string, any>> }>(`/api/tasks?clientId=${encodeURIComponent(clientId)}&status=DONE`);
  const delivered: DeliveredTask[] = useMemo(() => tasksDeliveredInMonth(s.data?.tasks ?? [], month.value), [s.data, month.value]);

  useEffect(() => {
    if (!s.data) return onSectionRows('tasks', undefined);
    onSectionRows('tasks', [
      ['Tarefas entregues', 'Total no mês', delivered.length],
      ...delivered.map((t) => ['Tarefas entregues', t.title, fmtDateTimeBRT(t.completedAt)]),
    ]);
    return () => onSectionRows('tasks', undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.data, delivered]);

  return (
    <section className="o-card" style={sectionStyle} aria-labelledby="rep-tasks">
      <h4 id="rep-tasks" className="o-label" style={{ margin: 0 }}>Tarefas entregues no mês</h4>
      {s.loading && <Msg>Carregando tarefas…</Msg>}
      {s.error && <Msg tone="warn">{s.error.status === 403 ? 'Sem permissão para ver as tarefas.' : s.error.message}</Msg>}
      {s.data && delivered.length === 0 && <Msg>Nenhuma tarefa concluída neste mês.</Msg>}
      {delivered.length > 0 && (
        <>
          <div style={{ fontSize: 'var(--fs-lg)', fontWeight: 700 }}>
            {delivered.length} {delivered.length === 1 ? 'tarefa concluída' : 'tarefas concluídas'}
          </div>
          <ul style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 'var(--space-1)', fontSize: 'var(--fs-md)' }}>
            {delivered.map((t) => (
              <li key={t.id}>
                {t.title}
                <span className="o-muted"> · {new Date(t.completedAt).toLocaleDateString('pt-BR', { timeZone: BRT })}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

interface SalesDashboard {
  period: { month: string };
  revenue: {
    source: 'orders' | 'manual' | 'none';
    monthRevenue: number;
    monthOrders: number;
    deducted: { orders: number; amount: number };
    pendingOrders: number;
  };
}

/**
 * Vendas do mês (faturamento confirmado, nº de vendas, reembolsos) de qualquer mês: /api/dashboard/client/:id?mes=AAAA-MM
 * (pedidos CONFIRMED em horário de Brasília).
 */
function SalesSection({ clientId, month, onSectionRows }: Pick<Props, 'clientId' | 'month' | 'onSectionRows'>) {
  const s = useJson<SalesDashboard>(`/api/dashboard/client/${encodeURIComponent(clientId)}?mes=${month.value}`);
  const r = s.data?.revenue;

  useEffect(() => {
    if (!r) return onSectionRows('sales', undefined);
    onSectionRows('sales', [
      ['Vendas', 'Faturamento confirmado', r.monthRevenue],
      ['Vendas', 'Vendas confirmadas', r.monthOrders],
      ['Vendas', 'Reembolsos, chargebacks e cancelamentos (nº)', r.deducted.orders],
      ['Vendas', 'Reembolsos, chargebacks e cancelamentos (valor)', r.deducted.amount],
    ]);
    return () => onSectionRows('sales', undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [r]);

  return (
    <section className="o-card" style={sectionStyle} aria-labelledby="rep-sales">
      <h4 id="rep-sales" className="o-label" style={{ margin: 0 }}>Vendas e faturamento</h4>
      {s.loading && <Msg>Carregando vendas…</Msg>}
      {s.error && <Msg tone="warn">{s.error.status === 403 ? 'Sem permissão para ver as vendas.' : s.error.message}</Msg>}
      {r && r.source === 'none' && <Msg>Nenhuma venda registrada neste mês.</Msg>}
      {r && r.source !== 'none' && (
        <>
          <div className="o-grid">
            <Kpi label="Faturamento confirmado" value={money(r.monthRevenue, 'BRL')} sub={r.source === 'manual' ? 'valor digitado à mão (sem pedidos registrados)' : undefined} />
            <Kpi label="Vendas confirmadas" value={nf.format(r.monthOrders)} />
            <Kpi label="Reembolsos e cancelamentos" value={nf.format(r.deducted.orders)} sub={r.deducted.orders > 0 ? `${money(r.deducted.amount, 'BRL')} fora do faturamento` : 'nenhum no mês'} />
          </div>
          {r.pendingOrders > 0 && <Msg>{r.pendingOrders} {r.pendingOrders === 1 ? 'pedido pendente ainda não conta' : 'pedidos pendentes ainda não contam'} como faturamento.</Msg>}
        </>
      )}
    </section>
  );
}

export function MonthlyReport(props: Props) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--o-s4, 16px)' }}>
      <AgencyNote clientId={props.clientId} month={props.month.value} onRows={(rows) => props.onSectionRows('note', rows)} />
      <SalesSection clientId={props.clientId} month={props.month} onSectionRows={props.onSectionRows} />
      <TrafficSection clientId={props.clientId} month={props.month} onSectionRows={props.onSectionRows} />
      <OrganicSection {...props} />
      <TasksSection clientId={props.clientId} month={props.month} onSectionRows={props.onSectionRows} />
    </div>
  );
}
