/**
 * Caixa de Direct do Instagram (IG.dm-ui): tipos do contrato da API, cliente tipado e regras puras da tela.
 * Contrato: /api/automations/direct (sempre com ?clientId=). Nenhuma resposta traz token, page id nem IGSID.
 */
import { ApiError, apiFetch } from '../../api.ts';

/** VITE_IG_DM_INBOX_UI_ENABLED: só "1" mostra "Direct do Instagram" no menu. */
export function igDmInboxUiLigada(env: string | undefined | null = import.meta.env?.VITE_IG_DM_INBOX_UI_ENABLED): boolean {
  return env === '1';
}

export type TipoMensagem = 'texto' | 'resposta_story' | 'mencao_story' | 'anexo' | 'nao_suportada';
export type OrigemMensagem = 'contato' | 'equipe' | 'automacao' | 'instagram';
export type StatusMensagem = 'recebida' | 'enviada' | 'falhou' | 'nao_confirmada';

export interface DirectContato { username: string | null; nome: string | null; fotoUrl: string | null; contatoId: string | null }
export interface DirectJanela { aberta: boolean; fechaEm: string | null; motivo?: string | null }

export interface DirectStatus {
  ligada: boolean;
  envioLigado: boolean;
  contas: { id: string; username: string; ultimaBusca: string | null; ultimaBuscaOk: boolean | null }[];
}

export interface DirectConversaResumo {
  id: string;
  contaId: string;
  contato: DirectContato;
  ultimaMensagem: { texto: string | null; tipo: TipoMensagem; direcao: 'in' | 'out'; em: string } | null;
  naoLidas: number;
  janela: DirectJanela;
  automacoes: { optOut: boolean; pausadas: boolean };
}

export type DirectOptOut = { ativo: false } | { ativo: true; desde: string; origem: string; podeDesfazer: boolean };
export interface DirectAutomacoes {
  optOut: DirectOptOut;
  pausa: { ativa: boolean; ate: string | null; tipo: 'ate_retomar' | 'atendente' | null; podeAlterar: boolean };
}

export interface DirectCabecalho {
  id: string;
  contato: DirectContato;
  janela: DirectJanela;
  automacoes: DirectAutomacoes;
  podeEnviar: boolean;
  motivoNaoEnvia: string | null;
}

export interface DirectMensagem {
  id: string;
  direcao: 'in' | 'out';
  origem: OrigemMensagem;
  tipo: TipoMensagem;
  texto: string | null;
  story: { id: string; miniaturaUrl: string | null } | null;
  anexo: { tipo: string; url: string | null } | null;
  status: StatusMensagem;
  erro: string | null;
  enviadaPor: { nome: string } | null;
  em: string;
}

export interface DirectMensagensPagina { mensagens: DirectMensagem[]; cursorAntes: string | null; cursorDepois: string | null }
export interface DirectEnvio { mensagem: DirectMensagem; httpStatus: number }

export type Fetcher = <T = unknown>(url: string, opts?: { method?: string; body?: unknown; signal?: AbortSignal }) => Promise<T>;

export interface DirectApi {
  status(): Promise<DirectStatus>;
  conversas(cursor?: string | null): Promise<{ conversas: DirectConversaResumo[]; proximoCursor: string | null }>;
  conversa(id: string): Promise<DirectCabecalho>;
  mensagens(id: string, p?: { depois?: string | null; antes?: string | null }): Promise<DirectMensagensPagina>;
  enviar(id: string, texto: string, pedidoId: string): Promise<DirectEnvio>;
  marcarLida(id: string): Promise<{ naoLidas: number }>;
  pausar(id: string, pausar: boolean): Promise<{ automacoes: DirectAutomacoes }>;
  desfazerOptOut(id: string, motivo: string): Promise<{ automacoes: DirectAutomacoes }>;
  sincronizar(): Promise<{ agendada: boolean }>;
}

const BASE = '/api/automations/direct';

/** Cliente da API. `fetcher` permite trocar por um mock nos testes. */
export function criarDirectApi(clientId: string, fetcher: Fetcher = apiFetch as Fetcher): DirectApi {
  const q = (extra: Record<string, string | number | null | undefined> = {}) => {
    const p = new URLSearchParams({ clientId });
    for (const [k, v] of Object.entries(extra)) if (v !== null && v !== undefined && v !== '') p.set(k, String(v));
    return `?${p.toString()}`;
  };
  const c = (id: string) => `${BASE}/conversations/${encodeURIComponent(id)}`;
  return {
    status: () => fetcher<DirectStatus>(`${BASE}/status${q()}`),
    conversas: (cursor) => fetcher(`${BASE}/conversations${q({ cursor, limit: 30 })}`),
    conversa: (id) => fetcher<DirectCabecalho>(`${c(id)}${q()}`),
    mensagens: (id, p = {}) => fetcher<DirectMensagensPagina>(`${c(id)}/messages${q({ depois: p.depois, antes: p.antes, limit: 50 })}`),
    async enviar(id, texto, pedidoId) {
      // 200 (repetido), 201 (novo) e 202 (não confirmada) devolvem { mensagem }.
      const r = await fetcher<{ mensagem: DirectMensagem }>(`${c(id)}/messages${q()}`, { method: 'POST', body: { texto, pedidoId } });
      return { mensagem: r.mensagem, httpStatus: r.mensagem?.status === 'nao_confirmada' ? 202 : 201 };
    },
    marcarLida: (id) => fetcher(`${c(id)}/read${q()}`, { method: 'POST' }),
    pausar: (id, pausar) => fetcher(`${c(id)}/automations/pause${q()}`, { method: 'POST', body: { pausar } }),
    desfazerOptOut: (id, motivo) => fetcher(`${c(id)}/optout/revoke${q()}`, { method: 'POST', body: { motivo } }),
    sincronizar: () => fetcher(`${BASE}/sync${q()}`, { method: 'POST' }),
  };
}

/** 404 IG_DM_OFF = chave desligada no servidor: o item some do menu. */
export function chaveDesligada(e: unknown): boolean {
  return e instanceof ApiError && e.status === 404 && e.code === 'IG_DM_OFF';
}

// ---------- textos ----------
export const TXT_FORA_JANELA = 'Fora da janela de 24 h do Instagram';
export const TXT_NAO_LIBERADA = 'Caixa de Direct ainda não liberada para este cliente';
export const TXT_OPTOUT = 'Pediu para não receber automações (PARAR)';
export const TXT_PAUSADAS = 'Automações pausadas';
export const TXT_NAO_SUPORTADA = 'Mensagem não suportada. Veja no app do Instagram.';
export const TXT_STORY_INDISPONIVEL = 'Story indisponível';
export const TXT_ENVIO_NAO_CONFIRMADO = 'Envio não confirmado; confira no Instagram';

export function textoVazio(username: string | null | undefined): string {
  const alvo = username ? `@${username.replace(/^@/, '')}` : 'sua conta';
  return `Nenhuma conversa ainda. Quando alguém mandar um Direct para ${alvo}, ela aparece aqui.`;
}

export const TEXTO_MAX = 1000;

export function nomeContato(c: DirectContato): string {
  if (c.username) return `@${c.username.replace(/^@/, '')}`;
  return c.nome || 'Contato';
}

export function inicialContato(c: DirectContato): string {
  const base = (c.nome || c.username || '?').replace(/^@/, '').trim();
  return (base[0] || '?').toUpperCase();
}

/** Só imagens e links https (o link do CDN expira; nunca aceita javascript: ou data:). */
export function urlSegura(u: string | null | undefined): string | null {
  if (!u) return null;
  return /^https:\/\//i.test(u) ? u : null;
}

// ---------- horários ----------
const pad = (n: number) => String(n).padStart(2, '0');
export const horaCurta = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** "agora", "5 min", "3 h", "ontem", "21/12". */
export function horarioRelativo(iso: string | null | undefined, agora: Date = new Date()): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const seg = Math.floor((agora.getTime() - d.getTime()) / 1000);
  if (seg < 60) return 'agora';
  if (seg < 3600) return `${Math.floor(seg / 60)} min`;
  const mesmoDia = d.toDateString() === agora.toDateString();
  if (mesmoDia) return `${Math.floor(seg / 3600)} h`;
  const ontem = new Date(agora); ontem.setDate(agora.getDate() - 1);
  if (d.toDateString() === ontem.toDateString()) return 'ontem';
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
}

/** "Janela aberta até 14:02" (no mesmo dia) ou "Janela aberta até 23/12 14:02". */
export function textoJanelaAberta(fechaEm: string | null | undefined, agora: Date = new Date()): string | null {
  if (!fechaEm) return null;
  const d = new Date(fechaEm);
  if (Number.isNaN(d.getTime())) return null;
  const dia = d.toDateString() === agora.toDateString() ? '' : `${pad(d.getDate())}/${pad(d.getMonth() + 1)} `;
  return `Janela aberta até ${dia}${horaCurta(d)}`;
}

export function dataHoraCurta(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${horaCurta(d)}`;
}

// ---------- prévia e legendas ----------
export function previaUltima(m: DirectConversaResumo['ultimaMensagem']): string {
  if (!m) return 'Sem mensagens';
  const prefixo = m.direcao === 'out' ? 'Você: ' : '';
  switch (m.tipo) {
    case 'resposta_story': return `${prefixo}Respondeu ao seu story${m.texto ? `: ${m.texto}` : ''}`;
    case 'mencao_story': return `${prefixo}Mencionou você em um story`;
    case 'anexo': return `${prefixo}${m.texto || 'Enviou um anexo'}`;
    case 'nao_suportada': return `${prefixo}Mensagem não suportada`;
    default: return `${prefixo}${m.texto ?? ''}`;
  }
}

/** Quem mandou, para a bolha da equipe/automação. null para mensagens do contato. */
export function legendaOrigem(m: Pick<DirectMensagem, 'direcao' | 'origem' | 'enviadaPor'>): string | null {
  if (m.direcao !== 'out') return null;
  if (m.origem === 'automacao') return 'Automação';
  if (m.origem === 'equipe') return m.enviadaPor?.nome ? `Enviada por ${m.enviadaPor.nome}` : 'Enviada pela equipe';
  return 'Enviada pelo app do Instagram';
}

export function legendaStatus(m: Pick<DirectMensagem, 'status' | 'erro'>): string | null {
  if (m.status === 'falhou') return m.erro ? `Não foi enviada: ${m.erro}` : 'Não foi enviada';
  if (m.status === 'nao_confirmada') return TXT_ENVIO_NAO_CONFIRMADO;
  return null;
}

export function legendaPausa(p: DirectAutomacoes['pausa']): string | null {
  if (!p.ativa) return null;
  return TXT_PAUSADAS;
}

// ---------- envio ----------
/** Mensagem clara para cada falha do envio (409, 422, 502 e demais). */
export function erroEnvio(e: unknown): string {
  if (!(e instanceof ApiError)) return 'Não foi possível enviar. Tente de novo.';
  const msg = e.message && e.message !== 'Não foi possível concluir o pedido.' ? e.message : '';
  switch (e.status) {
    case 409:
      if (e.code === 'JANELA_FECHADA') return TXT_FORA_JANELA;
      if (e.code === 'ENVIO_DESLIGADO') return msg || 'Envio desligado';
      if (e.code === 'ENVIOS_PAUSADOS') return msg || 'Envios do Instagram pausados pela agência';
      return msg || 'Não foi possível enviar agora.';
    case 422: return msg || 'Escreva uma mensagem de 1 a 1000 caracteres.';
    case 502: return msg ? `O Instagram não aceitou a mensagem: ${msg}` : 'O Instagram não aceitou a mensagem. Tente de novo em instantes.';
    case 403: return 'Você não tem permissão para responder por aqui.';
    case 404: return 'Esta conversa não está mais disponível.';
    case 0: return msg || 'Sem conexão. A mensagem não foi enviada; tente de novo.';
    default: return msg || 'Não foi possível enviar. Tente de novo.';
  }
}

/** Em falha de envio o mesmo pedidoId é reaproveitado para o texto repetido; texto novo gera outro. */
export interface PedidoEnvio { texto: string; id: string }
export function pedidoParaEnvio(atual: PedidoEnvio | null, texto: string, novoId: () => string): PedidoEnvio {
  return atual && atual.texto === texto ? atual : { texto, id: novoId() };
}

export function novoUuid(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const h = '0123456789abcdef';
  let s = '';
  for (let i = 0; i < 36; i++) {
    if (i === 8 || i === 13 || i === 18 || i === 23) s += '-';
    else if (i === 14) s += '4';
    else if (i === 19) s += h[8 + Math.floor(Math.random() * 4)];
    else s += h[Math.floor(Math.random() * 16)];
  }
  return s;
}

export interface EstadoEnvio { podeEnviar: boolean; foraDaJanela: boolean; aviso: string | null; janelaAberta: string | null }

/** Decide o que o campo de resposta mostra. Só `podeEnviar` do servidor libera o botão. */
export function estadoDoEnvio(h: Pick<DirectCabecalho, 'podeEnviar' | 'janela' | 'motivoNaoEnvia'>, agora: Date = new Date()): EstadoEnvio {
  if (h.podeEnviar) return { podeEnviar: true, foraDaJanela: false, aviso: null, janelaAberta: textoJanelaAberta(h.janela.fechaEm, agora) };
  const foraDaJanela = !h.janela.aberta;
  return { podeEnviar: false, foraDaJanela, aviso: h.motivoNaoEnvia || (foraDaJanela ? TXT_FORA_JANELA : 'Envio indisponível'), janelaAberta: null };
}

/** Junta as mensagens novas do polling às que já estão na tela (por id; a nova substitui a antiga) e ordena por horário. */
export function mesclarMensagens(atuais: DirectMensagem[], novas: DirectMensagem[]): DirectMensagem[] {
  const mapa = new Map<string, DirectMensagem>();
  for (const m of atuais) mapa.set(m.id, m);
  for (const m of novas) mapa.set(m.id, m);
  return [...mapa.values()].sort((a, b) => (a.em < b.em ? -1 : a.em > b.em ? 1 : a.id < b.id ? -1 : 1));
}
