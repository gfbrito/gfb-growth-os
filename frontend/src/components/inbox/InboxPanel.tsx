import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import {
  ArrowLeft,
  ArrowRightLeft,
  Check,
  CheckCheck,
  MessageSquare,
  Search,
  Send,
  StickyNote,
  UserCheck,
  UserMinus,
  UserRound,
} from 'lucide-react';
import { AuthUserContext } from '../../auth';
import { AjudaPapel } from '../ui/AjudaPapel';
import { Button } from '../ui/Button';
import { AGENT_BUBBLE_BG, AGENT_BUBBLE_TEXT } from '../whatsapp/chatBubble';
import { findLinkedLead } from '../whatsapp/helpers';
import type { ChatState } from '../whatsapp/useChats';
import { usePresencaConversa } from '../whatsapp/usePresenca';
import {
  acaoDoEvento, avisoResponsavel, caixa32eLigada, intervaloPolling, JUNTAR_EVENTOS_MS, juntarMensagens, somarAcoes,
  type AcaoEvento,
} from './inboxEventos';
import { useInboxEvents } from './useInboxEvents';
import {
  alterarSituacaoApi,
  assumirConversaApi,
  criarNotaApi,
  enviarMensagemInbox,
  enviarModeloInbox,
  lerJanelaConversa,
  type JanelaConversa,
  listarConversasInbox,
  listarMensagensInbox,
  listarNotasApi,
  listarUsuariosTransferencia,
  obterRecursosInbox,
  soltarConversaApi,
  transferirConversaApi,
  vincularLeadInbox,
} from './inboxApi';
import { LARGURA_LADO_A_LADO } from './inboxModo';
import {
  caixa31cLigada,
  calcularJanela,
  chaveModelo,
  erroPreenchimento,
  TEXTO_ERRO_JANELA,
  textoLivreBloqueado,
  ultimaEntrada,
  valoresIniciais,
} from './inboxJanela';
import { EscolhaModelo, FaixaErroJanela, FaixaJanela } from './JanelaModelo';
import {
  acaoAoAbrir,
  acaoBotaoVoltar,
  acaoPopstate,
  usaHistoricoCelular,
  alturaTeclado,
  alvoFocoTroca,
  anuncioTroca,
  caixa31bLigada,
  telaCaixa,
  tecladoAberto,
} from './inboxCelular';
import {
  aplicarErroAcao,
  precisaRecarregarPorAlvo,
  aplicarErroLista,
  aplicarListaCarregando,
  aplicarListaSucesso,
  classeSituacao,
  contarFiltros,
  destinosTransferencia,
  ehSituacaoValida,
  estadoListaInicial,
  filtrarConversasCaixa,
  formatarNumero,
  iconeStatusMensagem,
  nomeResponsavel,
  podeAlterarSituacao,
  podeAssumir,
  podeSoltar,
  podeTransferirConversa,
  RECURSOS_DESLIGADOS,
  recursosVisiveis,
  ROTULO_SITUACAO,
  rotuloCanal,
  rotuloSituacao,
  rotuloStatusMensagem,
  SITUACOES,
  valorSeletorSituacao,
  type EstadoListaCaixa,
  type FiltroCaixa,
  type FiltroSituacao,
  type InboxConversation,
  type InboxInstance,
  type InboxLead,
  type InboxMessage,
  type InboxNote,
  type InboxUser,
  type RecursosInbox,
  type SituacaoConversa,
  mensagemConflitoEnvio,
} from './inboxRegras';
import { InboxNotesPanel } from './InboxNotesPanel';
import { SugestaoIa } from './SugestaoIa';
import { podeDecidirSugestao, whatsappIaLigada } from '../automations/sugestoes';
import { LeadDrawer } from './LeadDrawer';
import './inbox.css';

export interface InboxPanelProps {
  clientId: string;
  chat: ChatState;
  allLeads: readonly InboxLead[];
  instances: readonly InboxInstance[];
  onNavigateToCrmLead?: (leadId?: string, crmSubTab?: string) => void;
}

const TEXTO_SITUACAO_BLOQUEADA =
  'Esta conversa está com outra pessoa. Só quem está com a conversa ou um administrador pode mudar a situação.';

export function InboxPanel({ clientId, chat, allLeads, instances, onNavigateToCrmLead }: InboxPanelProps) {
  const user = useContext(AuthUserContext);
  const currentUserId = user?.id ?? null;
  const currentUserRole = user?.role ?? null;

  const [listState, setListState] = useState<EstadoListaCaixa>(estadoListaInicial);
  const [recursos, setRecursos] = useState<RecursosInbox>(RECURSOS_DESLIGADOS);
  const [messages, setMessages] = useState<InboxMessage[]>([]);

  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1280,
  );
  // Em telas menores, guarda o id recém-fechado pelo botão Voltar ('' = lista inicial).
  const [mobileClosedId, setMobileClosedId] = useState<string | null>('');
  const [filter, setFilter] = useState<FiltroCaixa>('ALL');
  const [situationFilter, setSituationFilter] = useState<FiltroSituacao>('ALL');
  const [leadDrawerOpen, setLeadDrawerOpen] = useState<boolean>(false);

  const [users, setUsers] = useState<InboxUser[]>([]);
  const [notesState, setNotesState] = useState<{ convId: string | undefined; items: InboxNote[] }>({
    convId: undefined,
    items: [],
  });
  const [notesOpen, setNotesOpen] = useState<boolean>(false);
  const [noteSaving, setNoteSaving] = useState<boolean>(false);

  const [transferOpen, setTransferOpen] = useState<boolean>(false);
  const [transferTargetId, setTransferTargetId] = useState<string>('');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ convId: string | undefined; text: string; isError: boolean } | null>(null);

  const pendingSendRef = useRef<{ key: string; id: string } | null>(null);
  const transferBtnRef = useRef<HTMLButtonElement>(null);
  const transferSelectRef = useRef<HTMLSelectElement>(null);
  const notesBtnRef = useRef<HTMLButtonElement>(null);
  const rowRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const listReqSeq = useRef(0);
  // 3.1b: celular com telas separadas; desligada, nada abaixo muda o comportamento.
  const celular31b = caixa31bLigada();
  const rootRef = useRef<HTMLDivElement>(null);
  const chatTitleRef = useRef<HTMLDivElement>(null);
  const prevModeRef = useRef<string | null>(null);
  const histEntradaRef = useRef<boolean>(false);
  const [anuncio, setAnuncio] = useState<string>('');
  const [tecladoPx, setTecladoPx] = useState<number>(0);

  const vis = useMemo(() => recursosVisiveis(recursos), [recursos]);

  // 3.1c: janela de 24 h e modelo na conversa oficial; desligada, nada é buscado nem mostrado.
  const janela31c = caixa31cLigada();
  const [janelaConv, setJanelaConv] = useState<{ convId: string; dados: JanelaConversa | null; erro: boolean } | null>(null);
  const [tentativaJanela, setTentativaJanela] = useState<number>(0);
  const offsetRelogioRef = useRef<number>(0);
  const [agora, setAgora] = useState<number>(() => Date.now());
  const [modeloEscolhido, setModeloEscolhido] = useState<string>('');
  const [valoresModelo, setValoresModelo] = useState<string[]>([]);
  const [enviandoModelo, setEnviandoModelo] = useState<boolean>(false);
  const [erroModelo, setErroModelo] = useState<string | null>(null);
  const pendingModeloRef = useRef<{ key: string; id: string } | null>(null);

  const fetchInboxList = useCallback(
    (signal?: AbortSignal) => {
      const seq = ++listReqSeq.current;
      listarConversasInbox(clientId, signal)
        .then((convs) => {
          if (signal?.aborted || seq !== listReqSeq.current) return;
          setListState(aplicarListaSucesso(convs));
        })
        .catch((err: unknown) => {
          if (signal?.aborted || (err instanceof Error && err.name === 'AbortError') || seq !== listReqSeq.current) {
            return;
          }
          setListState(aplicarErroLista(err, 'Não deu para carregar as conversas. Tente de novo.'));
        });
    },
    [clientId],
  );

  const reloadInboxList = useCallback(() => {
    setListState((prev) => aplicarListaCarregando(prev));
    fetchInboxList();
  }, [fetchInboxList]);

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Carrega recursos do backend uma vez ao abrir (e ao trocar de cliente) + lista inicial.
  useEffect(() => {
    const ctl = new AbortController();
    obterRecursosInbox(clientId, ctl.signal).then((r) => {
      if (!ctl.signal.aborted) setRecursos(r);
    });
    listarUsuariosTransferencia(ctl.signal).then((u) => {
      if (!ctl.signal.aborted) setUsers(u);
    });
    fetchInboxList(ctl.signal);
    return () => ctl.abort();
  }, [clientId, fetchInboxList]);

  useEffect(() => {
    if (transferOpen) {
      transferSelectRef.current?.focus();
    }
  }, [transferOpen]);

  const conversations = listState.conversations;
  const activeConversation: InboxConversation | undefined =
    conversations.find((c) => c.id === chat.activeChatId);
  const activeConvId = activeConversation?.id;
  // 3.2d/3.2e: quem está de fato na conversa (batida aceita pelo servidor); sem presença ativa, o aviso fica como antes.
  const presencaConv = usePresencaConversa(clientId, caixa32eLigada() ? activeConvId : undefined);

  // Conversa aberta de fora (useChatTarget) que ainda não está na lista: recarrega a lista uma vez.
  const alvoRecarregadoRef = useRef<string | null>(null);
  useEffect(() => {
    if (precisaRecarregarPorAlvo(chat.activeChatId, conversations, listState.loading, alvoRecarregadoRef.current)) {
      alvoRecarregadoRef.current = chat.activeChatId;
      reloadInboxList();
    }
  }, [chat.activeChatId, conversations, listState.loading, reloadInboxList]);

  // Histórico de mensagens da conversa aberta via inboxApi (apiFetch).
  // 3.2e: com a chave ligada, o canal de eventos dispara a releitura e o polling vira reserva (ver abaixo).
  const canal32e = caixa32eLigada();
  const lerMensagensRef = useRef<(juntar: boolean) => void>(() => {});
  useEffect(() => {
    if (!activeConvId) return;
    const ctl = new AbortController();
    const ler = (juntar: boolean) => {
      listarMensagensInbox(activeConvId, ctl.signal)
        .then((list) => {
          if (!ctl.signal.aborted) setMessages((prev) => (juntar ? juntarMensagens(prev, list) : list));
        })
        .catch((err: unknown) => {
          if (ctl.signal.aborted || (err instanceof Error && err.name === 'AbortError')) return;
          if (!juntar) setMessages([]);
        });
    };
    lerMensagensRef.current = ler;
    ler(false);
    return () => {
      ctl.abort();
      lerMensagensRef.current = () => {};
    };
  }, [activeConvId]);

  // Eventos do canal: juntam rajadas numa releitura só da lista e da conversa aberta.
  const abertaRef = useRef<string | null>(null);
  abertaRef.current = activeConvId ?? null;
  const pendenteRef = useRef<AcaoEvento | null>(null);
  const timerEventosRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const canalVivo = useInboxEvents((ev) => {
    const acao = acaoDoEvento(ev, clientId, abertaRef.current);
    if (!acao.lista && !acao.mensagens) return;
    pendenteRef.current = pendenteRef.current ? somarAcoes(pendenteRef.current, acao) : acao;
    if (timerEventosRef.current) return;
    timerEventosRef.current = setTimeout(() => {
      timerEventosRef.current = null;
      const a = pendenteRef.current;
      pendenteRef.current = null;
      if (!a) return;
      if (a.lista) fetchInboxList();
      if (a.mensagens) lerMensagensRef.current(true);
    }, JUNTAR_EVENTOS_MS);
  });
  useEffect(
    () => () => {
      if (timerEventosRef.current) clearTimeout(timerEventosRef.current);
      timerEventosRef.current = null;
      pendenteRef.current = null;
    },
    [],
  );

  // Polling: 15 s só nas mensagens como sempre (chave desligada); com a chave ligada, só se o canal cair, a 60 s e também na lista.
  const [abaVisivelCaixa, setAbaVisivelCaixa] = useState(() => typeof document === 'undefined' || document.visibilityState === 'visible');
  useEffect(() => {
    if (!canal32e) return;
    const onVis = () => setAbaVisivelCaixa(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [canal32e]);
  const intervaloPoll = intervaloPolling(canal32e, canalVivo, abaVisivelCaixa);
  useEffect(() => {
    if (!activeConvId && !canal32e) return;
    if (intervaloPoll === null) return;
    const iv = setInterval(() => {
      if (canal32e) fetchInboxList();
      if (activeConvId) lerMensagensRef.current(canal32e);
    }, intervaloPoll);
    return () => clearInterval(iv);
  }, [activeConvId, canal32e, intervaloPoll, fetchInboxList]);

  // 3.1c: lê a janela e os modelos ao abrir a conversa e de novo quando chega mensagem do contato.
  const ultimoContatoId = useMemo(() => {
    for (let k = messages.length - 1; k >= 0; k--) if (messages[k].sender === 'CONTACT') return messages[k].id;
    return null;
  }, [messages]);
  useEffect(() => {
    if (!janela31c || !activeConvId) return;
    const ctl = new AbortController();
    lerJanelaConversa(activeConvId, ctl.signal)
      .then((dados) => {
        if (ctl.signal.aborted) return;
        offsetRelogioRef.current = dados.serverNow !== null ? dados.serverNow - Date.now() : 0;
        setAgora(Date.now() + offsetRelogioRef.current);
        setJanelaConv({ convId: activeConvId, dados, erro: false });
      })
      .catch((err: unknown) => {
        if (ctl.signal.aborted || (err instanceof Error && err.name === 'AbortError')) return;
        setJanelaConv((prev) => ({ convId: activeConvId, dados: prev && prev.convId === activeConvId ? prev.dados : null, erro: true }));
      });
    return () => ctl.abort();
  }, [janela31c, activeConvId, ultimoContatoId, tentativaJanela]);

  // Com erro, tenta de novo sozinho a cada 10 s.
  const erroJanela = janela31c && janelaConv?.convId === activeConvId && janelaConv?.erro === true;
  useEffect(() => {
    if (!erroJanela) return;
    const t = setTimeout(() => setTentativaJanela((n) => n + 1), 10_000);
    return () => clearTimeout(t);
  }, [erroJanela, tentativaJanela]);

  // Relógio da tela (hora do servidor): 5 s de passo, para o texto livre fechar no minuto certo.
  useEffect(() => {
    if (!janela31c || !activeConvId) return;
    setModeloEscolhido('');
    setValoresModelo([]);
    setErroModelo(null);
    const iv = setInterval(() => setAgora(Date.now() + offsetRelogioRef.current), 5_000);
    return () => clearInterval(iv);
  }, [janela31c, activeConvId]);

  // Notas internas só são lidas quando o recurso situation veio ligado em /api/whatsapp/inbox-recursos.
  useEffect(() => {
    if (!activeConvId || !vis.mostrarNotas) return;
    const ctl = new AbortController();
    listarNotasApi(activeConvId, ctl.signal)
      .then((list) => {
        if (!ctl.signal.aborted) setNotesState({ convId: activeConvId, items: list });
      })
      .catch((err: unknown) => {
        if (ctl.signal.aborted || (err instanceof Error && err.name === 'AbortError')) return;
        setNotesState({ convId: activeConvId, items: [] });
      });
    return () => ctl.abort();
  }, [activeConvId, vis.mostrarNotas]);

  const displayedMessages = activeConvId ? messages : [];
  // 6.8/2: sugestão de resposta da IA na conversa, só com a chave e só para a agência.
  const iaLigada = whatsappIaLigada() && podeDecidirSugestao(currentUserRole);
  const recarregarAposIa = useCallback(() => {
    lerMensagensRef.current(true);
    fetchInboxList();
  }, [fetchInboxList]);
  const janelaAtual = janela31c && janelaConv && janelaConv.convId === activeConvId ? janelaConv : null;
  const janelaDados = janelaAtual?.dados ?? null;
  const oficial31c = janelaDados?.official === true;
  const janelaCalc = useMemo(() => calcularJanela(ultimaEntrada(janelaDados?.lastInboundAt), agora), [janelaDados, agora]);
  // Sem resposta da janela (carregando ou erro) o texto livre fica parado: não dá para saber se está aberta.
  const janelaSemResposta = janela31c && Boolean(activeConvId) && janelaDados === null;
  const textoBloqueado = janelaSemResposta || textoLivreBloqueado(oficial31c, janelaCalc);
  const modeloAtual = janelaDados?.templates.find((m) => chaveModelo(m) === modeloEscolhido);
  const notes = notesState.convId === activeConvId ? notesState.items : [];
  const notesLoading = Boolean(activeConvId && vis.mostrarNotas && notesState.convId !== activeConvId);
  const activeNotice = notice && notice.convId === activeConvId ? notice : null;

  const userNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const u of users) map.set(u.id, u.name);
    if (user) map.set(user.id, user.name);
    return map;
  }, [users, user]);
  const avisoResp = avisoResponsavel(activeConversation?.assignedUserId, currentUserId, userNames, presencaConv);

  const counts = useMemo(
    () => contarFiltros(conversations, currentUserId),
    [conversations, currentUserId],
  );

  const effectiveFilter: FiltroCaixa =
    !vis.mostrarResponsavel && (filter === 'MINE' || filter === 'UNASSIGNED') ? 'ALL' : filter;
  const effectiveSituationFilter: FiltroSituacao = vis.mostrarSituacao ? situationFilter : 'ALL';

  const visibleConversations = useMemo(
    () =>
      filtrarConversasCaixa(
        conversations,
        effectiveFilter,
        effectiveSituationFilter,
        chat.chatSearch,
        currentUserId,
      ),
    [conversations, effectiveFilter, effectiveSituationFilter, chat.chatSearch, currentUserId],
  );

  const linkedLead = findLinkedLead(activeConversation, allLeads as InboxLead[]) as InboxLead | null | undefined;
  const mobileChatOpen = Boolean(chat.activeChatId && activeConversation && chat.activeChatId !== mobileClosedId);
  const mode = telaCaixa(viewportWidth, mobileChatOpen, celular31b);

  // 3.1b: ao trocar de tela, foco no lugar certo e anúncio para leitor de tela.
  useLayoutEffect(() => {
    if (!celular31b) return;
    const anterior = prevModeRef.current;
    prevModeRef.current = mode;
    if (anterior === null || anterior === mode) return;
    const alvo = alvoFocoTroca(anterior as typeof mode, mode);
    if (alvo === 'titulo_conversa') chatTitleRef.current?.focus();
    else if (alvo === 'linha_lista') {
      const id = activeConversation?.id;
      (id ? rowRefs.current.get(id) : null)?.focus();
    }
    setAnuncio(anuncioTroca(mode, activeConversation?.contactName, conversations.length));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, celular31b]);

  // 3.1b: o teclado do celular não cobre a caixa de texto (visualViewport).
  useEffect(() => {
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    if (!celular31b || !vv) return;
    const onVv = () => {
      const cobre = alturaTeclado(window.innerHeight, vv.height, vv.offsetTop);
      setTecladoPx(cobre);
      rootRef.current?.style.setProperty('--gfb-inbox-vv', `${Math.round(vv.height)}px`);
      if (tecladoAberto(cobre) && document.activeElement?.closest('.gfb-inbox__composer')) {
        document.activeElement.scrollIntoView({ block: 'end' });
      }
    };
    onVv();
    vv.addEventListener('resize', onVv);
    vv.addEventListener('scroll', onVv);
    return () => {
      vv.removeEventListener('resize', onVv);
      vv.removeEventListener('scroll', onVv);
    };
  }, [celular31b]);

  const patchConversationLocal = (convId: string, patch: Partial<InboxConversation>) => {
    setListState((prev) => ({
      ...prev,
      conversations: prev.conversations.map((c) => (c.id === convId ? { ...c, ...patch } : c)),
    }));
  };

  const handleSelectConversation = (convId: string) => {
    chat.setActiveChatId(convId);
    setMobileClosedId(null);
    if (acaoAoAbrir(usaHistoricoCelular(celular31b, viewportWidth), histEntradaRef.current) === 'push') {
      window.history.pushState({ gfbInbox: 1 }, '');
      histEntradaRef.current = true;
    }
    setTransferOpen(false);
    setTransferTargetId('');
    setNotice(null);
    setMessages([]);
  };

  const closeToList = () => {
    const selectedId = activeConversation?.id ?? null;
    setMobileClosedId(selectedId);
    if (selectedId) {
      requestAnimationFrame(() => {
        rowRefs.current.get(selectedId)?.focus();
      });
    }
  };

  const handleBackToList = () => {
    if (acaoBotaoVoltar(histEntradaRef.current) === 'history_back') {
      window.history.back(); // o popstate abaixo fecha a conversa e não sobra entrada
      return;
    }
    closeToList();
  };

  const closeToListRef = useRef(closeToList);
  closeToListRef.current = closeToList;
  useEffect(() => {
    if (!celular31b) return;
    const onPop = () => {
      if (acaoPopstate(histEntradaRef.current) === 'fechar') {
        histEntradaRef.current = false;
        closeToListRef.current();
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [celular31b]);

  const handleEscolherModelo = (chave: string) => {
    const m = janelaDados?.templates.find((x) => chaveModelo(x) === chave);
    setModeloEscolhido(chave);
    setValoresModelo(valoresIniciais(m));
    setErroModelo(null);
  };

  const handleEnviarModelo = async () => {
    if (!activeConversation || enviandoModelo) return;
    const erro = erroPreenchimento(modeloAtual, valoresModelo);
    if (erro || !modeloAtual) {
      setErroModelo(erro);
      return;
    }
    const key = `${activeConversation.id}\n${chaveModelo(modeloAtual)}\n${valoresModelo.join('\u0001')}`;
    if (pendingModeloRef.current?.key !== key) {
      pendingModeloRef.current = { key, id: crypto.randomUUID() };
    }
    const clientRequestId = pendingModeloRef.current.id;
    setErroModelo(null);
    setEnviandoModelo(true);
    try {
      const data = await enviarModeloInbox(activeConversation.id, modeloAtual, valoresModelo, clientRequestId);
      if (data?.message) {
        const sentMsg = data.message;
        setMessages((prev) => (prev.some((m) => m.id === sentMsg.id) ? prev : [...prev, sentMsg]));
        patchConversationLocal(activeConversation.id, { lastMessage: sentMsg.text, lastMessageTime: sentMsg.time });
      }
      setModeloEscolhido('');
      setValoresModelo([]);
      if (pendingModeloRef.current?.id === clientRequestId) pendingModeloRef.current = null;
    } catch (err: unknown) {
      const outcome = aplicarErroAcao(recursos, err, 'Não deu para enviar o modelo.', 'enviar');
      setErroModelo(outcome.mensagem);
      if (outcome.recarregarLista) reloadInboxList();
    } finally {
      setEnviandoModelo(false);
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (textoBloqueado) return;
    if (oficial31c && textoLivreBloqueado(true, calcularJanela(ultimaEntrada(janelaDados?.lastInboundAt), Date.now() + offsetRelogioRef.current))) {
      setAgora(Date.now() + offsetRelogioRef.current);
      return;
    }
    if (!chat.messageInput.trim() || !activeConversation) return;
    const text = chat.messageInput;
    const key = `${activeConversation.id}\n${text}`;
    if (pendingSendRef.current?.key !== key) {
      pendingSendRef.current = { key, id: crypto.randomUUID() };
    }
    const clientRequestId = pendingSendRef.current.id;
    setNotice(null);
    try {
      const data = await enviarMensagemInbox(activeConversation.id, text, clientRequestId);
      if (data?.message) {
        const sentMsg = data.message;
        setMessages((prev) => (prev.some((m) => m.id === sentMsg.id) ? prev : [...prev, sentMsg]));
      }
      patchConversationLocal(activeConversation.id, {
        lastMessage: text,
        lastMessageTime: data?.message?.time ?? activeConversation.lastMessageTime,
      });
      chat.setMessageInput('');
      if (pendingSendRef.current?.id === clientRequestId) pendingSendRef.current = null;
    } catch (err: unknown) {
      const conflito = mensagemConflitoEnvio(err);
      if (conflito) {
        setNotice({ convId: activeConversation.id, text: conflito, isError: true });
        // A trava rejeita antes de gravar; conserva mensagem e idempotency key para permitir nova tentativa.
        return;
      }
      const outcome = aplicarErroAcao(recursos, err, 'Não deu para enviar a mensagem.', 'enviar');
      setNotice({ convId: activeConversation.id, text: outcome.mensagem, isError: true });
      if (outcome.recarregarLista) reloadInboxList();
    }
  };

  const handleLinkLead = async (leadId: string) => {
    if (!activeConversation) return;
    const convId = activeConversation.id;
    setNotice(null);
    try {
      const data = await vincularLeadInbox(convId, leadId);
      patchConversationLocal(convId, { leadId: data?.conversation?.leadId ?? leadId });
    } catch (err: unknown) {
      const outcome = aplicarErroAcao(recursos, err, 'Não deu para vincular o lead.', 'vincular');
      setNotice({ convId, text: outcome.mensagem, isError: true });
    }
  };

  const handleAssign = async () => {
    if (!activeConversation) return;
    setBusyAction('assign');
    setNotice(null);
    try {
      const res = await assumirConversaApi(activeConversation.id);
      patchConversationLocal(activeConversation.id, {
        assignedUserId: res.conversation.assignedUserId,
        assignedAt: res.conversation.assignedAt,
      });
      setNotice({ convId: activeConversation.id, text: 'Conversa assumida.', isError: false });
    } catch (err: unknown) {
      const outcome = aplicarErroAcao(recursos, err, 'Não deu para assumir a conversa.', 'assumir');
      setNotice({ convId: activeConversation.id, text: outcome.mensagem, isError: true });
      if (outcome.recarregarLista) reloadInboxList();
    } finally {
      setBusyAction(null);
    }
  };

  const handleRelease = async () => {
    if (!activeConversation) return;
    setBusyAction('release');
    setNotice(null);
    try {
      const res = await soltarConversaApi(activeConversation.id);
      patchConversationLocal(activeConversation.id, {
        assignedUserId: res.conversation.assignedUserId,
        assignedAt: res.conversation.assignedAt,
      });
      setNotice({ convId: activeConversation.id, text: 'Conversa solta.', isError: false });
    } catch (err: unknown) {
      const outcome = aplicarErroAcao(recursos, err, 'Não deu para soltar a conversa.', 'soltar');
      setNotice({ convId: activeConversation.id, text: outcome.mensagem, isError: true });
      if (outcome.recarregarLista) reloadInboxList();
    } finally {
      setBusyAction(null);
    }
  };

  const handleConfirmTransfer = async () => {
    if (!activeConversation || !transferTargetId) return;
    setBusyAction('transfer');
    setNotice(null);
    try {
      const res = await transferirConversaApi(
        activeConversation.id,
        transferTargetId,
        activeConversation.assignedUserId ?? null,
      );
      patchConversationLocal(activeConversation.id, {
        assignedUserId: res.conversation.assignedUserId,
        assignedAt: res.conversation.assignedAt,
      });
      setTransferOpen(false);
      setTransferTargetId('');
      setNotice({ convId: activeConversation.id, text: 'Conversa transferida.', isError: false });
    } catch (err: unknown) {
      const outcome = aplicarErroAcao(recursos, err, 'Não deu para transferir a conversa.', 'transferir');
      setNotice({ convId: activeConversation.id, text: outcome.mensagem, isError: true });
      if (outcome.recarregarLista) reloadInboxList();
    } finally {
      setBusyAction(null);
    }
  };

  const handleChangeSituation = async (next: string) => {
    if (!activeConversation || !ehSituacaoValida(next)) return;
    setBusyAction('situation');
    setNotice(null);
    try {
      const res = await alterarSituacaoApi(activeConversation.id, next);
      patchConversationLocal(activeConversation.id, { situation: res.conversation.situation });
      setNotice({
        convId: activeConversation.id,
        text: `Situação atualizada para ${ROTULO_SITUACAO[res.conversation.situation]}.`,
        isError: false,
      });
    } catch (err: unknown) {
      const outcome = aplicarErroAcao(recursos, err, 'Não deu para mudar a situação.', 'situacao');
      setNotice({ convId: activeConversation.id, text: outcome.mensagem, isError: true });
      if (outcome.recarregarLista) reloadInboxList();
    } finally {
      setBusyAction(null);
    }
  };

  const handleCreateNote = async (text: string): Promise<boolean> => {
    if (!activeConversation) return false;
    setNoteSaving(true);
    setNotice(null);
    try {
      const created = await criarNotaApi(activeConversation.id, text);
      setNotesState((prev) =>
        prev.convId === activeConversation.id
          ? { convId: prev.convId, items: [...prev.items, created] }
          : { convId: activeConversation.id, items: [created] },
      );
      setNotice({ convId: activeConversation.id, text: 'Nota salva.', isError: false });
      return true;
    } catch (err: unknown) {
      const outcome = aplicarErroAcao(recursos, err, 'Não deu para salvar a nota.', 'nota');
      setNotice({ convId: activeConversation.id, text: outcome.mensagem, isError: true });
      if (outcome.recarregarLista) reloadInboxList();
      return false;
    } finally {
      setNoteSaving(false);
    }
  };

  const transferTargets = useMemo(
    () => destinosTransferencia(users, activeConversation?.assignedUserId),
    [users, activeConversation?.assignedUserId],
  );

  const canAssignNow =
    vis.mostrarResponsavel && Boolean(activeConversation) && podeAssumir(activeConversation?.assignedUserId);
  const canReleaseNow =
    vis.mostrarResponsavel &&
    Boolean(activeConversation) &&
    podeSoltar(activeConversation?.assignedUserId, currentUserId, currentUserRole);
  const canTransferNow =
    vis.mostrarResponsavel &&
    Boolean(activeConversation) &&
    transferTargets.length > 0 &&
    podeTransferirConversa(activeConversation?.assignedUserId, currentUserId, currentUserRole);
  const canEditSituation = Boolean(
    activeConversation &&
      podeAlterarSituacao(activeConversation.assignedUserId, currentUserId, currentUserRole, vis.mostrarResponsavel),
  );

  if (listState.forbidden) {
    return (
      <div className="gfb-inbox">
        <div className="glass-panel gfb-inbox__state">
          <div className="gfb-inbox__state-title">Sem permissão</div>
          <div>Você não tem acesso às conversas deste cliente. Peça acesso ao dono da conta.</div>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      className="gfb-inbox"
      data-layout-breakpoint={LARGURA_LADO_A_LADO}
      data-celular={celular31b ? '1' : undefined}
      data-teclado={celular31b && tecladoAberto(tecladoPx) ? '1' : undefined}
    >
      {celular31b && (
        <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {anuncio}
        </div>
      )}
      {chat.returnToInfo && (
        <div className="gfb-inbox__crm-bar">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)' }}>
            <MessageSquare size={16} aria-hidden="true" color="var(--accent-green)" />
            Conversando via CRM com <strong>{activeConversation?.contactName || 'contato'}</strong>
          </span>
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              const info = chat.returnToInfo;
              chat.setReturnToInfo(null);
              if (info) onNavigateToCrmLead?.(info.leadId, info.crmSubTab);
            }}
          >
            <ArrowLeft size={14} aria-hidden="true" /> Voltar para o lead no CRM
          </Button>
        </div>
      )}

      <div className="gfb-inbox__shell" data-mode={mode}>
        <section className="gfb-inbox__list" aria-label="Lista de conversas">
          <div className="gfb-inbox__list-head">
            <div className="gfb-inbox__ajuda-linha">
              <AjudaPapel tela="lista" />
            </div>
            <div className="gfb-inbox__search-wrap">
              <Search size={16} aria-hidden="true" className="gfb-inbox__search-icon" />
              <label htmlFor="inbox-search" className="sr-only">
                Buscar conversa ou telefone
              </label>
              <input
                id="inbox-search"
                type="search"
                className="gfb-inbox__search"
                placeholder="Buscar conversa ou telefone"
                value={chat.chatSearch}
                onChange={(e) => chat.setChatSearch(e.target.value)}
              />
            </div>

            <div className="gfb-inbox__filters" role="group" aria-label="Filtros da lista">
              <button
                type="button"
                className="gfb-inbox__chip"
                aria-pressed={effectiveFilter === 'ALL'}
                onClick={() => setFilter('ALL')}
              >
                Todas ({counts.total})
              </button>
              {vis.mostrarResponsavel && (
                <>
                  <button
                    type="button"
                    className="gfb-inbox__chip"
                    aria-pressed={effectiveFilter === 'MINE'}
                    onClick={() => setFilter('MINE')}
                  >
                    Minhas ({counts.minhas})
                  </button>
                  <button
                    type="button"
                    className="gfb-inbox__chip"
                    aria-pressed={effectiveFilter === 'UNASSIGNED'}
                    onClick={() => setFilter('UNASSIGNED')}
                  >
                    Sem responsável ({counts.semResponsavel})
                  </button>
                </>
              )}
              <button
                type="button"
                className="gfb-inbox__chip"
                aria-pressed={effectiveFilter === 'UNREAD'}
                onClick={() => setFilter('UNREAD')}
              >
                Não lidas ({counts.naoLidas})
              </button>
            </div>

            {vis.mostrarSituacao && (
              <div>
                <label htmlFor="inbox-situation-filter" className="sr-only">
                  Filtrar por situação
                </label>
                <select
                  id="inbox-situation-filter"
                  className="gfb-inbox__select"
                  style={{ width: '100%' }}
                  value={effectiveSituationFilter}
                  onChange={(e) => {
                    const val = e.target.value;
                    setSituationFilter(val === 'ALL' ? 'ALL' : ehSituacaoValida(val) ? val : 'ALL');
                  }}
                >
                  <option value="ALL">Todas as situações</option>
                  {SITUACOES.map((s) => (
                    <option key={s} value={s}>
                      {ROTULO_SITUACAO[s]}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <div className="gfb-inbox__items">
            {listState.loading && conversations.length === 0 ? (
              <div className="gfb-inbox__state" role="status" aria-live="polite">
                Carregando conversas
              </div>
            ) : listState.error && conversations.length === 0 ? (
              <div className="gfb-inbox__state gfb-inbox__state--error" role="alert">
                <div>Não deu para carregar as conversas. Tente de novo.</div>
                <Button type="button" variant="secondary" onClick={() => reloadInboxList()}>
                  Tentar de novo
                </Button>
              </div>
            ) : visibleConversations.length === 0 ? (
              <div className="gfb-inbox__state">
                {conversations.length === 0
                  ? 'Nenhuma conversa ainda. Elas aparecem quando um número conectado receber mensagem.'
                  : 'Nada encontrado com esse filtro.'}
              </div>
            ) : (
              visibleConversations.map((conv) => {
                const isSelected = conv.id === activeConversation?.id;
                const sitLabel = vis.mostrarSituacao ? rotuloSituacao(conv.situation) : null;
                const respLabel = vis.mostrarResponsavel
                  ? nomeResponsavel(conv.assignedUserId, currentUserId, userNames)
                  : null;
                const unread = Number(conv.unreadCount) || 0;
                return (
                  <button
                    key={conv.id}
                    ref={(el) => {
                      if (el) rowRefs.current.set(conv.id, el);
                      else rowRefs.current.delete(conv.id);
                    }}
                    type="button"
                    className="gfb-inbox__row"
                    aria-current={isSelected ? 'true' : undefined}
                    onClick={() => handleSelectConversation(conv.id)}
                  >
                    <span className="gfb-inbox__row-top">
                      <span className="gfb-inbox__row-name">{conv.contactName || 'Contato'}</span>
                      <span className="gfb-inbox__row-time">{conv.lastMessageTime || ''}</span>
                    </span>
                    <span className="gfb-inbox__row-preview">{conv.lastMessage || ''}</span>
                    <span className="gfb-inbox__row-meta">
                      <span className="badge">{rotuloCanal(conv)}</span>
                      {sitLabel && <span className={classeSituacao(conv.situation)}>{sitLabel}</span>}
                      {respLabel && <span className="badge">{respLabel}</span>}
                      {unread > 0 && (
                        <span className="gfb-inbox__unread">
                          {unread}
                          <span className="sr-only"> não lidas</span>
                        </span>
                      )}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </section>

        <section className="gfb-inbox__chat" aria-label="Conversa aberta">
          {activeConversation ? (
            <>
              <header className="gfb-inbox__chat-head">
                <div className="gfb-inbox__chat-head-top">
                  <div className="gfb-inbox__chat-title-group">
                    {mode === 'conversa' && (
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={handleBackToList}
                        aria-label={celular31b ? 'Voltar para a lista de conversas' : undefined}
                      >
                        <ArrowLeft size={16} aria-hidden="true" /> Voltar
                      </Button>
                    )}
                    <div style={{ minWidth: 0 }}>
                      <div
                        className="gfb-inbox__chat-contact"
                        ref={chatTitleRef}
                        tabIndex={celular31b ? -1 : undefined}
                      >
                        {activeConversation.contactName || 'Contato'}
                      </div>
                      <div className="gfb-inbox__chat-sub">
                        <span>{activeConversation.contactPhone || activeConversation.phone || ''}</span>
                        <span className="badge">{rotuloCanal(activeConversation)}</span>
                        <span>Número: {formatarNumero(activeConversation.chipKey, instances)}</span>
                        {vis.mostrarResponsavel && (
                          <span>
                            Responsável:{' '}
                            <strong style={{ color: 'var(--text-main)' }}>
                              {nomeResponsavel(activeConversation.assignedUserId, currentUserId, userNames)}
                            </strong>
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="gfb-inbox__actions">
                    {canAssignNow && (
                      <Button
                        type="button"
                        variant="primary"
                        loading={busyAction === 'assign'}
                        onClick={handleAssign}
                      >
                        <UserCheck size={16} aria-hidden="true" /> Assumir
                      </Button>
                    )}
                    {canReleaseNow && (
                      <Button
                        type="button"
                        variant="secondary"
                        loading={busyAction === 'release'}
                        onClick={handleRelease}
                      >
                        <UserMinus size={16} aria-hidden="true" /> Soltar
                      </Button>
                    )}
                    {canTransferNow && (
                      <Button
                        ref={transferBtnRef}
                        type="button"
                        variant="secondary"
                        aria-expanded={transferOpen}
                        onClick={() => setTransferOpen((v) => !v)}
                      >
                        <ArrowRightLeft size={16} aria-hidden="true" /> Transferir
                      </Button>
                    )}
                    {vis.mostrarSituacao && (
                      <>
                        <label htmlFor="inbox-situation-select" className="sr-only">
                          Situação da conversa
                        </label>
                        <select
                          id="inbox-situation-select"
                          className="gfb-inbox__select"
                          aria-label="Situação da conversa"
                          aria-describedby={!canEditSituation ? 'inbox-situation-hint' : undefined}
                          value={valorSeletorSituacao(activeConversation.situation)}
                          disabled={!canEditSituation || busyAction === 'situation'}
                          onChange={(e) => handleChangeSituation(e.target.value)}
                        >
                          {!ehSituacaoValida(activeConversation.situation) && (
                            <option value="">Sem situação</option>
                          )}
                          {SITUACOES.map((s: SituacaoConversa) => (
                            <option key={s} value={s}>
                              {ROTULO_SITUACAO[s]}
                            </option>
                          ))}
                        </select>
                        <Button
                          ref={notesBtnRef}
                          type="button"
                          variant="secondary"
                          aria-expanded={notesOpen}
                          onClick={() => setNotesOpen((v) => !v)}
                        >
                          <StickyNote size={16} aria-hidden="true" /> Notas ({notes.length})
                        </Button>
                      </>
                    )}
                    <Button type="button" variant="secondary" onClick={() => setLeadDrawerOpen(true)}>
                      <UserRound size={16} aria-hidden="true" /> Dados do lead
                    </Button>
                  </div>
                </div>

                {vis.mostrarSituacao && !canEditSituation && (
                  <span id="inbox-situation-hint" className="gfb-inbox__hint">
                    {TEXTO_SITUACAO_BLOQUEADA}
                  </span>
                )}

                {transferOpen && canTransferNow && (
                  <div
                    className="gfb-inbox__transfer-bar"
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.stopPropagation();
                        setTransferOpen(false);
                        transferBtnRef.current?.focus();
                      }
                    }}
                  >
                    <label htmlFor="inbox-transfer-select" style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' }}>
                      Transferir para
                    </label>
                    <select
                      ref={transferSelectRef}
                      id="inbox-transfer-select"
                      className="gfb-inbox__select"
                      value={transferTargetId}
                      onChange={(e) => setTransferTargetId(e.target.value)}
                    >
                      <option value="">Escolha uma pessoa</option>
                      {transferTargets.map((target) => (
                        <option key={target.id} value={target.id}>
                          {target.name}
                        </option>
                      ))}
                    </select>
                    <Button
                      type="button"
                      variant="primary"
                      disabled={!transferTargetId}
                      loading={busyAction === 'transfer'}
                      onClick={handleConfirmTransfer}
                    >
                      Confirmar transferência
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => {
                        setTransferOpen(false);
                        transferBtnRef.current?.focus();
                      }}
                    >
                      Cancelar
                    </Button>
                  </div>
                )}
                <div className="gfb-inbox__ajuda-linha">
                  <AjudaPapel tela="conversa" />
                </div>
              </header>

              {activeNotice && (
                <div
                  role={activeNotice.isError ? 'alert' : 'status'}
                  aria-live="polite"
                  className={`gfb-inbox__status ${activeNotice.isError ? 'gfb-inbox__status--error' : ''}`}
                >
                  {activeNotice.text}
                </div>
              )}

              {erroJanela && <FaixaErroJanela texto={TEXTO_ERRO_JANELA} onTentar={() => setTentativaJanela((n) => n + 1)} />}
              {oficial31c && !erroJanela && <FaixaJanela janela={janelaCalc} agora={agora} />}

              <div role="log" aria-label="Mensagens da conversa" className="gfb-inbox__messages">
                {displayedMessages.length === 0 ? (
                  <div className="gfb-inbox__state">Nenhuma mensagem nesta conversa ainda.</div>
                ) : (
                  displayedMessages.map((msg) => {
                    // 6.8/2: a resposta da IA aprovada também é nossa (lado da empresa), com o rótulo dela.
                    const isIa = msg.sender === 'AI';
                    const isAgent = msg.sender === 'AGENT' || isIa;
                    const statusText = isAgent ? rotuloStatusMensagem(msg.status) : '';
                    const tickKind = isAgent ? iconeStatusMensagem(msg.status) : 'none';
                    const isConfirmed = tickKind !== 'none';
                    return (
                      <div
                        key={msg.id}
                        className={`gfb-inbox__bubble ${isAgent ? 'gfb-inbox__bubble--agent' : 'gfb-inbox__bubble--contact'}`}
                        style={isAgent ? { background: AGENT_BUBBLE_BG, color: AGENT_BUBBLE_TEXT } : undefined}
                      >
                        {isIa && <div className="gfb-inbox__bubble-meta"><span>Resposta da IA aprovada</span></div>}
                        <div>{msg.text}</div>
                        <div className="gfb-inbox__bubble-meta">
                          <span>{msg.time}</span>
                          {isAgent && statusText && (
                            <>
                              {tickKind === 'check' && <Check size={14} aria-hidden="true" />}
                              {tickKind === 'check_double' && <CheckCheck size={14} aria-hidden="true" />}
                              <span>{statusText}</span>
                            </>
                          )}
                        </div>
                        {isAgent && msg.statusReason && !isConfirmed && (
                          <div className="gfb-inbox__bubble-reason">{msg.statusReason}</div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>

              {vis.mostrarNotas && notesOpen && (
                <InboxNotesPanel
                  notes={notes}
                  loading={notesLoading}
                  saving={noteSaving}
                  onCreateNote={handleCreateNote}
                  onClose={() => {
                    setNotesOpen(false);
                    notesBtnRef.current?.focus();
                  }}
                />
              )}

              {avisoResp && (
                <div className="gfb-inbox__conflict" role="status" aria-live="polite">
                  {avisoResp}
                </div>
              )}
              {iaLigada && (
                <SugestaoIa key={activeConversation.id} clientId={clientId} conversationId={activeConversation.id} onEnviada={recarregarAposIa} />
              )}
              <form className="gfb-inbox__composer" onSubmit={handleSend}>
                <label htmlFor="inbox-message-input" className="sr-only">
                  Escreva a mensagem
                </label>
                <input
                  id="inbox-message-input"
                  type="text"
                  className="gfb-inbox__composer-input"
                  placeholder={janelaSemResposta ? 'Conferindo a janela de 24 horas' : textoBloqueado ? 'Texto livre encerrado: escolha um modelo aprovado' : 'Escreva a mensagem'}
                  value={chat.messageInput}
                  disabled={textoBloqueado}
                  onChange={(e) => chat.setMessageInput(e.target.value)}
                />
                <Button type="submit" variant="primary" aria-label="Enviar mensagem" disabled={textoBloqueado}>
                  <Send size={16} aria-hidden="true" /> Enviar
                </Button>
              </form>
              {textoBloqueado && oficial31c && janelaDados && (
                <EscolhaModelo
                  modelos={janelaDados.templates}
                  escolhida={modeloEscolhido}
                  valores={valoresModelo}
                  enviando={enviandoModelo}
                  erro={erroModelo}
                  onEscolher={handleEscolherModelo}
                  onValor={(i, v) => setValoresModelo((prev) => prev.map((x, j) => (j === i ? v : x)))}
                  onEnviar={handleEnviarModelo}
                />
              )}
            </>
          ) : (
            <div className="gfb-inbox__state">
              <MessageSquare size={20} aria-hidden="true" color="var(--text-dim)" />
              <div className="gfb-inbox__state-title">Nenhuma conversa selecionada</div>
              <div>Selecione uma conversa na lista ou inicie um atendimento pelo CRM.</div>
            </div>
          )}
        </section>
      </div>

      <LeadDrawer
        open={leadDrawerOpen}
        onClose={() => setLeadDrawerOpen(false)}
        conversation={activeConversation}
        linkedLead={linkedLead}
        allLeads={allLeads}
        onLinkLead={handleLinkLead}
        onNavigateToCrmLead={onNavigateToCrmLead}
      />
    </div>
  );
}
