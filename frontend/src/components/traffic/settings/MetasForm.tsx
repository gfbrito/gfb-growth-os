import { useEffect, useId, useState } from 'react';
import { CheckCircle2, RotateCcw, Save } from 'lucide-react';
import type { ApiFailure } from '../../organic/ui/api';
import { Card } from '../../organic/ui/Card';
import { InfoTip } from '../../organic/ui/InfoTip';
import { Modal } from '../../organic/ui/Modal';
import { DataGate, PartialBadge } from '../../organic/ui/StateViews';
import type { ConfigResponse, MetasDTO, ResultType } from '../traffic.types';
import { fmtMoney, trafficRequest, useTraffic, useTrafficApi } from '../ui/api';
import { moneyInputValue, parseIntBR, parseMoneyBR } from './money';

type Tipo = ResultType | 'auto';
const TIPOS: Array<{ value: Tipo; label: string }> = [
  { value: 'auto', label: 'Automático (pelo maior investimento)' },
  { value: 'leads', label: 'Leads' },
  { value: 'mensagens', label: 'Mensagens' },
  { value: 'compras', label: 'Compras' },
  { value: 'cadastros', label: 'Cadastros' },
  { value: 'cliques', label: 'Cliques' },
  { value: 'alcance', label: 'Alcance (reconhecimento)' },
];
const CUSTO_LABEL: Record<Tipo, string> = {
  auto: 'Custo por resultado', leads: 'CPL (custo por lead)', mensagens: 'Custo por mensagem', compras: 'Custo por compra', cadastros: 'Custo por cadastro', cliques: 'CPC (custo por clique)', alcance: 'Custo por mil pessoas alcançadas',
};
const RES_LABEL: Record<Tipo, string> = { auto: 'resultados', leads: 'leads', mensagens: 'mensagens', compras: 'compras', cadastros: 'cadastros', cliques: 'cliques', alcance: 'pessoas alcançadas' };

export const controlStyle: React.CSSProperties = {
  width: '100%', minHeight: 36, background: 'var(--o-card-inset)', border: '1px solid var(--o-border-strong)',
  borderRadius: 'var(--o-r-btn)', color: 'var(--o-text)', fontSize: 'var(--fs-md)', padding: '7px 10px',
};

interface Draft { tipo: Tipo; custo: string; verba: string; meta: string; }
const toDraft = (m: MetasDTO): Draft => ({
  tipo: m.tipo_resultado, custo: moneyInputValue(m.custo_meta), verba: moneyInputValue(m.verba_mes),
  meta: m.meta_resultados_mes === null ? '' : String(m.meta_resultados_mes),
});

function Campo(p: { id: string; label: string; tip: string; erro?: string | null; hint?: string; children: React.ReactNode }) {
  const errId = `${p.id}-err`;
  const hintId = `${p.id}-hint`;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)', minWidth: 0 }}>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-1)' }}>
        <label htmlFor={p.id} className="o-label">{p.label}</label>
        <InfoTip text={p.tip} label={`Sobre ${p.label}`} />
      </span>
      {p.children}
      {p.hint && !p.erro && <span id={hintId} className="o-xs o-muted">{p.hint}</span>}
      {p.erro && <span id={errId} className="o-xs" role="alert" style={{ color: 'var(--o-neg)' }}>{p.erro}</span>}
    </div>
  );
}

function MetasEditor({ metas, onSaved }: { metas: MetasDTO; onSaved: (m: MetasDTO) => void }) {
  const ctx = useTraffic();
  const [d, setD] = useState<Draft>(() => toDraft(metas));
  const [tentou, setTentou] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);
  const ids = { tipo: useId(), custo: useId(), verba: useId(), meta: useId() };

  useEffect(() => { setD(toDraft(metas)); setTentou(false); }, [metas]);

  const custo = parseMoneyBR(d.custo);
  const verba = parseMoneyBR(d.verba);
  const meta = parseIntBR(d.meta);
  const erroMoney = (v: number | null) => (v !== null && Number.isNaN(v) ? 'Valor inválido. Use números positivos, por exemplo 1.234,56.' : null);
  const erros = {
    custo: erroMoney(custo),
    verba: erroMoney(verba),
    meta: meta !== null && Number.isNaN(meta) ? 'Use um número inteiro positivo, por exemplo 120.' : null,
  };
  const valido = !erros.custo && !erros.verba && !erros.meta;
  const original = toDraft(metas);
  const sujo = d.tipo !== original.tipo || custo !== metas.custo_meta || verba !== metas.verba_mes || meta !== metas.meta_resultados_mes;

  const salvar = async (e: React.FormEvent) => {
    e.preventDefault();
    setTentou(true);
    setMsg(null);
    if (!valido || !ctx.podeEditar) return;
    setSalvando(true);
    try {
      const body = { tipo_resultado: d.tipo, custo_meta: custo, verba_mes: verba, meta_resultados_mes: meta };
      const r = await trafficRequest<ConfigResponse>(ctx.clientId, 'config', { method: 'PUT', body, conta: ctx.conta });
      setMsg({ ok: true, texto: 'Metas salvas. Os indicadores e alertas foram recalculados.' });
      if (r && r.metas) onSaved(r.metas);
      ctx.requestRefresh();
    } catch (err) {
      setMsg({ ok: false, texto: (err as ApiFailure)?.message ?? 'Não foi possível salvar as metas.' });
    } finally {
      setSalvando(false);
    }
  };

  const [confirmReset, setConfirmReset] = useState(false);
  const [resetando, setResetando] = useState(false);
  const [erroReset, setErroReset] = useState<string | null>(null);
  const resetar = async () => {
    if (!ctx.podeEditar) return;
    setResetando(true);
    setErroReset(null);
    try {
      const r = await trafficRequest<ConfigResponse>(ctx.clientId, 'config', { method: 'PUT', body: { reset: true }, conta: ctx.conta });
      setConfirmReset(false);
      setMsg({ ok: true, texto: r?.metas?.origem === 'nenhuma' ? 'Metas do painel removidas. O cadastro do cliente não tem metas definidas.' : 'Voltamos a usar as metas do cadastro do cliente.' });
      if (r && r.metas) onSaved(r.metas);
      ctx.requestRefresh();
    } catch (err) {
      setErroReset((err as ApiFailure)?.message ?? 'Não foi possível voltar às metas do cadastro.');
    } finally {
      setResetando(false);
    }
  };

  const resLabel = RES_LABEL[d.tipo];
  const descr = (k: 'custo' | 'verba' | 'meta') => (erros[k] && tentou ? `${ids[k]}-err` : `${ids[k]}-hint`);

  return (
    <form onSubmit={salvar} noValidate className="o-stack" style={{ gap: 'var(--o-s4)' }}>
      {metas.origem === 'cadastro_cliente' && (
        <p className="o-small" style={{ margin: 0 }}>
          <PartialBadge tone="info">Vindo do cadastro do cliente</PartialBadge>{' '}
          <span className="o-muted">Estes valores vêm do cadastro do cliente. Ao salvar aqui, passam a valer os do painel para esta conta.</span>
        </p>
      )}
      {metas.origem === 'nenhuma' && (
        <p className="o-small o-muted" style={{ margin: 0 }}>Nenhuma meta definida ainda. Sem metas, os alertas de custo e de verba ficam desligados.</p>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))', gap: 'var(--o-s4)' }}>
        <Campo id={ids.tipo} label="Tipo de resultado" tip="Qual resultado conta como 'Resultados' no painel. Automático usa o tipo de campanha com mais investimento no período (leads, mensagens, compras, cadastros, cliques ou alcance).">
          <select id={ids.tipo} value={d.tipo} onChange={(e) => setD({ ...d, tipo: e.target.value as Tipo })} style={controlStyle}>
            {TIPOS.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
        </Campo>
        <Campo id={ids.custo} label={`${CUSTO_LABEL[d.tipo]} meta`} tip={`Quanto você aceita pagar por ${resLabel === 'resultados' ? 'resultado' : resLabel.replace(/s$/, '')}. Usado nos alertas 'custo acima da meta' (20% acima) e 'gastando sem resultado'.`} erro={tentou ? erros.custo : null} hint={custo !== null && !Number.isNaN(custo) ? fmtMoney(custo, ctx.moeda) : 'Em branco = sem meta'}>
          <input id={ids.custo} type="text" inputMode="decimal" autoComplete="off" placeholder="ex.: 25,00" value={d.custo} onChange={(e) => setD({ ...d, custo: e.target.value })} style={controlStyle} aria-invalid={(tentou && !!erros.custo) || undefined} aria-describedby={descr('custo')} />
        </Campo>
        <Campo id={ids.verba} label="Verba do mês" tip="Quanto deve ser investido no mês nesta conta. O painel projeta o gasto até o fim do mês e avisa se vai passar (5% acima) ou ficar abaixo (15% abaixo, depois do dia 7)." erro={tentou ? erros.verba : null} hint={verba !== null && !Number.isNaN(verba) ? fmtMoney(verba, ctx.moeda) : 'Em branco = sem verba definida'}>
          <input id={ids.verba} type="text" inputMode="decimal" autoComplete="off" placeholder="ex.: 5.000,00" value={d.verba} onChange={(e) => setD({ ...d, verba: e.target.value })} style={controlStyle} aria-invalid={(tentou && !!erros.verba) || undefined} aria-describedby={descr('verba')} />
        </Campo>
        <Campo id={ids.meta} label={`Meta de ${resLabel} do mês`} tip={`Quantos ${resLabel} a conta deve trazer no mês. O painel projeta o total até o fim do mês e avisa se a projeção ficar 10% abaixo da meta (depois do dia 7).`} erro={tentou ? erros.meta : null} hint="Número inteiro; em branco = sem meta">
          <input id={ids.meta} type="text" inputMode="numeric" autoComplete="off" placeholder="ex.: 200" value={d.meta} onChange={(e) => setD({ ...d, meta: e.target.value })} style={controlStyle} aria-invalid={(tentou && !!erros.meta) || undefined} aria-describedby={descr('meta')} />
        </Campo>
      </div>
      <div className="o-row">
        <button type="submit" className="o-btn o-btn--primary" disabled={salvando || !ctx.podeEditar || !sujo}>
          <Save size={14} aria-hidden="true" />
          {salvando ? 'Salvando…' : 'Salvar metas'}
        </button>
        {sujo && !salvando && (
          <button type="button" className="o-btn o-btn--ghost" onClick={() => { setD(toDraft(metas)); setTentou(false); setMsg(null); }}>Descartar alterações</button>
        )}
        {metas.origem === 'painel' && !sujo && (
          <button type="button" className="o-btn o-btn--ghost" onClick={() => { setErroReset(null); setConfirmReset(true); }} disabled={!ctx.podeEditar || salvando}>
            <RotateCcw size={14} aria-hidden="true" />
            Voltar a usar as metas do cadastro do cliente
          </button>
        )}
        {msg && (
          <span role={msg.ok ? 'status' : 'alert'} className="o-small" style={{ color: msg.ok ? 'var(--o-pos)' : 'var(--o-neg)', display: 'inline-flex', alignItems: 'center', gap: 'var(--space-1)' }}>
            {msg.ok && <CheckCircle2 size={14} aria-hidden="true" />}
            {msg.texto}
          </span>
        )}
      </div>
      <Modal
        open={confirmReset}
        onClose={() => { if (!resetando) setConfirmReset(false); }}
        title="Voltar às metas do cadastro?"
        size="md"
        footer={
          <div className="o-row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="o-btn o-btn--ghost" onClick={() => setConfirmReset(false)} disabled={resetando}>Cancelar</button>
            <button type="button" className="o-btn o-btn--primary" onClick={resetar} disabled={resetando}>
              <RotateCcw size={14} aria-hidden="true" />{resetando ? 'Voltando…' : 'Voltar às metas do cadastro'}
            </button>
          </div>
        }
      >
        <div className="o-stack">
          <p style={{ margin: 0 }}>As metas definidas aqui no painel para esta conta serão apagadas. O painel passa a usar o CPL meta, a verba e a meta de leads do cadastro do cliente (se existirem).</p>
          <p className="o-muted o-small" style={{ margin: 0 }}>Indicadores, ritmo do mês e alertas serão recalculados.</p>
          {erroReset && <p role="alert" className="o-small" style={{ margin: 0, color: 'var(--o-neg)' }}>{erroReset}</p>}
        </div>
      </Modal>
    </form>
  );
}

export function MetasForm() {
  const state = useTrafficApi<ConfigResponse>('config', undefined, { withPeriod: false });
  const [salvo, setSalvo] = useState<MetasDTO | null>(null);
  useEffect(() => { setSalvo(null); }, [state.data]);
  return (
    <Card title="Metas de tráfego" subtitle="Usadas nos indicadores, no ritmo do mês e nos alertas desta conta.">
      <DataGate<ConfigResponse> state={state} loadingVariant="block">
        {(d) => <MetasEditor metas={salvo ?? d.metas} onSaved={setSalvo} />}
      </DataGate>
    </Card>
  );
}
