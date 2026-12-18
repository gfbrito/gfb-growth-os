import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { ApiError, apiFetch } from '../../api';
import { Button } from '../ui/Button';
import { confirmDialog } from '../ui/ConfirmDialog';
import { Field } from '../ui/Field';
import { toast } from '../ui/Toast';
import {
  CONTENT_MAX, MAX_ITENS, TEXTOS, abrirEdicao, chaveArmazem, decidirTroca, gravarArmazem, lerArmazem, type Edicao, TIPOS, TITLE_MAX, contar, erroDoServidor, executarSalvamento, mensagemDaLista, nomeDaPessoa,
  normalizarConteudo, normalizarTitulo, podeUsarConhecimento, reduzirRascunhos, rotuloSituacao, rotuloTipo, situacaoNaIa, textoMascarados, usoDoTeto, validarFormulario,
  type Formulario, type Item, type Lista,
} from './conhecimento';

const cartao = { padding: 'var(--space-4)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-md)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' } as const;
const mudo = { margin: 0, color: 'var(--text-muted)', fontSize: 'var(--fs-sm)', lineHeight: 1.5 } as const;
const linha = { display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center' } as const;


/**
 * Base de conhecimento do cliente (6.6/2, D36): a agência lista, cria, edita, desativa, reativa e apaga itens.
 * Quem monta já checou a chave VITE_AI_KNOWLEDGE_UI_ENABLED e o papel; o servidor repete tudo.
 */
export function ConhecimentoPanel({ clientId, clientName, role, userId, organizationId }: { clientId: string; clientName: string; role: string | null | undefined; userId?: string | null; organizationId?: string | null }) {
  const chave = chaveArmazem(organizationId, clientId);
  // Rascunhos de conflito e formulário em edição sobrevivem a trocar de aba, de cliente e a falha ao recarregar (sessionStorage).
  const [inicial] = useState(() => lerArmazem(typeof sessionStorage === 'undefined' ? null : sessionStorage, chave));
  const [dados, setDados] = useState<Lista | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [edicao, setEdicao] = useState<Edicao | null>(inicial.edicao);
  const [tentou, setTentou] = useState(false);
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [rascunhos, despachar] = useReducer(reduzirRascunhos, inicial.rascunhos);
  const [semArmazem, setSemArmazem] = useState(false);
  useEffect(() => { setSemArmazem(!gravarArmazem(typeof sessionStorage === 'undefined' ? null : sessionStorage, chave, { rascunhos, edicao })); }, [chave, rascunhos, edicao]);
  const edicaoRef = useRef<Edicao | null>(null);
  edicaoRef.current = edicao;
  const pode = podeUsarConhecimento(role);

  const carregar = useCallback(async () => {
    setErro(null);
    try {
      setDados(await apiFetch<Lista>(`/api/ai/knowledge?clientId=${encodeURIComponent(clientId)}`));
    } catch (e) {
      setDados(null);
      setErro(mensagemDaLista(e instanceof ApiError ? e.status : 0));
    }
  }, [clientId]);

  useEffect(() => { setDados(null); setTentou(false); if (pode) void carregar(); }, [carregar, pode]);

  const rodar = async (chave: string, fn: () => Promise<void>) => {
    setOcupado(chave);
    try {
      await fn();
    } catch (e) {
      const u = erroDoServidor(e instanceof ApiError ? e.status : 0, e instanceof ApiError ? e.code : null, e instanceof Error ? e.message : undefined, e instanceof ApiError ? e.data : undefined);
      toast.error(u.mensagem);
      if (u.recarregar) await carregar();
    } finally {
      setOcupado(null);
    }
  };

  const salvar = async () => {
    if (!edicao || ocupado) return;
    setTentou(true);
    if (Object.keys(validarFormulario(edicao.form)).length > 0) return;
    const { id, version, form } = edicao;
    const corpo = { clientId, title: normalizarTitulo(form.title), content: normalizarConteudo(form.content), kind: form.kind, isActive: form.isActive };
    setOcupado(`salvar:${id ?? 'novo'}`);
    const r = await executarSalvamento(async () => {
      if (id) await apiFetch(`/api/ai/knowledge/${encodeURIComponent(id)}`, { method: 'PATCH', body: { ...corpo, version } });
      else await apiFetch('/api/ai/knowledge', { method: 'POST', body: corpo });
    }, id, () => (edicaoRef.current && edicaoRef.current.id === id ? edicaoRef.current.form : form));
    if (r.ok) {
      if (id) despachar({ tipo: 'salvou', itemId: id });
      setEdicao(null);
      setTentou(false);
      toast.success(id ? 'Item salvo.' : 'Item criado.');
      await carregar();
    } else if (r.rascunho) {
      // 409 ou item apagado: o texto fica guardado até "Descartar" (ou salvar aquele item); outro salvamento não o apaga.
      despachar({ tipo: 'conflito', ...r.rascunho });
      setEdicao(null);
      toast.error(r.erro.mensagem);
      await carregar();
    } else {
      // Erro que não é conflito (rede, 5xx, 400): o formulário continua aberto com o texto.
      toast.error(r.erro.mensagem);
      if (r.erro.recarregar) await carregar();
    }
    setOcupado(null);
  };

  const alternar = (i: Item) => rodar(`ativo:${i.id}`, async () => {
    await apiFetch(`/api/ai/knowledge/${encodeURIComponent(i.id)}`, { method: 'PATCH', body: { clientId, version: i.version, isActive: !i.isActive } });
    toast.success(i.isActive ? 'Item desativado. A IA deixa de ver.' : 'Item reativado.');
    await carregar();
  });

  const apagar = async (i: Item) => {
    const ok = await confirmDialog({ title: TEXTOS.apagarTitulo, message: `${TEXTOS.apagarMensagem}\n\n"${i.title}"`, confirmLabel: TEXTOS.apagar, tone: 'danger' });
    if (!ok) return;
    await rodar(`apagar:${i.id}`, async () => {
      await apiFetch(`/api/ai/knowledge/${encodeURIComponent(i.id)}?clientId=${encodeURIComponent(clientId)}&version=${i.version}`, { method: 'DELETE' });
      if (edicao?.id === i.id) setEdicao(null);
      toast.success('Item apagado.');
      await carregar();
    });
  };

  // Recarregar a partir de um rascunho só atualiza a lista: não fecha outra edição aberta.
  const recarregarConflito = async () => { await carregar(); };

  /** Abrir outro item, um novo ou cancelar: salvando não pode; com texto alterado pede confirmação antes de descartar. */
  const trocarEdicao = async (alvo: Item | null | 'fechar') => {
    const d = decidirTroca(edicao, ocupado !== null);
    if (d === 'bloqueado') return;
    if (d === 'confirmar') {
      const ok = await confirmDialog({ title: TEXTOS.descartarTitulo, message: TEXTOS.descartarMensagem, confirmLabel: TEXTOS.descartarConfirmar, tone: 'danger' });
      if (!ok) return;
    }
    setEdicao(alvo === 'fechar' ? null : abrirEdicao(alvo));
    setTentou(false);
  };

  const copiar = async (r: { meu: Formulario }) => {
    try { await navigator.clipboard.writeText(`${r.meu.title}\n\n${r.meu.content}`); toast.success('Texto copiado.'); } catch { toast.error('Não foi possível copiar. Selecione o texto e copie.'); }
  };

  const erros = edicao && tentou ? validarFormulario(edicao.form) : {};
  const uso = dados ? usoDoTeto(dados.itens, dados.resumo.teto) : null;

  return (
    <section aria-labelledby="kb-titulo" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)', padding: 'var(--space-4)' }}>
      <header>
        <h2 id="kb-titulo" style={{ margin: 0, fontSize: 'var(--fs-lg)' }}>{TEXTOS.titulo}</h2>
        <p style={mudo}>{clientName}. {TEXTOS.intro}</p>
      </header>

      {!pode && <p style={mudo}>{TEXTOS.semPermissao}</p>}

      {pode && (
        <div role="note" style={{ ...cartao, borderColor: 'var(--accent-amber-border, var(--border-default))' }}>
          <strong>{TEXTOS.avisoTitulo}</strong>
          <p style={mudo}>{TEXTOS.avisoCorpo}</p>
          <p style={mudo}>{TEXTOS.avisoMascara}</p>
        </div>
      )}

      {pode && erro && (
        <div role="alert" style={{ ...cartao, borderColor: 'var(--accent-rose-border)' }}>
          <p style={{ margin: 0 }}>{erro}</p>
          <div><Button type="button" onClick={() => void carregar()}>Tentar de novo</Button></div>
        </div>
      )}
      {pode && !erro && dados === null && <p role="status" aria-live="polite" style={mudo}>{TEXTOS.carregando}</p>}

      {pode && semArmazem && <div role="alert" style={{ ...cartao, borderColor: 'var(--accent-rose-border)' }}><strong>{TEXTOS.semArmazem}</strong></div>}

      {pode && rascunhos.lista.length > 0 && <>
          {rascunhos.lista.map((r) => (
            <div key={r.chave} role="alert" style={{ ...cartao, borderColor: 'var(--accent-rose-border)' }}>
              <strong>{r.motivo === 'apagado' ? TEXTOS.apagadoTitulo : TEXTOS.conflitoTitulo}</strong>
              <p style={mudo}>Item: {dados?.itens.find((i) => i.id === r.itemId)?.title ?? r.meu.title}. {r.motivo === 'apagado' ? TEXTOS.apagadoCorpo : TEXTOS.conflitoCorpo}</p>
              {r.salvoDepois && <p role="status" style={mudo}>{TEXTOS.salvoDepois}</p>}
              <Field label={TEXTOS.conflitoMeuTexto}>
                <textarea className="gfb-input" rows={6} readOnly value={`${r.meu.title}\n\n${r.meu.content}`} onFocus={(e) => e.currentTarget.select()} />
              </Field>
              <div style={linha}>
                <Button type="button" variant="primary" onClick={() => void copiar(r)}>Copiar</Button>
                {r.motivo === 'conflito' && <Button type="button" variant="secondary" onClick={() => void recarregarConflito()}>{TEXTOS.conflitoRecarregar}</Button>}
                <Button type="button" variant="ghost" onClick={() => despachar({ tipo: 'descartar', chave: r.chave })}>Descartar meu texto</Button>
              </div>
            </div>
          ))}

      </>}

      {pode && dados && uso && (
        <>
          <div style={{ ...cartao, gap: 'var(--space-1)' }} aria-label="Uso do limite">
            <div style={linha}>
              <span><strong>{uso.itens}</strong> de {MAX_ITENS} itens</span>
              <span><strong>{uso.caracteres.toLocaleString('pt-BR')}</strong> de {uso.teto.toLocaleString('pt-BR')} caracteres (itens ativos)</span>
            </div>
            <p style={mudo}>{TEXTOS.teto}: {uso.teto.toLocaleString('pt-BR')}. {dados.resumo.usoNaIa ? TEXTOS.usoNaIaLigado : TEXTOS.usoNaIaDesligado}</p>
            {uso.passou && <p role="status" style={{ ...mudo, color: 'var(--accent-amber, var(--text-muted))' }}>{TEXTOS.tetoPassou}</p>}
            {uso.itensCheio && <p role="status" style={mudo}>{TEXTOS.itensCheio}</p>}
            {dados.resumo.semBase && <p role="status" style={mudo}>{TEXTOS.semBaseAviso}</p>}
            <p style={mudo}>{TEXTOS.ordemNota}</p>
            <p style={mudo}>{dados.resumo.usoNaIa ? TEXTOS.simulacaoNota : `${TEXTOS.simulacaoDesligada} ${TEXTOS.simulacaoNota}`}</p>
          </div>

          {!(edicao && edicao.id === null) && (
            <div>
              <Button type="button" variant="primary" disabled={uso.itensCheio || ocupado !== null} onClick={() => void trocarEdicao(null)}>{TEXTOS.novo}</Button>
            </div>
          )}

          {edicao && edicao.id !== null && !dados.itens.some((i) => i.id === edicao.id) && (
            <div style={cartao}><p role="status" style={mudo}>{TEXTOS.itemSumiu}</p><FormItem edicao={edicao} erros={erros} ocupado={ocupado !== null} onChange={setEdicao} onSalvar={() => void salvar()} onCancelar={() => void trocarEdicao('fechar')} /></div>
          )}
          {edicao && edicao.id === null && <FormItem edicao={edicao} erros={erros} ocupado={ocupado !== null} onChange={setEdicao} onSalvar={() => void salvar()} onCancelar={() => void trocarEdicao('fechar')} />}

          {dados.itens.length === 0 && !edicao && (
            <div style={cartao}>
              <strong>{TEXTOS.vazio}</strong>
              <p style={mudo}>{TEXTOS.vazioProximoPasso}</p>
            </div>
          )}

          {dados.itens.length > 0 && (
            <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
              {dados.itens.map((i) => {
                const sit = situacaoNaIa(i, dados.resumo.previa);
                const masc = textoMascarados(i.mascaras);
                const editandoEste = edicao?.id === i.id;
                const trabalhando = ocupado !== null && ocupado.endsWith(`:${i.id}`);
                return (
                  <li key={i.id} style={{ ...cartao, opacity: i.isActive ? 1 : 0.8 }}>
                    <div style={{ ...linha, justifyContent: 'space-between' }}>
                      <strong>{i.title}</strong>
                      <span style={mudo}>{rotuloTipo(i.kind)} | {i.isActive ? 'Ativo' : 'Desativado'} | versão {i.version}</span>
                    </div>
                    {editandoEste && edicao ? (
                      <FormItem edicao={edicao} erros={erros} ocupado={ocupado !== null} onChange={setEdicao} onSalvar={() => void salvar()} onCancelar={() => void trocarEdicao('fechar')} />
                    ) : (
                      <p style={{ margin: 0, whiteSpace: 'pre-wrap', lineHeight: 1.5 }}>{i.content}</p>
                    )}
                    <p style={mudo}>
                      Editado por {nomeDaPessoa(i.updatedBy, dados.pessoas, userId)} em {new Date(i.updatedAt).toLocaleString('pt-BR')}.
                      {' '}Criado por {nomeDaPessoa(i.createdBy, dados.pessoas, userId)} em {new Date(i.createdAt).toLocaleString('pt-BR')}.
                    </p>
                    <p style={mudo}>{rotuloSituacao(sit, dados.resumo.usoNaIa)}</p>
                    {masc && <p style={mudo} role="status">{masc}</p>}
                    {!editandoEste && (
                      <div style={linha}>
                        <Button type="button" size="sm" disabled={ocupado !== null} onClick={() => void trocarEdicao(i)}>{TEXTOS.editar}</Button>
                        <Button type="button" size="sm" variant="secondary" loading={ocupado === `ativo:${i.id}`} disabled={trabalhando} onClick={() => void alternar(i)}>{i.isActive ? TEXTOS.desativar : TEXTOS.reativar}</Button>
                        <Button type="button" size="sm" variant="danger" disabled={trabalhando} onClick={() => void apagar(i)}>{TEXTOS.apagar}</Button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

function FormItem({ edicao, erros, ocupado, onChange, onSalvar, onCancelar }: {
  edicao: Edicao; erros: { title?: string; content?: string; kind?: string }; ocupado: boolean;
  onChange: (e: Edicao) => void; onSalvar: () => void; onCancelar: () => void;
}) {
  const f = edicao.form;
  const set = (p: Partial<Formulario>) => onChange({ ...edicao, form: { ...f, ...p } });
  const nt = contar(normalizarTitulo(f.title));
  const nc = contar(normalizarConteudo(f.content));
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSalvar(); }} noValidate style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
      <fieldset disabled={ocupado} style={{ border: 0, padding: 0, margin: 0, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
      <Field label="Título" hint={`${nt} de ${TITLE_MAX} caracteres (sem espaços nas pontas).`} error={erros.title}>
        <input className="gfb-input" value={f.title} onChange={(e) => set({ title: e.target.value })} autoComplete="off" />
      </Field>
      <Field label="Tipo" error={erros.kind}>
        <select className="gfb-input" value={f.kind} onChange={(e) => set({ kind: e.target.value })}>
          {TIPOS.map((k) => <option key={k} value={k}>{rotuloTipo(k)}</option>)}
        </select>
      </Field>
      <Field label="Conteúdo" hint={`${nc.toLocaleString('pt-BR')} de ${CONTENT_MAX.toLocaleString('pt-BR')} caracteres. Só informação do negócio, sem dados de clientes finais.`} error={erros.content}>
        <textarea className="gfb-input" rows={8} value={f.content} onChange={(e) => set({ content: e.target.value })} />
      </Field>
      <label style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center' }}>
        <input type="checkbox" checked={f.isActive} onChange={(e) => set({ isActive: e.target.checked })} />
        Ativo (a IA pode usar)
      </label>
      </fieldset>
      <div style={linha}>
        <Button type="submit" variant="primary" loading={ocupado}>{edicao.id ? TEXTOS.salvar : TEXTOS.criar}</Button>
        <Button type="button" variant="ghost" disabled={ocupado} onClick={onCancelar}>{TEXTOS.cancelar}</Button>
      </div>
    </form>
  );
}
