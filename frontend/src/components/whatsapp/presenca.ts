/**
 * 3.2d: "Fulano está vendo esta conversa". Lógica pura (sem React) para teste em node.
 * O servidor manda o evento `presence` no canal SSE só com ids e o tipo; o nome vem da lista
 * da equipe que a tela já pode ler. Sem evento novo em 30 s, some.
 * D39 provisória: só "vendo".
 */
export const PRESENCA_TTL_MS = 30_000;
export const PRESENCA_BATIDA_MS = 10_000;

export type EventoPresenca = { clientId: string; conversationId: string; userId: string; tipo: string; ttlMs?: number };
/** userId → hora (ms) em que some. */
export type EstadoPresenca = Map<string, number>;

/** Lê o data do evento SSE; devolve null se faltar campo. */
export function lerEventoPresenca(data: string): EventoPresenca | null {
  try {
    const o = JSON.parse(data);
    if (!o || typeof o !== 'object') return null;
    const { clientId, conversationId, userId, tipo, ttlMs } = o as Record<string, unknown>;
    if (typeof clientId !== 'string' || typeof conversationId !== 'string' || typeof userId !== 'string' || tipo !== 'vendo') return null;
    return { clientId, conversationId, userId, tipo, ttlMs: typeof ttlMs === 'number' ? ttlMs : undefined };
  } catch {
    return null;
  }
}

/** Soma o evento ao estado se for da conversa aberta e de outra pessoa. Devolve o mesmo estado se não mudou. */
export function aplicarPresenca(
  estado: EstadoPresenca,
  ev: EventoPresenca,
  aberta: { clientId: string; conversationId: string } | null,
  meuId: string | undefined,
  now: number,
): EstadoPresenca {
  if (!aberta || ev.clientId !== aberta.clientId || ev.conversationId !== aberta.conversationId) return estado;
  if (meuId && ev.userId === meuId) return estado;
  const ttl = Math.min(Math.max(ev.ttlMs ?? PRESENCA_TTL_MS, 1_000), PRESENCA_TTL_MS);
  const novo = new Map(estado);
  novo.set(ev.userId, now + ttl);
  return novo;
}

/** Ids ainda válidos agora. */
export function presentes(estado: EstadoPresenca, now: number): string[] {
  return [...estado].filter(([, ate]) => ate > now).map(([id]) => id);
}

/** Texto da tela. Nome desconhecido (a lista da equipe não veio) vira "Outra pessoa da equipe". */
export function textoPresenca(ids: string[], nomes: Record<string, string>): string {
  if (ids.length === 0) return '';
  if (ids.length > 1) return `${ids.length} pessoas da equipe estão vendo esta conversa`;
  const nome = nomes[ids[0]]?.trim();
  return nome ? `${nome} está vendo esta conversa` : 'Outra pessoa da equipe está vendo esta conversa';
}

/**
 * Máquina do ciclo de vida (batida e canal), pura para teste em node.
 * - aceita: o servidor aceitou uma batida (204); só então o canal pode abrir.
 * - desligada: batida respondeu 403 ou 404 (chave desligada ou conversa fora do acesso): para de bater e fecha o canal.
 * - canalDesarmado: o canal fechou de vez (EventSource em CLOSED, por exemplo 404 com o SSE desligado): não reabre.
 */
export type CicloPresenca = { aceita: boolean; desligada: boolean; canalDesarmado: boolean };
export type AcaoPresenca =
  | { tipo: 'batida-ok' }
  | { tipo: 'batida-erro'; status: number }
  | { tipo: 'canal-erro'; fechado: boolean };
export type ContextoPresenca = { clientId: string; conversationId: string | undefined; abaVisivel: boolean };

export const CICLO_INICIAL: CicloPresenca = { aceita: false, desligada: false, canalDesarmado: false };

export function reduzirCiclo(s: CicloPresenca, a: AcaoPresenca): CicloPresenca {
  switch (a.tipo) {
    case 'batida-ok':
      // resposta atrasada depois de desligar não religa
      return s.desligada || s.aceita ? s : { ...s, aceita: true };
    case 'batida-erro':
      return a.status === 403 || a.status === 404 ? { ...s, aceita: false, desligada: true } : s;
    case 'canal-erro':
      // erro passageiro (o navegador reconecta sozinho) não desarma
      return a.fechado ? { ...s, aceita: false, canalDesarmado: true } : s;
  }
}

const temConversa = (c: ContextoPresenca) => Boolean(c.clientId && c.conversationId);

export function deveBater(s: CicloPresenca, c: ContextoPresenca): boolean {
  return !s.desligada && c.abaVisivel && temConversa(c);
}

export function deveAbrirCanal(s: CicloPresenca, c: ContextoPresenca): boolean {
  return s.aceita && !s.desligada && !s.canalDesarmado && c.abaVisivel && temConversa(c);
}
