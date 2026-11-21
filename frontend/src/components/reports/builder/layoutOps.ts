/**
 * Funções puras do layout do construtor de relatórios (arrastar e soltar).
 *
 * Regras gerais:
 * - Nenhuma função muta a entrada: sempre devolve um layout novo (ou o MESMO objeto quando nada mudou,
 *   o que permite ao histórico ignorar operações vazias).
 * - Determinísticas: quando precisam de id novo, recebem o gerador `genId` (padrão: crypto.randomUUID).
 *   Nos testes, passe um gerador fixo.
 * - Índices fora da faixa são limitados (clamp) em vez de lançar erro: a interface de arrastar pode
 *   calcular um índice "depois do último" e isso deve simplesmente ir para o fim.
 * Os limites espelham a validação do backend (PUT config / modelos): ≤ 80 blocos, textos ≤ 2000, ids únicos.
 */
import { SECOES, type BlockTipo, type ReportBlock, type ReportLayout, type SecaoKey } from '../report.types';

export const MAX_BLOCOS = 80;
export const MAX_TEXTO = 2000;
export const LARGURAS = [1, 2, 3, 4] as const;
export type Largura = ReportBlock['largura'];

export const TIPOS: readonly BlockTipo[] = [
  'secao', 'metrica', 'grafico', 'tabela', 'funil', 'metas', 'destaques', 'linha_do_tempo', 'entregas', 'instagram', 'nota', 'titulo', 'texto',
];
export const REFS_GRAFICO = ['trafego.diario', 'vendas.diario', 'instagram.seguidores'] as const;
export const REFS_TABELA = ['trafego.campanhas', 'trafego.criativos', 'vendas.top_produtos'] as const;
const METRICA_RE = /^(resumo|vendas|trafego)\.[A-Za-z0-9_]{1,60}$/;

/** Gerador padrão de ids (crypto.randomUUID; fora de contexto seguro cai num aleatório equivalente). */
export function novoId(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return 'b-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

export function layoutVazio(): ReportLayout {
  return { versao: 1, blocos: [] };
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
export const clampLargura = (n: number): Largura => clamp(Math.round(n), 1, 4) as Largura;

/** Posição do bloco no layout (-1 se não existe). */
export function indexOf(layout: ReportLayout, id: string): number {
  return layout.blocos.findIndex((b) => b.id === id);
}

/**
 * Insere `bloco` (sem id) na posição `index` (0 = início; ≥ tamanho = fim) com id novo.
 * Respeita MAX_BLOCOS: cheio, devolve o mesmo layout e `id: null`.
 */
export function inserirBloco(
  layout: ReportLayout,
  bloco: Omit<ReportBlock, 'id'>,
  index: number,
  genId: () => string = novoId,
): { layout: ReportLayout; id: string | null } {
  if (layout.blocos.length >= MAX_BLOCOS) return { layout, id: null };
  const id = idUnico(layout, genId);
  const novo: ReportBlock = { ...bloco, largura: clampLargura(bloco.largura), id };
  const i = clamp(Math.trunc(index), 0, layout.blocos.length);
  const blocos = [...layout.blocos.slice(0, i), novo, ...layout.blocos.slice(i)];
  return { layout: { ...layout, blocos }, id };
}

/**
 * Move o bloco `id` para que ele fique na posição de INSERÇÃO `paraIndex`, contada no layout ANTES da
 * remoção (é o índice que a interface de arrastar calcula: "soltar antes do bloco N").
 * Ex.: [A,B,C], mover A para 2 → [B,A,C]; mover A para 3 → [B,C,A]; mover C para 0 → [C,A,B].
 */
export function moverBloco(layout: ReportLayout, id: string, paraIndex: number): ReportLayout {
  const de = indexOf(layout, id);
  if (de < 0) return layout;
  let para = clamp(Math.trunc(paraIndex), 0, layout.blocos.length);
  if (para > de) para -= 1; // compensa a remoção do próprio bloco
  if (para === de) return layout;
  const blocos = layout.blocos.slice();
  const [b] = blocos.splice(de, 1);
  blocos.splice(para, 0, b);
  return { ...layout, blocos };
}

/** Move o bloco `delta` posições (−1 = uma para cima/antes, +1 = uma para baixo/depois). */
export function moverPor(layout: ReportLayout, id: string, delta: number): ReportLayout {
  const de = indexOf(layout, id);
  if (de < 0) return layout;
  const alvo = clamp(de + Math.trunc(delta), 0, layout.blocos.length - 1);
  // Converte posição final em índice de inserção (antes da remoção)
  return moverBloco(layout, id, alvo > de ? alvo + 1 : alvo);
}

/** Muda a largura (1-4 colunas). */
export function redimensionarBloco(layout: ReportLayout, id: string, largura: number): ReportLayout {
  const i = indexOf(layout, id);
  if (i < 0) return layout;
  const l = clampLargura(largura);
  if (layout.blocos[i].largura === l) return layout;
  const blocos = layout.blocos.slice();
  blocos[i] = { ...blocos[i], largura: l };
  return { ...layout, blocos };
}

/** Duplica o bloco logo depois do original, com id novo. */
export function duplicarBloco(
  layout: ReportLayout,
  id: string,
  genId: () => string = novoId,
): { layout: ReportLayout; id: string | null } {
  const i = indexOf(layout, id);
  if (i < 0) return { layout, id: null };
  const { id: _old, ...resto } = layout.blocos[i];
  return inserirBloco(layout, resto, i + 1, genId);
}

export function removerBloco(layout: ReportLayout, id: string): ReportLayout {
  const i = indexOf(layout, id);
  if (i < 0) return layout;
  return { ...layout, blocos: layout.blocos.filter((b) => b.id !== id) };
}

/**
 * Altera campos editáveis do bloco (titulo, texto, ref, largura). Campo com string vazia em `titulo`
 * é removido (sem título). O id e o tipo não mudam.
 */
export function atualizarBloco(
  layout: ReportLayout,
  id: string,
  patch: Partial<Pick<ReportBlock, 'titulo' | 'texto' | 'ref' | 'largura'>>,
): ReportLayout {
  const i = indexOf(layout, id);
  if (i < 0) return layout;
  const atual = layout.blocos[i];
  const novo: ReportBlock = { ...atual, ...patch, id: atual.id, tipo: atual.tipo };
  if (patch.largura !== undefined) novo.largura = clampLargura(patch.largura);
  if (novo.titulo === '' || novo.titulo === undefined) delete novo.titulo;
  if (novo.ref === '' || novo.ref === undefined) delete novo.ref;
  if (novo.texto === undefined) delete novo.texto;
  if (mesmoBloco(atual, novo)) return layout;
  const blocos = layout.blocos.slice();
  blocos[i] = novo;
  return { ...layout, blocos };
}

function mesmoBloco(a: ReportBlock, b: ReportBlock): boolean {
  return a.tipo === b.tipo && a.ref === b.ref && a.texto === b.texto && a.titulo === b.titulo && a.largura === b.largura && a.id === b.id;
}

function idUnico(layout: ReportLayout, genId: () => string): string {
  const usados = new Set(layout.blocos.map((b) => b.id));
  for (let t = 0; t < 20; t++) {
    const id = genId();
    if (id && !usados.has(id)) return id;
  }
  // Gerador devolvendo repetidos (teste mal configurado): sufixo garante unicidade
  let n = layout.blocos.length + 1;
  while (usados.has(`b${n}`)) n++;
  return `b${n}`;
}

/** Layout padrão equivalente ao relatório por seções: comentário geral + cada seção visível, largura total. */
export function layoutPadrao(secoes: readonly SecaoKey[] = SECOES, genId: () => string = novoId): ReportLayout {
  const ordem = SECOES.filter((s) => secoes.includes(s));
  let layout = layoutVazio();
  layout = inserirBloco(layout, { tipo: 'nota', ref: 'geral', largura: 4 }, 0, genId).layout;
  for (const s of ordem) layout = inserirBloco(layout, { tipo: 'secao', ref: s, largura: 4 }, layout.blocos.length, genId).layout;
  return layout;
}

// ---------- validação ----------

export interface ErroLayout {
  id: string | null; // bloco com problema (null = layout inteiro)
  mensagem: string;
}

function refValida(b: ReportBlock): boolean {
  const ref = b.ref;
  switch (b.tipo) {
    case 'secao':
      return !!ref && (SECOES as string[]).includes(ref);
    case 'metrica':
      return !!ref && METRICA_RE.test(ref);
    case 'grafico':
      return !!ref && (REFS_GRAFICO as readonly string[]).includes(ref);
    case 'tabela':
      return !!ref && (REFS_TABELA as readonly string[]).includes(ref);
    case 'nota':
      return !!ref && (ref === 'geral' || (SECOES as string[]).includes(ref));
    case 'instagram':
      return ref === undefined || (ref.length > 0 && ref.length <= 64);
    default:
      return ref === undefined;
  }
}

/** Valida o layout com as mesmas regras do backend. Lista vazia = válido. */
export function validarLayout(layout: unknown): ErroLayout[] {
  const erros: ErroLayout[] = [];
  const l = layout as ReportLayout | null;
  if (!l || typeof l !== 'object' || l.versao !== 1 || !Array.isArray(l.blocos)) {
    return [{ id: null, mensagem: 'Layout em formato desconhecido.' }];
  }
  if (l.blocos.length > MAX_BLOCOS) erros.push({ id: null, mensagem: `O relatório pode ter no máximo ${MAX_BLOCOS} blocos.` });
  const ids = new Set<string>();
  l.blocos.forEach((b, i) => {
    const pos = `Bloco ${i + 1}`;
    const id = typeof b?.id === 'string' ? b.id : null;
    if (!id) { erros.push({ id: null, mensagem: `${pos}: sem identificador.` }); return; }
    if (ids.has(id)) erros.push({ id, mensagem: `${pos}: identificador repetido.` });
    ids.add(id);
    if (!TIPOS.includes(b.tipo)) { erros.push({ id, mensagem: `${pos}: tipo desconhecido.` }); return; }
    if (!(LARGURAS as readonly number[]).includes(b.largura)) erros.push({ id, mensagem: `${pos}: largura deve ser de 1 a 4 colunas.` });
    if (!refValida(b)) erros.push({ id, mensagem: `${pos}: referência inválida para este tipo de bloco.` });
    if (b.texto !== undefined && (typeof b.texto !== 'string' || b.texto.length > MAX_TEXTO)) erros.push({ id, mensagem: `${pos}: texto com mais de ${MAX_TEXTO} caracteres.` });
    if (b.titulo !== undefined && (typeof b.titulo !== 'string' || b.titulo.length > MAX_TEXTO)) erros.push({ id, mensagem: `${pos}: título com mais de ${MAX_TEXTO} caracteres.` });
    if ((b.tipo === 'texto' || b.tipo === 'titulo') && !(b.texto ?? '').trim()) erros.push({ id, mensagem: `${pos}: escreva o texto do bloco.` });
  });
  return erros;
}

/** Normaliza um layout vindo da API (null/indefinido → null; blocos sem campos opcionais vazios). */
export function normalizarLayout(raw: unknown): ReportLayout | null {
  const l = raw as ReportLayout | null | undefined;
  if (!l || typeof l !== 'object' || !Array.isArray(l.blocos)) return null;
  return {
    versao: 1,
    blocos: l.blocos.map((b) => {
      const n: ReportBlock = { id: String(b.id), tipo: b.tipo, largura: clampLargura(Number(b.largura) || 4) };
      if (b.ref) n.ref = b.ref;
      if (typeof b.texto === 'string') n.texto = b.texto;
      if (b.titulo) n.titulo = b.titulo;
      return n;
    }),
  };
}

/** Dois layouts são iguais (para saber se há alterações não salvas)? */
export function layoutsIguais(a: ReportLayout | null, b: ReportLayout | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

// ---------- desfazer / refazer ----------

export interface Historico<T> {
  passado: T[];
  presente: T;
  futuro: T[];
  /** Chave da última alteração "agrupável" (ex.: digitação no mesmo campo). */
  ultimaChave: string | null;
}

export const LIMITE_HISTORICO = 100;

export function criarHistorico<T>(inicial: T): Historico<T> {
  return { passado: [], presente: inicial, futuro: [], ultimaChave: null };
}

/**
 * Registra um novo estado. Se `proximo` é o mesmo objeto que o presente, nada muda.
 * `chave` agrupa alterações seguidas (ex.: "texto:<id>"): enquanto a chave se repetir, o presente é
 * substituído sem criar novo passo de desfazer — digitar uma frase vira um único Ctrl+Z.
 */
export function registrar<T>(h: Historico<T>, proximo: T, chave: string | null = null): Historico<T> {
  if (proximo === h.presente) return h;
  if (chave !== null && chave === h.ultimaChave) {
    return { ...h, presente: proximo, futuro: [] };
  }
  const passado = [...h.passado, h.presente].slice(-LIMITE_HISTORICO);
  return { passado, presente: proximo, futuro: [], ultimaChave: chave };
}

export function desfazer<T>(h: Historico<T>): Historico<T> {
  if (h.passado.length === 0) return h;
  const anterior = h.passado[h.passado.length - 1];
  return { passado: h.passado.slice(0, -1), presente: anterior, futuro: [h.presente, ...h.futuro], ultimaChave: null };
}

export function refazer<T>(h: Historico<T>): Historico<T> {
  if (h.futuro.length === 0) return h;
  const [proximo, ...resto] = h.futuro;
  return { passado: [...h.passado, h.presente], presente: proximo, futuro: resto, ultimaChave: null };
}

/** Reinicia o histórico (ex.: ao carregar outro modelo). */
export function reiniciar<T>(estado: T): Historico<T> {
  return criarHistorico(estado);
}
