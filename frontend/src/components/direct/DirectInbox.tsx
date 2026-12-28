import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Ban, Image as ImageIcon, MessageCircle, Pause, Play, RefreshCw, Send, Undo2 } from 'lucide-react';
import { ApiError } from '../../api';
import { Button } from '../ui/Button';
import { promptDialog } from '../ui/ConfirmDialog';
import { toast } from '../ui/Toast';
import {
  TEXTO_MAX, TXT_ENVIO_NAO_CONFIRMADO, TXT_NAO_LIBERADA, TXT_NAO_SUPORTADA, TXT_OPTOUT, TXT_PAUSADAS, TXT_STORY_INDISPONIVEL,
  chaveDesligada, criarDirectApi, dataHoraCurta, erroEnvio, estadoDoEnvio, horaCurta, horarioRelativo, inicialContato, legendaOrigem,
  legendaStatus, mesclarMensagens, nomeContato, novoUuid, pedidoParaEnvio, previaUltima, textoVazio, urlSegura,
  type DirectApi, type DirectAutomacoes, type DirectCabecalho, type DirectContato, type DirectConversaResumo, type DirectMensagem,
  type DirectStatus, type PedidoEnvio,
} from './direct';
import './direct.css';

const POLL_LISTA_MS = 5000;
const POLL_CONVERSA_MS = 3000;

function msgErro(e: unknown, padrao: string): string {
  return e instanceof ApiError && e.message ? e.message : padrao;
}

/** Repete `fn` a cada `ms` enquanto a aba do navegador está visível. */
function useRepetir(fn: () => void, ms: number, ativo: boolean) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!ativo) return;
    const t = setInterval(() => { if (typeof document === 'undefined' || !document.hidden) ref.current(); }, ms);
    return () => clearInterval(t);
  }, [ms, ativo]);
}

function Avatar({ contato, size = 40 }: { contato: DirectContato; size?: number }) {
  const [falhou, setFalhou] = useState(false);
  const url = urlSegura(contato.fotoUrl);
  const estilo = { width: size, height: size };
  if (!url || falhou) return <span className="dm-avatar" style={estilo} aria-hidden="true">{inicialContato(contato)}</span>;
  return <img className="dm-avatar" style={estilo} src={url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFalhou(true)} />;
}

function Imagem({ url, rotuloErro, alt }: { url: string | null | undefined; rotuloErro: string; alt: string }) {
  const [falhou, setFalhou] = useState(false);
  const seguro = urlSegura(url);
  if (!seguro || falhou) {
    return <div className="dm-img-falta" role="img" aria-label={rotuloErro}><ImageIcon size={20} aria-hidden="true" /><span>{rotuloErro}</span></div>;
  }
  return <img className="dm-img" src={seguro} alt={alt} loading="lazy" referrerPolicy="no-referrer" onError={() => setFalhou(true)} />;
}

function Etiquetas({ auto, compacta }: { auto: { optOut: boolean; pausadas: boolean }; compacta?: boolean }) {
  if (!auto.optOut && !auto.pausadas) return null;
  return (
    <span className="dm-tags">
      {auto.optOut && <span className="dm-tag dm-tag--rose" title={TXT_OPTOUT}><Ban size={12} aria-hidden="true" />{compacta ? 'Não quer automações' : TXT_OPTOUT}</span>}
      {auto.pausadas && <span className="dm-tag dm-tag--amber"><Pause size={12} aria-hidden="true" />{TXT_PAUSADAS}</span>}
    </span>
  );
}

// ---------- lista ----------
function Lista({ conversas, selecionada, onAbrir }: { conversas: DirectConversaResumo[]; selecionada: string | null; onAbrir: (id: string) => void }) {
  return (
    <ul className="dm-lista" aria-label="Conversas">
      {conversas.map((c) => (
        <li key={c.id}>
          <button type="button" className={`dm-item${c.id === selecionada ? ' is-ativa' : ''}`} onClick={() => onAbrir(c.id)} aria-current={c.id === selecionada ? 'true' : undefined}>
            <Avatar contato={c.contato} />
            <span className="dm-item__corpo">
              <span className="dm-item__linha">
                <strong className="dm-item__nome">{nomeContato(c.contato)}</strong>
                <span className="dm-item__hora">{horarioRelativo(c.ultimaMensagem?.em)}</span>
              </span>
              <span className="dm-item__linha">
                <span className="dm-item__previa">{previaUltima(c.ultimaMensagem)}</span>
                {c.naoLidas > 0 && <span className="dm-badge" aria-label={`${c.naoLidas} não lidas`}>{c.naoLidas > 99 ? '99+' : c.naoLidas}</span>}
              </span>
              <Etiquetas auto={c.automacoes} compacta />
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

// ---------- bolha ----------
function Bolha({ m }: { m: DirectMensagem }) {
  const saiu = m.direcao === 'out';
  const origem = legendaOrigem(m);
  const aviso = legendaStatus(m);
  const hora = horaCurta(new Date(m.em));
  const anexoUrl = urlSegura(m.anexo?.url);
  return (
    <div className={`dm-bolha-linha ${saiu ? 'is-saida' : 'is-entrada'}`}>
      <div className={`dm-bolha${saiu ? ' dm-bolha--saida' : ''}${m.status === 'falhou' ? ' dm-bolha--falhou' : ''}`}>
        {m.tipo === 'resposta_story' && (
          <div className="dm-story">
            <span className="dm-story__rotulo">Respondeu ao seu story</span>
            <Imagem url={m.story?.miniaturaUrl} rotuloErro={TXT_STORY_INDISPONIVEL} alt="Miniatura do story" />
          </div>
        )}
        {m.tipo === 'mencao_story' && (
          <div className="dm-story">
            <span className="dm-story__rotulo">Mencionou você em um story</span>
            <Imagem url={m.story?.miniaturaUrl} rotuloErro={TXT_STORY_INDISPONIVEL} alt="Miniatura do story" />
          </div>
        )}
        {m.tipo === 'anexo' && m.anexo && (
          <div className="dm-anexo">
            {m.anexo.tipo === 'image' ? (
              <Imagem url={m.anexo.url} rotuloErro="Anexo indisponível" alt="Imagem recebida" />
            ) : anexoUrl ? (
              <a href={anexoUrl} target="_blank" rel="noopener noreferrer">{m.anexo.tipo === 'video' ? 'Abrir vídeo' : m.anexo.tipo === 'audio' ? 'Abrir áudio' : 'Abrir anexo'}</a>
            ) : <span className="dm-anexo__falta">Anexo indisponível</span>}
          </div>
        )}
        {m.tipo === 'nao_suportada' && <p className="dm-bolha__aviso">{TXT_NAO_SUPORTADA}</p>}
        {m.texto && <p className="dm-bolha__texto">{m.texto}</p>}
        <span className="dm-bolha__meta">
          {origem && <span>{origem}</span>}
          <span>{hora}</span>
        </span>
        {aviso && <span className={`dm-bolha__status${m.status === 'falhou' ? ' is-erro' : ''}`} role={m.status === 'falhou' ? 'alert' : undefined}>{aviso}</span>}
      </div>
    </div>
  );
}

// ---------- conversa ----------
function Conversa({ api, id, usernameConta, onVoltar, onLida }: { api: DirectApi; id: string; usernameConta: string | null; onVoltar: () => void; onLida: (id: string) => void }) {
  const [cab, setCab] = useState<DirectCabecalho | null>(null);
  const [mensagens, setMensagens] = useState<DirectMensagem[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [texto, setTexto] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [erroEnviar, setErroEnviar] = useState<string | null>(null);
  const [ocupadoAuto, setOcupadoAuto] = useState(false);
  const cursor = useRef<string | null>(null);
  const pedido = useRef<PedidoEnvio | null>(null);
  const fim = useRef<HTMLDivElement>(null);
  const colado = useRef(true);
  const rolagem = useRef<HTMLDivElement>(null);
  const vivo = useRef(true);
  useEffect(() => { vivo.current = true; return () => { vivo.current = false; }; }, []);

  const carregar = useCallback(async (inicial: boolean) => {
    try {
      const [h, p] = await Promise.all([api.conversa(id), api.mensagens(id, inicial ? {} : { depois: cursor.current })]);
      if (!vivo.current) return;
      setCab(h);
      if (p.cursorDepois) cursor.current = p.cursorDepois;
      setMensagens((atual) => (inicial || !atual ? mesclarMensagens([], p.mensagens) : p.mensagens.length ? mesclarMensagens(atual, p.mensagens) : atual));
      setErro(null);
    } catch (e) {
      if (!vivo.current) return;
      if (inicial) setErro(msgErro(e, 'Não foi possível carregar a conversa.'));
    }
  }, [api, id]);

  useEffect(() => {
    cursor.current = null; pedido.current = null; colado.current = true;
    setCab(null); setMensagens(null); setErro(null); setTexto(''); setErroEnviar(null);
    void carregar(true).then(() => { void api.marcarLida(id).then(() => onLida(id)).catch(() => undefined); });
  }, [api, id, carregar, onLida]);

  useRepetir(() => { void carregar(false); }, POLL_CONVERSA_MS, !!cab);

  // Rola para o fim só quando já estava no fim (não puxa quem está lendo o histórico).
  useEffect(() => { if (colado.current) fim.current?.scrollIntoView?.({ block: 'end' }); }, [mensagens]);
  const aoRolar = () => {
    const el = rolagem.current;
    if (el) colado.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  // Mensagem que chega com a conversa aberta: avisa o servidor que foi lida.
  const ultimaEntrada = useMemo(() => (mensagens ?? []).filter((m) => m.direcao === 'in').pop()?.id ?? null, [mensagens]);
  const jaLida = useRef<string | null>(null);
  useEffect(() => {
    if (!ultimaEntrada) return;
    if (jaLida.current === null) { jaLida.current = ultimaEntrada; return; }
    if (jaLida.current !== ultimaEntrada) { jaLida.current = ultimaEntrada; void api.marcarLida(id).then(() => onLida(id)).catch(() => undefined); }
  }, [ultimaEntrada, api, id, onLida]);

  const envio = cab ? estadoDoEnvio(cab) : null;
  const limpo = texto.trim();
  const podeClicar = !!envio?.podeEnviar && limpo.length > 0 && limpo.length <= TEXTO_MAX && !enviando;

  const enviar = async () => {
    if (!podeClicar) return;
    const p = pedidoParaEnvio(pedido.current, limpo, novoUuid);
    pedido.current = p;
    setEnviando(true); setErroEnviar(null);
    try {
      const r = await api.enviar(id, limpo, p.id);
      if (!vivo.current) return;
      setMensagens((atual) => mesclarMensagens(atual ?? [], [r.mensagem]));
      colado.current = true;
      pedido.current = null;
      setTexto('');
      if (r.mensagem.status === 'nao_confirmada') toast(TXT_ENVIO_NAO_CONFIRMADO, 'info');
      void carregar(false);
    } catch (e) {
      if (!vivo.current) return;
      setErroEnviar(erroEnvio(e)); // o texto e o pedidoId ficam: tentar de novo não duplica a mensagem
      void carregar(false); // janela pode ter fechado
    } finally {
      if (vivo.current) setEnviando(false);
    }
  };

  const aplicar = (a: DirectAutomacoes) => setCab((c) => (c ? { ...c, automacoes: a } : c));

  const alternarPausa = async () => {
    if (!cab) return;
    setOcupadoAuto(true);
    try {
      const pausar = !cab.automacoes.pausa.ativa;
      const r = await api.pausar(id, pausar);
      aplicar(r.automacoes);
      toast(pausar ? 'Automações pausadas para este contato.' : 'Automações retomadas para este contato.', 'success');
    } catch (e) { toast(msgErro(e, 'Não foi possível alterar as automações.'), 'error'); } finally { setOcupadoAuto(false); }
  };

  const desfazer = async () => {
    const motivo = await promptDialog({
      title: 'Voltar a enviar automações?',
      label: 'Por que desfazer?',
      message: 'Esta pessoa pediu para parar. Só desfaça se ela pediu para voltar a receber. O motivo fica registrado.',
      confirmLabel: 'Desfazer',
      required: true,
    });
    if (motivo === null) return;
    const m = motivo.trim();
    if (!m) { toast('Explique o motivo para desfazer.', 'error'); return; }
    setOcupadoAuto(true);
    try {
      const r = await api.desfazerOptOut(id, m.slice(0, 500));
      aplicar(r.automacoes);
      toast('Marcação removida. Este contato volta a poder receber automações.', 'success');
    } catch (e) { toast(msgErro(e, 'Não foi possível desfazer.'), 'error'); } finally { setOcupadoAuto(false); }
  };

  if (erro) {
    return (
      <div className="dm-conversa">
        <div className="dm-estado" role="alert"><p>{erro}</p><div><Button onClick={() => { setErro(null); void carregar(true); }}>Tentar de novo</Button> <Button variant="ghost" className="dm-so-movel" onClick={onVoltar}>Voltar</Button></div></div>
      </div>
    );
  }
  if (!cab || !mensagens) {
    return <div className="dm-conversa"><div className="dm-estado" role="status">Carregando a conversa...</div></div>;
  }

  const optOut = cab.automacoes.optOut;
  const pausa = cab.automacoes.pausa;

  return (
    <div className="dm-conversa">
      <header className="dm-cab">
        <Button variant="ghost" iconOnly className="dm-so-movel" onClick={onVoltar} aria-label="Voltar para a lista"><ArrowLeft size={18} /></Button>
        <Avatar contato={cab.contato} size={40} />
        <div className="dm-cab__id">
          <strong>{nomeContato(cab.contato)}</strong>
          {cab.contato.nome && cab.contato.username && <span className="dm-cab__sub">{cab.contato.nome}</span>}
        </div>
        <div className="dm-cab__acoes">
          {pausa.podeAlterar && (
            <Button size="sm" onClick={alternarPausa} loading={ocupadoAuto} disabled={optOut.ativo && !pausa.ativa}>
              {pausa.ativa ? <><Play size={14} aria-hidden="true" /> Retomar automações</> : <><Pause size={14} aria-hidden="true" /> Pausar automações</>}
            </Button>
          )}
        </div>
      </header>

      {(optOut.ativo || pausa.ativa) && (
        <div className="dm-faixa" role="status">
          {optOut.ativo && (
            <div className="dm-faixa__linha dm-faixa__linha--rose">
              <Ban size={16} aria-hidden="true" />
              <span><strong>{TXT_OPTOUT}</strong>{optOut.desde ? ` em ${dataHoraCurta(optOut.desde)}` : ''}. Nenhuma automação é enviada para este contato.</span>
              {optOut.podeDesfazer && <Button size="sm" onClick={desfazer} loading={ocupadoAuto}><Undo2 size={14} aria-hidden="true" /> Desfazer</Button>}
            </div>
          )}
          {pausa.ativa && (
            <div className="dm-faixa__linha dm-faixa__linha--amber">
              <Pause size={16} aria-hidden="true" />
              <span><strong>{TXT_PAUSADAS}</strong> para este contato{pausa.tipo === 'atendente' ? ' (pela equipe)' : ''}.</span>
            </div>
          )}
        </div>
      )}

      <div className="dm-msgs" ref={rolagem} onScroll={aoRolar} role="log" aria-label="Mensagens da conversa" aria-live="polite">
        {mensagens.length === 0 && <p className="dm-msgs__vazio">Nenhuma mensagem nesta conversa.</p>}
        {mensagens.map((m) => <Bolha key={m.id} m={m} />)}
        <div ref={fim} />
      </div>

      <footer className="dm-resp">
        {envio && !envio.podeEnviar && (
          <div className="dm-aviso" role="status"><Ban size={16} aria-hidden="true" /><span>{envio.aviso}</span></div>
        )}
        {envio?.podeEnviar && envio.janelaAberta && <div className="dm-janela">{envio.janelaAberta}</div>}
        {erroEnviar && <div className="dm-aviso dm-aviso--erro" role="alert"><span>{erroEnviar}</span></div>}
        <div className="dm-resp__linha">
          <label className="dm-sr" htmlFor="dm-texto">Resposta para {nomeContato(cab.contato)}</label>
          <textarea
            id="dm-texto"
            className="dm-resp__campo"
            rows={2}
            maxLength={TEXTO_MAX}
            value={texto}
            disabled={!envio?.podeEnviar || enviando}
            placeholder={envio?.podeEnviar ? `Escreva a resposta${usernameConta ? ` como @${usernameConta}` : ''}` : 'Resposta indisponível'}
            onChange={(e) => { setTexto(e.target.value); setErroEnviar(null); }}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void enviar(); } }}
          />
          <Button variant="primary" onClick={enviar} disabled={!podeClicar} loading={enviando} aria-label="Enviar resposta"><Send size={16} aria-hidden="true" /> Enviar</Button>
        </div>
        {envio?.podeEnviar && <div className="dm-resp__dica">{texto.length}/{TEXTO_MAX}. Enter envia; Shift+Enter quebra a linha.</div>}
      </footer>
    </div>
  );
}

// ---------- tela ----------
export interface DirectInboxProps { clientId: string; clientName: string; api?: DirectApi }

export function DirectInbox({ clientId, clientName, api: apiProp }: DirectInboxProps) {
  const api = useMemo(() => apiProp ?? criarDirectApi(clientId), [apiProp, clientId]);
  const [status, setStatus] = useState<DirectStatus | null>(null);
  const [conversas, setConversas] = useState<DirectConversaResumo[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [off, setOff] = useState(false);
  const [aberta, setAberta] = useState<string | null>(null);
  const [atualizando, setAtualizando] = useState(false);
  const vivo = useRef(true);
  useEffect(() => { vivo.current = true; return () => { vivo.current = false; }; }, []);

  const carregarLista = useCallback(async (inicial: boolean) => {
    try {
      const r = await api.conversas();
      if (!vivo.current) return;
      setConversas(r.conversas); setErro(null);
    } catch (e) {
      if (!vivo.current) return;
      if (chaveDesligada(e)) { setOff(true); return; }
      if (inicial) setErro(msgErro(e, 'Não foi possível carregar as conversas.'));
    }
  }, [api]);

  const iniciar = useCallback(async () => {
    setErro(null); setConversas(null); setStatus(null); setOff(false);
    try {
      const s = await api.status();
      if (!vivo.current) return;
      setStatus(s);
      if (s.ligada) await carregarLista(true);
    } catch (e) {
      if (!vivo.current) return;
      if (chaveDesligada(e)) setOff(true); else setErro(msgErro(e, 'Não foi possível carregar a caixa de Direct.'));
    }
  }, [api, carregarLista]);

  useEffect(() => { setAberta(null); void iniciar(); }, [iniciar]);
  useRepetir(() => { void carregarLista(false); }, POLL_LISTA_MS, !!status?.ligada && conversas !== null);

  const atualizarAgora = async () => {
    setAtualizando(true);
    try {
      await api.sincronizar();
      toast('Atualização pedida. As mensagens novas aparecem em instantes.', 'success');
      await carregarLista(false);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'AGUARDE') toast('Aguarde alguns segundos para atualizar de novo.', 'info');
      else toast(msgErro(e, 'Não foi possível atualizar agora.'), 'error');
    } finally { if (vivo.current) setAtualizando(false); }
  };

  const marcarLidaNaLista = useCallback((id: string) => {
    setConversas((l) => (l ? l.map((c) => (c.id === id ? { ...c, naoLidas: 0 } : c)) : l));
  }, []);

  const username = status?.contas[0]?.username ?? null;
  const titulo = (
    <div className="dm-titulo">
      <MessageCircle size={20} aria-hidden="true" />
      <div>
        <h2>Direct do Instagram</h2>
        <p>{clientName}{username ? ` · @${username}` : ''}</p>
      </div>
    </div>
  );

  if (off) return <section className="dm"><div className="dm-estado" role="status"><p>A caixa de Direct não está disponível agora.</p></div></section>;
  if (erro) {
    return <section className="dm">{titulo}<div className="dm-estado" role="alert"><p>{erro}</p><Button onClick={() => void iniciar()}>Tentar de novo</Button></div></section>;
  }
  if (!status || (status.ligada && conversas === null)) {
    return <section className="dm">{titulo}<div className="dm-estado" role="status">Carregando as conversas...</div></section>;
  }
  if (!status.ligada) {
    return <section className="dm">{titulo}<div className="dm-estado" role="status"><p>{TXT_NAO_LIBERADA}</p></div></section>;
  }

  const lista = conversas ?? [];
  return (
    <section className={`dm${aberta ? ' dm--aberta' : ''}`}>
      {titulo}
      <div className="dm-shell">
        <aside className="dm-col-lista" aria-label="Lista de conversas">
          <div className="dm-col-lista__topo">
            <span>{lista.length === 1 ? '1 conversa' : `${lista.length} conversas`}</span>
            <Button size="sm" onClick={atualizarAgora} loading={atualizando}><RefreshCw size={14} aria-hidden="true" /> Atualizar agora</Button>
          </div>
          {lista.length === 0
            ? <div className="dm-estado dm-estado--vazio" role="status"><p>{textoVazio(username)}</p></div>
            : <Lista conversas={lista} selecionada={aberta} onAbrir={setAberta} />}
        </aside>
        <div className="dm-col-conversa">
          {aberta
            ? <Conversa key={aberta} api={api} id={aberta} usernameConta={username} onVoltar={() => setAberta(null)} onLida={marcarLidaNaLista} />
            : <div className="dm-estado dm-estado--vazio" role="status"><p>Escolha uma conversa para ver as mensagens.</p></div>}
        </div>
      </div>
    </section>
  );
}
