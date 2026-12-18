import { useContext, useState } from 'react';
import { ApiError, apiFetch } from '../../api';
import { AuthUserContext } from '../../auth';
import { confirmDialog } from '../ui/ConfirmDialog';
import { toast } from '../ui/Toast';
import type { Lead } from '../../types/crm';
import {
  TEXTOS_QUALIFICACAO as T, dataAprovacao, mensagemDoErroLote, mensagemDoLote, podeQualificar, qualificacaoUiLigada, resumoNaLista, textoDoResumo, textoNota,
} from './qualificacao';

/** Papel do usuário logado: a tela só mostra o que o servidor também libera. */
const usePodeQualificar = (): boolean => {
  const u = useContext(AuthUserContext);
  return qualificacaoUiLigada() && podeQualificar(u?.role);
};

const mudo = { fontSize: '0.72rem', color: 'var(--text-dim)' } as const;

/** Célula da lista: nota aprovada com a data, ou "aguardando aprovação". Sem nada, não mostra nada. */
export function QualificacaoNaLista({ lead }: { lead: Pick<Lead, 'qualificacao' | 'qualificacaoPendente'> }) {
  const ok = usePodeQualificar();
  if (!ok) return null;
  if (lead.qualificacao) return <div style={{ ...mudo, marginTop: 4 }} title={lead.qualificacao.motivo}>{resumoNaLista(lead.qualificacao)}</div>;
  if (lead.qualificacaoPendente) return <div style={{ ...mudo, marginTop: 4 }}>{T.aguardando}</div>;
  return null;
}

/** Bloco da ficha: nota aprovada (nota, motivo, próxima ação, data), pendente ou nada. Sempre diz que é sugestão da IA. */
export function QualificacaoNaFicha({ lead, onPedir }: { lead: Pick<Lead, 'id' | 'clientId' | 'origin' | 'qualificacao' | 'qualificacaoPendente'>; onPedir?: () => void }) {
  const ok = usePodeQualificar();
  const [ocupado, setOcupado] = useState(false);
  if (!ok) return null;
  const q = lead.qualificacao;
  const pedir = async () => {
    if (!(await confirmDialog({ title: T.confirmarTitulo, message: 'A IA vai sugerir uma nota para este lead. A sugestão só vale depois que a agência aprovar, na aba Automações.', confirmLabel: 'Pedir nota' }))) return;
    setOcupado(true);
    try {
      const r = await apiFetch<{ enfileirados: number; ignorados: number }>('/api/ai/qualification/batches', { method: 'POST', body: { clientId: lead.clientId, leadIds: [lead.id] } });
      toast.success(mensagemDoLote(r));
      onPedir?.();
    } catch (e) {
      toast.error(mensagemDoErroLote(e instanceof ApiError ? e.status : 0, e instanceof ApiError ? e.code : null, e instanceof Error ? e.message : undefined));
    } finally {
      setOcupado(false);
    }
  };
  return (
    <section aria-labelledby="qual-titulo" style={{ background: 'rgba(168, 85, 247, 0.05)', border: '1px solid rgba(168, 85, 247, 0.2)', padding: '14px', borderRadius: '10px', display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '0.8rem' }}>
      <strong id="qual-titulo">{T.titulo}</strong>
      {q ? (
        <>
          <div><span style={{ color: 'var(--text-dim)' }}>Nota:</span> <strong>{textoNota(q.nota)}</strong></div>
          <div><span style={{ color: 'var(--text-dim)' }}>Motivo:</span> {q.motivo}</div>
          <div><span style={{ color: 'var(--text-dim)' }}>Próxima ação:</span> {q.proximaAcao}</div>
          <div style={mudo}>Aprovada pela agência em {dataAprovacao(q.aprovadaEm)}{q.editada ? ', com edição' : ''}.</div>
        </>
      ) : (
        <div style={{ color: 'var(--text-dim)' }}>{lead.qualificacaoPendente ? T.aguardandoDetalhe : T.semNota}</div>
      )}
      {q && lead.qualificacaoPendente && <div style={mudo}>{T.aguardando}: há uma nota mais nova sugerida pela IA.</div>}
      <div style={mudo}>{T.aviso}</div>
      {lead.origin === 'ADS' ? (
        !lead.qualificacaoPendente && (
          <div><button type="button" className="btn btn-secondary" disabled={ocupado} onClick={() => void pedir()} style={{ padding: '6px 10px', fontSize: '0.75rem' }}>{T.botaoLead}</button></div>
        )
      ) : (
        <div style={mudo}>{T.somenteAnuncio}</div>
      )}
    </section>
  );
}

export interface FiltroAtual { temperature: string; stage: string; search: string }

/** Botão da lista: pede a nota da IA para os leads de anúncio do filtro atual e mostra a contagem do lote. */
export function QualificarLote({ clientId, filtro }: { clientId: string; filtro: FiltroAtual }) {
  const ok = usePodeQualificar();
  const [ocupado, setOcupado] = useState(false);
  const [lote, setLote] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  if (!ok) return null;

  const atualizar = async (id: string) => {
    try {
      const r = await apiFetch<{ total: number; estados: Record<string, number>; concluido: boolean }>(`/api/ai/qualification/batches/${encodeURIComponent(id)}?clientId=${encodeURIComponent(clientId)}`);
      setStatus(textoDoResumo(r));
    } catch (e) {
      setStatus(mensagemDoErroLote(e instanceof ApiError ? e.status : 0, e instanceof ApiError ? e.code : null));
    }
  };

  const pedir = async () => {
    if (!(await confirmDialog({
      title: T.confirmarTitulo,
      message: 'A IA vai sugerir uma nota para os leads de anúncio deste filtro. As sugestões só valem depois que a agência aprovar, na aba Automações. Leads que não vieram de anúncio ficam de fora.',
      confirmLabel: 'Pedir notas',
    }))) return;
    setOcupado(true);
    try {
      const f: Record<string, string> = {};
      if (filtro.temperature !== 'ALL') f.temperature = filtro.temperature;
      if (filtro.stage !== 'ALL') f.stage = filtro.stage;
      if (filtro.search) f.search = filtro.search;
      const r = await apiFetch<{ loteId: string | null; enfileirados: number; ignorados: number }>('/api/ai/qualification/batches', { method: 'POST', body: { clientId, filtro: f } });
      toast.success(mensagemDoLote(r));
      setLote(r.loteId);
      setStatus(r.loteId ? null : mensagemDoLote(r));
      if (r.loteId) void atualizar(r.loteId);
    } catch (e) {
      toast.error(mensagemDoErroLote(e instanceof ApiError ? e.status : 0, e instanceof ApiError ? e.code : null, e instanceof Error ? e.message : undefined));
    } finally {
      setOcupado(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-end' }}>
      <button type="button" className="btn btn-secondary" disabled={ocupado} onClick={() => void pedir()} title={T.aviso}>{T.botao}</button>
      {status && (
        <div role="status" aria-live="polite" style={mudo}>
          {status}{' '}
          {lote && <button type="button" onClick={() => void atualizar(lote)} style={{ background: 'none', border: 'none', color: 'var(--accent-cyan)', cursor: 'pointer', padding: 0, fontSize: 'inherit' }}>Atualizar</button>}
        </div>
      )}
    </div>
  );
}
