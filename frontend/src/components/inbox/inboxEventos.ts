/**
 * 3.2e: lado do navegador do canal SSE da caixa (GET /api/inbox/events). Lógica pura, testada em node.
 * Os eventos do servidor trazem só ids; a tela relê lista e mensagens (a releitura é a fonte da verdade).
 */
import type { InboxMessage } from './inboxRegras';

/** VITE_INBOX_32E_ENABLED: só "1" liga o canal; desligada, o polling de 15 s de hoje continua. */
export function caixa32eLigada(env: string | undefined | null = import.meta.env?.VITE_INBOX_32E_ENABLED): boolean {
  return env === '1';
}

export const ESPERA_INICIAL_MS = 1_000;
export const ESPERA_MAX_MS = 60_000;
/** Polling de hoje (chave desligada). */
export const POLLING_NORMAL_MS = 15_000;
/** Falhas seguidas sem nenhuma abertura depois das quais o canal desiste na página. */
export const MAX_FALHAS_SEM_ABRIR = 5;
/** Junta rajadas de eventos numa só releitura. */
export const JUNTAR_EVENTOS_MS = 300;

/** Espera crescente (dobra a cada falha, teto de 60 s) com variação de 0 a 20 % para espalhar os clientes. */
export function proximaEspera(tentativa: number, random: () => number = Math.random): number {
  const n = Math.max(0, Math.floor(Number.isFinite(tentativa) ? tentativa : 0));
  const base = Math.min(ESPERA_MAX_MS, ESPERA_INICIAL_MS * 2 ** Math.min(n, 16));
  const r = Math.min(1, Math.max(0, Number.isFinite(random()) ? random() : 0));
  return Math.min(ESPERA_MAX_MS, Math.round(base * (1 + 0.2 * r)));
}

/** O canal só fica aberto com a chave ligada, algum ouvinte e a aba visível. */
export function deveManterCanal(ligada: boolean, ouvintes: number, abaVisivel: boolean): boolean {
  return ligada && ouvintes > 0 && abaVisivel;
}

/** Intervalo do polling: null = sem polling (canal vivo, ou aba oculta com a chave ligada). Canal fora do ar: 15 s, como hoje. */
export function intervaloPolling(ligada: boolean, canalVivo: boolean, abaVisivel: boolean): number | null {
  if (!ligada) return POLLING_NORMAL_MS;
  if (canalVivo || !abaVisivel) return null;
  return POLLING_NORMAL_MS;
}

/**
 * O que fazer quando o EventSource fechou de vez (ele não expõe o status; a sondagem por fetch lê).
 * 404 (SSE desligado), 401 e 403 (sessão ou acesso): desiste. Demais (429, 503, rede, status desconhecido):
 * reabre com espera crescente, até MAX_FALHAS_SEM_ABRIR falhas seguidas sem abrir; depois desiste.
 */
export function acaoAposFalha(status: number | null, falhasSeguidas: number): 'reabrir' | 'desistir' {
  if (status === 404 || status === 401 || status === 403) return 'desistir';
  return falhasSeguidas >= MAX_FALHAS_SEM_ABRIR ? 'desistir' : 'reabrir';
}

export type TipoEventoCaixa = 'message.new' | 'message.status' | 'conversation.updated' | 'unread' | 'presence' | 'resync';
export interface EventoCaixa {
  tipo: TipoEventoCaixa;
  /** data já convertido; vazio se o JSON for inválido */
  dados: Record<string, unknown>;
}
const TIPOS: readonly string[] = ['message.new', 'message.status', 'conversation.updated', 'unread', 'presence', 'resync'];
export const TIPOS_EVENTO_CAIXA = TIPOS as readonly TipoEventoCaixa[];

export function lerEventoCaixa(tipo: string, data: unknown): EventoCaixa | null {
  if (!TIPOS.includes(tipo)) return null;
  let dados: Record<string, unknown> = {};
  try {
    const o = typeof data === 'string' ? JSON.parse(data) : null;
    if (o && typeof o === 'object' && !Array.isArray(o)) dados = o as Record<string, unknown>;
  } catch {
    // evento sem JSON útil: a releitura cobre
  }
  return { tipo: tipo as TipoEventoCaixa, dados };
}

export interface AcaoEvento {
  lista: boolean;
  mensagens: boolean;
}
const NADA: AcaoEvento = { lista: false, mensagens: false };

/** O que reler para um evento. Presença não relê nada; evento de outro cliente é ignorado. */
export function acaoDoEvento(ev: EventoCaixa, clientId: string, conversaAbertaId: string | null | undefined): AcaoEvento {
  if (ev.tipo === 'presence') return NADA;
  if (ev.tipo === 'resync') return { lista: true, mensagens: Boolean(conversaAbertaId) };
  const c = ev.dados.clientId;
  if (typeof c === 'string' && clientId && c !== clientId) return NADA;
  const conv = ev.dados.conversationId;
  const daAberta = Boolean(conversaAbertaId) && (typeof conv !== 'string' || conv === conversaAbertaId);
  if (ev.tipo === 'message.new' || ev.tipo === 'message.status') return { lista: true, mensagens: daAberta };
  return { lista: true, mensagens: false };
}

/** Soma várias ações numa só (rajada). */
export function somarAcoes(a: AcaoEvento, b: AcaoEvento): AcaoEvento {
  return { lista: a.lista || b.lista, mensagens: a.mensagens || b.mensagens };
}

/**
 * Junta o que já está na tela com o que a releitura trouxe, sem repetir id.
 * A versão do servidor vale; mensagem local ainda ausente no servidor (envio em andamento) continua no fim.
 */
export function juntarMensagens(atual: readonly InboxMessage[], doServidor: readonly InboxMessage[]): InboxMessage[] {
  const vistos = new Set<string>();
  const saida: InboxMessage[] = [];
  for (const m of doServidor) {
    if (vistos.has(m.id)) continue;
    vistos.add(m.id);
    saida.push(m);
  }
  for (const m of atual) {
    if (vistos.has(m.id)) continue;
    vistos.add(m.id);
    saida.push(m);
  }
  return saida;
}

/** Texto do aviso do responsável. Com presença real: "está respondendo" só se ele está na conversa. */
export function avisoResponsavel(
  assignedUserId: string | null | undefined,
  currentUserId: string | null | undefined,
  nomes: ReadonlyMap<string, string>,
  presenca: { ativa: boolean; ids: readonly string[] },
): string | null {
  if (!assignedUserId || assignedUserId === currentUserId) return null;
  const nome = nomes.get(assignedUserId);
  if (!nome) return null;
  if (!presenca.ativa) return `${nome} está respondendo`;
  return presenca.ids.includes(assignedUserId) ? `${nome} está respondendo` : `${nome} é o responsável`;
}
