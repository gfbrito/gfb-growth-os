import { useId, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { ApiFailure } from '../../organic/ui/api';
import { Card } from '../../organic/ui/Card';
import { InfoTip } from '../../organic/ui/InfoTip';
import { Modal } from '../../organic/ui/Modal';
import { DataGate, EmptyState } from '../../organic/ui/StateViews';
import { fmtDateBR } from '../../organic/ui/format';
import { trafficRequest, useTraffic, useTrafficApi } from '../ui/api';
import { controlStyle } from './MetasForm';
import { todayBRT } from './money';

interface Marco { id: string; data: string; texto: string; }
const MAX = 140;

export function MarkersCard() {
  const ctx = useTraffic();
  const state = useTrafficApi<{ marcos: Marco[] }>('marcos', undefined, { withPeriod: false });
  const [data, setData] = useState(todayBRT);
  const [texto, setTexto] = useState('');
  const [tentou, setTentou] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);
  const [excluir, setExcluir] = useState<Marco | null>(null);
  const [excluindo, setExcluindo] = useState(false);
  const [erroExcluir, setErroExcluir] = useState<string | null>(null);
  const dataId = useId();
  const textoId = useId();

  const hoje = todayBRT();
  const t = texto.trim();
  const erroData = !/^\d{4}-\d{2}-\d{2}$/.test(data) ? 'Escolha uma data.' : data > hoje ? 'A data não pode ser no futuro.' : null;
  const erroTexto = t.length === 0 ? 'Descreva a mudança.' : t.length > MAX ? `Use no máximo ${MAX} caracteres.` : null;

  const adicionar = async (e: React.FormEvent) => {
    e.preventDefault();
    setTentou(true);
    setMsg(null);
    if (erroData || erroTexto || !ctx.podeEditar) return;
    setSalvando(true);
    try {
      await trafficRequest<{ marco: Marco }>(ctx.clientId, 'marcos', { method: 'POST', body: { data, texto: t }, conta: ctx.conta });
      setTexto('');
      setTentou(false);
      setMsg({ ok: true, texto: 'Marco adicionado.' });
      ctx.requestRefresh();
    } catch (err) {
      setMsg({ ok: false, texto: (err as ApiFailure)?.message ?? 'Não foi possível adicionar o marco.' });
    } finally {
      setSalvando(false);
    }
  };

  const confirmarExclusao = async () => {
    if (!excluir) return;
    setExcluindo(true);
    setErroExcluir(null);
    try {
      await trafficRequest<{ ok: boolean }>(ctx.clientId, `marcos/${encodeURIComponent(excluir.id)}`, { method: 'DELETE', conta: ctx.conta });
      setExcluir(null);
      setMsg({ ok: true, texto: 'Marco excluído.' });
      ctx.requestRefresh();
    } catch (err) {
      setErroExcluir((err as ApiFailure)?.message ?? 'Não foi possível excluir o marco.');
    } finally {
      setExcluindo(false);
    }
  };

  return (
    <Card
      title={<>Marcos <InfoTip label="O que são marcos?" text="Anotações de mudanças (novo criativo, troca de público, ajuste de verba…). Aparecem como linhas verticais no gráfico diário da Visão geral, para explicar variações de custo." /></>}
      subtitle="Registre mudanças de processo para entender o gráfico depois."
    >
      <form onSubmit={adicionar} noValidate style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)', alignItems: 'flex-start' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)', flex: '0 1 170px' }}>
          <label htmlFor={dataId} className="o-label">Data</label>
          <input id={dataId} type="date" value={data} max={hoje} onChange={(e) => setData(e.target.value)} style={controlStyle}
            aria-invalid={(tentou && !!erroData) || undefined} aria-describedby={tentou && erroData ? `${dataId}-err` : undefined} />
          {tentou && erroData && <span id={`${dataId}-err`} role="alert" className="o-xs" style={{ color: 'var(--o-neg)' }}>{erroData}</span>}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)', flex: '1 1 260px' }}>
          <label htmlFor={textoId} className="o-label">O que mudou</label>
          <input id={textoId} type="text" value={texto} maxLength={MAX + 20} onChange={(e) => setTexto(e.target.value)} placeholder="ex.: Novo criativo em vídeo no conjunto Advogados SP"
            style={controlStyle} aria-invalid={(tentou && !!erroTexto) || undefined} aria-describedby={`${textoId}-count${tentou && erroTexto ? ` ${textoId}-err` : ''}`} />
          <span id={`${textoId}-count`} className="o-xs o-muted o-num" style={{ color: t.length > MAX ? 'var(--o-neg)' : undefined }}>{t.length}/{MAX} caracteres</span>
          {tentou && erroTexto && <span id={`${textoId}-err`} role="alert" className="o-xs" style={{ color: 'var(--o-neg)' }}>{erroTexto}</span>}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' }}>
          <span className="o-label" aria-hidden="true">&nbsp;</span>
          <button type="submit" className="o-btn o-btn--primary" disabled={salvando || !ctx.podeEditar}>
            <Plus size={14} aria-hidden="true" />{salvando ? 'Adicionando…' : 'Adicionar marco'}
          </button>
        </div>
      </form>
      {msg && <p role={msg.ok ? 'status' : 'alert'} className="o-small" style={{ margin: 0, color: msg.ok ? 'var(--o-pos)' : 'var(--o-neg)' }}>{msg.texto}</p>}

      <DataGate<{ marcos: Marco[] }>
        state={state}
        loadingVariant="list"
        isEmpty={(d) => d.marcos.length === 0}
        empty={<EmptyState title="Nenhum marco registrado" description="Adicione o primeiro marco acima." />}
      >
        {(d) => (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column' }} aria-label="Marcos registrados">
            {[...d.marcos].sort((a, b) => b.data.localeCompare(a.data)).map((m) => (
              <li key={m.id} style={{ display: 'flex', gap: 'var(--space-3)', alignItems: 'center', padding: 'var(--space-2) 0', borderBottom: '1px solid var(--o-border)' }}>
                <span className="o-num o-small" style={{ flex: '0 0 auto', color: 'var(--o-text-2)' }}>{fmtDateBR(m.data)}</span>
                <span style={{ flex: '1 1 auto', overflowWrap: 'anywhere' }}>{m.texto}</span>
                {ctx.podeEditar && (
                  <button type="button" className="o-btn o-btn--ghost o-btn--icon" onClick={() => { setErroExcluir(null); setExcluir(m); }} aria-label={`Excluir marco de ${fmtDateBR(m.data)}`}>
                    <Trash2 size={15} aria-hidden="true" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </DataGate>

      <Modal
        open={!!excluir}
        onClose={() => { if (!excluindo) setExcluir(null); }}
        title="Excluir marco?"
        size="md"
        footer={
          <div className="o-row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="o-btn o-btn--ghost" onClick={() => setExcluir(null)} disabled={excluindo}>Cancelar</button>
            <button type="button" className="o-btn" style={{ borderColor: 'var(--o-neg)', color: 'var(--o-neg)' }} onClick={confirmarExclusao} disabled={excluindo}>
              <Trash2 size={14} aria-hidden="true" />{excluindo ? 'Excluindo…' : 'Excluir'}
            </button>
          </div>
        }
      >
        {excluir && (
          <div className="o-stack">
            <p style={{ margin: 0 }}>
              <strong className="o-num">{fmtDateBR(excluir.data)}</strong> — {excluir.texto}
            </p>
            <p className="o-muted o-small" style={{ margin: 0 }}>O marco deixa de aparecer no gráfico diário. Esta ação não pode ser desfeita.</p>
            {erroExcluir && <p role="alert" className="o-small" style={{ margin: 0, color: 'var(--o-neg)' }}>{erroExcluir}</p>}
          </div>
        )}
      </Modal>
    </Card>
  );
}
