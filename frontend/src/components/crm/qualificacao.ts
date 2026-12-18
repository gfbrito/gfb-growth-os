/**
 * 6.5/2: regras puras da qualificação de lead por IA (CRM e tela de aprovação): chave, papéis, formatação, validação
 * da edição e textos. A nota é sugestão da IA, revisada pela agência: só a aprovada aparece como dado do lead; a
 * pendente aparece só como "aguardando aprovação". O servidor repete a chave, o papel e a validação.
 */

/** VITE_AI_QUALIFY_UI_ENABLED: só "1" liga. */
export function qualificacaoUiLigada(env: string | undefined | null = import.meta.env?.VITE_AI_QUALIFY_UI_ENABLED): boolean {
  return env === '1';
}

export const TIPO_QUALIFICACAO = 'LEAD_QUALIFICATION';
export const MOTIVO_MAX = 280;
export const ACAO_MAX = 140;

export interface QualificacaoLead {
  nota: 1 | 2 | 3 | 4 | 5;
  motivo: string;
  proximaAcao: string;
  /** Data da aprovação (ISO). */
  aprovadaEm: string;
  editada: boolean;
}

/** Mesmos papéis do servidor: só quem aprova vê e dispara. */
export function podeQualificar(role: string | null | undefined): boolean {
  return role === 'SUPER_ADMIN' || role === 'OWNER' || role === 'ADMIN' || role === 'GESTOR';
}

export const TEXTOS_QUALIFICACAO = {
  titulo: 'Nota do lead (sugestão da IA)',
  aviso: 'Sugestão da IA, revisada pela agência. Serve para priorizar o contato; não muda o lead sozinha.',
  aguardando: 'Aguardando aprovação',
  aguardandoDetalhe: 'A IA sugeriu uma nota para este lead. Ela só vale depois que a agência aprovar, na aba Automações.',
  semNota: 'Este lead ainda não tem nota aprovada.',
  botao: 'Qualificar com IA',
  botaoLead: 'Pedir nota da IA para este lead',
  confirmarTitulo: 'Pedir nota da IA?',
  somenteAnuncio: 'A nota vale só para leads que vieram de anúncio.',
} as const;

export const rotuloNota = (n: number): string => ({ 1: 'Muito baixa', 2: 'Baixa', 3: 'Média', 4: 'Alta', 5: 'Muito alta' } as Record<number, string>)[n] ?? 'Sem nota';

/** "4 de 5 (Alta)". */
export const textoNota = (n: number): string => `${n} de 5 (${rotuloNota(n)})`;

export function dataAprovacao(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
}

/** Resumo de uma linha para a lista: "Nota 4 de 5 (Alta), aprovada em 18/12/2026". */
export function resumoNaLista(q: QualificacaoLead): string {
  const quando = dataAprovacao(q.aprovadaEm);
  return `Nota ${textoNota(q.nota)}${quando ? `, aprovada em ${quando}` : ''}`;
}

export interface Qualificacao { nota: number; motivo: string; proxima_acao: string }

/** Lê o JSON da sugestão ({nota, motivo, proxima_acao}). Fora do formato: null (a tela mostra o texto como veio). */
export function lerQualificacao(texto: string | null | undefined): Qualificacao | null {
  if (typeof texto !== 'string') return null;
  let s = texto.trim();
  const cerca = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(s);
  if (cerca) s = cerca[1].trim();
  if (!s.startsWith('{') || !s.endsWith('}')) return null;
  try {
    const o = JSON.parse(s) as Record<string, unknown>;
    if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
    if (typeof o.nota !== 'number' || !Number.isInteger(o.nota) || o.nota < 1 || o.nota > 5) return null;
    if (typeof o.motivo !== 'string' || !o.motivo.trim() || typeof o.proxima_acao !== 'string' || !o.proxima_acao.trim()) return null;
    return { nota: o.nota, motivo: o.motivo.trim(), proxima_acao: o.proxima_acao.trim() };
  } catch {
    return null;
  }
}

export interface EdicaoQualificacao { nota: string; motivo: string; proximaAcao: string }
export type ErrosEdicao = Partial<Record<'nota' | 'motivo' | 'proximaAcao', string>>;

/** Mesmas regras do servidor. Devolve só os campos com problema. */
export function validarEdicaoQualificacao(e: EdicaoQualificacao): ErrosEdicao {
  const erros: ErrosEdicao = {};
  const n = Number(e.nota);
  if (!/^[1-5]$/.test(String(e.nota).trim()) || !Number.isInteger(n)) erros.nota = 'Escolha uma nota de 1 a 5.';
  const m = Array.from(e.motivo.trim()).length;
  if (m === 0) erros.motivo = 'Escreva o motivo da nota.';
  else if (m > MOTIVO_MAX) erros.motivo = `O motivo passa de ${MOTIVO_MAX} caracteres.`;
  const a = Array.from(e.proximaAcao.trim()).length;
  if (a === 0) erros.proximaAcao = 'Escreva a próxima ação.';
  else if (a > ACAO_MAX) erros.proximaAcao = `A próxima ação passa de ${ACAO_MAX} caracteres.`;
  return erros;
}

/** Texto que vai ao servidor na edição: o mesmo JSON que a IA grava. */
export const textoDaEdicao = (e: EdicaoQualificacao): string =>
  JSON.stringify({ nota: Number(e.nota), motivo: e.motivo.trim(), proxima_acao: e.proximaAcao.trim() });

export const edicaoDe = (q: Qualificacao): EdicaoQualificacao => ({ nota: String(q.nota), motivo: q.motivo, proximaAcao: q.proxima_acao });

/** Resposta do POST de disparo -> texto para a pessoa. */
export function mensagemDoLote(r: { enfileirados: number; ignorados: number }): string {
  if (r.enfileirados === 0) return 'Nenhum lead entrou na fila: os leads de anúncio deste filtro já têm nota pedida ou esperando aprovação.';
  const ignorados = r.ignorados > 0 ? ` ${r.ignorados} ficaram de fora porque já tinham nota pedida ou esperando aprovação.` : '';
  return `${r.enfileirados} ${r.enfileirados === 1 ? 'lead entrou' : 'leads entraram'} na fila. As notas aparecem na aba Automações, em Sugestões da IA, para a agência aprovar.${ignorados}`;
}

export function mensagemDoErroLote(status: number, code?: string | null, doServidor?: string): string {
  if (code === 'LOTE_GRANDE' || code === 'INVALID_FILTER' || code === 'INVALID_LEADS' || code === 'INVALID_BODY') return doServidor || 'Não foi possível montar o lote. Refine o filtro e tente de novo.';
  if (code === 'DISABLED' || code === 'NOT_READY') return 'A nota por IA ainda não está ligada para este cliente. Fale com o suporte.';
  if (code === 'CANCELADO') return 'Este cliente está cancelado.';
  if (status === 403) return 'Só a agência pode pedir a nota da IA.';
  if (status === 404) return 'A nota por IA ainda não está disponível para este cliente.';
  if (status === 0) return 'Sem conexão com o servidor. Verifique a internet e tente de novo.';
  return 'Não foi possível pedir a nota. Tente de novo.';
}

/** Resumo do lote ({estados}) em frase curta. */
export function textoDoResumo(r: { total: number; estados: Record<string, number>; concluido: boolean }): string {
  const e = r.estados;
  const partes = [
    e.feito ? `${e.feito} pronto${e.feito === 1 ? '' : 's'} para aprovar` : '',
    (e.na_fila ?? 0) + (e.processando ?? 0) ? `${(e.na_fila ?? 0) + (e.processando ?? 0)} em andamento` : '',
    e.falhou ? `${e.falhou} com falha` : '',
    e.pulado ? `${e.pulado} pulado${e.pulado === 1 ? '' : 's'}` : '',
  ].filter(Boolean);
  return `${r.concluido ? 'Lote concluído' : 'Lote em andamento'}: ${partes.join(', ') || 'sem leads'}.`;
}
