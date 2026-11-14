import { useEffect, useId, useState } from 'react';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import type { ApiFailure } from '../../organic/ui/api';
import { Card } from '../../organic/ui/Card';
import { InfoTip } from '../../organic/ui/InfoTip';
import { DataGate } from '../../organic/ui/StateViews';
import type { LeadsDatasetResponse, LeadsDatasetTesteResponse } from '../traffic.types';
import { trafficRequest, useTraffic, useTrafficApi } from '../ui/api';
import { controlStyle } from './MetasForm';

const TIP =
  'Cada vez que você muda a etapa de um lead (contato, qualificado, venda, desqualificado), o painel avisa a Meta. Assim a Meta aprende quais leads são bons e pode buscar mais gente parecida. Para isso funcionar: ' +
  '1) No Gerenciador de Eventos da Meta, use o conjunto de dados que o cliente já tem ou crie um só para CRM. ' +
  '2) Em Configurações do negócio, Fontes de dados, Conjuntos de dados, dê acesso ao usuário de sistema do token. ' +
  '3) Aqui, escolha o conjunto de dados, salve e clique em Testar envio. O evento de teste aparece em segundos na aba Testar eventos do Gerenciador de Eventos.';

function Form({ d, onSaved }: { d: LeadsDatasetResponse; onSaved: () => void }) {
  const ctx = useTraffic();
  const selId = useId();
  const [valor, setValor] = useState(d.dataset_id ?? '');
  const [salvando, setSalvando] = useState(false);
  const [testando, setTestando] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);
  const [teste, setTeste] = useState<LeadsDatasetTesteResponse | null>(null);
  useEffect(() => { setValor(d.dataset_id ?? ''); }, [d.dataset_id]);

  const lista = d.disponiveis;
  const temLista = lista !== null && !d.erro_lista;
  const manual = valor.trim();
  const invalido = manual !== '' && !/^\d{5,25}$/.test(manual);
  const mudou = (d.dataset_id ?? '') !== manual;

  const salvar = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!d.pode_editar || invalido || !mudou) return;
    setSalvando(true); setMsg(null); setTeste(null);
    try {
      await trafficRequest<LeadsDatasetResponse>(ctx.clientId, 'leads-dataset', { method: 'PUT', body: { dataset_id: manual || null }, conta: ctx.conta });
      setMsg({ ok: true, texto: manual ? 'Conjunto de dados salvo.' : 'Conjunto de dados removido.' });
      onSaved();
    } catch (err) {
      setMsg({ ok: false, texto: (err as ApiFailure)?.message ?? 'Não foi possível salvar.' });
    } finally { setSalvando(false); }
  };

  const testar = async () => {
    setTestando(true); setMsg(null); setTeste(null);
    try {
      setTeste(await trafficRequest<LeadsDatasetTesteResponse>(ctx.clientId, 'leads-dataset/teste', { method: 'POST', conta: ctx.conta }));
    } catch (err) {
      setTeste({ ok: false, eventos_recebidos: null, trace_id: null, erro: (err as ApiFailure)?.message ?? 'Não foi possível testar o envio.' });
    } finally { setTestando(false); }
  };

  return (
    <div className="o-stack" style={{ gap: 'var(--o-s3)' }}>
      {!d.dataset_id && (
        <p role="status" className="o-small" style={{ margin: 0, color: 'var(--o-warn)' }}>
          <AlertTriangle size={12} aria-hidden="true" /> A classificação dos leads não está indo para a Meta. Escolha um conjunto de dados abaixo.
        </p>
      )}
      {d.erro_lista && (
        <p className="o-small o-muted" style={{ margin: 0 }}>
          Não foi possível listar os conjuntos de dados: {d.erro_lista}. Você pode digitar o número (ID) do conjunto de dados.
        </p>
      )}
      {d.pode_editar ? (
        <form onSubmit={salvar} className="o-stack" style={{ gap: 'var(--o-s2)' }}>
          <label htmlFor={selId} className="o-label">Conjunto de dados para os leads</label>
          {temLista ? (
            <select id={selId} value={valor} onChange={(e) => setValor(e.target.value)} style={controlStyle}>
              <option value="">Nenhum (não enviar para a Meta)</option>
              {d.dataset_id && !lista.some((x) => x.id === d.dataset_id) && <option value={d.dataset_id}>{d.dataset_nome ?? d.dataset_id}</option>}
              {lista.map((x) => <option key={x.id} value={x.id}>{x.nome} ({x.id})</option>)}
            </select>
          ) : (
            <input
              id={selId} inputMode="numeric" autoComplete="off" value={valor} onChange={(e) => setValor(e.target.value.replace(/\s/g, ''))}
              placeholder="Ex.: 1234567890123456" style={controlStyle} aria-invalid={invalido} aria-describedby={invalido ? `${selId}-e` : undefined}
            />
          )}
          {invalido && <span id={`${selId}-e`} role="alert" className="o-small" style={{ color: 'var(--o-neg)' }}>Use só números (o ID tem entre 5 e 25 dígitos).</span>}
          <div className="o-row" style={{ flexWrap: 'wrap', gap: 'var(--o-s2)' }}>
            <button type="submit" className="o-btn o-btn--primary" disabled={salvando || invalido || !mudou}>{salvando ? 'Salvando…' : 'Salvar'}</button>
            <button type="button" className="o-btn" onClick={() => void testar()} disabled={testando || !d.dataset_id || mudou}>{testando ? 'Testando…' : 'Testar envio'}</button>
          </div>
          {mudou && d.dataset_id && <span className="o-xs o-muted">Salve antes de testar o envio.</span>}
        </form>
      ) : (
        <div className="o-stack" style={{ gap: 'var(--o-s2)' }}>
          <p className="o-small" style={{ margin: 0 }}>
            Conjunto de dados: <strong>{d.dataset_id ? `${d.dataset_nome ?? 'Sem nome'} (${d.dataset_id})` : 'não configurado'}</strong>
          </p>
          <p className="o-xs o-muted" style={{ margin: 0 }}>Só quem gerencia o cliente pode alterar.</p>
          <div><button type="button" className="o-btn" onClick={() => void testar()} disabled={testando || !d.dataset_id}>{testando ? 'Testando…' : 'Testar envio'}</button></div>
        </div>
      )}
      {msg && <p role={msg.ok ? 'status' : 'alert'} className="o-small" style={{ margin: 0, color: msg.ok ? 'var(--o-pos)' : 'var(--o-neg)' }}>{msg.texto}</p>}
      {teste && (
        <p role={teste.ok ? 'status' : 'alert'} className="o-small" style={{ margin: 0, color: teste.ok ? 'var(--o-pos)' : 'var(--o-neg)', overflowWrap: 'anywhere' }}>
          {teste.ok
            ? <><CheckCircle2 size={12} aria-hidden="true" /> Teste enviado{teste.eventos_recebidos !== null ? ` (${teste.eventos_recebidos} evento recebido pela Meta)` : ''}. Confira na aba Testar eventos do Gerenciador de Eventos{teste.codigo_teste ? `, procurando pelo código ${teste.codigo_teste}` : ''}.</>
            : <><AlertTriangle size={12} aria-hidden="true" /> O teste falhou: {teste.erro ?? 'erro desconhecido'}</>}
        </p>
      )}
    </div>
  );
}

export function LeadsDatasetCard() {
  const state = useTrafficApi<LeadsDatasetResponse>('leads-dataset', undefined, { withPeriod: false });
  return (
    <Card
      title={<>Retorno dos leads para a Meta <InfoTip label="Como funciona o retorno para a Meta?" text={TIP} /></>}
      subtitle="Conjunto de dados que recebe a classificação dos leads"
    >
      <DataGate<LeadsDatasetResponse> state={state}>{(d) => <Form d={d} onSaved={state.reload} />}</DataGate>
    </Card>
  );
}

export default LeadsDatasetCard;
