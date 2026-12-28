import { useCallback, useEffect, useState } from 'react';
import { ApiError, apiFetch } from '../../api';
import { Button } from '../ui/Button';
import { confirmDialog } from '../ui/ConfirmDialog';
import { Field } from '../ui/Field';
import {
  TEXTOS_QUALIFICACAO, TIPO_QUALIFICACAO, ACAO_MAX, MOTIVO_MAX, edicaoDe, lerQualificacao, qualificacaoUiLigada, textoDaEdicao, textoNota, validarEdicaoQualificacao, type EdicaoQualificacao,
} from '../crm/qualificacao';
import { toast } from '../ui/Toast';
import { avisoAprovacao } from '../inbox/sugestaoIa';
import {
  TEXTOS, TEXTO_MAX, TIPO_COMENTARIO, TIPO_WHATSAPP, comentarioIaLigada, whatsappIaLigada, mensagemDaLista, mensagemDoServidor, pedeRecarregar, podeDecidirSugestao, rotuloTipo, situacaoComentario,
  textoAtual, sugestoesVisiveis, trocarSugestao, validarEdicao, envioResolverLigado, type Sugestao,
} from './sugestoes';
import { EnviosSemConfirmacao } from './EnviosSemConfirmacao';

const cartao = { padding: 'var(--space-4)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-md)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' } as const;
const mudo = { margin: 0, color: 'var(--text-muted)', fontSize: 'var(--fs-sm)', lineHeight: 1.5 } as const;

/**
 * Tela de aprovação das sugestões de IA (6.11): lista das pendentes, editar o texto, aprovar e rejeitar com confirmação.
 * Aprovar só registra a decisão; nada é enviado daqui, exceto a resposta a comentário do Instagram (6.7), que é publicada
 * ao aprovar, uma vez só, e a resposta no WhatsApp (6.8/2), que vai para a fila da conversa ao aprovar, uma vez só. Quem monta já checou a chave VITE_AI_SUGGESTIONS_REVIEW_ENABLED.
 */
export function SugestoesPanel({ clientId, clientName, role }: { clientId: string; clientName: string; role: string | null | undefined }) {
  const [lista, setLista] = useState<Sugestao[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [editando, setEditando] = useState<{ id: string; texto: string } | null>(null);
  const [tentou, setTentou] = useState(false);
  const [editandoQ, setEditandoQ] = useState<{ id: string; campos: EdicaoQualificacao } | null>(null);
  const [ocupado, setOcupado] = useState<string | null>(null);
  const pode = podeDecidirSugestao(role);

  const carregar = useCallback(async () => {
    setErro(null);
    try {
      const r = await apiFetch<{ sugestoes: Sugestao[] }>(`/api/ai/suggestions?clientId=${encodeURIComponent(clientId)}`);
      setLista(sugestoesVisiveis(r.sugestoes, qualificacaoUiLigada(), comentarioIaLigada(), whatsappIaLigada()));
    } catch (e) {
      setLista(null);
      setErro(mensagemDaLista(e instanceof ApiError ? e.status : 0));
    }
  }, [clientId]);

  useEffect(() => { setLista(null); setEditando(null); setEditandoQ(null); setTentou(false); if (pode) void carregar(); }, [carregar, pode]);

  const rodar = async (chave: string, fn: () => Promise<void>) => {
    setOcupado(chave);
    try {
      await fn();
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 0;
      const code = e instanceof ApiError ? e.code : null;
      toast.error(mensagemDoServidor(status, code, e instanceof Error ? e.message : ''));
      const atual = e instanceof ApiError && code === 'CHANGED' ? (e.data as { atual?: Sugestao } | undefined)?.atual : undefined;
      if (atual) { setEditando(null); setEditandoQ(null); setLista((l) => trocarSugestao(l ?? [], atual)); }
      else if (pedeRecarregar(status, code) || code === 'CHANGED') { setEditando(null); setEditandoQ(null); await carregar(); }
    } finally {
      setOcupado(null);
    }
  };

  const salvarEdicao = () => {
    const q = editandoQ;
    if (!editando && !q) return;
    setTentou(true);
    if (q ? Object.keys(validarEdicaoQualificacao(q.campos)).length > 0 : validarEdicao(editando!.texto)) return;
    const id = q ? q.id : editando!.id;
    const texto = q ? textoDaEdicao(q.campos) : editando!.texto;
    const versao = (lista ?? []).find((s) => s.id === id)?.versao;
    void rodar(`ed:${id}`, async () => {
      const r = await apiFetch<{ textoEditado: string; versao: string }>(`/api/ai/suggestions/${encodeURIComponent(id)}`, { method: 'PATCH', body: { texto, versao } });
      setLista((l) => (l ?? []).map((s) => (s.id === id ? { ...s, textoEditado: r.textoEditado, versao: r.versao } : s)));
      setEditando(null);
      setEditandoQ(null);
      setTentou(false);
      toast.success('Edição salva. Ainda falta aprovar.');
    });
  };

  const decidir = async (s: Sugestao, acao: 'approve' | 'reject') => {
    const aprovar = acao === 'approve';
    const comentario = s.tipo === TIPO_COMENTARIO;
    const whatsapp = s.tipo === TIPO_WHATSAPP;
    const ok = await confirmDialog({
      title: aprovar ? (comentario ? TEXTOS.aprovarComentarioTitulo : whatsapp ? TEXTOS.aprovarWhatsappTitulo : TEXTOS.aprovarTitulo) : TEXTOS.rejeitarTitulo,
      message: aprovar ? `${comentario ? TEXTOS.aprovarComentarioMensagem : whatsapp ? TEXTOS.aprovarWhatsappMensagem : TEXTOS.aprovarMensagem}\n\n"${textoAtual(s)}"` : TEXTOS.rejeitarMensagem,
      confirmLabel: aprovar ? (comentario ? 'Aprovar e publicar' : whatsapp ? 'Aprovar e enviar' : 'Aprovar') : 'Rejeitar',
      tone: aprovar ? 'default' : 'danger',
    });
    if (!ok) return;
    const url = `/api/ai/suggestions/${encodeURIComponent(s.id)}/${acao}`;
    await rodar(`${acao}:${s.id}`, async () => {
      let resposta: unknown = null;
      try {
        resposta = await apiFetch(url, { method: 'POST', body: aprovar ? { versao: s.versao } : {} });
      } catch (e) {
        // 6.7: comentário já respondido pela página; o servidor só publica outra resposta com a confirmação.
        if (!(e instanceof ApiError && e.code === 'ALREADY_ANSWERED')) throw e;
        const mesmoAssim = await confirmDialog({ title: TEXTOS.jaRespondidoTitulo, message: e.message, confirmLabel: TEXTOS.jaRespondidoConfirmar, tone: 'danger' });
        if (!mesmoAssim) return;
        await apiFetch(url, { method: 'POST', body: { versao: s.versao, confirmarJaRespondido: true } });
      }
      setLista((l) => (l ?? []).filter((x) => x.id !== s.id));
      // 6.8/3: fora da janela, a resposta no WhatsApp sai dentro do modelo aprovado (sem modelo, a aprovação volta 409 e nada muda).
      const aviso = aprovar && whatsapp ? avisoAprovacao(resposta as Parameters<typeof avisoAprovacao>[0]) : null;
      if (aviso?.tipo === 'erro') toast.error(aviso.texto);
      else toast.success(aviso ? aviso.texto : aprovar ? (comentario ? TEXTOS.publicada : 'Sugestão aprovada.') : 'Sugestão rejeitada.');
    });
  };

  const erroEdicao = editando && tentou ? validarEdicao(editando.texto) : undefined;
  const qualificacaoLigada = qualificacaoUiLigada();

  return (
    <section aria-labelledby="ia-sug-titulo" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)', padding: 'var(--space-4)' }}>
      <header>
        <h2 id="ia-sug-titulo" style={{ margin: 0, fontSize: 'var(--fs-lg)' }}>{TEXTOS.titulo}</h2>
        <p style={mudo}>{clientName}: revise, edite e aprove antes de qualquer uso.</p>
      </header>

      {!pode && <p style={mudo}>{TEXTOS.semPermissao}</p>}
      {pode && envioResolverLigado() && <EnviosSemConfirmacao clientId={clientId} versao={lista} />}
      {pode && erro && (
        <div role="alert" style={{ ...cartao, borderColor: 'var(--accent-rose-border)' }}>
          <p style={{ margin: 0 }}>{erro}</p>
          <div><Button type="button" onClick={() => void carregar()}>Tentar de novo</Button></div>
        </div>
      )}
      {pode && !erro && lista === null && <p role="status" aria-live="polite" style={mudo}>{TEXTOS.carregando}</p>}
      {pode && lista !== null && lista.length === 0 && (
        <div style={cartao}>
          <strong>{TEXTOS.vazio}</strong>
          <p style={mudo}>{TEXTOS.vazioProximoPasso}</p>
        </div>
      )}

      {pode && lista !== null && lista.length > 0 && (
        <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          {lista.map((s) => {
            const qual = qualificacaoLigada && s.tipo === TIPO_QUALIFICACAO ? lerQualificacao(textoAtual(s)) : null;
            const original = qualificacaoLigada && s.tipo === TIPO_QUALIFICACAO ? lerQualificacao(s.texto) : null;
            const emEdicao = editando?.id === s.id || editandoQ?.id === s.id;
            const trabalhando = ocupado !== null && ocupado.endsWith(`:${s.id}`);
            return (
              <li key={s.id} style={cartao}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
                  <strong>{rotuloTipo(s.tipo)}</strong>
                  <span style={mudo}>{new Date(s.criadaEm).toLocaleString('pt-BR')}</span>
                </div>
                {s.tipo === TIPO_COMENTARIO ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' }}>
                    <p style={{ margin: 0, lineHeight: 1.5 }}>Comentário{s.comentario ? ` de @${s.comentario.autor}` : ''}: {s.comentario?.texto ?? ''}</p>
                    <p style={mudo}>{situacaoComentario(s.comentario)}</p>
                  </div>
                ) : s.tipo === TIPO_WHATSAPP ? (
                  <p style={mudo}>Conversa no WhatsApp com {s.conversa?.nome || 'contato sem nome'}. Ao aprovar, a resposta vai para a fila desta conversa.</p>
                ) : s.contexto && <p style={mudo}>Contexto: {s.contexto}</p>}
                {editandoQ?.id === s.id ? (
                  <FormQualificacao campos={editandoQ.campos} mostrarErros={tentou} ocupado={ocupado === `ed:${s.id}`} onChange={(campos) => setEditandoQ({ id: s.id, campos })} onSalvar={salvarEdicao} onCancelar={() => { setEditandoQ(null); setTentou(false); }} />
                ) : emEdicao ? (
                  <form onSubmit={(e) => { e.preventDefault(); salvarEdicao(); }} noValidate style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                    <Field label="Texto da resposta" hint={`Até ${TEXTO_MAX} caracteres.`} error={erroEdicao}>
                      <textarea className="gfb-input" rows={5} value={editando?.texto ?? ""} onChange={(e) => setEditando({ id: s.id, texto: e.target.value })} />
                    </Field>
                    <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                      <Button type="submit" variant="primary" loading={ocupado === `ed:${s.id}`}>Salvar edição</Button>
                      <Button type="button" onClick={() => { setEditando(null); setTentou(false); }}>Cancelar</Button>
                    </div>
                  </form>
                ) : (
                  qual ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' }}>
                      <p style={{ margin: 0 }}><strong>Nota: {textoNota(qual.nota)}</strong></p>
                      <p style={{ margin: 0, lineHeight: 1.5 }}>Motivo: {qual.motivo}</p>
                      <p style={{ margin: 0, lineHeight: 1.5 }}>Próxima ação: {qual.proxima_acao}</p>
                      <p style={mudo}>{TEXTOS_QUALIFICACAO.aviso}</p>
                      {s.textoEditado !== null && original && <p style={mudo}>Texto editado. O da IA era: nota {textoNota(original.nota)}. Motivo: {original.motivo} Próxima ação: {original.proxima_acao}</p>}
                    </div>
                  ) : (
                  <>
                    <p style={{ margin: 0, whiteSpace: 'pre-wrap', lineHeight: 1.5 }}>{textoAtual(s)}</p>
                    {s.textoEditado !== null && <p style={mudo}>Texto editado. O da IA era: {s.texto}</p>}
                  </>
                  )
                )}
                <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                  {!emEdicao && <Button type="button" disabled={trabalhando} onClick={() => { if (qual) setEditandoQ({ id: s.id, campos: edicaoDe(qual) }); else setEditando({ id: s.id, texto: textoAtual(s) }); setTentou(false); }}>Editar</Button>}
                  <Button type="button" variant="primary" disabled={emEdicao || trabalhando} loading={ocupado === `approve:${s.id}`} onClick={() => void decidir(s, 'approve')}>Aprovar</Button>
                  <Button type="button" variant="danger" disabled={emEdicao || trabalhando} loading={ocupado === `reject:${s.id}`} onClick={() => void decidir(s, 'reject')}>Rejeitar</Button>
                </div>
                {emEdicao && <p style={mudo}>{TEXTOS.salvarAntes}</p>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** Edição da nota de lead: campos separados, com as mesmas regras do servidor (nota de 1 a 5, motivo e próxima ação com teto). */
function FormQualificacao({ campos, mostrarErros, ocupado, onChange, onSalvar, onCancelar }: {
  campos: EdicaoQualificacao; mostrarErros: boolean; ocupado: boolean; onChange: (c: EdicaoQualificacao) => void; onSalvar: () => void; onCancelar: () => void;
}) {
  const erros = mostrarErros ? validarEdicaoQualificacao(campos) : {};
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSalvar(); }} noValidate style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
      <Field label="Nota (1 a 5)" error={erros.nota}>
        <select className="gfb-input" value={campos.nota} onChange={(e) => onChange({ ...campos, nota: e.target.value })}>
          {[1, 2, 3, 4, 5].map((n) => <option key={n} value={String(n)}>{textoNota(n)}</option>)}
        </select>
      </Field>
      <Field label="Motivo" hint={`Até ${MOTIVO_MAX} caracteres.`} error={erros.motivo}>
        <textarea className="gfb-input" rows={3} value={campos.motivo} onChange={(e) => onChange({ ...campos, motivo: e.target.value })} />
      </Field>
      <Field label="Próxima ação" hint={`Até ${ACAO_MAX} caracteres.`} error={erros.proximaAcao}>
        <textarea className="gfb-input" rows={2} value={campos.proximaAcao} onChange={(e) => onChange({ ...campos, proximaAcao: e.target.value })} />
      </Field>
      <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
        <Button type="submit" variant="primary" loading={ocupado}>Salvar edição</Button>
        <Button type="button" onClick={onCancelar}>Cancelar</Button>
      </div>
    </form>
  );
}
