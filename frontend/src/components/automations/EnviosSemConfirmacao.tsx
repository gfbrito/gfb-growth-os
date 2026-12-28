import { useCallback, useEffect, useState } from 'react';
import { ApiError, apiFetch } from '../../api';
import { Button } from '../ui/Button';
import { confirmDialog } from '../ui/ConfirmDialog';
import { toast } from '../ui/Toast';
import { TEXTOS_ENVIO, TIPO_COMENTARIO, avisoEspera, envioResolvido, rotuloTipo, situacaoComentario, type EnvioPendente } from './sugestoes';

const cartao = { padding: 'var(--space-4)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-md)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' } as const;
const mudo = { margin: 0, color: 'var(--text-muted)', fontSize: 'var(--fs-sm)', lineHeight: 1.5 } as const;

/**
 * FIX-sending-incerto: respostas aprovadas sem confirmação de envio. Comentário do Instagram: tentar de novo (o servidor
 * consulta antes e publica no máximo uma vez) ou marcar o que foi conferido. WhatsApp: só marcar. Sem itens, não aparece.
 * Quem monta já checou a chave e o papel; `versao` muda quando a lista de sugestões muda.
 */
export function EnviosSemConfirmacao({ clientId, versao }: { clientId: string; versao: unknown }) {
  const [lista, setLista] = useState<EnvioPendente[]>([]);
  const [erro, setErro] = useState(false);
  const [ocupado, setOcupado] = useState<string | null>(null);

  const carregar = useCallback(async () => {
    try {
      const r = await apiFetch<{ envios: EnvioPendente[] }>(`/api/ai/suggestions/unconfirmed?clientId=${encodeURIComponent(clientId)}`);
      setLista(r.envios);
      setErro(false);
    } catch (e) {
      setLista([]);
      // 404: a chave do servidor está desligada; a seção não aparece.
      setErro(!(e instanceof ApiError && e.status === 404));
    }
  }, [clientId]);

  useEffect(() => { setLista([]); setErro(false); }, [clientId]);
  useEffect(() => { void carregar(); }, [carregar, versao]);

  const agir = async (s: EnvioPendente, acao: 'tentar' | 'enviado' | 'naoEnviado') => {
    const ok = await confirmDialog({
      title: TEXTOS_ENVIO[`${acao}Titulo`],
      message: `${TEXTOS_ENVIO[`${acao}Mensagem`]}\n\n"${s.texto}"`,
      confirmLabel: TEXTOS_ENVIO[acao],
      tone: acao === 'naoEnviado' ? 'danger' : 'default',
    });
    if (!ok) return;
    setOcupado(`${acao}:${s.id}`);
    try {
      const base = `/api/ai/suggestions/${encodeURIComponent(s.id)}`;
      const r = await apiFetch<{ resultado: string; mensagem: string }>(
        acao === 'tentar' ? `${base}/retry-send` : `${base}/checked`,
        { method: 'POST', body: acao === 'tentar' ? {} : { enviado: acao === 'enviado' } },
      );
      if (envioResolvido(r.resultado)) toast.success(r.mensagem);
      else toast.error(r.mensagem);
    } catch (e) {
      toast.error(e instanceof ApiError && e.status < 500 && e.message ? e.message : TEXTOS_ENVIO.falha);
    } finally {
      await carregar();
      setOcupado(null);
    }
  };

  if (!erro && lista.length === 0) return null;
  return (
    <section aria-labelledby="ia-envios-titulo" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
      <header>
        <h3 id="ia-envios-titulo" style={{ margin: 0, fontSize: 'var(--fs-md)' }}>{TEXTOS_ENVIO.titulo}</h3>
        <p style={mudo}>{TEXTOS_ENVIO.explicacao}</p>
      </header>
      {erro && (
        <div role="alert" style={{ ...cartao, borderColor: 'var(--accent-rose-border)' }}>
          <p style={{ margin: 0 }}>{TEXTOS_ENVIO.erro}</p>
          <div><Button type="button" onClick={() => void carregar()}>Tentar de novo</Button></div>
        </div>
      )}
      <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
        {lista.map((s) => {
          const comentario = s.tipo === TIPO_COMENTARIO;
          const parado = ocupado !== null || !s.liberado;
          return (
            <li key={s.id} style={cartao}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
                <strong>{rotuloTipo(s.tipo)}</strong>
                <span style={mudo}>{new Date(s.aprovadaEm).toLocaleString('pt-BR')}</span>
              </div>
              {comentario ? (
                <>
                  <p style={{ margin: 0, lineHeight: 1.5 }}>Comentário{s.comentario ? ` de @${s.comentario.autor}` : ''}: {s.comentario?.texto ?? ''}</p>
                  <p style={mudo}>{situacaoComentario(s.comentario)}</p>
                </>
              ) : <p style={mudo}>Conversa no WhatsApp com {s.conversa?.nome || 'contato sem nome'}.</p>}
              <p style={{ margin: 0, whiteSpace: 'pre-wrap', lineHeight: 1.5 }}>{s.texto}</p>
              {s.nota && <p style={mudo}>{s.nota}</p>}
              {s.jaReenviada && <p style={mudo}>{TEXTOS_ENVIO.jaReenviada}</p>}
              <p style={mudo}>{!s.liberado ? avisoEspera(s.liberadoEm) : comentario ? TEXTOS_ENVIO.conferirInstagram : TEXTOS_ENVIO.conferirCelular}</p>
              <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                {s.podeTentar && <Button type="button" variant="primary" disabled={parado} loading={ocupado === `tentar:${s.id}`} onClick={() => void agir(s, 'tentar')}>{TEXTOS_ENVIO.tentar}</Button>}
                <Button type="button" disabled={parado} loading={ocupado === `enviado:${s.id}`} onClick={() => void agir(s, 'enviado')}>{TEXTOS_ENVIO.enviado}</Button>
                <Button type="button" variant="danger" disabled={parado} loading={ocupado === `naoEnviado:${s.id}`} onClick={() => void agir(s, 'naoEnviado')}>{TEXTOS_ENVIO.naoEnviado}</Button>
              </div>
            </li>
          );
        })}
      </ul>
      {lista.some((s) => !s.liberado) && <div><Button type="button" onClick={() => void carregar()}>Atualizar</Button></div>}
    </section>
  );
}
