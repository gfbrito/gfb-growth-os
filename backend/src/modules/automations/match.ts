/**
 * Casamento de palavra, puro. O plano põe isto em modules/instagram/match.ts,
 * mas o motor não pode importar modules/instagram; fica aqui até a IG.3b decidir.
 */

export function normalizar(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}@.]+/gu, " ")
    .trim();
}

function tokens(texto: string): string[] {
  return normalizar(texto)
    .split(" ")
    .map((t) => t.replace(/^[.@]+|[.@]+$/g, ""))
    .filter(Boolean);
}

/** Verdadeiro se alguma palavra (ou expressão) aparece inteira no texto, sem ligar para acento e caixa. */
export function casaPalavra(texto: string, palavras: string[]): boolean {
  const alvo = ` ${tokens(texto).join(" ")} `;
  return palavras.some((p) => {
    const t = tokens(p);
    return t.length > 0 && alvo.includes(` ${t.join(" ")} `);
  });
}

export const PALAVRAS_SAIDA = ["sair", "parar", "pare", "cancelar", "stop"];

/** A mensagem inteira é um pedido de saída ("SAIR", "sair."). "Não quero sair" não conta. */
export function pediuSaida(texto: string): boolean {
  const t = tokens(texto);
  return t.length === 1 && PALAVRAS_SAIDA.includes(t[0] ?? "");
}

export function opcaoEscolhida(texto: string, opcoes: string[]): string | null {
  const t = tokens(texto).join(" ");
  return opcoes.find((o) => tokens(o).join(" ") === t) ?? null;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function dadoValido(dado: "email" | "telefone" | "texto", valor: string): boolean {
  const v = valor.trim();
  if (dado === "email") return EMAIL.test(v);
  if (dado === "telefone") {
    const d = v.replace(/\D/g, "");
    return d.length >= 10 && d.length <= 13;
  }
  return v.length > 0;
}
