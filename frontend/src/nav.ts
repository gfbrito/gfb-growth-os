// Leitura e escrita do endereço (?cliente=&aba=&sub=&conversa=), sem React.
// DECISAO PROVISÓRIA: D71 = sim (navegação própria, um arquivo, sem biblioteca).
// DECISAO PROVISÓRIA: D72 = o Voltar volta só entre telas grandes (lista de clientes e cliente).

export interface EstadoNav {
  cliente?: string;
  aba?: string;
  sub?: string;
  conversa?: string;
}

export type ModoHistorico = 'push' | 'replace' | 'nada';

const CHAVES = ['cliente', 'aba', 'sub', 'conversa'] as const;
const VALOR_OK = /^[A-Za-z0-9_-]{1,64}$/;

/** Lê o endereço. Valor vazio, longo ou com caractere fora de [A-Za-z0-9_-] é descartado. */
export function lerNav(search: string): EstadoNav {
  const q = new URLSearchParams(search);
  const estado: EstadoNav = {};
  for (const chave of CHAVES) {
    const valor = q.get(chave);
    if (valor && VALOR_OK.test(valor)) estado[chave] = valor;
  }
  return estado;
}

/** Monta o endereço na ordem cliente, aba, sub, conversa. Sem nada, devolve "/". */
export function montarNav(estado: EstadoNav): string {
  const partes = CHAVES.filter((c) => estado[c]).map((c) => `${c}=${encodeURIComponent(estado[c]!)}`);
  return partes.length ? `?${partes.join('&')}` : '/';
}

/** push quando muda a tela grande (D72); replace quando só muda aba, subaba ou conversa. */
export function modoHistorico(antes: EstadoNav, depois: EstadoNav, abaComHistorico: boolean): ModoHistorico {
  if (montarNav(antes) === montarNav(depois)) return 'nada';
  if (antes.cliente !== depois.cliente) return 'push';
  // Aba de histórico (1.17/r): entrar nela é push, para o Voltar sair da tela nova.
  if (abaComHistorico && antes.aba !== depois.aba) return 'push';
  return 'replace';
}

export interface HistoricoNav {
  pushState: (dados: unknown, titulo: string, url: string) => void;
  replaceState: (dados: unknown, titulo: string, url: string) => void;
}

/** Grava no histórico conforme modoHistorico. No modo nada, não chama nada. */
export function aplicarNav(hist: HistoricoNav, antes: EstadoNav, depois: EstadoNav, abaComHistorico: boolean): void {
  const modo = modoHistorico(antes, depois, abaComHistorico);
  if (modo === 'nada') return;
  const url = montarNav(depois);
  if (modo === 'push') hist.pushState(null, '', url);
  else hist.replaceState(null, '', url);
}

export type VistaEntrada = 'notifications' | 'tasks' | 'push-campaigns';

/** Link de entrada: ?view= (sem diferença de caixa) ou o caminho /notificacoes viram view; o resto é lerNav. */
export function lerEntrada(pathname: string, search: string): { view?: VistaEntrada; nav: EstadoNav } {
  const q = new URLSearchParams(search);
  const viewRaw = (q.get('view') || (pathname.replace(/\/+$/, '') === '/notificacoes' ? 'notificacoes' : '')).toLowerCase();
  const view =
    viewRaw === 'notificacoes' ? 'notifications' : viewRaw === 'tarefas' ? 'tasks' : viewRaw === 'notificacoes-personalizadas' ? 'push-campaigns' : undefined;
  return { view, nav: lerNav(search) };
}

/** Token do link público /r/<token>; null se o caminho não bate. */
export function tokenPublico(pathname: string): string | null {
  return /^\/r\/([A-Za-z0-9_-]{8,200})\/?$/.exec(pathname)?.[1] ?? null;
}
