/**
 * Cálculos puros do arrastar e soltar (sem DOM): onde soltar e quantas colunas ao redimensionar.
 * A interface mede os retângulos dos blocos (getBoundingClientRect) e chama estas funções.
 */

export interface Retangulo { left: number; top: number; right: number; bottom: number }
export interface Alvo {
  /** Índice de inserção (0..n), no layout antes de remover o bloco arrastado. */
  index: number;
  /** Bloco ao lado do qual a marca de soltura aparece (null = canvas vazio). */
  alvoId: string | null;
  lado: 'antes' | 'depois';
}

/**
 * Índice de soltura para o ponteiro em (x, y).
 * - Dentro de um bloco: antes/depois pela metade horizontal (grade) ou vertical (uma coluna).
 * - Abaixo de todos: fim.
 * - Fora de blocos: o bloco mais próximo (primeiro na vertical, depois na horizontal) decide (acima → antes; abaixo → depois; na mesma faixa → pela metade horizontal).
 */
export function calcularAlvo(blocos: { id: string; rect: Retangulo }[], x: number, y: number, umaColuna: boolean): Alvo {
  const n = blocos.length;
  if (n === 0) return { index: 0, alvoId: null, lado: 'antes' };
  const maxBottom = Math.max(...blocos.map((b) => b.rect.bottom));
  if (y > maxBottom) return { index: n, alvoId: blocos[n - 1].id, lado: 'depois' };

  let melhor = 0;
  let melhorDist = Infinity;
  for (let i = 0; i < n; i++) {
    const r = blocos[i].rect;
    const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
    const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
    // Prioriza a mesma faixa vertical (linha da grade); dentro dela, o mais próximo na horizontal
    const d = dy * 1e6 + dx;
    if (d < melhorDist) { melhorDist = d; melhor = i; }
    if (d === 0) break;
  }
  const r = blocos[melhor].rect;
  const id = blocos[melhor].id;
  let depois: boolean;
  if (y < r.top) depois = false;
  else if (y > r.bottom) depois = true;
  else if (umaColuna) depois = y > (r.top + r.bottom) / 2;
  else depois = x > (r.left + r.right) / 2;
  return depois ? { index: melhor + 1, alvoId: id, lado: 'depois' } : { index: melhor, alvoId: id, lado: 'antes' };
}

/**
 * Largura (1-4) ao arrastar a alça: largura inicial + deslocamento em colunas, arredondado.
 * `passo` = largura de uma coluna + o espaço entre colunas (px).
 */
export function larguraPorArraste(inicial: number, dx: number, passo: number): 1 | 2 | 3 | 4 {
  if (!(passo > 0)) return Math.min(4, Math.max(1, Math.round(inicial))) as 1 | 2 | 3 | 4;
  return Math.min(4, Math.max(1, Math.round(inicial + dx / passo))) as 1 | 2 | 3 | 4;
}
