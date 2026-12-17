/**
 * Janela de 24 h e escolha de modelo na conversa do número oficial (3.1c): funções puras.
 * A janela conta da última mensagem RECEBIDA da pessoa. O portão de envio do backend recusa texto livre
 * 10 minutos antes das 24 h (sendGate.ts), então a tela fecha no mesmo ponto, para nunca prometer o que o envio recusa.
 */
export const JANELA_MS = 24 * 3600_000;
export const MARGEM_JANELA_MS = 10 * 60_000;
/** Faltando menos que isto, a tela avisa que está acabando. */
export const AVISO_FECHANDO_MS = 60 * 60_000;
const FUSO = 'America/Sao_Paulo';

/** VITE_INBOX_31C_ENABLED: só "1" liga a janela de 24 h e a escolha de modelo; desligada, nada muda. */
export function caixa31cLigada(env: string | undefined | null = import.meta.env?.VITE_INBOX_31C_ENABLED): boolean {
  return env === '1';
}

export type EstadoJanela = 'aberta' | 'fechada' | 'sem_entrada';

export interface JanelaCalculada {
  estado: EstadoJanela;
  /** instante em que o texto livre deixa de sair; null sem mensagem recebida */
  limite: number | null;
  /** milissegundos até o limite; 0 com a janela fechada */
  restanteMs: number;
  /** aberta, mas faltando pouco */
  fechandoEmBreve: boolean;
}

function paraMs(v: string | number | Date | null | undefined): number | null {
  if (v === null || v === undefined || v === '') return null;
  const ms = v instanceof Date ? v.getTime() : typeof v === 'number' ? v : Date.parse(v);
  return Number.isFinite(ms) ? ms : null;
}

/** Última mensagem recebida, na hora do provedor (lastInboundAt do servidor). A hora de gravação das mensagens não serve: entrada processada com atraso a estenderia. */
export function ultimaEntrada(servidor: string | number | Date | null | undefined): number | null {
  return paraMs(servidor);
}

/** Estado da janela: aberta até 23h50 depois da última mensagem recebida. */
export function calcularJanela(
  ultimaEntradaEm: string | number | Date | null | undefined,
  agora: number | Date,
): JanelaCalculada {
  const entrada = paraMs(ultimaEntradaEm);
  const now = paraMs(agora) ?? 0;
  if (entrada === null) return { estado: 'sem_entrada', limite: null, restanteMs: 0, fechandoEmBreve: false };
  const limite = entrada + JANELA_MS - MARGEM_JANELA_MS;
  if (now >= limite) return { estado: 'fechada', limite, restanteMs: 0, fechandoEmBreve: false };
  const restanteMs = limite - now;
  return { estado: 'aberta', limite, restanteMs, fechandoEmBreve: restanteMs <= AVISO_FECHANDO_MS };
}

/** "5 h 12 min", "12 min" ou "menos de 1 min". */
export function formatarRestante(restanteMs: number): string {
  if (!(restanteMs >= 60_000)) return 'menos de 1 min';
  const totalMin = Math.floor(restanteMs / 60_000);
  const h = Math.floor(totalMin / 60);
  const min = totalMin % 60;
  if (h === 0) return `${min} min`;
  return min === 0 ? `${h} h` : `${h} h ${min} min`;
}

function diaSP(ms: number): string {
  return new Date(ms).toLocaleDateString('en-CA', { timeZone: FUSO });
}

/** "14:20", ou "amanhã 02:10" quando o limite cai no dia seguinte. */
export function formatarHoraLimite(limite: number, agora: number | Date): string {
  const hora = new Date(limite).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: FUSO });
  return diaSP(limite) === diaSP(paraMs(agora) ?? 0) ? hora : `amanhã ${hora}`;
}

export interface TextoJanela {
  /** frase principal da faixa */
  titulo: string;
  /** frase de próximo passo */
  detalhe: string;
}

/** Textos da faixa (glossário: janela de 24 h = "Pode responder até HH:MM"). */
export function textoJanela(j: JanelaCalculada, agora: number | Date): TextoJanela {
  if (j.estado === 'aberta' && j.limite !== null) {
    return {
      titulo: `Pode responder até ${formatarHoraLimite(j.limite, agora)}`,
      detalhe: j.fechandoEmBreve
        ? `Faltam ${formatarRestante(j.restanteMs)}. Depois disso só sai um modelo aprovado.`
        : `Faltam ${formatarRestante(j.restanteMs)}.`,
    };
  }
  if (j.estado === 'sem_entrada') {
    return {
      titulo: 'A pessoa ainda não escreveu neste número',
      detalhe: 'Para começar a conversa, escolha um modelo aprovado.',
    };
  }
  return {
    titulo: 'Texto livre encerrado',
    detalhe: 'Faz quase 24 horas ou mais que a pessoa escreveu pela última vez, e o texto livre não sai mais. Escolha um modelo aprovado para recomeçar a conversa.',
  };
}

/** Texto livre só fica bloqueado em conversa oficial com a janela fechada. Chip EvoGo/Evolution nunca bloqueia. */
export function textoLivreBloqueado(oficial: boolean | null | undefined, j: JanelaCalculada): boolean {
  return oficial === true && j.estado !== 'aberta';
}

export interface VariavelModelo {
  componente: 'header' | 'body' | 'button';
  indice?: string;
  nome?: string;
  posicao: number;
}

export interface ModeloEscolha {
  name: string;
  language: string;
  category: string;
  corpo: string;
  variaveis: VariavelModelo[];
}

/** Nome do modelo para a tela: "pedido_saiu" vira "pedido saiu". */
export function rotuloModelo(m: Pick<ModeloEscolha, 'name'>): string {
  return m.name.replace(/_/g, ' ');
}

export function chaveModelo(m: Pick<ModeloEscolha, 'name' | 'language'>): string {
  return `${m.name}|${m.language}`;
}

/** Rótulo do campo de uma variável: "Variável 1 (texto)" ou, no modelo com nomes, "Variável nome". */
export function rotuloVariavel(v: VariavelModelo, indiceNaLista: number): string {
  const onde = v.componente === 'header' ? 'título' : v.componente === 'button' ? 'botão' : 'texto';
  return v.nome ? `Variável ${v.nome} (${onde})` : `Variável ${indiceNaLista + 1} (${onde})`;
}

/** Corpo do modelo com os valores já digitados; variável vazia continua visível como {{n}}. */
export function previaCorpo(modelo: ModeloEscolha, valores: readonly string[]): string {
  const doCorpo: string[] = [];
  modelo.variaveis.forEach((v, i) => {
    if (v.componente === 'body') doCorpo.push(valores[i] ?? '');
  });
  const nomes: string[] = [];
  for (const m of modelo.corpo.matchAll(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g)) if (!nomes.includes(m[1])) nomes.push(m[1]);
  return modelo.corpo.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (todo, nome: string) => {
    const v = (doCorpo[nomes.indexOf(nome)] ?? '').replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim();
    return v || todo;
  });
}

export const LIMITE_VALOR = 500;

/** Texto do erro de preenchimento, ou null quando dá para enviar. */
export function erroPreenchimento(modelo: ModeloEscolha | undefined, valores: readonly string[]): string | null {
  if (!modelo) return 'Escolha um modelo aprovado.';
  for (let i = 0; i < modelo.variaveis.length; i++) {
    const v = (valores[i] ?? '').trim();
    if (!v) return 'Preencha todas as variáveis do modelo.';
    if (v.length > LIMITE_VALOR) return `Cada variável aceita até ${LIMITE_VALOR} caracteres.`;
  }
  return null;
}

/** Lista de valores do tamanho certo ao trocar de modelo. */
export function valoresIniciais(modelo: ModeloEscolha | undefined): string[] {
  return modelo ? modelo.variaveis.map(() => '') : [];
}

export const TEXTO_ERRO_JANELA = 'Não deu para conferir a janela de 24 horas. O envio fica parado até conferir.';
