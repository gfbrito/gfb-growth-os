import { useCallback, useEffect, useState } from 'react';
import { ApiError, apiFetch } from '../../api';
import { Button } from '../ui/Button';
import { confirmDialog } from '../ui/ConfirmDialog';
import { Field } from '../ui/Field';
import { toast } from '../ui/Toast';
import {
  corpoDaSimulacao, corpoDoFormulario, formularioDoFluxo, formularioVazio, mensagemDoErro, passoDaAtivacao,
  podeLigarDesligar, podeMontar, resumoDaSimulacao, rotuloEstado, textoGatilho, textoUltimaExecucao, validarFormulario,
  PALAVRAS_MAX, RESPOSTA_MAX, type FluxoLista, type Formulario, type RelatoSimulacao,
} from './automacoes';

const COR = { ligado: 'var(--accent-green)', teste: 'var(--warning, #d97706)', desligado: 'var(--text-muted)' } as const;
const cartao = { padding: 'var(--space-4)', border: '1px solid var(--border, #334155)', borderRadius: 'var(--radius-md, 8px)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' } as const;
const mudo = { margin: 0, color: 'var(--text-muted)', fontSize: 'var(--fs-sm)', lineHeight: 1.5 } as const;

function erroDe(e: unknown, padrao?: string): string {
  return e instanceof ApiError ? mensagemDoErro(e.status, e.code, padrao) : mensagemDoErro(0);
}

/**
 * Tela das automações do Instagram (IG.9a): lista com Ligado/Desligado, formulário mínimo (nome, palavra e resposta)
 * e ativação só depois de simular a versão atual. Quem monta a aba já checou a chave VITE_IG_AUTOMATIONS_UI_ENABLED.
 */
export function AutomationsPanel({ clientId, clientName, role }: { clientId: string; clientName: string; role: string | null | undefined }) {
  const [fluxos, setFluxos] = useState<FluxoLista[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [editando, setEditando] = useState<{ id: string | null; form: Formulario } | null>(null);
  const [tentou, setTentou] = useState(false);
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [relatos, setRelatos] = useState<Record<string, ReturnType<typeof resumoDaSimulacao>>>({});
  const montar = podeMontar(role);
  const ligar = podeLigarDesligar(role);

  const carregar = useCallback(async () => {
    setErro(null);
    try {
      const r = await apiFetch<{ fluxos: FluxoLista[] }>(`/api/automations/flows?clientId=${encodeURIComponent(clientId)}`);
      setFluxos(r.fluxos);
    } catch (e) {
      setFluxos(null);
      setErro(erroDe(e, 'Não foi possível carregar.'));
    }
  }, [clientId]);

  useEffect(() => { setFluxos(null); setEditando(null); void carregar(); }, [carregar]);

  const rodar = async (chave: string, fn: () => Promise<void>) => {
    setOcupado(chave);
    try { await fn(); } catch (e) { toast(erroDe(e), 'error'); } finally { setOcupado(null); }
  };

  const salvar = () => {
    if (!editando) return;
    setTentou(true);
    if (Object.keys(validarFormulario(editando.form)).length > 0) return;
    void rodar('salvar', async () => {
      const corpo = corpoDoFormulario(editando.form);
      if (editando.id) await apiFetch(`/api/automations/flows/${encodeURIComponent(editando.id)}`, { method: 'PUT', body: corpo });
      else await apiFetch('/api/automations/flows', { method: 'POST', body: { ...corpo, clientId } });
      toast('Automação salva. Simule antes de ligar.', 'success');
      if (editando.id) setRelatos((r) => { const { [editando.id!]: _, ...resto } = r; return resto; });
      setEditando(null); setTentou(false);
      await carregar();
    });
  };

  const simular = (f: FluxoLista) => rodar(`sim:${f.id}`, async () => {
    const r = await apiFetch<RelatoSimulacao>(`/api/automations/flows/${encodeURIComponent(f.id)}/simulate`, { method: 'POST', body: corpoDaSimulacao(f) });
    setRelatos((x) => ({ ...x, [f.id]: resumoDaSimulacao(r) }));
    await carregar();
  });

  const ligarFluxo = (f: FluxoLista) => rodar(`lig:${f.id}`, async () => {
    await apiFetch(`/api/automations/flows/${encodeURIComponent(f.id)}/activate`, { method: 'POST', body: { status: 'no_ar' } });
    toast('Automação ligada.', 'success');
    setRelatos((x) => { const { [f.id]: _, ...resto } = x; return resto; });
    await carregar();
  });

  const desligarFluxo = async (f: FluxoLista) => {
    const ok = await confirmDialog({ title: 'Desligar automação?', message: `"${f.nome}" deixa de responder comentários. Para ligar de novo é preciso simular outra vez.`, confirmLabel: 'Desligar', tone: 'danger' });
    if (!ok) return;
    await rodar(`des:${f.id}`, async () => {
      await apiFetch(`/api/automations/flows/${encodeURIComponent(f.id)}/deactivate`, { method: 'POST', body: {} });
      toast('Automação desligada.', 'success');
      await carregar();
    });
  };

  const erros = editando ? validarFormulario(editando.form) : {};
  const mostra = (k: keyof typeof erros) => (tentou ? erros[k] : undefined);

  return (
    <section aria-labelledby="ig-aut-titulo" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)', padding: 'var(--space-4)' }}>
      <header style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <h2 id="ig-aut-titulo" style={{ margin: 0, fontSize: 'var(--fs-lg, 1.125rem)' }}>Automações</h2>
          <p style={mudo}>{clientName}: quando alguém comenta uma palavra, recebe um Direct.</p>
        </div>
        {montar && !editando && (
          <Button type="button" variant="primary" onClick={() => { setEditando({ id: null, form: formularioVazio() }); setTentou(false); }}>Nova automação</Button>
        )}
      </header>

      {editando && (
        <form style={cartao} onSubmit={(e) => { e.preventDefault(); salvar(); }} aria-label={editando.id ? 'Editar automação' : 'Nova automação'} noValidate>
          <Field label="Nome" error={mostra('nome')}>
            <input className="gfb-input" value={editando.form.nome} maxLength={120} onChange={(e) => setEditando({ ...editando, form: { ...editando.form, nome: e.target.value } })} />
          </Field>
          <Field label="Palavra que a pessoa comenta" hint={`Separe várias por vírgula (até ${PALAVRAS_MAX}). Maiúscula e acento não importam.`} error={mostra('palavras')}>
            <input className="gfb-input" value={editando.form.palavras} onChange={(e) => setEditando({ ...editando, form: { ...editando.form, palavras: e.target.value } })} />
          </Field>
          <Field label="Resposta no Direct" hint={`Até ${RESPOSTA_MAX} caracteres. Use {{first_name}} para o primeiro nome.`} error={mostra('resposta')}>
            <textarea className="gfb-input" rows={4} value={editando.form.resposta} onChange={(e) => setEditando({ ...editando, form: { ...editando.form, resposta: e.target.value } })} />
          </Field>
          <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
            <Button type="submit" variant="primary" loading={ocupado === 'salvar'}>Salvar</Button>
            <Button type="button" onClick={() => { setEditando(null); setTentou(false); }}>Cancelar</Button>
          </div>
        </form>
      )}

      {erro && (
        <div role="alert" style={cartao}>
          <p style={{ margin: 0 }}>{erro}</p>
          <div><Button type="button" onClick={() => void carregar()}>Tentar de novo</Button></div>
        </div>
      )}
      {!erro && fluxos === null && <p role="status" aria-live="polite" style={mudo}>Carregando automações.</p>}
      {fluxos !== null && fluxos.length === 0 && (
        <p style={mudo}>Nenhuma automação ainda.{montar ? ' Crie a primeira: quando alguém comentar uma palavra, recebe um Direct.' : ''}</p>
      )}

      <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
        {(fluxos ?? []).map((f) => {
          const passo = passoDaAtivacao(f);
          const relato = relatos[f.id];
          return (
            <li key={f.id} style={cartao}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-3)', flexWrap: 'wrap', alignItems: 'center' }}>
                <strong>{f.nome}</strong>
                <span style={{ color: COR[f.estado], fontWeight: 600 }}>{rotuloEstado(f)}</span>
              </div>
              <p style={mudo}>{textoGatilho(f.gatilho.palavras)}</p>
              <p style={mudo}>Última execução: {textoUltimaExecucao(f.ultimaExecucaoEm)}</p>
              {f.resposta && <p style={{ ...mudo, whiteSpace: 'pre-wrap' }}>Resposta: {f.resposta}</p>}
              {f.alteracaoPendente && <p style={mudo}>Há alterações ainda não ativadas. A versão que está no ar continua a anterior.</p>}
              {!f.editavel && <p style={mudo}>Esta automação foi montada fora da tela e só pode ser editada pela agência.</p>}
              {relato && <p role="status" aria-live="polite" style={{ margin: 0, color: relato.ok ? 'var(--accent-green)' : 'var(--danger, #dc2626)' }}>{relato.titulo}{relato.envios.length > 0 && ` Direct: "${relato.envios.join('" / "')}"`}</p>}
              <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center' }}>
                {montar && f.editavel && <Button type="button" size="sm" onClick={() => { setEditando({ id: f.id, form: formularioDoFluxo(f) }); setTentou(false); }}>Editar</Button>}
                {montar && f.podeLigar && <Button type="button" size="sm" loading={ocupado === `sim:${f.id}`} onClick={() => void simular(f)}>Simular</Button>}
                {ligar && f.estado !== 'desligado' && <Button type="button" size="sm" variant="danger" loading={ocupado === `des:${f.id}`} onClick={() => void desligarFluxo(f)}>Desligar</Button>}
                {ligar && f.podeLigar && (
                  <Button type="button" size="sm" variant="primary" disabled={!passo.ligarLiberado} loading={ocupado === `lig:${f.id}`} onClick={() => void ligarFluxo(f)}>{passo.botao}</Button>
                )}
              </div>
              {passo.dica && f.podeLigar && <p style={mudo}>{passo.dica}</p>}
              {!ligar && f.podeLigar && <p style={mudo}>Só a agência liga a automação.</p>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
