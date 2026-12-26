import { erroDosPosts, escolhaDoFluxo, escolhaNova, midiasParaEnviar, type EscolhaPosts } from './posts.ts';

/**
 * Regras puras da tela de automações do Instagram (IG.9a): chave, papéis, validação do formulário,
 * textos de estado, gatilho e última execução, e qual é o próximo passo de cada automação.
 * O servidor repete as mesmas regras; aqui só evitamos o ida e volta.
 */

/** VITE_IG_AUTOMATIONS_UI_ENABLED: só "1" mostra a aba Automações. */
export function igAutomacoesUiLigada(env: string | undefined | null = import.meta.env?.VITE_IG_AUTOMATIONS_UI_ENABLED): boolean {
  return env === '1';
}

export type EstadoFluxo = 'ligado' | 'desligado' | 'teste';

export interface FluxoLista {
  id: string;
  nome: string;
  estado: EstadoFluxo;
  status: string;
  gatilho: { tipo: 'comentario'; palavras: string[]; midias?: string[] };
  resposta: string | null;
  editavel: boolean;
  /** IG.9b: grafo da versão alvo, para o editor em lista. */
  grafo?: unknown;
  /** 4.12: canal da conta do fluxo (null ou ausente = Instagram, como os da IG.9a) e se o número do WhatsApp é oficial. */
  canal?: 'instagram' | 'whatsapp' | null;
  oficial?: boolean;
  ultimaExecucaoEm: string | null;
  alteracaoPendente: boolean;
  simulada: boolean;
  podeLigar: boolean;
  atualizadoEm: string;
}

export const NOME_MAX = 80;
export const PALAVRAS_MAX = 10;
export const PALAVRA_MAX = 60;
export const RESPOSTA_MAX = 1000;
export const PALAVRAS_SAIDA = ['sair', 'parar', 'pare', 'cancelar', 'stop'];

/** Papéis do backend (UserRole): montar e simular = OWNER, ADMIN, GESTOR; ligar e desligar = OWNER, ADMIN. */
export function podeMontar(role: string | null | undefined): boolean {
  return role === 'SUPER_ADMIN' || role === 'OWNER' || role === 'ADMIN' || role === 'GESTOR';
}
export function podeLigarDesligar(role: string | null | undefined): boolean {
  return role === 'SUPER_ADMIN' || role === 'OWNER' || role === 'ADMIN';
}

export interface Formulario {
  nome: string;
  /** Texto do campo: palavras separadas por vírgula ou linha. */
  palavras: string;
  resposta: string;
  /** IG.poll-ui: só no Instagram; ausente (WhatsApp) não mexe na seleção. */
  posts?: EscolhaPosts;
}

const norm = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

/** Mesma tokenização do motor (match.ts): pontuação some, só letras, números, @ e ponto contam. */
function tokensDoMotor(texto: string): string[] {
  return texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}@.]+/gu, ' ')
    .trim()
    .split(' ')
    .map((t) => t.replace(/^[.@]+|[.@]+$/g, ''))
    .filter(Boolean);
}
/** O motor trata essa palavra, sozinha, como pedido de saída ("sair!", "STOP."). */
export function ehPalavraDeSaida(p: string): boolean {
  const t = tokensDoMotor(p);
  return t.length === 1 && PALAVRAS_SAIDA.includes(t[0]!);
}

export function lerPalavras(texto: string): string[] {
  const vistas = new Set<string>();
  const out: string[] = [];
  for (const parte of texto.split(/[,\n]/)) {
    const t = parte.trim().replace(/\s+/g, ' ');
    if (!t || vistas.has(norm(t))) continue;
    vistas.add(norm(t));
    out.push(t);
  }
  return out;
}

export interface ErrosFormulario {
  nome?: string;
  palavras?: string;
  resposta?: string;
  posts?: string;
}

export function validarFormulario(f: Formulario): ErrosFormulario {
  const e: ErrosFormulario = {};
  const nome = f.nome.trim();
  const palavras = lerPalavras(f.palavras);
  const resposta = f.resposta.trim();
  if (!nome) e.nome = 'Dê um nome à automação.';
  else if (Array.from(nome).length > NOME_MAX) e.nome = `O nome pode ter até ${NOME_MAX} caracteres.`;
  if (palavras.length === 0) e.palavras = 'Informe pelo menos uma palavra que a pessoa vai comentar.';
  else if (palavras.length > PALAVRAS_MAX) e.palavras = `Use até ${PALAVRAS_MAX} palavras.`;
  else if (palavras.some((p) => Array.from(p).length > PALAVRA_MAX)) e.palavras = `Cada palavra pode ter até ${PALAVRA_MAX} caracteres.`;
  else if (palavras.some(ehPalavraDeSaida)) {
    e.palavras = 'Palavras de saída (sair, parar, pare, cancelar, stop) não podem ligar uma automação.';
  }
  if (!resposta) e.resposta = 'Escreva a resposta que a pessoa recebe no Direct.';
  else if (Array.from(resposta).length > RESPOSTA_MAX) e.resposta = `A resposta pode ter até ${RESPOSTA_MAX} caracteres.`;
  const posts = erroDosPosts(f.posts);
  if (posts) e.posts = posts;
  return e;
}

export const formularioValido = (f: Formulario): boolean => Object.keys(validarFormulario(f)).length === 0;

export function formularioVazio(): Formulario {
  return { nome: '', palavras: '', resposta: '', posts: escolhaNova() };
}

export function formularioDoFluxo(f: FluxoLista): Formulario {
  const form = { nome: f.nome, palavras: f.gatilho.palavras.join(', '), resposta: f.resposta ?? '' };
  return f.canal === 'whatsapp' ? form : { ...form, posts: escolhaDoFluxo(f) };
}

export function corpoDoFormulario(f: Formulario): { nome: string; palavras: string[]; resposta: string; midias?: string[] } {
  const midias = midiasParaEnviar(f.posts);
  return { nome: f.nome.trim(), palavras: lerPalavras(f.palavras), resposta: f.resposta.trim(), ...(midias ? { midias } : {}) };
}

export function rotuloEstado(f: Pick<FluxoLista, 'estado' | 'status'>): string {
  if (f.estado === 'ligado') return 'Ligado';
  if (f.estado === 'teste') return 'Em teste, sem envio';
  return f.status === 'pausado_por_sinal' ? 'Desligado pelo sistema' : 'Desligado';
}

export function textoGatilho(palavras: readonly string[]): string {
  if (palavras.length === 0) return 'Comentário com uma palavra';
  return `Comentário com ${palavras.map((p) => `"${p}"`).join(' ou ')}`;
}

export function textoUltimaExecucao(iso: string | null, agora: Date = new Date()): string {
  if (!iso) return 'Ainda não executou';
  const ms = agora.getTime() - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return 'Ainda não executou';
  const min = Math.floor(Math.max(ms, 0) / 60000);
  if (min < 1) return 'agora há pouco';
  if (min < 60) return `há ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `há ${h} h`;
  const d = Math.floor(h / 24);
  return d === 1 ? 'há 1 dia' : `há ${d} dias`;
}

export type AcaoAtivacao = 'desligar' | 'simular' | 'ligar' | 'nenhuma';

export interface PassoAtivacao {
  acao: AcaoAtivacao;
  /** Texto do botão principal da linha. */
  botao: string;
  /** O botão Ligar fica desligado até simular. */
  ligarLiberado: boolean;
  dica: string;
}

/** O próximo passo: ligar só vale depois de simular a versão atual (editou, simula de novo). */
export function passoDaAtivacao(f: Pick<FluxoLista, 'estado' | 'podeLigar' | 'simulada' | 'alteracaoPendente'>): PassoAtivacao {
  if (!f.podeLigar) {
    return f.estado === 'desligado'
      ? { acao: 'nenhuma', botao: 'Ligar', ligarLiberado: false, dica: 'Edite a automação para criar uma versão e poder ligar.' }
      : { acao: 'desligar', botao: 'Desligar', ligarLiberado: false, dica: '' };
  }
  const rotulo = f.alteracaoPendente ? 'Ativar alterações' : 'Ligar';
  if (!f.simulada) {
    return {
      acao: 'simular',
      botao: rotulo,
      ligarLiberado: false,
      dica: f.alteracaoPendente
        ? 'A automação foi editada. Simule a versão nova antes de ativar.'
        : 'Simule antes de ligar. Nada é enviado ao Instagram.',
    };
  }
  return { acao: 'ligar', botao: rotulo, ligarLiberado: true, dica: 'Simulação feita. Pode ligar.' };
}

/** Corpo da simulação: um comentário com a primeira palavra do gatilho. */
export function corpoDaSimulacao(f: Pick<FluxoLista, 'gatilho'>): { tipoEvento: 'comentario'; texto: string } {
  return { tipoEvento: 'comentario', texto: f.gatilho.palavras[0] ?? '' };
}

export interface RelatoSimulacao {
  sucesso: boolean;
  motivoFalha: string | null;
  gatilhoCasou: boolean;
  envios: Array<{ nodeId: string; texto: string }>;
  cobertura?: { completa: boolean; nosEnvioFaltantes?: string[]; ramosBotoesFaltantes?: string[] };
  liberadoParaAtivar: boolean;
}

export function resumoDaSimulacao(r: RelatoSimulacao): { ok: boolean; titulo: string; envios: string[] } {
  const ok = r.sucesso && r.liberadoParaAtivar;
  const titulo = ok
    ? 'Simulação feita. Nada foi enviado ao Instagram.'
    : `A simulação não passou. ${r.motivoFalha ?? (r.gatilhoCasou ? 'Confira o texto da resposta.' : 'A palavra não foi reconhecida.')}`;
  return { ok, titulo, envios: r.envios.map((e) => e.texto) };
}

const MSG_CODIGO: Record<string, string> = {
  SIMULATION_REQUIRED: 'Simule esta versão antes de ligar.',
  SIMULATION_INCOMPLETE: 'A simulação não cobriu todos os passos. Simule de novo.',
  VERSION_HASH_MISMATCH: 'A versão mudou. Simule de novo antes de ligar.',
  INVALID_GRAPH: 'A automação tem um problema. Confira o texto e as palavras.',
  INVALID_FORM: 'Confira os campos do formulário.',
  NOT_RUNNING: 'A automação já estava desligada.',
  FLOW_NOT_FOUND: 'Automação não encontrada. Atualize a lista.',
  NO_VERSION: 'Salve a automação antes de ligar.',
  FORBIDDEN_ROLE: 'Seu usuário não pode fazer isso. Peça à agência.',
  ATTENDANT_DENIED: 'Seu usuário não pode fazer isso. Peça à agência.',
  IG_TOKEN: 'A conexão com o Instagram precisa ser refeita. Peça à agência.',
  IG_LIMITE: 'A Meta limitou as consultas agora. Tente de novo em alguns minutos.',
  IG_INDISPONIVEL: 'O Instagram não respondeu. Tente de novo.',
};

/** Texto de erro para a pessoa: código conhecido primeiro, depois o status. */
export function mensagemDoErro(status: number, code?: string | null, padrao = 'Não foi possível concluir. Tente de novo.'): string {
  if (code && MSG_CODIGO[code]) return MSG_CODIGO[code];
  if (status === 403) return 'Seu usuário não tem acesso a Automações. Peça ao responsável do cliente.';
  if (status === 404) return 'Automações não estão disponíveis para este cliente.';
  if (status === 0) return 'Sem conexão com o servidor. Verifique a internet e tente de novo.';
  return padrao;
}
