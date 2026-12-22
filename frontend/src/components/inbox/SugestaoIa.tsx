import { useCallback, useEffect, useId, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { ApiError, apiFetch } from '../../api';
import { Button } from '../ui/Button';
import { confirmDialog } from '../ui/ConfirmDialog';
import { Field } from '../ui/Field';
import { toast } from '../ui/Toast';
import {
  TEXTOS_IA, WA_TEXTO_MAX, avisoAprovacao, detalheEnvio, mensagemErroIa, motivoSemBotao, pendenteDe, recarregaDepois, rotuloEstado, textoDaSugestao,
  textoViaModelo, ultimaComEnvio, validarTextoIa, type EstadoConversaIa,
} from './sugestaoIa';

const mudo = { margin: 0, color: 'var(--text-muted)', fontSize: 'var(--fs-sm)', lineHeight: 1.5 } as const;
const caixa = {
  display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', padding: 'var(--space-3)', margin: '0 var(--space-3) var(--space-2)',
  border: '1px solid var(--border-default)', borderRadius: 'var(--radius-md)',
} as const;

/**
 * 6.8/2: sugestão de resposta da IA na conversa da caixa, só para a agência (quem monta já conferiu a chave
 * VITE_AI_WHATSAPP_SUGGEST_ENABLED e o papel). Pede a sugestão, mostra o motivo quando não pode, e deixa editar,
 * aprovar (vai para a fila, uma vez só) ou rejeitar a pendente. O estado do envio aparece em texto.
 */
export function SugestaoIa({ clientId, conversationId, onEnviada }: { clientId: string; conversationId: string; onEnviada: () => void }) {
  const [estado, setEstado] = useState<EstadoConversaIa | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState<'gerar' | 'salvar' | 'aprovar' | 'rejeitar' | null>(null);
  const [editando, setEditando] = useState<string | null>(null);
  const [tentou, setTentou] = useState(false);
  const idMotivo = useId();

  const carregar = useCallback(async (signal?: AbortSignal) => {
    try {
      const q = `clientId=${encodeURIComponent(clientId)}&conversationId=${encodeURIComponent(conversationId)}`;
      const r = await apiFetch<EstadoConversaIa>(`/api/ai/whatsapp-replies?${q}`, { signal });
      setEstado(r);
      setErro(null);
    } catch (e) {
      if (signal?.aborted) return;
      setEstado(null);
      setErro(e instanceof ApiError && e.status === 404 ? null : TEXTOS_IA.erroEstado);
    }
  }, [clientId, conversationId]);

  useEffect(() => {
    const ctl = new AbortController();
    setEstado(null); setErro(null); setEditando(null); setTentou(false);
    void carregar(ctl.signal);
    return () => ctl.abort();
  }, [carregar]);

  // Enquanto a resposta aprovada está na fila, relê o estado de vez em quando para mostrar enviada ou não enviada.
  const enviando = ultimaComEnvio(estado)?.envio?.estado === 'enviando';
  useEffect(() => {
    if (!enviando) return;
    const t = setTimeout(() => { void carregar(); onEnviada(); }, 10_000);
    return () => clearTimeout(t);
  }, [enviando, estado, carregar, onEnviada]);

  const rodar = async (qual: NonNullable<typeof ocupado>, fn: () => Promise<void>) => {
    setOcupado(qual);
    try {
      await fn();
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 0;
      const code = e instanceof ApiError ? e.code : null;
      toast.error(mensagemErroIa(status, code, e instanceof Error ? e.message : ''));
      if (recarregaDepois(status, code)) { setEditando(null); await carregar(); }
    } finally {
      setOcupado(null);
    }
  };

  const pendente = pendenteDe(estado);
  const ultima = ultimaComEnvio(estado);
  const semBotao = motivoSemBotao(estado);
  const erroEdicao = editando !== null && tentou ? validarTextoIa(editando) : undefined;

  const gerar = () => rodar('gerar', async () => {
    await apiFetch('/api/ai/whatsapp-replies', { method: 'POST', body: { clientId, conversationId }, timeoutMs: 60_000 });
    await carregar();
  });

  const salvar = () => {
    if (!pendente || editando === null) return;
    setTentou(true);
    if (validarTextoIa(editando)) return;
    void rodar('salvar', async () => {
      await apiFetch(`/api/ai/suggestions/${encodeURIComponent(pendente.id)}`, { method: 'PATCH', body: { texto: editando.trim(), versao: pendente.versao } });
      setEditando(null); setTentou(false);
      toast.success(TEXTOS_IA.editadaOk);
      await carregar();
    });
  };

  const decidir = async (acao: 'approve' | 'reject') => {
    if (!pendente) return;
    const aprovar = acao === 'approve';
    const ok = await confirmDialog({
      title: aprovar ? TEXTOS_IA.aprovarTitulo : TEXTOS_IA.rejeitarTitulo,
      message: aprovar ? `${TEXTOS_IA.aprovarMensagem}\n\n"${textoDaSugestao(pendente)}"` : TEXTOS_IA.rejeitarMensagem,
      confirmLabel: aprovar ? TEXTOS_IA.aprovar : TEXTOS_IA.rejeitar,
      tone: aprovar ? 'default' : 'danger',
    });
    if (!ok) return;
    await rodar(aprovar ? 'aprovar' : 'rejeitar', async () => {
      const r = await apiFetch<{ fila?: { estado?: string; modelo?: string } }>(`/api/ai/suggestions/${encodeURIComponent(pendente.id)}/${acao}`, { method: 'POST', body: aprovar ? { versao: pendente.versao } : {} });
      if (aprovar) {
        const aviso = avisoAprovacao(r);
        if (aviso.tipo === 'erro') toast.error(aviso.texto); else toast.success(aviso.texto);
      } else {
        toast.success(TEXTOS_IA.rejeitada);
      }
      await carregar();
      if (aprovar) onEnviada();
    });
  };

  if (!estado && !erro) return null;
  if (erro) {
    return (
      <div role="alert" style={caixa}>
        <p style={{ margin: 0 }}>{erro}</p>
        <div><Button type="button" variant="secondary" onClick={() => void carregar()}>Tentar de novo</Button></div>
      </div>
    );
  }

  return (
    <section aria-label={TEXTOS_IA.titulo} style={caixa}>
      {pendente ? (
        <>
          <strong>{TEXTOS_IA.pendente}</strong>
          {editando !== null ? (
            <form onSubmit={(e) => { e.preventDefault(); salvar(); }} noValidate style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
              <Field label={TEXTOS_IA.campo} hint={TEXTOS_IA.dica} error={erroEdicao}>
                <textarea className="gfb-input" rows={3} maxLength={WA_TEXTO_MAX + 200} value={editando} onChange={(e) => setEditando(e.target.value)} />
              </Field>
              <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                <Button type="submit" variant="primary" loading={ocupado === 'salvar'}>{TEXTOS_IA.salvar}</Button>
                <Button type="button" onClick={() => { setEditando(null); setTentou(false); }}>{TEXTOS_IA.cancelar}</Button>
              </div>
              <p style={mudo}>{TEXTOS_IA.salvarAntes}</p>
            </form>
          ) : (
            <>
              <p style={{ margin: 0, lineHeight: 1.5 }}>{textoDaSugestao(pendente)}</p>
              {pendente.textoEditado !== null && <p style={mudo}>{TEXTOS_IA.editado} {pendente.texto}</p>}
              <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                <Button type="button" disabled={ocupado !== null} onClick={() => { setEditando(textoDaSugestao(pendente)); setTentou(false); }}>{TEXTOS_IA.editar}</Button>
                <Button type="button" variant="primary" disabled={ocupado !== null} loading={ocupado === 'aprovar'} onClick={() => void decidir('approve')}>{TEXTOS_IA.aprovar}</Button>
                <Button type="button" variant="danger" disabled={ocupado !== null} loading={ocupado === 'rejeitar'} onClick={() => void decidir('reject')}>{TEXTOS_IA.rejeitar}</Button>
              </div>
            </>
          )}
          {estado?.viaModelo && <p style={mudo}>{textoViaModelo(estado.viaModelo.nome)}</p>}
          <p style={mudo}>{TEXTOS_IA.aviso}</p>
        </>
      ) : (
        <>
          <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center', flexWrap: 'wrap' }}>
            <Button type="button" variant="secondary" disabled={semBotao !== null || ocupado !== null} loading={ocupado === 'gerar'}
              aria-describedby={semBotao ? idMotivo : undefined} onClick={() => void gerar()}>
              <Sparkles size={16} aria-hidden="true" /> {TEXTOS_IA.botao}
            </Button>
            {ocupado === 'gerar' && <span role="status" aria-live="polite" style={mudo}>{TEXTOS_IA.gerando}</span>}
          </div>
          {semBotao ? <p id={idMotivo} style={mudo}>{semBotao}</p> : <p style={mudo}>{TEXTOS_IA.aviso}</p>}
          {!semBotao && estado?.viaModelo && <p style={mudo}>{textoViaModelo(estado.viaModelo.nome)}</p>}
        </>
      )}
      {ultima && (
        <p role="status" aria-live="polite" style={mudo}>
          {TEXTOS_IA.ultima}: <strong>{rotuloEstado(ultima)}</strong>. {detalheEnvio(ultima)}
        </p>
      )}
    </section>
  );
}
