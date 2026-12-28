/**
 * FIX-sending-incerto: decisões puras do resolvedor (sem import: a suíte unitária roda sem variáveis de ambiente).
 */

/** Relógios do banco e da Meta podem divergir um pouco. */
const FOLGA_RELOGIO_MS = 5 * 60_000;

export type RespostaListada = { id: string; texto: string; autorId: string | null; autorNome: string | null; em: Date | null };

/** O comentário pai diz que a página respondeu (visto pela Meta) depois da aprovação: não é ausência. */
export function metaRespondeuDepois(c: { replyStatus: string; answeredSource: string | null; answeredAt: Date | null }, aprovada: Date): boolean {
  return c.replyStatus === "ANSWERED" && c.answeredSource === "meta" && (!c.answeredAt || c.answeredAt.getTime() >= aprovada.getTime() - FOLGA_RELOGIO_MS);
}

const normalizar = (s: string): string => s.normalize("NFC").replace(/\s+/g, " ").trim();

export type Busca = { achou: RespostaListada } | { naoExiste: true } | { incerto: string };

/**
 * Pura: a resposta aprovada está entre as respostas do comentário? Na dúvida, "incerto". `textos` são as formas que
 * podem ter sido enviadas; `usados` são ids já atribuídos a outra sugestão.
 */
export function procurarResposta(
  respostas: RespostaListada[],
  p: { textos: string[]; igUserId: string; usuario: string | null; aprovadaEm: Date; usados: Set<string> },
): Busca {
  const alvos = new Set(p.textos.map(normalizar).filter(Boolean));
  const usuario = p.usuario?.replace(/^@/, "").toLowerCase() || null;
  let duvida: string | null = null;
  let achou: RespostaListada | null = null;
  for (const r of respostas) {
    const nome = r.autorNome?.replace(/^@/, "").toLowerCase() || null;
    const daPagina = r.autorId === p.igUserId || (!!usuario && nome === usuario);
    // Só é "de outra pessoa" com certeza quando dá para comparar o usuário da página com o do autor.
    const deOutro = !daPagina && !!usuario && !!nome;
    if (deOutro) continue;
    const igual = alvos.has(normalizar(r.texto));
    if (igual && daPagina && !p.usados.has(r.id)) { achou ??= r; continue; }
    if (igual) duvida = daPagina ? "há uma resposta igual, já ligada a outra aprovação" : "há uma resposta com o mesmo texto sem autor identificado";
    else if (!r.em || r.em.getTime() >= p.aprovadaEm.getTime() - FOLGA_RELOGIO_MS) {
      duvida ??= daPagina ? "a página respondeu com outro texto depois da aprovação" : "há uma resposta sem autor identificado depois da aprovação";
    }
  }
  if (achou) return { achou };
  return duvida ? { incerto: duvida } : { naoExiste: true };
}
