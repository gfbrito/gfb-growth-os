/**
 * IG.poll-ui: regras puras da escolha de posts do gatilho de comentário.
 * Campo `midias` para o servidor: ids = só nesses posts; [] = qualquer post; ausente = não mexe na seleção gravada.
 */
export const POSTS_MAX = 20;
/** A consulta de comentários não lê post mais velho que isso (commentPoll.job.ts, JANELA_MIDIA_MS). */
export const DIAS_LIDOS = 7;

export const AVISO_QUALQUER_POST = 'Enquanto a Meta não libera o aviso automático de comentários, só os posts escolhidos são lidos.';

export interface EscolhaPosts {
  modo: 'posts' | 'qualquer';
  ids: string[];
  /** Falso = fluxo antigo que ninguém mexeu: o campo não vai para o servidor. */
  enviar: boolean;
}

/** Fluxo novo: "Só nestes posts". */
export const escolhaNova = (): EscolhaPosts => ({ modo: 'posts', ids: [], enviar: true });

function midiasDoGrafo(grafo: unknown): string[] | null {
  const m = (grafo as { gatilho?: { midias?: unknown } } | null | undefined)?.gatilho?.midias;
  return Array.isArray(m) ? m.map(String) : null;
}

/** Posts da versão alvo do fluxo; sem o campo no grafo, os que a lista devolve. */
export function postsDoFluxo(f: { grafo?: unknown; gatilho: { midias?: string[] } }): string[] {
  return midiasDoGrafo(f.grafo) ?? f.gatilho.midias ?? [];
}

/** Escolha de um fluxo que já existe. Quem já tem seleção reenvia a mesma, para a versão nova não perdê-la. */
export function escolhaDoFluxo(f: { grafo?: unknown; gatilho: { midias?: string[] } }): EscolhaPosts {
  const ids = postsDoFluxo(f);
  return { modo: ids.length > 0 ? 'posts' : 'qualquer', ids, enviar: ids.length > 0 || midiasDoGrafo(f.grafo) !== null };
}

export function midiasParaEnviar(e: EscolhaPosts | undefined): string[] | undefined {
  if (!e?.enviar) return undefined;
  return e.modo === 'posts' ? [...e.ids] : [];
}

export function erroDosPosts(e: EscolhaPosts | undefined): string | undefined {
  if (!e?.enviar || e.modo !== 'posts') return undefined;
  if (e.ids.length === 0) return 'Escolha pelo menos um post ou marque "Em qualquer post".';
  if (e.ids.length > POSTS_MAX) return `Escolha até ${POSTS_MAX} posts.`;
  return undefined;
}

export const mudarModo = (e: EscolhaPosts, modo: EscolhaPosts['modo']): EscolhaPosts => ({ ...e, modo, enviar: true });

/** Marca ou desmarca; passando do limite, a marcação nova é ignorada. */
export function alternarPost(e: EscolhaPosts, id: string): EscolhaPosts {
  if (e.ids.includes(id)) return { ...e, ids: e.ids.filter((x) => x !== id), enviar: true };
  if (e.ids.length >= POSTS_MAX) return e;
  return { ...e, ids: [...e.ids, id], enviar: true };
}

export function textoPosts(quantos: number): string {
  if (quantos === 0) return 'Qualquer post';
  return quantos === 1 ? '1 post' : `${quantos} posts`;
}

export function postAntigo(iso: string, agora: Date = new Date()): boolean {
  return agora.getTime() - new Date(iso).getTime() > DIAS_LIDOS * 24 * 3_600_000;
}
