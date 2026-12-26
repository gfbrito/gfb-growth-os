import { useCallback, useEffect, useState } from 'react';
import { ApiError, apiFetch } from '../../api';
import { Button } from '../ui/Button';
import { confirmDialog } from '../ui/ConfirmDialog';
import { Field } from '../ui/Field';
import { PassosEditor } from './PassosEditor';
import { PostsSelector } from './PostsSelector';
import { postsDoFluxo, textoPosts } from './posts';
import { ContatosPanel, ResumoSemanaFaixa } from './ContatosPanel';
import { igContatosLigados, podeVerContatos } from './contatos';
import { toast } from '../ui/Toast';
import { SendsControl } from './SendsControl';
import { igEnviosUiLigada } from './envios';
import {
  corpoDaSimulacao, corpoDoFormulario, formularioDoFluxo, formularioVazio, mensagemDoErro, passoDaAtivacao,
  podeLigarDesligar, podeMontar, resumoDaSimulacao, rotuloEstado, textoGatilho, textoUltimaExecucao, validarFormulario,
  PALAVRAS_MAX, RESPOSTA_MAX, type FluxoLista, type Formulario, type RelatoSimulacao,
} from './automacoes';
import { alvosFaltantes, cenarioParaAlvo, igEditorPassosLigado, lerGrafo, textoNaoCobriu, waEditorPassosLigado, editorDoFluxoLigado, fraseSemEdicao, linhaDoCartao, mostraEditarFormulario, mostraEditarPassos, type CenarioSimulacao, type ContextoEditor } from './passos';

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
  const [passosDe, setPassosDe] = useState<{ id: string; nome: string; grafo: unknown; midias?: string[]; canal: 'instagram' | 'whatsapp'; oficial: boolean } | null>(null);
  const editorIg = igEditorPassosLigado();
  const editorWa = waEditorPassosLigado();
  // Fluxo do WhatsApp abre no editor só com a chave do WhatsApp; o do Instagram, só com a do Instagram.
  const chaves = { ig: editorIg, wa: editorWa };
  const editorLigadoDo = (f: Pick<FluxoLista, 'canal'>): boolean => editorDoFluxoLigado(f, chaves);
  const editorLigado = editorIg;
  const [relatos, setRelatos] = useState<Record<string, ReturnType<typeof resumoDaSimulacao>>>({});
  const contatosOn = igContatosLigados();
  const [aba, setAba] = useState<'automacoes' | 'contatos'>('automacoes');
  // 404 nas leituras novas = backend sem a chave: a seção e a faixa somem e a tela fica como era.
  const [contatosApi, setContatosApi] = useState(true);
  const semContatosApi = useCallback(() => { setContatosApi(false); setAba('automacoes'); }, []);
  const verContatos = contatosOn && contatosApi && podeVerContatos(role);
  const montar = podeMontar(role);
  const ligar = podeLigarDesligar(role);

  const carregar = useCallback(async (): Promise<FluxoLista[] | null> => {
    setErro(null);
    try {
      const r = await apiFetch<{ fluxos: FluxoLista[] }>(`/api/automations/flows?clientId=${encodeURIComponent(clientId)}`);
      setFluxos(r.fluxos);
      return r.fluxos;
    } catch (e) {
      setFluxos(null);
      setErro(erroDe(e, 'Não foi possível carregar.'));
      return null;
    }
  }, [clientId]);

  useEffect(() => { setFluxos(null); setEditando(null); setPassosDe(null); setAba('automacoes'); setContatosApi(true); void carregar(); }, [carregar]);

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
      let novoId: string | null = null;
      if (editando.id) await apiFetch(`/api/automations/flows/${encodeURIComponent(editando.id)}`, { method: 'PUT', body: corpo });
      else novoId = (await apiFetch<{ flowId: string }>('/api/automations/flows', { method: 'POST', body: { ...corpo, clientId } })).flowId;
      toast(novoId && editorLigado ? 'Automação criada. Monte os passos ou simule e ligue.' : 'Automação salva. Simule antes de ligar.', 'success');
      if (editando.id) setRelatos((r) => { const { [editando.id!]: _, ...resto } = r; return resto; });
      setEditando(null); setTentou(false);
      const lista = await carregar();
      const nova = novoId ? lista?.find((x) => x.id === novoId) : undefined;
      if (editorLigado && nova && lerGrafo(nova.grafo).ok) setPassosDe({ id: nova.id, nome: nova.nome, grafo: nova.grafo, midias: nova.gatilho.midias, canal: 'instagram', oficial: false });
    });
  };

  const simular = (f: FluxoLista) => rodar(`sim:${f.id}`, async () => {
    const url = `/api/automations/flows/${encodeURIComponent(f.id)}/simulate`;
    const whats = f.canal === 'whatsapp';
    const ctx: ContextoEditor = { canal: whats ? 'whatsapp' : 'instagram', oficial: whats && f.oficial === true, modelos: null };
    const lido = editorLigadoDo(f) ? lerGrafo(f.grafo, ctx.canal) : null;
    const palavra = f.gatilho.palavras[0] ?? '';
    const base: CenarioSimulacao | null = lido?.ok ? cenarioParaAlvo(lido.passos, palavra, undefined, ctx) : null;
    let r: RelatoSimulacao;
    let aviso = '';
    // WhatsApp sempre simula por caminho: o contato de teste precisa da janela de 24 h aberta ou fechada conforme o passo.
    if (lido?.ok && base && (whats || lido.passos.length > 1 || lido.passos.some((p) => p.tipo === 'botoes'))) {
      // O servidor só libera Ligar com todos os passos de envio e botões cobertos (soma das simulações). Simula o caminho
      // base e depois, a cada rodada, o caminho mais curto até o que o servidor ainda diz que falta.
      const envios: RelatoSimulacao['envios'] = [];
      const rodar = async (c: CenarioSimulacao) => {
        const x = await apiFetch<RelatoSimulacao>(url, { method: 'POST', body: { eventos: c.eventos, contato: c.contato } });
        envios.push(...x.envios);
        return x;
      };
      let atual = await rodar(base);
      const tentados = new Set<string>();
      for (let volta = 0; volta < 40 && atual.sucesso && atual.cobertura && !atual.cobertura.completa; volta += 1) {
        const alvo = alvosFaltantes(atual.cobertura).find((x) => !tentados.has(JSON.stringify(x)));
        if (!alvo) break;
        tentados.add(JSON.stringify(alvo));
        const c = cenarioParaAlvo(lido.passos, palavra, alvo, ctx);
        if (c) atual = await rodar(c);
      }
      r = { ...atual, envios };
      if (atual.sucesso && atual.cobertura && !atual.cobertura.completa) aviso = textoNaoCobriu(alvosFaltantes(atual.cobertura), lido.passos);
    } else {
      r = await apiFetch<RelatoSimulacao>(url, { method: 'POST', body: corpoDaSimulacao(f) });
    }
    const resumo = resumoDaSimulacao(r);
    setRelatos((x) => ({ ...x, [f.id]: aviso ? { ...resumo, ok: false, titulo: aviso } : resumo }));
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
        {montar && !editando && !passosDe && aba === 'automacoes' && (
          <Button type="button" variant="primary" onClick={() => { setEditando({ id: null, form: formularioVazio() }); setTentou(false); }}>Nova automação</Button>
        )}
      </header>

      {igEnviosUiLigada() && aba === 'automacoes' && <SendsControl clientId={clientId} clientName={clientName} role={role} />}

      {verContatos && (
        <div role="group" aria-label="Seções de Automações" style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
          <Button type="button" style={{ minHeight: 44 }} variant={aba === 'automacoes' ? 'primary' : 'secondary'} aria-pressed={aba === 'automacoes'} onClick={() => setAba('automacoes')}>Automações</Button>
          <Button type="button" style={{ minHeight: 44 }} variant={aba === 'contatos' ? 'primary' : 'secondary'} aria-pressed={aba === 'contatos'} onClick={() => setAba('contatos')}>Contatos</Button>
        </div>
      )}

      {verContatos && aba === 'contatos' && <ContatosPanel clientId={clientId} clientName={clientName} onIndisponivel={semContatosApi} />}

      {contatosOn && contatosApi && aba === 'automacoes' && <ResumoSemanaFaixa clientId={clientId} onIndisponivel={semContatosApi} />}

      {aba === 'automacoes' && passosDe && (
        <PassosEditor
          key={passosDe.id}
          flowId={passosDe.id}
          clientId={clientId}
          midias={passosDe.midias}
          nome={passosDe.nome}
          grafo={passosDe.grafo}
          canal={passosDe.canal}
          oficial={passosDe.oficial}
          onCancel={() => setPassosDe(null)}
          onSaved={() => { setRelatos((r) => { const { [passosDe.id]: _, ...resto } = r; return resto; }); setPassosDe(null); void carregar(); }}
        />
      )}

      {aba === 'automacoes' && editando && (
        <form style={cartao} onSubmit={(e) => { e.preventDefault(); salvar(); }} aria-label={editando.id ? 'Editar automação' : 'Nova automação'} noValidate>
          <Field label="Nome" error={mostra('nome')}>
            <input className="gfb-input" value={editando.form.nome} maxLength={120} onChange={(e) => setEditando({ ...editando, form: { ...editando.form, nome: e.target.value } })} />
          </Field>
          <Field label="Palavra que a pessoa comenta" hint={`Separe várias por vírgula (até ${PALAVRAS_MAX}). Maiúscula e acento não importam.`} error={mostra('palavras')}>
            <input className="gfb-input" value={editando.form.palavras} onChange={(e) => setEditando({ ...editando, form: { ...editando.form, palavras: e.target.value } })} />
          </Field>
          {editando.form.posts && (
            <PostsSelector clientId={clientId} valor={editando.form.posts} onChange={(posts) => setEditando({ ...editando, form: { ...editando.form, posts } })} erro={mostra('posts')} />
          )}
          <Field label="Resposta no Direct" hint={`Até ${RESPOSTA_MAX} caracteres. Use {{first_name}} para o primeiro nome.`} error={mostra('resposta')}>
            <textarea className="gfb-input" rows={4} value={editando.form.resposta} onChange={(e) => setEditando({ ...editando, form: { ...editando.form, resposta: e.target.value } })} />
          </Field>
          <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
            <Button type="submit" variant="primary" loading={ocupado === 'salvar'}>Salvar</Button>
            <Button type="button" onClick={() => { setEditando(null); setTentou(false); }}>Cancelar</Button>
          </div>
        </form>
      )}

      {aba === 'automacoes' && erro && (
        <div role="alert" style={cartao}>
          <p style={{ margin: 0 }}>{erro}</p>
          <div><Button type="button" onClick={() => void carregar()}>Tentar de novo</Button></div>
        </div>
      )}
      {aba === 'automacoes' && !erro && fluxos === null && <p role="status" aria-live="polite" style={mudo}>Carregando automações.</p>}
      {aba === 'automacoes' && fluxos !== null && fluxos.length === 0 && (
        <p style={mudo}>Nenhuma automação ainda.{montar ? ' Crie a primeira: quando alguém comentar uma palavra, recebe um Direct.' : ''}</p>
      )}

      <ul hidden={aba !== 'automacoes'} style={{ listStyle: 'none', padding: 0, margin: 0, display: aba === 'automacoes' ? 'flex' : 'none', flexDirection: 'column', gap: 'var(--space-3)' }}>
        {(fluxos ?? []).map((f) => {
          const passo = passoDaAtivacao(f);
          const relato = relatos[f.id];
          return (
            <li key={f.id} style={cartao}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-3)', flexWrap: 'wrap', alignItems: 'center' }}>
                <strong>{f.nome}</strong>
                <span style={{ color: COR[f.estado], fontWeight: 600 }}>{rotuloEstado(f)}</span>
              </div>
              <p style={mudo}>{linhaDoCartao(f, chaves, textoGatilho(f.gatilho.palavras))}</p>
              {f.canal !== 'whatsapp' && <p style={mudo}>{textoPosts(postsDoFluxo(f).length)}</p>}
              <p style={mudo}>Última execução: {textoUltimaExecucao(f.ultimaExecucaoEm)}</p>
              {f.resposta && <p style={{ ...mudo, whiteSpace: 'pre-wrap' }}>Resposta: {f.resposta}</p>}
              {f.alteracaoPendente && <p style={mudo}>Há alterações ainda não ativadas. A versão que está no ar continua a anterior.</p>}
              {fraseSemEdicao(f, chaves) && <p style={mudo}>{fraseSemEdicao(f, chaves)}</p>}
              {relato && <p role="status" aria-live="polite" style={{ margin: 0, color: relato.ok ? 'var(--accent-green)' : 'var(--danger, #dc2626)' }}>{relato.titulo}{relato.envios.length > 0 && ` Direct: "${relato.envios.join('" / "')}"`}</p>}
              <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center' }}>
                {montar && mostraEditarPassos(f, chaves) && <Button type="button" size="sm" onClick={() => { setEditando(null); setPassosDe({ id: f.id, nome: f.nome, grafo: f.grafo, midias: f.gatilho.midias, canal: f.canal === 'whatsapp' ? 'whatsapp' : 'instagram', oficial: f.oficial === true }); }}>Editar passos</Button>}
                {montar && mostraEditarFormulario(f, chaves) && <Button type="button" size="sm" onClick={() => { setEditando({ id: f.id, form: formularioDoFluxo(f) }); setTentou(false); }}>Editar</Button>}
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
