import { Component, memo, useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import {
  ArrowLeft, Copy, Eye, FolderOpen, GripVertical, Minus, Plus, Redo2, Save, Settings2, Trash2, Undo2, X, BookmarkPlus, Info,
} from 'lucide-react';
import { Button } from '../../ui/Button';
import { toast } from '../../ui/Toast';
import { confirmDialog, promptDialog } from '../../ui/ConfirmDialog';
import { DialogBehavior } from '../../ui/DialogBehavior';
import { Modal } from '../../organic/ui/Modal';
import ReportView, { ReportBlockView } from '../view/ReportView';
import { SECOES, type ReportBlock, type ReportConfig, type ReportLayout, type ReportPayload, type ReportTemplate, type SecaoKey } from '../report.types';
import { monthOptions } from '../reportModel';
import {
  atualizarBloco, criarHistorico, desfazer, duplicarBloco, indexOf, inserirBloco, layoutPadrao, layoutsIguais, layoutVazio,
  MAX_BLOCOS, moverBloco, moverPor, novoId, redimensionarBloco, refazer, registrar, reiniciar, removerBloco, validarLayout,
  type Historico,
} from './layoutOps';
import { construirCatalogo, catalogoEstatico, rotuloDoBloco, type ItemCatalogo } from './catalog';
import { calcularAlvo, larguraPorArraste, type Alvo } from './dnd';
import {
  ApiError, atualizarModelo, carregarConfig, carregarModelo, carregarPayload, criarModelo, excluirModelo, listarClientes,
  listarModelos, salvarLayoutCliente, thumbUrlDe, type ClienteOpcao,
} from './api';
import { CatalogPanel } from './CatalogPanel';
import { BlockProps, LayoutProps } from './PropsPanel';
import './builder.css';

// ---------- utilidades ----------

function useMedia(query: string): boolean {
  const subscribe = useCallback((cb: () => void) => {
    const m = window.matchMedia(query);
    m.addEventListener('change', cb);
    return () => m.removeEventListener('change', cb);
  }, [query]);
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches, () => false);
}

const msgErro = (e: unknown, padrao: string) => (e instanceof ApiError || e instanceof Error ? e.message || padrao : padrao);

/** Isola erro de render de um bloco (dados inesperados) para não derrubar o construtor. */
class BlocoSeguro extends Component<{ chave: string; children: ReactNode }, { erro: boolean }> {
  state = { erro: false };
  static getDerivedStateFromError() {
    return { erro: true };
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Bloco do relatório falhou ao renderizar:', error, info);
  }
  componentDidUpdate(prev: { chave: string }) {
    if (prev.chave !== this.props.chave && this.state.erro) this.setState({ erro: false });
  }
  render() {
    if (this.state.erro) return <p className="rb-hint" style={{ color: 'var(--accent-amber)' }}>Não foi possível mostrar este bloco com os dados do mês.</p>;
    return this.props.children;
  }
}

type RenderNote = (secao: SecaoKey | 'geral') => ReactNode;

/** Conteúdo do bloco: dados reais via ReportBlockView quando há prévia; senão um resumo do que o bloco mostra. */
const ConteudoBloco = memo(function ConteudoBloco(p: {
  bloco: ReportBlock;
  payload: ReportPayload | null;
  thumbUrl: (k: string) => string;
  renderNote: RenderNote;
}) {
  if (!p.payload) {
    const b = p.bloco;
    return (
      <div className="rb-placeholder">
        <strong>{b.tipo === 'titulo' ? b.texto || 'Título' : rotuloDoBloco({ ...b, titulo: undefined })}</strong>
        {b.tipo === 'texto' ? <p>{b.texto}</p> : b.tipo !== 'titulo' && <p>Escolha um cliente no topo para ver com dados reais.</p>}
      </div>
    );
  }
  return (
    <BlocoSeguro chave={`${JSON.stringify(p.bloco)}:${p.payload.mes}:${p.payload.cliente.id}`}>
      {/* mesmo escopo de estilo do ReportView (.rv-root/.organic/.traffic): sem ele os cards saem sem formatação */}
      <div className="organic traffic rv-root rb-rv-embed">
        <ReportBlockView block={p.bloco} payload={p.payload} thumbUrl={p.thumbUrl} renderNote={p.renderNote} />
      </div>
    </BlocoSeguro>
  );
});

type Origem = { tipo: 'catalogo'; item: ItemCatalogo } | { tipo: 'bloco'; id: string };
interface ArrasteVivo { origem: Origem; rotulo: string; x0: number; y0: number; ativo: boolean; x: number; y: number; alvo: Alvo | null; sobre: boolean }

type Carga = { estado: 'carregando' } | { estado: 'erro'; mensagem: string } | { estado: 'ok' };

// ---------- componente ----------

/**
 * Construtor de relatórios (arrastar e soltar), em tela cheia.
 * - mode="cliente": edita o layout do relatório do cliente (GET/PUT /api/reports/:clientId/config), com
 *   "Salvar como modelo" e "Carregar modelo".
 * - mode="modelo": edita um modelo da organização (templateId; null = novo), com prévia em qualquer cliente.
 * Prévia com dados reais: GET /api/reports/:clientId/:mes/completo. `mes` (opcional) = mês inicial da prévia (o da aba).
 */
export default function ReportBuilder(props: { mode: 'cliente' | 'modelo'; clientId?: string; templateId?: string | null; mes?: string; onClose: () => void }): React.JSX.Element {
  const { mode, clientId, onClose } = props;
  const estreito = useMedia('(max-width: 900px)');
  const months = useMemo(() => monthOptions(), []);
  const dicaId = useId();

  // --- estado do layout ---
  const [carga, setCarga] = useState<Carga>({ estado: 'carregando' });
  const [recarregar, setRecarregar] = useState(0);
  const [hist, setHist] = useState<Historico<ReportLayout>>(() => criarHistorico(layoutVazio()));
  const layout = hist.presente;
  const [salvo, setSalvo] = useState<ReportLayout | null>(null);
  const [config, setConfig] = useState<ReportConfig | null>(null);
  const [usaPadrao, setUsaPadrao] = useState(false); // cliente ainda sem layout salvo
  const [modeloId, setModeloId] = useState<string | null>(props.templateId ?? null);
  const [nome, setNome] = useState('');
  const [descricao, setDescricao] = useState('');
  const [metaSalva, setMetaSalva] = useState({ nome: '', descricao: '' });
  const [salvando, setSalvando] = useState<null | 'salvar' | 'modelo' | 'excluir'>(null);
  const nomeRef = useRef<HTMLInputElement>(null);

  // --- prévia ---
  // Abre no mês que a aba está mostrando (props.mes); sem ele (modelos), no último mês fechado
  const [mes, setMes] = useState(() =>
    props.mes && months.some((m) => m.value === props.mes) ? props.mes : (months[1]?.value ?? months[0].value),
  );
  const [clientes, setClientes] = useState<ClienteOpcao[] | null>(null);
  const [previaCliente, setPreviaCliente] = useState<string>(clientId ?? '');
  const [payload, setPayload] = useState<ReportPayload | null>(null);
  const [payloadEstado, setPayloadEstado] = useState<string | null>(null);
  const [previaAberta, setPreviaAberta] = useState(false);

  // --- interface ---
  const [selId, setSelId] = useState<string | null>(null);
  const [catAberto, setCatAberto] = useState(false);
  const [painelAberto, setPainelAberto] = useState(false);
  const [incluirSemDados, setIncluirSemDados] = useState(false);
  const [modelosAberto, setModelosAberto] = useState(false);
  const [anuncio, setAnuncio] = useState('');
  const anunciar = useCallback((t: string) => setAnuncio((a) => (a === t ? t + '​' : t)), []);

  // ---------- carregamento ----------
  useEffect(() => {
    const ctrl = new AbortController();
    setCarga({ estado: 'carregando' });
    (async () => {
      try {
        if (mode === 'cliente') {
          if (!clientId) throw new Error('Cliente não informado.');
          const c = await carregarConfig(clientId, ctrl.signal);
          const salvoL = c.layout && Array.isArray(c.layout.blocos) ? c.layout : null;
          const inicial = salvoL ?? layoutPadrao(c.secoes_visiveis?.length ? c.secoes_visiveis : SECOES);
          setConfig(c);
          setUsaPadrao(!salvoL);
          setHist(reiniciar(inicial));
          setSalvo(inicial);
        } else {
          if (props.templateId) {
            const t = await carregarModelo(props.templateId, ctrl.signal);
            if (!t) throw new Error('Modelo não encontrado. Ele pode ter sido excluído.');
            setModeloId(t.id);
            setNome(t.nome);
            setDescricao(t.descricao ?? '');
            setMetaSalva({ nome: t.nome, descricao: t.descricao ?? '' });
            setHist(reiniciar(t.layout));
            setSalvo(t.layout);
          } else {
            setHist(reiniciar(layoutVazio()));
            setSalvo(layoutVazio());
          }
        }
        setCarga({ estado: 'ok' });
      } catch (e) {
        if ((e as Error)?.name === 'AbortError') return;
        setCarga({ estado: 'erro', mensagem: msgErro(e, 'Não foi possível carregar o layout.') });
      }
    })();
    return () => ctrl.abort();
  }, [mode, clientId, props.templateId, recarregar]);

  // Clientes para a prévia (modo modelo)
  useEffect(() => {
    if (mode !== 'modelo') return;
    const ctrl = new AbortController();
    listarClientes(ctrl.signal)
      .then((l) => {
        setClientes(l);
        setPreviaCliente((atual) => atual || l[0]?.id || '');
      })
      .catch((e) => {
        if ((e as Error)?.name !== 'AbortError') setClientes([]);
      });
    return () => ctrl.abort();
  }, [mode]);

  // Payload da prévia
  useEffect(() => {
    if (!previaCliente) {
      setPayload(null);
      setPayloadEstado(mode === 'modelo' ? 'Sem cliente na prévia: o catálogo mostra todos os blocos possíveis.' : null);
      return;
    }
    const ctrl = new AbortController();
    setPayloadEstado('Carregando os dados do mês…');
    carregarPayload(previaCliente, mes, ctrl.signal)
      .then((p) => {
        setPayload(p);
        setPayloadEstado(null);
      })
      .catch((e) => {
        if ((e as Error)?.name === 'AbortError') return;
        setPayload(null);
        setPayloadEstado(`Prévia indisponível: ${msgErro(e, 'erro ao carregar os dados')}. O catálogo mostra todos os blocos possíveis.`);
      });
    return () => ctrl.abort();
  }, [previaCliente, mes, mode]);

  // ---------- derivados ----------
  const catalogo = useMemo(() => construirCatalogo(payload, { incluirSemDados }), [payload, incluirSemDados]);
  const todosItens = useMemo(() => {
    // Para trocar a fonte de um bloco no painel: o que o payload tem + a lista estática (sem duplicar)
    const base = construirCatalogo(payload, { incluirSemDados: true });
    const ja = new Set(base.map((i) => i.chave));
    return [...base, ...catalogoEstatico().filter((i) => !ja.has(i.chave))];
  }, [payload]);
  const erros = useMemo(() => validarLayout(layout), [layout]);
  const idsComErro = useMemo(() => new Set(erros.map((e) => e.id).filter(Boolean) as string[]), [erros]);
  const metaMudou = mode === 'modelo' && (nome !== metaSalva.nome || descricao !== metaSalva.descricao);
  const sujo = carga.estado === 'ok' && (!layoutsIguais(layout, salvo) || metaMudou);
  const sel = selId ? layout.blocos.find((b) => b.id === selId) ?? null : null;
  const selIndex = sel ? indexOf(layout, sel.id) : -1;
  const thumbUrl = useMemo(() => thumbUrlDe(previaCliente || 'sem-cliente'), [previaCliente]);
  const nomeCliente = payload?.cliente.nome ?? clientes?.find((c) => c.id === previaCliente)?.nome ?? '';

  const renderNoteEdicao = useCallback<RenderNote>((secao) => {
    const n = payload?.notas?.[secao];
    return n?.texto ? <div className="rb-note">{n.texto}</div> : <div className="rb-note rb-note--vazia">O comentário do analista deste mês aparece aqui.</div>;
  }, [payload]);
  const renderNotePrevia = useCallback<RenderNote>((secao) => {
    const n = payload?.notas?.[secao];
    return n?.texto ? <div className="rb-note">{n.texto}</div> : null;
  }, [payload]);

  // ---------- operações (todas passam pelo histórico) ----------
  const mudar = useCallback((fn: (l: ReportLayout) => ReportLayout, chave: string | null = null) => {
    setHist((h) => registrar(h, fn(h.presente), chave));
  }, []);
  const focoPendente = useRef<string | null>(null);
  const [focoTick, setFocoTick] = useState(0);
  const focar = (id: string | null) => { focoPendente.current = id; setFocoTick((n) => n + 1); };
  useEffect(() => {
    const id = focoPendente.current;
    if (!id) return;
    focoPendente.current = null;
    const el = document.querySelector<HTMLElement>(`[data-bloco-id="${CSS.escape(id)}"]`);
    el?.focus({ preventScroll: false });
    el?.scrollIntoView({ block: 'nearest' });
  }, [layout, focoTick]);

  const adicionar = (item: ItemCatalogo, index?: number) => {
    if (layout.blocos.length >= MAX_BLOCOS) {
      toast.error(`O relatório pode ter no máximo ${MAX_BLOCOS} blocos.`);
      return;
    }
    const i = index ?? (selIndex >= 0 ? selIndex + 1 : layout.blocos.length);
    const id = novoId();
    mudar((l) => inserirBloco(l, item.bloco, i, () => id).layout);
    setSelId(id);
    focar(id);
    setCatAberto(false);
    anunciar(`${item.rotulo} adicionado na posição ${Math.min(i, layout.blocos.length) + 1} de ${layout.blocos.length + 1}.`);
  };

  const moverPara = (id: string, index: number) => {
    const novo = moverBloco(layout, id, index);
    if (novo === layout) return;
    mudar(() => novo);
    const pos = indexOf(novo, id);
    const b = novo.blocos[pos];
    setSelId(id);
    focar(id);
    anunciar(`${rotuloDoBloco(b, payload)} movido para a posição ${pos + 1} de ${novo.blocos.length}.`);
  };

  const mover = (id: string, delta: number) => {
    const novo = moverPor(layout, id, delta);
    if (novo === layout) {
      anunciar(delta < 0 ? 'O bloco já é o primeiro.' : 'O bloco já é o último.');
      return;
    }
    mudar(() => novo);
    const pos = indexOf(novo, id);
    focar(id);
    anunciar(`${rotuloDoBloco(novo.blocos[pos], payload)} movido para a posição ${pos + 1} de ${novo.blocos.length}.`);
  };

  const redimensionar = (id: string, largura: number) => {
    const novo = redimensionarBloco(layout, id, largura);
    if (novo === layout) return;
    mudar(() => novo);
    const b = novo.blocos[indexOf(novo, id)];
    anunciar(`${rotuloDoBloco(b, payload)}: largura ${b.largura} de 4 colunas.`);
  };

  const duplicar = (id: string) => {
    if (layout.blocos.length >= MAX_BLOCOS) {
      toast.error(`O relatório pode ter no máximo ${MAX_BLOCOS} blocos.`);
      return;
    }
    const nid = novoId();
    const r = duplicarBloco(layout, id, () => nid);
    if (!r.id) return;
    mudar(() => r.layout);
    setSelId(r.id);
    focar(r.id);
    anunciar(`Bloco duplicado na posição ${indexOf(r.layout, r.id) + 1} de ${r.layout.blocos.length}.`);
  };

  const remover = (id: string) => {
    const i = indexOf(layout, id);
    if (i < 0) return;
    const b = layout.blocos[i];
    const novo = removerBloco(layout, id);
    mudar(() => novo);
    const vizinho = novo.blocos[Math.min(i, novo.blocos.length - 1)]?.id ?? null;
    setSelId(vizinho);
    focar(vizinho);
    if (estreito) setPainelAberto(false);
    anunciar(`${rotuloDoBloco(b, payload)} removido. Ctrl+Z desfaz.`);
  };

  const editar = (id: string, patch: Partial<Pick<ReportBlock, 'titulo' | 'texto' | 'ref' | 'largura'>>, chave: string | null) => {
    if (patch.largura !== undefined) { redimensionar(id, patch.largura); return; }
    mudar((l) => atualizarBloco(l, id, patch), chave);
  };

  const undo = () => {
    if (hist.passado.length === 0) return;
    setHist(desfazer);
    anunciar('Alteração desfeita.');
  };
  const redo = () => {
    if (hist.futuro.length === 0) return;
    setHist(refazer);
    anunciar('Alteração refeita.');
  };

  const restaurarPadrao = async () => {
    if (layout.blocos.length > 0 && !(await confirmDialog({ title: 'Recomeçar do relatório padrão?', message: 'O layout atual é trocado pelas seções padrão. Dá para desfazer com Ctrl+Z.', confirmLabel: 'Recomeçar' }))) return;
    mudar(() => layoutPadrao(config?.secoes_visiveis?.length ? config.secoes_visiveis : SECOES));
    setSelId(null);
    anunciar('Layout trocado pelo relatório padrão.');
  };

  // ---------- atalhos globais e saída ----------
  const atalhosRef = useRef({ undo, redo });
  atalhosRef.current = { undo, redo };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      if (k !== 'z' && k !== 'y') return;
      const t = e.target as HTMLElement | null;
      if (t && (t.closest('input, textarea, select, [contenteditable="true"]'))) return; // desfazer nativo do campo
      if (document.querySelector('.o-modal-root')) return;
      e.preventDefault();
      if (k === 'y' || e.shiftKey) atalhosRef.current.redo();
      else atalhosRef.current.undo();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!sujo) return;
    const onBefore = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', onBefore);
    return () => window.removeEventListener('beforeunload', onBefore);
  }, [sujo]);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prev; };
  }, []);

  const fechar = async () => {
    if (sujo && !(await confirmDialog({ title: 'Sair sem salvar?', message: 'As alterações feitas neste layout serão perdidas.', confirmLabel: 'Sair sem salvar', cancelLabel: 'Continuar editando', tone: 'danger' }))) return;
    onClose();
  };

  // ---------- salvar ----------
  const salvar = async () => {
    if (erros.length > 0) {
      toast.error(`Não foi possível salvar: ${erros[0].mensagem}`);
      if (erros[0].id) { setSelId(erros[0].id); focar(erros[0].id); }
      return;
    }
    if (mode === 'modelo' && !nome.trim()) {
      toast.error('Informe o nome do modelo.');
      setSelId(null);
      if (estreito) setPainelAberto(true);
      requestAnimationFrame(() => nomeRef.current?.focus());
      return;
    }
    setSalvando('salvar');
    try {
      if (mode === 'cliente') {
        if (!clientId || !config) return;
        const c = await salvarLayoutCliente(clientId, config, layout);
        setConfig(c);
        setSalvo(layout);
        setUsaPadrao(false);
        toast.success('Layout do relatório salvo.');
      } else {
        const dados = { nome: nome.trim(), descricao: descricao.trim() || null, layout };
        const t = modeloId ? await atualizarModelo(modeloId, dados) : await criarModelo(dados);
        setModeloId(t.id);
        setNome(dados.nome);
        setDescricao(dados.descricao ?? '');
        setMetaSalva({ nome: dados.nome, descricao: dados.descricao ?? '' });
        setSalvo(layout);
        toast.success(modeloId ? 'Modelo salvo.' : 'Modelo criado e salvo.');
      }
    } catch (e) {
      toast.error(msgErro(e, 'Não foi possível salvar.'));
    } finally {
      setSalvando(null);
    }
  };

  const salvarComoModelo = async () => {
    if (erros.length > 0) { toast.error(`Não foi possível salvar: ${erros[0].mensagem}`); return; }
    const n = await promptDialog({ title: 'Salvar como modelo', label: 'Nome do modelo', message: 'O layout atual vira um modelo que pode ser aplicado a outros clientes.', required: true, confirmLabel: 'Salvar modelo' });
    if (!n) return;
    setSalvando('modelo');
    try {
      await criarModelo({ nome: n.slice(0, 120), descricao: null, layout });
      toast.success(`Modelo “${n}” salvo.`);
    } catch (e) {
      toast.error(msgErro(e, 'Não foi possível salvar o modelo.'));
    } finally {
      setSalvando(null);
    }
  };

  const aplicarModelo = async (t: ReportTemplate) => {
    if (layout.blocos.length > 0 && !(await confirmDialog({ title: `Usar o modelo “${t.nome}”?`, message: 'O layout atual é substituído pelo do modelo. Nada é salvo até você clicar em Salvar, e dá para desfazer com Ctrl+Z.', confirmLabel: 'Usar modelo' }))) return;
    mudar(() => t.layout);
    setModelosAberto(false);
    setSelId(null);
    anunciar(`Modelo ${t.nome} aplicado com ${t.layout.blocos.length} blocos.`);
  };

  const excluir = async () => {
    if (!modeloId) return;
    if (!(await confirmDialog({ title: 'Excluir modelo?', message: `O modelo “${metaSalva.nome || nome}” deixa de existir. Os clientes que já usam um layout copiado dele não mudam.`, tone: 'danger', confirmLabel: 'Excluir modelo' }))) return;
    setSalvando('excluir');
    try {
      await excluirModelo(modeloId);
      toast.success('Modelo excluído.');
      onClose();
    } catch (e) {
      toast.error(msgErro(e, 'Não foi possível excluir o modelo.'));
      setSalvando(null);
    }
  };

  // ---------- arrastar e soltar (Pointer Events: mouse, caneta e toque) ----------
  const scrollRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const arrasteRef = useRef<ArrasteVivo | null>(null);
  const [arraste, setArraste] = useState<ArrasteVivo | null>(null);
  const [redim, setRedim] = useState<{ id: string; largura: 1 | 2 | 3 | 4 } | null>(null);
  const acoesRef = useRef({ adicionar, moverPara, redimensionar, estreito });
  acoesRef.current = { adicionar, moverPara, redimensionar, estreito };

  const medirAlvo = (x: number, y: number): { alvo: Alvo | null; sobre: boolean } => {
    const sc = scrollRef.current;
    const grid = gridRef.current;
    if (!sc || !grid) return { alvo: null, sobre: false };
    const r = sc.getBoundingClientRect();
    const sobre = x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    if (!sobre) return { alvo: null, sobre: false };
    const blocos = Array.from(grid.querySelectorAll<HTMLElement>('[data-bloco-id]')).map((el) => ({ id: el.dataset.blocoId as string, rect: el.getBoundingClientRect() }));
    return { alvo: calcularAlvo(blocos, x, y, acoesRef.current.estreito), sobre };
  };

  const iniciarArraste = (e: React.PointerEvent, origem: Origem, rotulo: string) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (arrasteRef.current) return;
    if (e.pointerType !== 'mouse') e.preventDefault();
    arrasteRef.current = { origem, rotulo, x0: e.clientX, y0: e.clientY, ativo: false, x: e.clientX, y: e.clientY, alvo: null, sobre: false };
    let raf = 0;
    const autoScroll = () => {
      const a = arrasteRef.current;
      const sc = scrollRef.current;
      if (!a || !a.ativo || !sc) return;
      const r = sc.getBoundingClientRect();
      const borda = 56;
      let v = 0;
      if (a.y < r.top + borda && a.y > r.top - 40) v = -Math.ceil((r.top + borda - a.y) / 4);
      else if (a.y > r.bottom - borda && a.y < r.bottom + 40) v = Math.ceil((a.y - (r.bottom - borda)) / 4);
      if (v !== 0) {
        sc.scrollTop += v;
        const m = medirAlvo(a.x, a.y);
        a.alvo = m.alvo;
        a.sobre = m.sobre;
        setArraste({ ...a });
      }
      raf = requestAnimationFrame(autoScroll);
    };
    const onMove = (ev: PointerEvent) => {
      const a = arrasteRef.current;
      if (!a) return;
      a.x = ev.clientX;
      a.y = ev.clientY;
      if (!a.ativo) {
        if (Math.hypot(a.x - a.x0, a.y - a.y0) < 6) return;
        a.ativo = true;
        document.body.classList.add('rb-arrastando');
        raf = requestAnimationFrame(autoScroll);
      }
      ev.preventDefault();
      const m = medirAlvo(a.x, a.y);
      a.alvo = m.alvo;
      a.sobre = m.sobre;
      setArraste({ ...a });
    };
    const limpar = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, true);
      cancelAnimationFrame(raf);
      document.body.classList.remove('rb-arrastando');
      arrasteRef.current = null;
      setArraste(null);
    };
    const onUp = () => {
      const a = arrasteRef.current;
      limpar();
      if (!a || !a.ativo || !a.sobre || !a.alvo) return;
      if (a.origem.tipo === 'catalogo') acoesRef.current.adicionar(a.origem.item, a.alvo.index);
      else acoesRef.current.moverPara(a.origem.id, a.alvo.index);
    };
    const onCancel = () => limpar();
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') { ev.stopPropagation(); ev.preventDefault(); limpar(); anunciar('Arraste cancelado.'); }
    };
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey, true);
  };

  const iniciarRedim = (e: React.PointerEvent, b: ReportBlock) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    e.stopPropagation();
    const grid = gridRef.current;
    if (!grid) return;
    const gap = parseFloat(getComputedStyle(grid).columnGap) || 0;
    const passo = (grid.clientWidth + gap) / 4;
    const x0 = e.clientX;
    let atual = b.largura;
    setRedim({ id: b.id, largura: atual });
    document.body.classList.add('rb-redimensionando');
    const onMove = (ev: PointerEvent) => {
      const l = larguraPorArraste(b.largura, ev.clientX - x0, passo);
      if (l !== atual) { atual = l; setRedim({ id: b.id, largura: l }); }
    };
    const fim = (aplicar: boolean) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      document.body.classList.remove('rb-redimensionando');
      setRedim(null);
      if (aplicar && atual !== b.largura) acoesRef.current.redimensionar(b.id, atual);
    };
    const onUp = () => fim(true);
    const onCancel = () => fim(false);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  };

  // ---------- teclado no bloco ----------
  const onBlocoKey = (e: React.KeyboardEvent<HTMLDivElement>, b: ReportBlock, i: number) => {
    if (e.target !== e.currentTarget) return;
    const vertical = e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : 0;
    if (vertical !== 0) {
      e.preventDefault();
      if (e.altKey) { mover(b.id, vertical); return; }
      const alvo = layout.blocos[i + vertical];
      if (alvo) { setSelId(alvo.id); document.querySelector<HTMLElement>(`[data-bloco-id="${CSS.escape(alvo.id)}"]`)?.focus(); }
      return;
    }
    if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      const alvo = e.key === 'Home' ? layout.blocos[0] : layout.blocos[layout.blocos.length - 1];
      if (alvo) { setSelId(alvo.id); document.querySelector<HTMLElement>(`[data-bloco-id="${CSS.escape(alvo.id)}"]`)?.focus(); }
      return;
    }
    if (e.key === '+' || e.key === '=') { e.preventDefault(); if (b.largura < 4) redimensionar(b.id, b.largura + 1); else anunciar('Largura máxima: 4 colunas.'); return; }
    if (e.key === '-' || e.key === '_') { e.preventDefault(); if (b.largura > 1) redimensionar(b.id, b.largura - 1); else anunciar('Largura mínima: 1 coluna.'); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); remover(b.id); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') { e.preventDefault(); duplicar(b.id); return; }
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setSelId(b.id);
      if (estreito) setPainelAberto(true);
      else requestAnimationFrame(() => document.querySelector<HTMLElement>('#rb-painel input, #rb-painel textarea, #rb-painel select, #rb-painel button')?.focus());
      return;
    }
    if (e.key === 'Escape' && selId) { setSelId(null); }
  };

  // ---------- render ----------
  if (carga.estado !== 'ok') {
    return (
      <div className="rb" role="region" aria-label="Construtor de relatório">
        <header className="rb-top">
          <Button type="button" variant="ghost" onClick={onClose}><ArrowLeft size={16} aria-hidden="true" /> Voltar</Button>
          <div className="rb-top__title"><h1>{mode === 'cliente' ? 'Montar relatório' : 'Modelo de relatório'}</h1></div>
        </header>
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 'var(--space-6)' }}>
          {carga.estado === 'carregando' ? (
            <p role="status" aria-live="polite" style={{ color: 'var(--text-muted)' }}>Carregando o layout…</p>
          ) : (
            <div role="alert" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 'var(--space-3)', textAlign: 'center' }}>
              <p style={{ margin: 0, color: 'var(--accent-amber)' }}>{carga.mensagem}</p>
              <div className="rb-row">
                <Button type="button" onClick={() => setRecarregar((n) => n + 1)}>Tentar de novo</Button>
                <Button type="button" variant="ghost" onClick={onClose}>Voltar</Button>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  const destinoAdicionar = sel ? 'depois do bloco selecionado' : 'no fim do relatório';
  const catalogoUI = (
    <CatalogPanel
      itens={catalogo}
      temPayload={!!payload}
      incluirSemDados={incluirSemDados}
      onIncluirSemDados={setIncluirSemDados}
      estado={payloadEstado}
      onArrastar={(e, it) => iniciarArraste(e, { tipo: 'catalogo', item: it }, it.rotulo)}
      onAdicionar={(it) => adicionar(it)}
      destinoAdicionar={destinoAdicionar}
    />
  );
  const extraCliente = mode === 'cliente' ? (
    <>
    {estreito && (
      <div className="rb-row">
        <Button type="button" size="sm" onClick={() => { setPainelAberto(false); setModelosAberto(true); }}><FolderOpen size={14} aria-hidden="true" /> Carregar modelo</Button>
        <Button type="button" size="sm" onClick={salvarComoModelo} loading={salvando === 'modelo'}><BookmarkPlus size={14} aria-hidden="true" /> Salvar como modelo</Button>
      </div>
    )}
    <p className="rb-hint">
      {usaPadrao
        ? 'Este cliente ainda usa o relatório padrão por seções. Ao salvar, este layout passa a valer na aba Relatórios, no link público e no envio mensal.'
        : 'Este layout vale na aba Relatórios, no link público e no envio mensal do cliente.'}
    </p>
    </>
  ) : null;
  const painelUI = sel ? (
    <BlockProps
      bloco={sel}
      posicao={selIndex}
      total={layout.blocos.length}
      payload={payload}
      opcoesRef={todosItens.filter((it) => it.bloco.tipo === sel.tipo)}
      onChange={(patch, chave) => editar(sel.id, patch, chave)}
      onMover={(d) => mover(sel.id, d)}
      onDuplicar={() => duplicar(sel.id)}
      onRemover={() => remover(sel.id)}
    />
  ) : (
    <LayoutProps
      modo={mode}
      nome={nome}
      descricao={descricao}
      onNome={setNome}
      onDescricao={setDescricao}
      nomeRef={nomeRef}
      total={layout.blocos.length}
      erros={erros}
      onSelecionar={(id) => { setSelId(id); focar(id); if (estreito) setPainelAberto(false); }}
      onRestaurarPadrao={restaurarPadrao}
      extra={extraCliente}
    />
  );

  const titulo = mode === 'cliente' ? 'Montar relatório' : modeloId ? `Modelo: ${metaSalva.nome || nome || 'sem nome'}` : 'Novo modelo de relatório';
  const subtitulo = mode === 'cliente'
    ? `${nomeCliente || 'Cliente'} · ${usaPadrao ? 'relatório padrão (ainda sem layout próprio)' : 'layout personalizado'}`
    : 'Monte uma vez e aplique a vários clientes na aba Relatórios.';
  const arrastandoAtivo = arraste?.ativo ?? false;
  const origemId = arraste?.ativo && arraste.origem.tipo === 'bloco' ? arraste.origem.id : null;

  return (
    <div className="rb" role="region" aria-label="Construtor de relatório">
      <header className="rb-top">
        <Button type="button" variant="ghost" onClick={fechar}><ArrowLeft size={16} aria-hidden="true" /> Voltar</Button>
        <div className="rb-top__title">
          <h1>{titulo}</h1>
          <p>{subtitulo}</p>
        </div>

        <div className="rb-top__group" role="group" aria-label="Dados da prévia">
          {mode === 'modelo' && (
            <label>
              Cliente
              <select value={previaCliente} onChange={(e) => setPreviaCliente(e.target.value)} disabled={clientes === null}>
                <option value="">{clientes === null ? 'Carregando…' : 'Nenhum (só estrutura)'}</option>
                {(clientes ?? []).map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
              </select>
            </label>
          )}
          <label>
            Mês
            <select value={mes} onChange={(e) => setMes(e.target.value)}>
              {months.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
            </select>
          </label>
        </div>

        <div className="rb-top__group">
          {sujo && <span className="rb-dirty" role="status">Alterações não salvas</span>}
          <Button type="button" variant="ghost" iconOnly onClick={undo} disabled={hist.passado.length === 0} aria-label="Desfazer (Ctrl+Z)" title="Desfazer (Ctrl+Z)"><Undo2 size={16} aria-hidden="true" /></Button>
          <Button type="button" variant="ghost" iconOnly onClick={redo} disabled={hist.futuro.length === 0} aria-label="Refazer (Ctrl+Shift+Z)" title="Refazer (Ctrl+Shift+Z)"><Redo2 size={16} aria-hidden="true" /></Button>
          <span className="rb-sep" aria-hidden="true" />
          {estreito && <Button type="button" onClick={() => setCatAberto(true)}><Plus size={14} aria-hidden="true" /> Blocos</Button>}
          {estreito && <Button type="button" onClick={() => setPainelAberto(true)}><Settings2 size={14} aria-hidden="true" /> {sel ? 'Editar bloco' : 'Layout'}</Button>}
          <Button type="button" onClick={() => setPreviaAberta(true)} aria-label="Pré-visualizar como o cliente vê"><Eye size={14} aria-hidden="true" /> {estreito ? 'Prévia' : 'Pré-visualizar como o cliente vê'}</Button>
          {mode === 'cliente' && !estreito && (
            <>
              <Button type="button" onClick={() => setModelosAberto(true)}><FolderOpen size={14} aria-hidden="true" /> Carregar modelo</Button>
              <Button type="button" onClick={salvarComoModelo} loading={salvando === 'modelo'}><BookmarkPlus size={14} aria-hidden="true" /> Salvar como modelo</Button>
            </>
          )}
          {mode === 'modelo' && modeloId && (
            <Button type="button" variant="danger" onClick={excluir} loading={salvando === 'excluir'}><Trash2 size={14} aria-hidden="true" /> Excluir</Button>
          )}
          <Button type="button" variant="primary" onClick={salvar} loading={salvando === 'salvar'} disabled={salvando !== null || (!sujo && !(mode === 'modelo' && !modeloId))}>
            <Save size={14} aria-hidden="true" /> Salvar
          </Button>
        </div>
      </header>

      <div className="rb-body">
        {!estreito && <aside className="rb-side rb-side--cat" aria-label="Catálogo de blocos">{catalogoUI}</aside>}

        {/* clique no fundo (fora dos blocos) tira a seleção e volta o painel para "Layout" (nome/descrição do modelo) */}
        <div className="rb-canvas" ref={scrollRef} onClick={(e) => { const t = e.target as HTMLElement; if (t === e.currentTarget || t.classList.contains('rb-canvas__inner') || t.classList.contains('rb-grid')) setSelId(null); }}>
          <div className="rb-canvas__inner">
            {mode === 'cliente' && usaPadrao && (
              <div className="rb-banner"><Info size={16} aria-hidden="true" style={{ flex: '0 0 auto', marginTop: 2 }} /><span>Começamos do relatório padrão por seções deste cliente. Arraste, troque e redimensione os blocos e clique em <strong>Salvar</strong> para usar este layout.</span></div>
            )}
            {payloadEstado && previaCliente && <div className="rb-banner rb-banner--warn" role="status">{payloadEstado}</div>}
            <p id={dicaId} className="sr-only">Use as setas para navegar entre os blocos; Alt mais setas move o bloco; mais e menos mudam a largura; Delete remove; Control D duplica; Enter edita.</p>
            <div
              ref={gridRef}
              role="list"
              aria-label="Blocos do relatório"
              className={['rb-grid', 'organic', estreito ? 'rb-grid--uma' : '', arrastandoAtivo && arraste?.sobre && layout.blocos.length === 0 ? 'rb-grid--alvo-vazio' : ''].filter(Boolean).join(' ')}
            >
              {layout.blocos.length === 0 && (
                <div className="rb-empty">
                  <strong>Relatório vazio</strong>
                  <span>Arraste blocos do catálogo para cá{estreito ? ' ou toque em “Blocos” no topo' : ''}.</span>
                  <Button type="button" onClick={restaurarPadrao}>Começar do relatório padrão</Button>
                </div>
              )}
              {layout.blocos.map((b, i) => {
                const largura = redim?.id === b.id ? redim.largura : b.largura;
                const selecionado = b.id === selId;
                const rotulo = rotuloDoBloco(b, payload);
                const drop = arrastandoAtivo && arraste?.sobre && arraste.alvo?.alvoId === b.id ? ` rb-block--drop-${arraste.alvo.lado}` : '';
                const tab = selecionado ? 0 : -1;
                return (
                  <div
                    key={b.id}
                    role="listitem"
                    data-bloco-id={b.id}
                    tabIndex={selecionado || (!sel && i === 0) ? 0 : -1}
                    aria-label={`${rotulo}. ${largura} de 4 colunas. Posição ${i + 1} de ${layout.blocos.length}.${selecionado ? ' Selecionado.' : ''}`}
                    aria-describedby={dicaId}
                    aria-current={selecionado ? 'true' : undefined}
                    className={`rb-block${selecionado ? ' rb-block--sel' : ''}${origemId === b.id ? ' rb-block--origem' : ''}${idsComErro.has(b.id) ? ' rb-block--erro' : ''}${drop}`}
                    style={{ gridColumn: estreito ? '1 / -1' : `span ${largura}` }}
                    onFocus={(e) => { if (e.target === e.currentTarget) setSelId(b.id); }}
                    onClick={() => setSelId(b.id)}
                    onKeyDown={(e) => onBlocoKey(e, b, i)}
                  >
                    <div
                      className="rb-block__bar"
                      onPointerDown={(e) => {
                        if (e.pointerType !== 'mouse') return;
                        if ((e.target as HTMLElement).closest('button')) return;
                        iniciarArraste(e, { tipo: 'bloco', id: b.id }, rotulo);
                      }}
                    >
                      <span
                        className="rb-grip"
                        aria-hidden="true"
                        onPointerDown={(e) => {
                          if (e.pointerType === 'mouse') return;
                          iniciarArraste(e, { tipo: 'bloco', id: b.id }, rotulo);
                        }}
                      >
                        <GripVertical size={16} />
                      </span>
                      <span className="rb-block__label">{rotulo}</span>
                      {!estreito && <span className="rb-block__w" aria-hidden="true">{largura}/4</span>}
                      <span className="rb-block__actions">
                        {!estreito && (
                          <>
                            <Button type="button" variant="ghost" size="sm" iconOnly tabIndex={tab} aria-label={`Diminuir largura de ${rotulo}`} title="Diminuir largura" disabled={b.largura <= 1} onClick={(e) => { e.stopPropagation(); redimensionar(b.id, b.largura - 1); }}><Minus size={14} aria-hidden="true" /></Button>
                            <Button type="button" variant="ghost" size="sm" iconOnly tabIndex={tab} aria-label={`Aumentar largura de ${rotulo}`} title="Aumentar largura" disabled={b.largura >= 4} onClick={(e) => { e.stopPropagation(); redimensionar(b.id, b.largura + 1); }}><Plus size={14} aria-hidden="true" /></Button>
                          </>
                        )}
                        {estreito && (
                          <Button type="button" variant="ghost" size="sm" iconOnly tabIndex={tab} aria-label={`Editar ${rotulo}`} title="Editar" onClick={(e) => { e.stopPropagation(); setSelId(b.id); setPainelAberto(true); }}><Settings2 size={14} aria-hidden="true" /></Button>
                        )}
                        <Button type="button" variant="ghost" size="sm" iconOnly tabIndex={tab} aria-label={`Duplicar ${rotulo}`} title="Duplicar (Ctrl+D)" onClick={(e) => { e.stopPropagation(); duplicar(b.id); }}><Copy size={14} aria-hidden="true" /></Button>
                        <Button type="button" variant="ghost" size="sm" iconOnly tabIndex={tab} aria-label={`Remover ${rotulo}`} title="Remover (Delete)" onClick={(e) => { e.stopPropagation(); remover(b.id); }}><Trash2 size={14} aria-hidden="true" /></Button>
                      </span>
                    </div>
                    <div className="rb-block__content" inert>
                      <ConteudoBloco bloco={b} payload={payload} thumbUrl={thumbUrl} renderNote={renderNoteEdicao} />
                    </div>
                    {!estreito && (
                      <div className={`rb-resize${redim?.id === b.id ? ' rb-resize--ativo' : ''}`} aria-hidden="true" title="Arraste para mudar a largura" onPointerDown={(e) => iniciarRedim(e, b)} />
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {!estreito && <aside id="rb-painel" className="rb-side rb-side--panel" aria-label={sel ? 'Propriedades do bloco' : 'Propriedades do layout'}>{painelUI}</aside>}
      </div>

      {/* Região viva: posição nova ao mover, adicionar, remover, desfazer */}
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">{anuncio}</div>

      {arraste?.ativo && (
        <div className="rb-ghost" aria-hidden="true" style={{ transform: `translate(${arraste.x + 14}px, ${arraste.y + 14}px)`, opacity: arraste.sobre ? 1 : 0.75 }}>
          {arraste.origem.tipo === 'catalogo' ? '+ ' : ''}{arraste.rotulo}
        </div>
      )}

      {estreito && catAberto && (
        <div className="gfb-drawer-backdrop" onClick={(e) => { if (e.target === e.currentTarget) setCatAberto(false); }}>
          <DialogBehavior targetId="rb-cat-drawer" onClose={() => setCatAberto(false)} />
          <aside id="rb-cat-drawer" className="rb-drawer" role="dialog" aria-modal="true" aria-label="Adicionar blocos">
            <div className="rb-drawer__head">
              <span className="rb-props__type">Adicionar blocos</span>
              <Button type="button" variant="ghost" iconOnly aria-label="Fechar" onClick={() => setCatAberto(false)}><X size={16} aria-hidden="true" /></Button>
            </div>
            {catalogoUI}
          </aside>
        </div>
      )}

      {estreito && painelAberto && (
        <div className="gfb-drawer-backdrop" onClick={(e) => { if (e.target === e.currentTarget) setPainelAberto(false); }}>
          <DialogBehavior targetId="rb-painel" onClose={() => setPainelAberto(false)} />
          <aside id="rb-painel" className="rb-drawer" role="dialog" aria-modal="true" aria-label={sel ? 'Propriedades do bloco' : 'Propriedades do layout'}>
            <div className="rb-drawer__head">
              <span className="rb-props__type">{sel ? 'Bloco' : 'Layout'}</span>
              <Button type="button" variant="ghost" iconOnly aria-label="Fechar" onClick={() => setPainelAberto(false)}><X size={16} aria-hidden="true" /></Button>
            </div>
            {painelUI}
          </aside>
        </div>
      )}

      {previaAberta && (
        <div id="rb-previa" className="rb-preview" role="dialog" aria-modal="true" aria-labelledby="rb-previa-titulo">
          <DialogBehavior targetId="rb-previa" onClose={() => setPreviaAberta(false)} />
          <div className="rb-preview__head">
            <h2 id="rb-previa-titulo">Prévia: como o cliente vê{nomeCliente ? ` · ${nomeCliente}` : ''}</h2>
            <Button type="button" onClick={() => setPreviaAberta(false)}><X size={14} aria-hidden="true" /> Fechar prévia</Button>
          </div>
          <div className="rb-preview__body">
            {payload ? (
              <div className="rb-preview__doc organic">
                <BlocoSeguro chave={`previa:${payload.mes}:${payload.cliente.id}:${layout.blocos.length}`}>
                  <ReportView payload={{ ...payload, layout, pode_editar: false }} thumbUrl={thumbUrl} renderNote={renderNotePrevia} />
                </BlocoSeguro>
              </div>
            ) : (
              <p className="rb-hint" role="status" style={{ textAlign: 'center', marginTop: 'var(--space-8)' }}>
                {payloadEstado ?? 'Escolha um cliente e um mês no topo para ver a prévia com dados reais.'}
              </p>
            )}
          </div>
        </div>
      )}

      {modelosAberto && <ModelosModal onClose={() => setModelosAberto(false)} onEscolher={aplicarModelo} />}
    </div>
  );
}

/** Lista os modelos da organização para aplicar ao layout do cliente (modo cliente). */
function ModelosModal(p: { onClose: () => void; onEscolher: (t: ReportTemplate) => void }): React.JSX.Element {
  const [lista, setLista] = useState<ReportTemplate[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    const ctrl = new AbortController();
    setErro(null);
    setLista(null);
    listarModelos(ctrl.signal)
      .then(setLista)
      .catch((e) => { if ((e as Error)?.name !== 'AbortError') setErro(msgErro(e, 'Não foi possível carregar os modelos.')); });
    return () => ctrl.abort();
  }, [n]);
  return (
    <Modal open onClose={p.onClose} title="Carregar modelo" description="O layout do modelo substitui o atual. Nada é salvo até você clicar em Salvar." size="lg">
      {erro ? (
        <div role="alert" style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ color: 'var(--accent-amber)' }}>{erro}</span>
          <Button type="button" size="sm" onClick={() => setN((x) => x + 1)}>Tentar de novo</Button>
        </div>
      ) : lista === null ? (
        <p role="status" className="rb-hint">Carregando modelos…</p>
      ) : lista.length === 0 ? (
        <p className="rb-hint">Nenhum modelo ainda. Monte um layout e use “Salvar como modelo”.</p>
      ) : (
        <ul className="rb-tpl-list">
          {lista.map((t) => (
            <li key={t.id}>
              <div style={{ minWidth: 0, flex: '1 1 200px' }}>
                <strong>{t.nome}</strong>
                <p>{t.descricao ? `${t.descricao} · ` : ''}{t.layout.blocos.length} {t.layout.blocos.length === 1 ? 'bloco' : 'blocos'}</p>
              </div>
              <Button type="button" size="sm" variant="primary" onClick={() => p.onEscolher(t)} disabled={t.layout.blocos.length === 0}>Usar este modelo</Button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
