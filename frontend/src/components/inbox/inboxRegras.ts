/**
 * Regras puras da caixa de entrada (3.1a): recursos vindos do backend, estado de lista,
 * rótulos da 2.1a/2.1b/2.1c, status da 3.2/1.8a, permissões locais, filtros e validação de notas.
 */

export const SITUACOES = ['OPEN', 'PENDING', 'RESOLVED'] as const;
export type SituacaoConversa = (typeof SITUACOES)[number];

/** Rótulos escritos na 2.1c (backend/src/modules/inbox/situacaoRegras.ts). */
export const ROTULO_SITUACAO: Record<SituacaoConversa, string> = {
  OPEN: 'Aberta',
  PENDING: 'Aguardando',
  RESOLVED: 'Resolvida',
};

export type FiltroCaixa = 'ALL' | 'MINE' | 'UNASSIGNED' | 'UNREAD';
export type FiltroSituacao = 'ALL' | SituacaoConversa;
export type IconeStatusMensagem = 'none' | 'check' | 'check_double';

export const NOTA_MAX = 2000;
export const TEXTO_NOTA_INVALIDA = `Escreva a nota (até ${NOTA_MAX} caracteres).`;

export interface RecursosInbox {
  assign: boolean;
  situation: boolean;
}

export const RECURSOS_DESLIGADOS: RecursosInbox = {
  assign: false,
  situation: false,
};

export interface RecursosVisiveis {
  mostrarResponsavel: boolean;
  mostrarSituacao: boolean;
  mostrarNotas: boolean;
}

export interface InboxConversation {
  id: string;
  clientId?: string;
  leadId?: string | null;
  phone?: string | null;
  contactName?: string | null;
  contactPhone?: string | null;
  chipKey?: string | null;
  stage?: string | null;
  unreadCount?: number | null;
  lastMessage?: string | null;
  lastMessageTime?: string | null;
  assignedUserId?: string | null;
  assignedAt?: string | null;
  situation?: string | null;
  channelKind?: string | null;
  isOfficial?: boolean | null;
}

/** Aviso do responsável atual; conversas livres ou atribuídas a quem usa a tela não avisam. */
export function avisoResponsavelRespondendo(
  assignedUserId: string | null | undefined,
  currentUserId: string | null | undefined,
  nomes: ReadonlyMap<string, string>,
): string | null {
  if (!assignedUserId || assignedUserId === currentUserId) return null;
  const nome = nomes.get(assignedUserId);
  return nome ? `${nome} está respondendo` : null;
}

/** A API atual sinaliza a trava de envio com 403 e este código, sem descartar o texto digitado. */
export function mensagemConflitoEnvio(error: unknown): string | null {
  const e = error as { code?: unknown; status?: unknown } | null;
  if (e?.code === 'ENVIO_BLOQUEADO_RESPONSAVEL') {
    return error instanceof Error && error.message ? error.message : 'Outra pessoa está responsável por esta conversa. Sua mensagem continua no campo.';
  }
  // Mantém compatibilidade com respostas de trava que usem 409/423 e identifiquem a SEND_LOCK.
  if ((e?.status === 409 || e?.status === 423) && typeof e.code === 'string' && /SEND_LOCK|ENVIO_BLOQUEADO/.test(e.code)) {
    return error instanceof Error && error.message ? error.message : 'Outra pessoa está respondendo nesta conversa. Sua mensagem continua no campo.';
  }
  return null;
}

export interface InboxMessage {
  id: string;
  sender: string;
  text: string;
  time: string;
  createdAt?: string;
  status?: string | null;
  statusReason?: string | null;
}

export interface InboxLead {
  id: string;
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  temperature?: string | null;
  stage?: string | null;
  rfmPoints?: number | null;
  totalSpent?: number | string | null;
  totalSpentCents?: number | string | null;
  tags?: string[] | null;
  attributionSource?: string | null;
}

export interface InboxInstance {
  id?: string;
  instanceKey: string;
  name?: string | null;
  phone?: string | null;
  status?: string | null;
}

export interface InboxUser {
  id: string;
  name: string;
  role?: string;
}

export interface InboxNote {
  id: string;
  text: string;
  createdAt: string;
  author: { id: string; name: string } | null;
}

export interface EstadoListaCaixa {
  conversations: InboxConversation[];
  loading: boolean;
  error: string | null;
  forbidden: boolean;
}

export function estadoListaInicial(): EstadoListaCaixa {
  return { conversations: [], loading: true, error: null, forbidden: false };
}

export function aplicarListaCarregando(prev: EstadoListaCaixa): EstadoListaCaixa {
  return { ...prev, loading: true, error: null, forbidden: false };
}

export function aplicarListaSucesso(conversations: InboxConversation[]): EstadoListaCaixa {
  return { conversations, loading: false, error: null, forbidden: false };
}

interface ErroHttpLike {
  status?: unknown;
  message?: unknown;
}

/**
 * Qualquer erro ao carregar a lista limpa as conversas para não exibir dados de um cliente
 * anterior sob outro cliente.
 */
export function aplicarErroLista(err: unknown, fallback: string): EstadoListaCaixa {
  const status = err && typeof err === 'object' ? (err as ErroHttpLike).status : undefined;
  if (status === 403) {
    return { conversations: [], loading: false, error: null, forbidden: true };
  }
  const msg =
    err && typeof err === 'object' && typeof (err as ErroHttpLike).message === 'string' && (err as ErroHttpLike).message
      ? String((err as ErroHttpLike).message)
      : fallback;
  return { conversations: [], loading: false, error: msg, forbidden: false };
}

/** Decide quais ações e filtros aparecem a partir de GET /api/whatsapp/inbox-recursos. */
export function recursosVisiveis(recursos: RecursosInbox): RecursosVisiveis {
  return {
    mostrarResponsavel: Boolean(recursos.assign),
    mostrarSituacao: Boolean(recursos.situation),
    mostrarNotas: Boolean(recursos.situation),
  };
}

/**
 * Erro numa ação (inclusive 404 de conversa fora de escopo) nunca desliga o recurso lido
 * em /api/whatsapp/inbox-recursos: apenas exibe o erro; só assumir, soltar, transferir e situação pedem recarga da lista.
 */
export type AcaoInbox = 'assumir' | 'soltar' | 'transferir' | 'situacao' | 'nota' | 'enviar' | 'vincular';

/** Só falhas que mudam quem está com a conversa ou a situação recarregam a lista. */
const ACOES_QUE_RECARREGAM: ReadonlySet<AcaoInbox> = new Set<AcaoInbox>(['assumir', 'soltar', 'transferir', 'situacao']);

export function aplicarErroAcao(
  recursos: RecursosInbox,
  err: unknown,
  fallback: string,
  acao: AcaoInbox,
): { recursos: RecursosInbox; mensagem: string; recarregarLista: boolean } {
  const mensagem =
    err && typeof err === 'object' && typeof (err as ErroHttpLike).message === 'string' && (err as ErroHttpLike).message
      ? String((err as ErroHttpLike).message)
      : fallback;
  return { recursos, mensagem, recarregarLista: ACOES_QUE_RECARREGAM.has(acao) };
}

export function ehSituacaoValida(valor: string | null | undefined): valor is SituacaoConversa {
  return typeof valor === 'string' && (SITUACOES as readonly string[]).includes(valor);
}

/** Valor do seletor de situação: vazio ("") quando a conversa ainda não tem situação gravada. */
export function valorSeletorSituacao(valor: string | null | undefined): '' | SituacaoConversa {
  return ehSituacaoValida(valor) ? valor : '';
}

/** Rótulo em português da situação; null quando a conversa ainda não tem situação gravada. */
export function rotuloSituacao(valor: string | null | undefined): string | null {
  return ehSituacaoValida(valor) ? ROTULO_SITUACAO[valor] : null;
}

/** Classe visual do selo de situação (texto sempre presente junto da cor). */
export function classeSituacao(valor: string | null | undefined): string {
  if (valor === 'OPEN') return 'badge badge-green';
  if (valor === 'PENDING') return 'badge badge-amber';
  return 'badge';
}

const STATUS_MENSAGEM: Record<string, string> = {
  QUEUED: 'Na fila de envio',
  SENDING: 'Enviando',
  SENT: 'Enviada',
  DELIVERED: 'Entregue',
  READ: 'Lida',
  FAILED: 'Falhou',
  NOT_SENT: 'Não enviada',
  SKIPPED: 'Não enviada (descadastro)',
  CANCELED: 'Cancelada',
};

/** Rótulo honesto do status de envio e entrega (inclui Entregue e Lida da 1.8a-status/3.2). */
export function rotuloStatusMensagem(status: string | null | undefined): string {
  if (!status) return '';
  return STATUS_MENSAGEM[status] ?? status;
}

/** Tique simples para Enviada (SENT); tique duplo apenas para Entregue (DELIVERED) e Lida (READ). */
export function iconeStatusMensagem(status: string | null | undefined): IconeStatusMensagem {
  if (status === 'SENT') return 'check';
  if (status === 'DELIVERED' || status === 'READ') return 'check_double';
  return 'none';
}

/** Canal escrito em texto, nunca só por cor (plano 3.1). */
export function rotuloCanal(conv: Pick<InboxConversation, 'channelKind' | 'isOfficial'>): 'Oficial' | 'Não oficial' {
  if (conv.isOfficial === true) return 'Oficial';
  if (typeof conv.channelKind === 'string' && conv.channelKind.toUpperCase() === 'OFFICIAL') return 'Oficial';
  return 'Não oficial';
}

/** Nome e final do número no lugar da chave técnica (plano 9.3 / 3.1). */
export function formatarNumero(chipKey: string | null | undefined, instances: readonly InboxInstance[]): string {
  const inst = chipKey ? instances.find((i) => i.instanceKey === chipKey) : undefined;
  if (!inst) return 'Número não identificado';
  const nome = (inst.name || '').trim() || 'Número conectado';
  const digitos = (inst.phone || '').replace(/\D/g, '');
  if (digitos.length >= 4) {
    return `${nome} (final ${digitos.slice(-4)})`;
  }
  return nome;
}

/** Mesma regra do backend (2.1a/2.1b/2.1c): só OWNER e ADMIN atuam sobre conversa de outra pessoa. */
export function ehAdminResponsavel(role: string | null | undefined): boolean {
  return role === 'OWNER' || role === 'ADMIN';
}

/** Nome legível do responsável para lista e cabeçalho. */
export function nomeResponsavel(
  assignedUserId: string | null | undefined,
  currentUserId: string | null | undefined,
  usuarios: ReadonlyMap<string, string>,
): string {
  if (!assignedUserId) return 'Sem responsável';
  if (currentUserId && assignedUserId === currentUserId) return 'Você';
  const nome = usuarios.get(assignedUserId);
  return nome && nome.trim() ? nome.trim() : 'Outra pessoa';
}

export function podeAssumir(assignedUserId: string | null | undefined): boolean {
  return !assignedUserId;
}

export function podeSoltar(
  assignedUserId: string | null | undefined,
  currentUserId: string | null | undefined,
  role: string | null | undefined,
): boolean {
  if (!assignedUserId) return false;
  return (Boolean(currentUserId) && assignedUserId === currentUserId) || ehAdminResponsavel(role);
}

/** Espelha responsavelRegras.ts (2.1b): responsável atual ou OWNER/ADMIN; livre só OWNER/ADMIN. */
export function podeTransferirConversa(
  assignedUserId: string | null | undefined,
  currentUserId: string | null | undefined,
  role: string | null | undefined,
): boolean {
  if (ehAdminResponsavel(role)) return true;
  return Boolean(assignedUserId && currentUserId && assignedUserId === currentUserId);
}

/** Espelha situacaoRegras.ts (2.1c): livre ou responsável desligado qualquer um; com outro, só ele ou OWNER/ADMIN. */
export function podeAlterarSituacao(
  assignedUserId: string | null | undefined,
  currentUserId: string | null | undefined,
  role: string | null | undefined,
  responsavelAtivo: boolean,
): boolean {
  if (!responsavelAtivo || !assignedUserId) return true;
  if (currentUserId && assignedUserId === currentUserId) return true;
  return ehAdminResponsavel(role);
}

function soDigitos(valor: string | null | undefined): string {
  return (valor || '').replace(/\D/g, '');
}

export interface ContagensCaixa {
  total: number;
  minhas: number;
  semResponsavel: number;
  naoLidas: number;
}

export function contarFiltros(
  conversations: readonly InboxConversation[],
  currentUserId: string | null | undefined,
): ContagensCaixa {
  let minhas = 0;
  let semResponsavel = 0;
  let naoLidas = 0;
  for (const c of conversations) {
    if (currentUserId && c.assignedUserId === currentUserId) minhas += 1;
    if (!c.assignedUserId) semResponsavel += 1;
    if (Number(c.unreadCount) > 0) naoLidas += 1;
  }
  return { total: conversations.length, minhas, semResponsavel, naoLidas };
}

export function filtrarConversasCaixa(
  conversations: readonly InboxConversation[],
  filtro: FiltroCaixa,
  situacaoFiltro: FiltroSituacao,
  busca: string,
  currentUserId: string | null | undefined,
): InboxConversation[] {
  const termo = busca.trim().toLowerCase();
  const digitosBusca = soDigitos(termo);
  return conversations.filter((c) => {
    if (filtro === 'MINE' && (!currentUserId || c.assignedUserId !== currentUserId)) return false;
    if (filtro === 'UNASSIGNED' && Boolean(c.assignedUserId)) return false;
    if (filtro === 'UNREAD' && !(Number(c.unreadCount) > 0)) return false;
    if (situacaoFiltro !== 'ALL' && c.situation !== situacaoFiltro) return false;
    if (!termo) return true;
    if (String(c.contactName || '').toLowerCase().includes(termo)) return true;
    if (String(c.lastMessage || '').toLowerCase().includes(termo)) return true;
    if (digitosBusca.length > 0) {
      const fone = soDigitos(c.phone || c.contactPhone || '');
      if (fone.includes(digitosBusca)) return true;
    }
    return false;
  });
}

export function validarNota(textoBruto: string): { ok: true; texto: string } | { ok: false; erro: string } {
  const texto = textoBruto.trim();
  if (texto.length < 1 || texto.length > NOTA_MAX) {
    return { ok: false, erro: TEXTO_NOTA_INVALIDA };
  }
  return { ok: true, texto };
}

/** Formata data/hora ISO de nota interna para pt-BR sem travessão. */
export function formatarHoraNota(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Destinos elegíveis no seletor de transferência (exclui quem já está com a conversa). */
export function destinosTransferencia(
  usuarios: readonly InboxUser[],
  assignedUserId: string | null | undefined,
): InboxUser[] {
  return usuarios.filter((u) => u.id !== assignedUserId);
}

/**
 * Conversa pedida de fora (useChatTarget) que não está na lista carregada: recarrega a lista
 * uma vez por id (jaRecarregadoPara evita repetir quando a conversa de fato não existe).
 */
export function precisaRecarregarPorAlvo(
  activeChatId: string | null | undefined,
  conversations: ReadonlyArray<{ id: string }>,
  carregando: boolean,
  jaRecarregadoPara: string | null,
): boolean {
  if (!activeChatId || carregando) return false;
  if (activeChatId === jaRecarregadoPara) return false;
  return !conversations.some((c) => c.id === activeChatId);
}
