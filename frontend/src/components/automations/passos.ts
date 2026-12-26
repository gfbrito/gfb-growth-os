/**
 * Regras puras do editor em lista (IG.9b): passos em ordem, desvio por botão sem arrastar, conversão de e para o
 * grafo do motor, validação por passo e tradução dos erros do servidor para o passo certo.
 * O servidor valida de novo na publicação (validarGrafo); aqui só evitamos o ida e volta e dizemos onde está o erro.
 *
 * Para acrescentar um tipo de passo (ex.: os da IG.7b/1) basta uma linha em CATALOGO, um ramo em montarNo/lerNo e
 * um ramo em errosDoPasso. Grafo com tipo que não está no CATALOGO não abre no editor (nada é perdido em silêncio).
 */
import { PALAVRAS_MAX, lerPalavras, validarFormulario } from './automacoes.ts';

/** VITE_IG_FLOW_EDITOR_ENABLED: só "1" mostra o editor em lista. */
export function igEditorPassosLigado(env: string | undefined | null = import.meta.env?.VITE_IG_FLOW_EDITOR_ENABLED): boolean {
  return env === '1';
}

/** VITE_WA_FLOW_EDITOR_ENABLED (4.12): só "1" deixa o editor em lista abrir os fluxos do WhatsApp. */
export function waEditorPassosLigado(env: string | undefined | null = import.meta.env?.VITE_WA_FLOW_EDITOR_ENABLED): boolean {
  return env === '1';
}

export type Canal = 'instagram' | 'whatsapp';

/** Modelo aprovado do número oficial (GET /flows/:id/whatsapp-templates). Um rótulo por variável, na ordem dos valores. */
export interface ModeloAprovado { nome: string; idioma: string; categoria: string; corpo: string; variaveis: string[] }

/** Onde o fluxo roda. `modelos` null = lista ainda não lida (ou indisponível): a existência do modelo não é conferida na tela. */
export interface ContextoEditor { canal: Canal; oficial: boolean; modelos: ModeloAprovado[] | null; /** A lista de modelos veio cortada: modelo fora dela não é tratado como não aprovado. */ truncado?: boolean }
export const CONTEXTO_IG: ContextoEditor = { canal: 'instagram', oficial: false, modelos: null };

export const TEXTO_PASSO_MAX = 1000;
/** Mesmo limite do backend (modeloMotor.ts) para o valor de cada variável do modelo. */
export const VALOR_MODELO_MAX = 500;
/** Mesmo limite do backend (modeloMotor.ts, VALORES_MODELO_MAX): até 20 valores por modelo. */
export const VALORES_MODELO_MAX = 20;
/** O texto livre do número oficial fecha 10 minutos antes das 24 h (modeloMotor.ts, MARGEM_JANELA_OFICIAL_MS). */
export const MARGEM_JANELA_MIN = 10;
export const TEXTO_MARGEM_JANELA = `Dentro da janela de 24 h o texto sai como você escreveu, mas o envio livre fecha ${MARGEM_JANELA_MIN} minutos antes (às 23h50 depois da última mensagem da pessoa). Nessa margem e depois dela só sai modelo.`;
/** No WhatsApp o motor não limita a espera; a tela limita a 7 dias para evitar engano. */
export const ESPERA_HORAS_MAX_WA = 168;
/** Limite da Meta para o texto de um botão (o servidor ainda não confere este limite). */
export const BOTAO_MAX = 20;
export const BOTOES_QTD_MAX = 3;
export const ESPERA_HORAS_MAX = 24;
export const TITULO_TAREFA_MAX = 200;
export const ETAPAS = ['NOVO', 'CONTATO', 'QUALIFICADO', 'VENDA'] as const;
export const NOME_ETAPA: Record<string, string> = { NOVO: 'Novo', CONTATO: 'Em contato', QUALIFICADO: 'Qualificado', VENDA: 'Venda', DESQUALIFICADO: 'Desqualificado' };
/** Condição por etapa aceita também DESQUALIFICADO (mover etapa não). */
export const ETAPAS_CONDICAO = [...ETAPAS, 'DESQUALIFICADO'] as const;
export const ORIGENS = ['ORGANIC', 'ADS', 'INDICATION', 'IMPORT', 'MANUAL'] as const;
export const NOME_ORIGEM: Record<string, string> = { ORGANIC: 'Orgânica', ADS: 'Anúncio', INDICATION: 'Indicação', IMPORT: 'Importação', MANUAL: 'Cadastro manual' };
export const DIAS_SEMANA = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'] as const;
export type CondTipo = 'etiqueta' | 'campo' | 'etapa' | 'origem' | 'horario' | 'janela' | 'descadastrado';
/** Condições da 4.9: só os fluxos do WhatsApp usam. */
export const CONDICOES_WA: ReadonlyArray<{ tipo: CondTipo; nome: string }> = [
  { tipo: 'etiqueta', nome: 'Se o contato tem a etiqueta' },
  { tipo: 'campo', nome: 'Se o contato tem o campo preenchido' },
  { tipo: 'etapa', nome: 'Se o lead está na etapa' },
  { tipo: 'origem', nome: 'Se o lead veio de' },
  { tipo: 'horario', nome: 'Se está dentro do horário' },
  { tipo: 'janela', nome: 'Se a janela de 24 h está aberta' },
  { tipo: 'descadastrado', nome: 'Se o contato pediu para sair' },
];
export const VARIAVEIS = ['first_name', 'username'] as const;

export type TipoPasso =
  | 'mensagem' | 'botoes' | 'espera' | 'condicao' | 'etiqueta' | 'campo' | 'humano'
  | 'pedir_dado' | 'iniciar_lead' | 'mover_etapa' | 'criar_tarefa' | 'resposta_publica' | 'modelo';

/** Destino de uma saída: o próximo da lista, o fim, "continua esperando" (sem aresta, só no "outro" dos botões) ou o id de um passo. */
export type Destino = '@proximo' | '@fim' | '@espera' | string;

export interface Passo {
  id: string;
  tipo: TipoPasso;
  texto: string;
  textoInvalido: string;
  opcoes: string[];
  horas: string;
  condTipo: CondTipo;
  /** Etiqueta, campo, etapa ou origem, conforme o tipo da condição. */
  condValor: string;
  /** Condição de horário: hora de início e de fim (0 a 24) e dias (0 = domingo); sem dia = todos. */
  horaDe: string;
  horaAte: string;
  dias: number[];
  /** Modelo aprovado: nome e idioma da Meta e um valor por variável. Na mensagem, é o modelo de reserva da janela fechada. */
  modeloNome: string;
  modeloIdioma: string;
  modeloValores: string[];
  /** Quando o passo não pode sair (janela fechada sem modelo): para a automação ou segue para o próximo passo. */
  semModelo: 'parar' | 'seguir';
  /** Campos do nó que a tela não edita (ex.: imagem): voltam como estavam ao salvar. */
  extras: Record<string, unknown>;
  etiqueta: string;
  acao: 'adicionar' | 'remover';
  campo: string;
  valor: string;
  nota: string;
  dado: 'email' | 'telefone' | 'texto';
  etapa: string;
  titulo: string;
  saidas: Record<string, Destino>;
}

interface ItemCatalogo {
  tipo: TipoPasso;
  nome: string;
  ajuda: string;
  sideEffect: 'nenhum' | 'envio' | 'contato' | 'atendimento' | 'crm' | 'publico';
  /** Passo que não segue para nenhum outro. */
  terminal?: boolean;
}

/** Tipos que o motor aceita hoje (graph.ts, TIPOS_NO, sem "fim"). Cada um sai com a mesma regra de sideEffect do servidor. */
export const CATALOGO: readonly ItemCatalogo[] = [
  { tipo: 'mensagem', nome: 'Enviar mensagem', ajuda: 'Manda um texto no Direct.', sideEffect: 'envio' },
  { tipo: 'botoes', nome: 'Mensagem com botões', ajuda: 'Manda um texto com até 3 botões e escolhe o caminho pelo botão.', sideEffect: 'envio' },
  { tipo: 'pedir_dado', nome: 'Pedir e-mail ou telefone', ajuda: 'Pergunta e confere a resposta. Você escolhe o caminho se ela servir e se não servir.', sideEffect: 'envio' },
  { tipo: 'espera', nome: 'Esperar', ajuda: 'Pausa antes do próximo passo.', sideEffect: 'nenhum' },
  { tipo: 'condicao', nome: 'Se o contato tem etiqueta ou campo', ajuda: 'Segue por um caminho se tem, por outro se não tem.', sideEffect: 'nenhum' },
  { tipo: 'etiqueta', nome: 'Etiquetar contato', ajuda: 'Coloca ou tira uma etiqueta.', sideEffect: 'contato' },
  { tipo: 'campo', nome: 'Gravar campo do contato', ajuda: 'Guarda um valor no contato.', sideEffect: 'contato' },
  { tipo: 'humano', nome: 'Passar para a equipe', ajuda: 'A automação para e a equipe atende. Termina aqui.', sideEffect: 'atendimento', terminal: true },
  { tipo: 'iniciar_lead', nome: 'Criar lead', ajuda: 'Cria o lead no painel.', sideEffect: 'crm' },
  { tipo: 'mover_etapa', nome: 'Mover etapa do lead', ajuda: 'Muda a etapa do lead no funil.', sideEffect: 'crm' },
  { tipo: 'criar_tarefa', nome: 'Criar tarefa para a equipe', ajuda: 'Abre uma tarefa com o título que você escrever.', sideEffect: 'atendimento' },
  { tipo: 'resposta_publica', nome: 'Responder no comentário', ajuda: 'Responde em público ao comentário que abriu a conversa.', sideEffect: 'publico' },
  { tipo: 'modelo', nome: 'Enviar modelo aprovado', ajuda: 'Manda um modelo aprovado pela Meta. Sai dentro e fora da janela de 24 h.', sideEffect: 'envio' },
];

/** Passos do WhatsApp que não existem no Instagram, e o contrário. */
const SO_INSTAGRAM: readonly TipoPasso[] = ['botoes', 'pedir_dado', 'resposta_publica'];

/** Tipos que o fluxo pode ter. WhatsApp: sem botões, pedido de dado e resposta pública; modelo só no número oficial com a lista lida. */
export function catalogoDoCanal(ctx: ContextoEditor): ItemCatalogo[] {
  if (ctx.canal === 'whatsapp') {
    return CATALOGO.filter((c) => !SO_INSTAGRAM.includes(c.tipo) && (c.tipo !== 'modelo' || (ctx.oficial && ctx.modelos !== null)))
      .map((c) => (c.tipo === 'mensagem' ? { ...c, nome: 'Enviar texto', ajuda: 'Manda um texto no WhatsApp. Fora da janela de 24 h só sai um modelo aprovado.' } : c));
  }
  return CATALOGO.filter((c) => c.tipo !== 'modelo');
}

const POR_TIPO = new Map<string, ItemCatalogo>(CATALOGO.map((c) => [c.tipo, c]));
export const nomeDoTipo = (t: string, canal: Canal = 'instagram'): string => (canal === 'whatsapp' && t === 'mensagem' ? 'Enviar texto' : POR_TIPO.get(t)?.nome ?? t);
export const ehTerminal = (t: TipoPasso): boolean => POR_TIPO.get(t)?.terminal === true;

/** Chaves de saída de um passo, na ordem de exibição. Botão tem chave por posição (b0, b1), para trocar o texto sem perder o desvio. */
export function rotulosDoPasso(p: Pick<Passo, 'tipo' | 'opcoes'>): string[] {
  switch (p.tipo) {
    case 'botoes': return [...p.opcoes.map((_, i) => `b${i}`), 'outro'];
    case 'condicao': return ['sim', 'nao'];
    case 'pedir_dado': return ['valido', 'invalido'];
    case 'humano': return [];
    default: return ['proximo'];
  }
}

/** Rótulo da aresta no grafo do motor: o texto do botão, ou a própria chave nos outros passos. */
export function rotuloMotor(p: Pick<Passo, 'tipo' | 'opcoes'>, chave: string): string {
  if (p.tipo === 'botoes' && /^b\d+$/.test(chave)) return p.opcoes[Number(chave.slice(1))] ?? '';
  return chave;
}

export function textoDoRotulo(p: Pick<Passo, 'tipo' | 'opcoes'> & { condTipo?: CondTipo }, chave: string): string {
  if (p.tipo === 'botoes') {
    if (chave === 'outro') return 'Se responder outra coisa';
    const t = rotuloMotor(p, chave);
    return t ? `Se clicar em "${t}"` : `Se clicar no botão ${Number(chave.slice(1)) + 1}`;
  }
  const rotulo = chave;
  if (p.tipo === 'condicao') {
    const simples = p.condTipo === undefined || p.condTipo === 'etiqueta' || p.condTipo === 'campo';
    return rotulo === 'sim' ? (simples ? 'Se tiver' : 'Se sim') : (simples ? 'Se não tiver' : 'Se não');
  }
  if (p.tipo === 'pedir_dado') return rotulo === 'valido' ? 'Se a resposta servir' : 'Se a resposta não servir';
  return 'Depois';
}

/** Destino padrão de uma saída nova: linear segue a lista; desvio termina até a pessoa escolher. */
export const destinoPadrao = (rotulo: string): Destino => (rotulo === 'proximo' ? '@proximo' : rotulo === 'outro' ? '@espera' : '@fim');

/** Garante uma saída para cada rótulo atual e tira as que não valem mais; destino que sumiu vira "Termina aqui". */
export function normalizarSaidas(p: Passo, ids: readonly string[]): Passo {
  const saidas: Record<string, Destino> = {};
  for (const r of rotulosDoPasso(p)) {
    const atual = p.saidas[r];
    saidas[r] = atual === undefined ? destinoPadrao(r) : atual.startsWith('@') || ids.length === 0 || ids.includes(atual) ? atual : '@fim';
  }
  return { ...p, saidas };
}

/** Acrescenta um botão (até o máximo) com destino "Termina aqui". */
export function acrescentarBotao(passos: readonly Passo[], id: string): Passo[] {
  return passos.map((p) => (p.id === id && p.opcoes.length < BOTOES_QTD_MAX ? normalizarSaidas({ ...p, opcoes: [...p.opcoes, ''] }, passos.map((x) => x.id)) : p));
}

/** Tira o botão da posição; os desvios dos botões seguintes sobem uma posição. */
export function removerBotao(passos: readonly Passo[], id: string, indice: number): Passo[] {
  return passos.map((p) => {
    if (p.id !== id || p.tipo !== 'botoes' || p.opcoes.length <= 1) return p;
    const saidas: Record<string, Destino> = {};
    const novas = p.opcoes.filter((_, i) => i !== indice);
    novas.forEach((_, i) => { saidas[`b${i}`] = p.saidas[`b${i < indice ? i : i + 1}`] ?? '@fim'; });
    saidas.outro = p.saidas.outro ?? '@espera';
    return { ...p, opcoes: novas, saidas };
  });
}

export function passoVazio(tipo: TipoPasso, id: string): Passo {
  const p: Passo = {
    id, tipo, texto: '', textoInvalido: '', opcoes: tipo === 'botoes' ? ['', ''] : [], horas: '1', condTipo: 'etiqueta',
    condValor: '', horaDe: '8', horaAte: '18', dias: [], modeloNome: '', modeloIdioma: '', modeloValores: [], semModelo: 'parar', extras: {}, etiqueta: '', acao: 'adicionar', campo: '', valor: '', nota: '', dado: 'email', etapa: 'CONTATO', titulo: '', saidas: {},
  };
  return normalizarSaidas(p, []);
}

export function novoId(passos: readonly Passo[]): string {
  const usados = new Set(passos.map((p) => p.id));
  let n = passos.length + 1;
  while (usados.has(`p${n}`)) n += 1;
  return `p${n}`;
}

export function acrescentar(passos: readonly Passo[], tipo: TipoPasso): Passo[] {
  return [...passos, passoVazio(tipo, novoId(passos))];
}

export function mover(passos: readonly Passo[], de: number, para: number): Passo[] {
  if (de === para || de < 0 || para < 0 || de >= passos.length || para >= passos.length) return [...passos];
  const copia = [...passos];
  const [item] = copia.splice(de, 1);
  copia.splice(para, 0, item!);
  return copia;
}

/** Quantas saídas de outros passos apontam para este passo (o texto da confirmação de excluir). */
export function apontamParaPasso(passos: readonly Passo[], id: string): number {
  let n = 0;
  for (const p of passos) if (p.id !== id) for (const d of Object.values(p.saidas)) if (d === id) n += 1;
  return n;
}

/** Texto da confirmação: "botões" quando só botões apontam para o passo, "caminhos" quando há condição, dado ou passo comum. */
export function textoConfirmaExcluir(n: number, soBotoes = true): string {
  if (soBotoes) return n === 1 ? '1 botão aponta para este passo.' : `${n} botões apontam para este passo.`;
  return n === 1 ? '1 caminho aponta para este passo.' : `${n} caminhos apontam para este passo.`;
}

export function textoApontam(passos: readonly Passo[], id: string): string {
  const n = apontamParaPasso(passos, id);
  const soBotoes = passos.every((p) => p.id === id || p.tipo === 'botoes' || !Object.values(p.saidas).includes(id));
  return textoConfirmaExcluir(n, soBotoes);
}

/** Tira o passo; quem apontava para ele passa a terminar. As saídas "o próximo" seguem a lista sozinhas. */
export function remover(passos: readonly Passo[], id: string): Passo[] {
  const resto = passos.filter((p) => p.id !== id);
  const ids = resto.map((p) => p.id);
  return resto.map((p) => normalizarSaidas(p, ids));
}

/** Muda campos de um passo (a saída de cada botão é por posição, então corrigir uma letra não perde o desvio). */
export function atualizar(passos: readonly Passo[], id: string, mudanca: Partial<Passo>): Passo[] {
  const ids = passos.map((p) => p.id);
  return passos.map((p) => (p.id === id ? normalizarSaidas({ ...p, ...mudanca }, ids) : p));
}

/** Id do passo para onde a saída vai; null quando termina. */
export function idDoDestino(passos: readonly Passo[], indice: number, rotulo: string): string | null {
  const d = passos[indice]?.saidas[rotulo] ?? destinoPadrao(rotulo);
  if (d === '@fim' || d === '@espera') return null;
  if (d === '@proximo') return passos[indice + 1]?.id ?? null;
  return passos.some((p) => p.id === d) ? d : null;
}

export function textoDoDestino(passos: readonly Passo[], indice: number, rotulo: string): string {
  if (passos[indice]?.saidas[rotulo] === '@espera') return 'Continua esperando';
  const id = idDoDestino(passos, indice, rotulo);
  if (id === null) return 'Termina aqui';
  return `Passo ${passos.findIndex((p) => p.id === id) + 1}`;
}

/** Passos que nenhum caminho alcança a partir do passo 1 (aviso, não impede salvar). */
export function passosSemCaminho(passos: readonly Passo[]): Set<string> {
  const vistos = new Set<string>();
  const fila = passos.length > 0 ? [0] : [];
  while (fila.length > 0) {
    const i = fila.pop()!;
    const p = passos[i]!;
    if (vistos.has(p.id)) continue;
    vistos.add(p.id);
    for (const r of rotulosDoPasso(p)) {
      const alvo = idDoDestino(passos, i, r);
      const j = alvo === null ? -1 : passos.findIndex((x) => x.id === alvo);
      if (j >= 0) fila.push(j);
    }
  }
  return new Set(passos.filter((p) => !vistos.has(p.id)).map((p) => p.id));
}

// ---- validação ----

function variaveisInvalidas(texto: string): string[] {
  const out: string[] = [];
  for (const m of texto.matchAll(/\{\{\s*([^{}]*?)\s*\}\}/g)) if (!(VARIAVEIS as readonly string[]).includes(m[1]!)) out.push(m[1]!);
  return out;
}

function erroDoTexto(texto: string, vazio: string): string | null {
  const t = texto.trim();
  if (!t) return vazio;
  const n = Array.from(t).length;
  if (n > TEXTO_PASSO_MAX) return `O texto pode ter até ${TEXTO_PASSO_MAX} caracteres. Este tem ${n}.`;
  const v = variaveisInvalidas(t);
  if (v.length > 0) return `A variável {{${v[0]}}} não existe. Use {{first_name}} ou {{username}}.`;
  return null;
}

const REGRAS_MODELO = {
  semConta: 'Modelo só sai pelo número oficial da Meta. Este número não é oficial.',
  naoAprovado: 'Este modelo não está aprovado para este número. Escolha outro.',
} as const;

/** Modelo escolhido no passo, na tela, conforme a publicação confere (4.10): oficial, aprovado, variáveis certas. */
export function errosDoModelo(p: Passo, ctx: ContextoEditor): string[] {
  const e: string[] = [];
  if (!p.modeloNome.trim()) return ['Escolha o modelo aprovado.'];
  if (!ctx.oficial) e.push(REGRAS_MODELO.semConta);
  const m = ctx.modelos?.find((x) => x.nome === p.modeloNome && x.idioma === p.modeloIdioma);
  if (ctx.modelos && !m && !ctx.truncado) e.push(REGRAS_MODELO.naoAprovado);
  if (m && m.variaveis.length > VALORES_MODELO_MAX) e.push(`Este modelo tem mais de ${VALORES_MODELO_MAX} variáveis, o máximo que a automação aceita. Escolha outro.`);
  if (!m && p.modeloValores.length > VALORES_MODELO_MAX) e.push(`Use até ${VALORES_MODELO_MAX} variáveis.`);
  const esperado = m ? m.variaveis.length : p.modeloValores.length;
  if (m && p.modeloValores.length !== esperado) e.push(`O modelo tem ${esperado} variável(is). Preencha todas.`);
  for (let i = 0; i < esperado; i += 1) {
    const rotulo = m?.variaveis[i] ?? `variável ${i + 1}`;
    const v = (p.modeloValores[i] ?? '').replace(/\s+/g, ' ').trim();
    if (!v) { e.push(`Preencha ${rotulo}.`); continue; }
    if (Array.from(v).length > VALOR_MODELO_MAX) e.push(`${rotulo} aceita até ${VALOR_MODELO_MAX} caracteres.`);
    const inv = variaveisInvalidas(v);
    if (inv.length > 0) e.push(`A variável {{${inv[0]}}} não existe. Use {{first_name}} ou {{username}}.`);
  }
  return e;
}

const HORA_INT = /^\d{1,2}$/;
function errosDoHorario(p: Passo): string[] {
  const de = Number(p.horaDe);
  const ate = Number(p.horaAte);
  if (!HORA_INT.test(p.horaDe.trim()) || !HORA_INT.test(p.horaAte.trim()) || de > 23 || ate > 24) return ['As horas vão de 0 a 23 (o fim pode ser 24).'];
  if (de === ate) return ['A hora de início não pode ser igual à de fim.'];
  return [];
}

/** Erros de um passo, em frases para a pessoa. Lista vazia = passo pronto. */
export function errosDoPasso(p: Passo, ctx: ContextoEditor = CONTEXTO_IG): string[] {
  const e: string[] = [];
  const add = (m: string | null) => { if (m) e.push(m); };
  switch (p.tipo) {
    case 'mensagem':
      add(erroDoTexto(p.texto, ctx.canal === 'whatsapp' ? 'Escreva o texto.' : 'Escreva o texto da mensagem.'));
      if (ctx.canal === 'whatsapp' && p.modeloNome.trim()) e.push(...errosDoModelo(p, ctx));
      break;
    case 'modelo': e.push(...errosDoModelo(p, ctx)); break;
    case 'resposta_publica': add(erroDoTexto(p.texto, 'Escreva o texto da resposta no comentário.')); break;
    case 'botoes': {
      add(erroDoTexto(p.texto, 'Escreva o texto que vem acima dos botões.'));
      const nomes = p.opcoes.map((o) => o.trim());
      if (nomes.length === 0) e.push('Coloque pelo menos 1 botão.');
      else if (nomes.some((o) => !o)) e.push('Todo botão precisa de um texto.');
      if (nomes.length > BOTOES_QTD_MAX) e.push(`Use até ${BOTOES_QTD_MAX} botões.`);
      const longo = nomes.find((o) => Array.from(o).length > BOTAO_MAX);
      if (longo !== undefined) e.push(`Máximo de ${BOTAO_MAX} letras no botão. "${longo}" tem ${Array.from(longo).length}.`);
      const cheios = nomes.filter(Boolean).map((o) => o.toLowerCase());
      if (new Set(cheios).size < cheios.length) e.push('Dois botões têm o mesmo texto.');
      if (cheios.includes('outro')) e.push('O texto "outro" é reservado. Use outra palavra.');
      break;
    }
    case 'pedir_dado':
      add(erroDoTexto(p.texto, 'Escreva a pergunta.'));
      if (p.textoInvalido.trim()) add(erroDoTexto(p.textoInvalido, ''));
      if (!p.campo.trim()) e.push('Diga em que campo do contato guardar a resposta.');
      break;
    case 'espera': {
      const h = Number(p.horas);
      if (!p.horas.trim() || !Number.isInteger(h) || h < 1) e.push('Informe quantas horas esperar, em número inteiro (1 ou mais).');
      else if (ctx.canal === 'whatsapp' && h > ESPERA_HORAS_MAX_WA) e.push(`A espera não pode passar de ${ESPERA_HORAS_MAX_WA} horas (7 dias).`);
      else if (ctx.canal !== 'whatsapp' && h > ESPERA_HORAS_MAX) e.push(`A espera não pode passar de ${ESPERA_HORAS_MAX} horas, a janela de resposta do Instagram.`);
      break;
    }
    case 'condicao':
      if (p.condTipo === 'etiqueta' || p.condTipo === 'campo') {
        if (!p.condValor.trim()) e.push(p.condTipo === 'etiqueta' ? 'Escreva o nome da etiqueta.' : 'Escreva o nome do campo.');
      } else if (ctx.canal !== 'whatsapp') {
        e.push('Esta condição só existe nos fluxos do WhatsApp.');
      } else if (p.condTipo === 'etapa') {
        if (!(ETAPAS_CONDICAO as readonly string[]).includes(p.condValor)) e.push('Escolha uma etapa do funil.');
      } else if (p.condTipo === 'origem') {
        if (!(ORIGENS as readonly string[]).includes(p.condValor)) e.push('Escolha a origem do lead.');
      } else if (p.condTipo === 'horario') e.push(...errosDoHorario(p));
      break;
    case 'etiqueta':
      if (!p.etiqueta.trim()) e.push('Escreva o nome da etiqueta.');
      break;
    case 'campo':
      if (!p.campo.trim()) e.push('Escreva o nome do campo.');
      if (!p.valor.trim()) e.push('Escreva o valor a gravar.');
      break;
    case 'mover_etapa':
      if (!(ETAPAS as readonly string[]).includes(p.etapa)) e.push('Escolha uma etapa do funil.');
      break;
    case 'criar_tarefa': {
      const t = p.titulo.trim();
      if (!t) e.push('Escreva o título da tarefa.');
      else if (Array.from(t).length > TITULO_TAREFA_MAX) e.push(`O título pode ter até ${TITULO_TAREFA_MAX} caracteres.`);
      break;
    }
    default: break;
  }
  return e;
}

/**
 * Avisos que não impedem salvar. WhatsApp oficial: texto livre só sai com a janela de 24 h aberta; sem modelo de
 * reserva, fora da janela o motor para (ou pula o passo, se você escolher seguir).
 */
export function avisosDoPasso(p: Passo, ctx: ContextoEditor): string[] {
  if (ctx.canal !== 'whatsapp' || !ctx.oficial || p.tipo !== 'mensagem' || p.modeloNome.trim()) return [];
  return [p.semModelo === 'seguir'
    ? `Fora da janela de 24 h (ou nos últimos ${MARGEM_JANELA_MIN} minutos dela) este texto não sai e o passo é pulado. Para sair mesmo assim, escolha um modelo de reserva.`
    : `Fora da janela de 24 h (ou nos últimos ${MARGEM_JANELA_MIN} minutos dela) este texto não sai e a automação para neste passo. Escolha um modelo de reserva ou o que fazer.`];
}

export interface ErrosEditor {
  palavras?: string;
  geral: string[];
  porPasso: Record<string, string[]>;
}

export function validarEditor(palavrasTexto: string, passos: readonly Passo[], ctx: ContextoEditor = CONTEXTO_IG): ErrosEditor {
  const out: ErrosEditor = { geral: [], porPasso: {} };
  // No WhatsApp o gatilho vem do CRM; as palavras do grafo só ficam como estão (o motor exige ao menos uma).
  const pal = validarFormulario({ nome: 'x', palavras: palavrasTexto, resposta: 'x' }).palavras;
  if (ctx.canal === 'whatsapp') { if (lerPalavras(palavrasTexto).length === 0) out.palavras = 'Informe a palavra de ativação que o motor exige.'; }
  else if (pal) out.palavras = pal;
  else if (lerPalavras(palavrasTexto).length > PALAVRAS_MAX) out.palavras = `Use até ${PALAVRAS_MAX} palavras.`;
  if (passos.length === 0) out.geral.push('Acrescente pelo menos um passo.');
  for (const p of passos) {
    const e = errosDoPasso(p, ctx);
    if (e.length > 0) out.porPasso[p.id] = e;
  }
  return out;
}

export const editorValido = (e: ErrosEditor): boolean => !e.palavras && e.geral.length === 0 && Object.keys(e.porPasso).length === 0;

// ---- conversão de e para o grafo do motor ----

export interface NoGrafo { id: string; tipo: string; sideEffect: string; [k: string]: unknown }
export interface ArestaGrafo { de: string; rotulo: string; para: string }
export interface GrafoMotor {
  schemaVersion: 1;
  id: string;
  gatilho: { tipo: 'comentario'; palavras: string[]; midias?: string[] };
  inicio: string;
  nos: NoGrafo[];
  arestas: ArestaGrafo[];
}


const refModelo = (p: Passo) => ({ nome: p.modeloNome, idioma: p.modeloIdioma, valores: p.modeloValores.map((v) => v.replace(/\s+/g, ' ').trim()) });

/** O `se` do motor para o tipo da condição. */
function montarSe(p: Passo): Record<string, unknown> {
  switch (p.condTipo) {
    case 'etiqueta': return { etiqueta: p.condValor };
    case 'campo': return { campo: p.condValor };
    case 'etapa': return { etapa: p.condValor };
    case 'origem': return { origem: p.condValor };
    case 'horario': return { horario: { de: Number(p.horaDe), ate: Number(p.horaAte), ...(p.dias.length > 0 ? { dias: [...p.dias].sort((a, b) => a - b) } : {}) } };
    case 'janela': return { janela: 'aberta' };
    default: return { descadastrado: true };
  }
}

function montarNo(p: Passo, ctx: ContextoEditor): NoGrafo {
  return { ...p.extras, ...montarNoBase(p, ctx) } as NoGrafo;
}

function montarNoBase(p: Passo, ctx: ContextoEditor): NoGrafo {
  const base = { id: p.id, tipo: p.tipo, sideEffect: POR_TIPO.get(p.tipo)!.sideEffect };
  switch (p.tipo) {
    case 'mensagem':
      // Modelo de reserva e "o que fazer sem modelo" só existem no WhatsApp oficial (o motor recusa nos outros).
      if (ctx.canal === 'whatsapp' && ctx.oficial && (p.modeloNome.trim() || p.semModelo === 'seguir')) {
        return { ...base, texto: p.texto, ...(p.modeloNome.trim() ? { modelo: refModelo(p) } : {}), semModelo: p.semModelo };
      }
      return { ...base, texto: p.texto };
    case 'modelo': return { ...base, modelo: refModelo(p), semModelo: p.semModelo };
    case 'resposta_publica': return { ...base, texto: p.texto };
    case 'botoes': return { ...base, texto: p.texto, opcoes: [...p.opcoes] };
    case 'espera': return { ...base, horas: Number(p.horas) };
    case 'condicao': return { ...base, se: montarSe(p) };
    case 'etiqueta': return { ...base, etiqueta: p.etiqueta, acao: p.acao };
    case 'campo': return { ...base, campo: p.campo, valor: p.valor };
    case 'humano': return { ...base, nota: p.nota };
    case 'pedir_dado':
      return { ...base, texto: p.texto, ...(p.textoInvalido.trim() ? { textoInvalido: p.textoInvalido } : {}), dado: p.dado, campo: p.campo };
    case 'mover_etapa': return { ...base, etapa: p.etapa };
    case 'criar_tarefa': return { ...base, titulo: p.titulo };
    default: return base;
  }
}

export function montarGrafo(flowId: string, palavras: readonly string[], passos: readonly Passo[], ctx: ContextoEditor = CONTEXTO_IG, midias?: readonly string[]): GrafoMotor {
  const usados = new Set(passos.map((p) => p.id));
  let idFim = 'fim';
  while (usados.has(idFim)) idFim += '_';
  const nos: NoGrafo[] = passos.map((p) => montarNo(p, ctx));
  nos.push({ id: idFim, tipo: 'fim', sideEffect: 'nenhum' });
  const arestas: ArestaGrafo[] = [];
  passos.forEach((p, i) => {
    for (const r of rotulosDoPasso(p)) {
      if (p.saidas[r] === '@espera') continue; // sem aresta: o motor continua esperando a resposta
      arestas.push({ de: p.id, rotulo: rotuloMotor(p, r), para: idDoDestino(passos, i, r) ?? idFim });
    }
  });
  return { schemaVersion: 1, id: flowId, gatilho: { tipo: 'comentario', palavras: [...palavras], ...(midias ? { midias: [...midias] } : {}) }, inicio: passos[0]?.id ?? idFim, nos, arestas };
}

export type LeituraGrafo =
  | { ok: true; palavras: string[]; passos: Passo[] }
  | { ok: false; motivo: string };

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Condição que o editor sabe mostrar. Instagram: só etiqueta ou campo. WhatsApp: também as da 4.9 (etapa, origem, horário, janela, descadastrado). */
function seConhecido(se: unknown, canal: Canal): boolean {
  if (!se || typeof se !== 'object') return false;
  const o = se as Record<string, unknown>;
  const k = Object.keys(o);
  if (k.length !== 1) return false;
  const v = o[k[0]!];
  if (k[0] === 'etiqueta' || k[0] === 'campo') return typeof v === 'string';
  if (canal !== 'whatsapp') return false;
  switch (k[0]) {
    case 'etapa': return typeof v === 'string' && (ETAPAS_CONDICAO as readonly string[]).includes(v);
    case 'origem': return typeof v === 'string' && (ORIGENS as readonly string[]).includes(v);
    case 'janela': return v === 'aberta';
    case 'descadastrado': return v === true;
    case 'horario': {
      const h = v as { de?: unknown; ate?: unknown; dias?: unknown } | null;
      return !!h && typeof h === 'object' && soChaves(h, ['de', 'ate', 'dias']) && Number.isInteger(h.de) && Number.isInteger(h.ate) && (h.dias === undefined || (Array.isArray(h.dias) && h.dias.every((d) => Number.isInteger(d))));
    }
    default: return false;
  }
}

/** Chaves do nó que a tela edita, por tipo. O que sobra fica em `extras` e volta igual ao salvar. */
const CHAVES_DO_NO: Record<string, readonly string[]> = {
  mensagem: ['texto', 'modelo', 'semModelo'], resposta_publica: ['texto'], botoes: ['texto', 'opcoes'], espera: ['horas'], condicao: ['se'],
  etiqueta: ['etiqueta', 'acao'], campo: ['campo', 'valor'], humano: ['nota'], pedir_dado: ['texto', 'textoInvalido', 'dado', 'campo'],
  mover_etapa: ['etapa'], criar_tarefa: ['titulo'], modelo: ['modelo', 'semModelo'], iniciar_lead: [],
};
function extrasDoNo(n: Record<string, unknown>): Record<string, unknown> {
  const conhecidas = new Set(['id', 'tipo', 'sideEffect', ...(CHAVES_DO_NO[str(n.tipo)] ?? [])]);
  return Object.fromEntries(Object.entries(n).filter(([k]) => !conhecidas.has(k)));
}
const soChaves = (o: unknown, chaves: readonly string[]): boolean => !!o && typeof o === 'object' && Object.keys(o as object).every((k) => chaves.includes(k));

function lerModelo(n: Record<string, unknown>, p: Passo): void {
  const m = n.modelo as { nome?: unknown; idioma?: unknown; valores?: unknown } | undefined;
  if (m && typeof m === 'object') {
    p.modeloNome = str(m.nome); p.modeloIdioma = str(m.idioma);
    p.modeloValores = Array.isArray(m.valores) ? m.valores.map(str) : [];
  }
  p.semModelo = n.semModelo === 'seguir' ? 'seguir' : 'parar';
}

function lerNo(n: Record<string, unknown>, canal: Canal = 'instagram'): Passo | null {
  const tipo = str(n.tipo);
  if (!POR_TIPO.has(tipo)) return null;
  if (tipo === 'modelo' && canal !== 'whatsapp') return null;
  if (tipo === 'mensagem' && canal !== 'whatsapp' && (n.modelo !== undefined || n.semModelo !== undefined)) return null;
  if (canal === 'whatsapp' && SO_INSTAGRAM.includes(tipo as TipoPasso)) return null;
  if (tipo === 'condicao' && !seConhecido(n.se, canal)) return null;
  // Modelo com chave que a tela não conhece não abre (salvar apagaria a chave).
  if (n.modelo !== undefined && !soChaves(n.modelo, ['nome', 'idioma', 'valores'])) return null;
  const p = passoVazio(tipo as TipoPasso, str(n.id));
  p.extras = extrasDoNo(n);
  switch (tipo) {
    case 'mensagem': p.texto = str(n.texto); if (canal === 'whatsapp') lerModelo(n, p); break;
    case 'modelo': lerModelo(n, p); break;
    case 'resposta_publica': p.texto = str(n.texto); break;
    case 'botoes': p.texto = str(n.texto); p.opcoes = Array.isArray(n.opcoes) ? n.opcoes.map(str) : []; break;
    case 'espera': p.horas = String(typeof n.horas === 'number' ? n.horas : 1); break;
    case 'condicao': {
      const se = (n.se ?? {}) as Record<string, unknown>;
      if (typeof se.etiqueta === 'string') { p.condTipo = 'etiqueta'; p.condValor = se.etiqueta; }
      else if (typeof se.campo === 'string') { p.condTipo = 'campo'; p.condValor = se.campo; }
      else if (typeof se.etapa === 'string') { p.condTipo = 'etapa'; p.condValor = se.etapa; }
      else if (typeof se.origem === 'string') { p.condTipo = 'origem'; p.condValor = se.origem; }
      else if (se.janela === 'aberta') p.condTipo = 'janela';
      else if (se.descadastrado === true) p.condTipo = 'descadastrado';
      else {
        const h = se.horario as { de: number; ate: number; dias?: number[] };
        p.condTipo = 'horario'; p.horaDe = String(h.de); p.horaAte = String(h.ate); p.dias = h.dias ? [...h.dias] : [];
      }
      break;
    }
    case 'etiqueta': p.etiqueta = str(n.etiqueta); p.acao = n.acao === 'remover' ? 'remover' : 'adicionar'; break;
    case 'campo': p.campo = str(n.campo); p.valor = str(n.valor); break;
    case 'humano': p.nota = str(n.nota); break;
    case 'pedir_dado':
      p.texto = str(n.texto); p.textoInvalido = str(n.textoInvalido); p.campo = str(n.campo);
      p.dado = n.dado === 'telefone' || n.dado === 'texto' ? n.dado : 'email';
      break;
    case 'mover_etapa': p.etapa = str(n.etapa); break;
    case 'criar_tarefa': p.titulo = str(n.titulo); break;
    default: break;
  }
  return p;
}

/**
 * Lê o grafo salvo. A ordem da lista segue o caminho a partir do início (cada saída na ordem dos rótulos), e o que
 * sobrar entra no fim; assim o grafo do editor volta igual e o do formulário da IG.9a (mensagem e fim) vira 1 passo.
 */
export function lerGrafo(g: unknown, canal: Canal = 'instagram'): LeituraGrafo {
  const grafo = g as { gatilho?: { tipo?: unknown; palavras?: unknown }; inicio?: unknown; nos?: unknown; arestas?: unknown } | null;
  if (!grafo || typeof grafo !== 'object' || grafo.gatilho?.tipo !== 'comentario' || !Array.isArray(grafo.nos) || !Array.isArray(grafo.arestas)) {
    return { ok: false, motivo: 'Esta automação tem um formato que o editor em lista não abre.' };
  }
  const nos = grafo.nos as Array<Record<string, unknown>>;
  const fins = new Set(nos.filter((n) => n?.tipo === 'fim').map((n) => str(n.id)));
  const lidos = new Map<string, Passo>();
  for (const n of nos) {
    if (n?.tipo === 'fim') continue;
    const p = lerNo(n, canal);
    if (!p) {
      return { ok: false, motivo: str(n?.tipo) === 'condicao'
        ? 'Esta automação tem uma condição (etapa, origem ou horário) que o editor em lista ainda não abre.'
        : n?.modelo !== undefined && !soChaves(n.modelo, ['nome', 'idioma', 'valores'])
          ? 'Esta automação tem um modelo com campos que o editor em lista ainda não conhece. Edite pela agência para não perdê-los.'
        : canal === 'whatsapp' && SO_INSTAGRAM.includes(str(n?.tipo) as TipoPasso)
          ? `Esta automação tem um passo do tipo "${nomeDoTipo(str(n?.tipo))}", que o WhatsApp não aceita. Peça à agência.`
          : `Esta automação usa um passo do tipo "${str(n?.tipo)}" que o editor em lista ainda não abre.` };
    }
    lidos.set(p.id, p);
  }
  const arestas = grafo.arestas as ArestaGrafo[];
  const de = (id: string, rotulo: string): string | undefined => arestas.find((a) => a.de === id && a.rotulo === rotulo)?.para;

  const ordem: string[] = [];
  const visita = (id: string) => {
    if (!lidos.has(id) || ordem.includes(id)) return;
    ordem.push(id);
    const p = lidos.get(id)!;
    for (const r of rotulosDoPasso(p)) { const alvo = de(id, rotuloMotor(p, r)); if (alvo) visita(alvo); }
  };
  visita(str(grafo.inicio));
  for (const id of lidos.keys()) visita(id);
  if (ordem.length === 0) return { ok: false, motivo: 'A automação ainda não tem passos.' };

  const passos = ordem.map((id, i) => {
    const p = lidos.get(id)!;
    const saidas: Record<string, Destino> = {};
    for (const r of rotulosDoPasso(p)) {
      const alvo = de(id, rotuloMotor(p, r));
      if (alvo === undefined && r === 'outro') saidas[r] = '@espera';
      else if (alvo === undefined || fins.has(alvo) || !lidos.has(alvo)) saidas[r] = '@fim';
      else if (r === 'proximo' && alvo === ordem[i + 1]) saidas[r] = '@proximo';
      else saidas[r] = alvo;
    }
    return { ...p, saidas };
  });
  return { ok: true, palavras: Array.isArray(grafo.gatilho.palavras) ? (grafo.gatilho.palavras as unknown[]).map(str) : [], passos };
}

// ---- erros do servidor ----

export interface ErroServidor { passoId: string | null; texto: string }

/** O texto de ApiError para INVALID_GRAPH é "Grafo inválido: a; b." Separa em erros do validarGrafo. */
/** Lista `erros` do corpo da recusa (INVALID_GRAPH); sem ela, separa a mensagem "Grafo inválido: a; b." */
export function errosDoCorpo(data: unknown, msg = ''): string[] {
  const e = (data as { erros?: unknown } | null | undefined)?.erros;
  if (Array.isArray(e)) return e.filter((x): x is string => typeof x === 'string');
  return errosDaMensagem(msg);
}

export function errosDaMensagem(msg: string): string[] {
  const m = /^Grafo inválido:\s*(.*?)\.?$/s.exec(msg.trim());
  return m ? m[1]!.split('; ').map((s) => s.trim()).filter(Boolean) : [];
}

/** Traduz um erro do validarGrafo (mesma validação da publicação) e acha o passo. */
export function erroDoServidor(bruto: string, passos: readonly Passo[]): ErroServidor {
  const achar = (id: string): Passo | undefined => passos.find((p) => p.id === id);
  let m: RegExpExecArray | null;
  if ((m = /^nó exige .*: (\S+)$/.exec(bruto))) return { passoId: achar(m[1]!) ? m[1]! : null, texto: 'Este passo ainda não está liberado para esta conta. Peça à agência.' };
  if ((m = /^tipo desconhecido: (\S+)$/.exec(bruto))) {
    const tipo = m[1];
    return { passoId: passos.find((x) => x.tipo === tipo)?.id ?? null, texto: 'Este tipo de passo ainda não está liberado para esta conta. Peça à agência ou troque o passo.' };
  }
  if ((m = /^modelo exige AUTOMATION_WHATSAPP_TEMPLATES_ENABLED: (\S+)$/.exec(bruto))) return { passoId: achar(m[1]!) ? m[1]! : null, texto: 'O envio de modelo ainda não está liberado para esta conta. Peça à agência.' };
  if ((m = /^condição exige AUTOMATION_CONDITIONS_V2_ENABLED: (\S+)$/.exec(bruto))) return { passoId: achar(m[1]!) ? m[1]! : null, texto: 'Esta condição ainda não está liberada para esta conta. Peça à agência ou troque por etiqueta ou campo.' };
  if (bruto === 'modelo exige um número oficial escolhido no fluxo') return { passoId: null, texto: 'Para usar modelo, o fluxo precisa de um número oficial do WhatsApp escolhido. Peça à agência.' };
  if ((m = /^modelo "(.*)" \((.*)\) em (\S+): (.*)$/.exec(bruto))) return { passoId: achar(m[3]!) ? m[3]! : null, texto: `O modelo "${m[1]}" não pode ser usado: ${m[4]}.` };
  if ((m = /^(?:nome do modelo inválido|idioma do modelo inválido|variáveis do modelo inválidas|variável do modelo vazia ou longa demais|modelo inválido) em (\S+)$/.exec(bruto))) return { passoId: m[1]!, texto: `Escolha o modelo e preencha todas as variáveis (até ${VALOR_MODELO_MAX} caracteres cada).` };
  if ((m = /^semModelo inválido em (\S+)$/.exec(bruto))) return { passoId: m[1]!, texto: 'Escolha o que fazer quando o texto não puder sair.' };
  if ((m = /^(?:condição de|etapa inválida na condição de|origem inválida na condição de|janela inválida na condição de|descadastrado inválido na condição de|horário inválido na condição de|horas do horário de|horário de|dias do horário de) (\S+?)(?::| \(| vão| sem| deve|$)/.exec(bruto))) return { passoId: achar(m[1]!) ? m[1]! : null, texto: 'Confira a condição deste passo.' };
  if ((m = /^etapa inválida em (\S+)$/.exec(bruto))) return { passoId: m[1]!, texto: 'Escolha uma etapa do funil.' };
  if ((m = /^título da tarefa inválido em (\S+)$/.exec(bruto))) return { passoId: m[1]!, texto: `Escreva o título da tarefa (até ${TITULO_TAREFA_MAX} caracteres).` };
  if ((m = /^(\S+) precisa do texto da resposta pública$/.exec(bruto))) return { passoId: m[1]!, texto: 'Escreva o texto da resposta no comentário.' };
  if ((m = /^variável desconhecida em (\S+): (.*)$/.exec(bruto))) return { passoId: m[1]!, texto: `A variável {{${m[2]}}} não existe. Use {{first_name}} ou {{username}}.` };
  if ((m = /^(\S+) precisa da aresta "(.*)"$/.exec(bruto))) {
    const p = achar(m[1]!);
    const rotulo = m[2]!;
    const qual = !p ? '' : p.tipo === 'botoes' && rotulo !== 'outro' ? `: se clicar em "${rotulo}"` : `: ${textoDoRotulo(p, rotulo).toLowerCase()}`;
    return { passoId: m[1]!, texto: `Escolha para onde ir${qual}.` };
  }
  if ((m = /^rótulo "(.*)" repetido em (\S+)$/.exec(bruto))) return { passoId: m[2]!, texto: 'Dois botões têm o mesmo texto.' };
  if ((m = /^rótulo ".*" não vale para (\S+)$/.exec(bruto))) return { passoId: m[1]!, texto: 'Este passo tem uma saída que não vale. Refaça os botões.' };
  if ((m = /^nó repetido: (\S+)$/.exec(bruto))) return { passoId: m[1]!, texto: 'Este passo está repetido. Recarregue a tela.' };
  if (/^(início |sideEffect |aresta |schemaVersion )/.test(bruto)) return { passoId: null, texto: 'A automação tem um problema na estrutura. Abra o editor de novo e salve outra vez; se repetir, chame a agência.' };
  if (bruto === 'gatilho sem palavra') return { passoId: null, texto: 'Informe pelo menos uma palavra que a pessoa vai comentar.' };
  return { passoId: null, texto: bruto };
}

/** Junta os erros do servidor por passo; o que não tem passo vai para a lista geral. */
export function distribuirErrosDoServidor(brutos: readonly string[], passos: readonly Passo[]): { geral: string[]; porPasso: Record<string, string[]> } {
  const geral: string[] = [];
  const porPasso: Record<string, string[]> = {};
  for (const b of brutos) {
    const { passoId, texto } = erroDoServidor(b, passos);
    if (passoId) {
      const l = (porPasso[passoId] ??= []);
      if (!l.includes(texto)) l.push(texto);
    } else if (!geral.includes(texto)) geral.push(texto);
  }
  return { geral, porPasso };
}

// ---- simulação por caminhos ----

export interface EventoSimulado { tipo: 'comentario' | 'mensagem' | 'tempo'; texto?: string; avancarHoras?: number; em?: string }
export interface CenarioSimulacao {
  eventos: EventoSimulado[];
  contato: {
    etiquetas: string[];
    campos: Record<string, string>;
    /** WhatsApp: última mensagem recebida (a janela de 24 h), etapa e origem do lead e se pediu para sair. */
    ultimaMensagemEm?: string;
    /** WhatsApp: nome do contato de teste, para {{first_name}} dos modelos. */
    nome?: string;
    /** WhatsApp: usuário do contato de teste, para {{username}} dos modelos. */
    username?: string;
    etapa?: string;
    origem?: string;
    saiu?: boolean;
  };
  /** Só na tela: instante do primeiro evento, quando um passo de horário pede uma hora certa. */
  emMs?: number;
}

/** O que o servidor diz que falta cobrir: nó de envio ("p3") ou botão ("p2:Sim"). */
export type AlvoCobertura = { tipo: 'envio'; nodeId: string } | { tipo: 'ramo'; nodeId: string; opcao: string };

export function alvosFaltantes(cob: { nosEnvioFaltantes?: string[]; ramosBotoesFaltantes?: string[] } | undefined): AlvoCobertura[] {
  if (!cob) return [];
  const out: AlvoCobertura[] = (cob.nosEnvioFaltantes ?? []).map((nodeId) => ({ tipo: 'envio', nodeId }));
  for (const r of cob.ramosBotoesFaltantes ?? []) {
    const k = r.indexOf(':');
    if (k > 0) out.push({ tipo: 'ramo', nodeId: r.slice(0, k), opcao: r.slice(k + 1) });
  }
  return out;
}

const EXEMPLO_DADO: Record<Passo['dado'], string> = { email: 'teste@exemplo.com', telefone: '(11) 99999-0000', texto: 'teste' };

const HORA_MS = 3_600_000;

/** Hora de Brasília (sem horário de verão: UTC-3) e dia da semana de um instante. */
function horaBrt(ms: number): { hora: number; dia: number } {
  const d = new Date(ms - 3 * HORA_MS);
  return { hora: d.getUTCHours(), dia: d.getUTCDay() };
}

/** Mesma regra do motor (condicao.ts): faixa [de, ate), atravessa a meia-noite se de > ate, dia da faixa que começou. */
export function dentroDoHorario(ms: number, de: number, ate: number, dias: readonly number[]): boolean {
  const { hora, dia } = horaBrt(ms);
  const noHorario = de < ate ? hora >= de && hora < ate : hora >= de || hora < ate;
  const diaDaFaixa = de > ate && hora < ate ? (dia + 6) % 7 : dia;
  return noHorario && (dias.length === 0 || dias.includes(diaDaFaixa));
}

/** Primeiro instante (meia hora cheia) depois de `desdeMs` que está, ou não está, dentro do horário. */
export function instanteDoHorario(p: Pick<Passo, 'horaDe' | 'horaAte' | 'dias'>, dentro: boolean, desdeMs: number): number {
  const de = Number(p.horaDe);
  const ate = Number(p.horaAte);
  const base = Math.floor(desdeMs / HORA_MS) * HORA_MS + HORA_MS / 2;
  for (let k = 1; k <= 24 * 8; k += 1) {
    const t = base + k * HORA_MS;
    if (dentroDoHorario(t, de, ate, p.dias) === dentro) return t;
  }
  return base + HORA_MS;
}

/** Eventos e contato de teste para sair do passo por uma saída. */
function seguir(p: Passo, r: string, eventos: EventoSimulado[], contato: CenarioSimulacao['contato'], emMs?: number): CenarioSimulacao {
  const ev = eventos.map((e) => ({ ...e }));
  const ct: CenarioSimulacao['contato'] = { ...contato, etiquetas: [...contato.etiquetas], campos: { ...contato.campos } };
  let em = emMs;
  if (p.tipo === 'condicao' && p.condTipo !== 'etiqueta' && p.condTipo !== 'campo') {
    const sim = r === 'sim';
    if (p.condTipo === 'etapa') ct.etapa = sim ? p.condValor : p.condValor === 'NOVO' ? 'CONTATO' : 'NOVO';
    else if (p.condTipo === 'origem') ct.origem = sim ? p.condValor : p.condValor === 'ADS' ? 'ORGANIC' : 'ADS';
    else if (p.condTipo === 'descadastrado') ct.saiu = sim;
    else if (p.condTipo === 'janela') { if (sim) ct.ultimaMensagemEm = 'aberta'; else delete ct.ultimaMensagemEm; }
    else if (p.condTipo === 'horario') {
      em = instanteDoHorario(p, sim, em ?? Date.now());
      if (ev[0]) ev[0].em = new Date(em).toISOString();
    }
    return { eventos: ev, contato: ct, ...(em !== undefined ? { emMs: em } : {}) };
  }
  if (p.tipo === 'espera') ev.push({ tipo: 'tempo', avancarHoras: (Number(p.horas) || 1) + 1 });
  else if (p.tipo === 'botoes') ev.push({ tipo: 'mensagem', texto: r === 'outro' ? 'zzz fora das opções' : rotuloMotor(p, r) });
  else if (p.tipo === 'pedir_dado') ev.push({ tipo: 'mensagem', texto: r === 'valido' ? EXEMPLO_DADO[p.dado] : 'x' });
  else if (p.tipo === 'condicao' && r === 'sim') {
    if (p.condTipo === 'etiqueta') ct.etiquetas.push(p.condValor.trim());
    else ct.campos[p.condValor.trim()] = 'sim';
  }
  return { eventos: ev, contato: ct, ...(em !== undefined ? { emMs: em } : {}) };
}

/** Fecha o cenário: a janela "aberta" vira a hora da última mensagem (1 h antes do primeiro evento). */
function fechar(c: CenarioSimulacao): CenarioSimulacao {
  if (c.contato.ultimaMensagemEm !== 'aberta') return c;
  const t0 = c.emMs ?? Date.now();
  return { ...c, contato: { ...c.contato, ultimaMensagemEm: new Date(t0 - HORA_MS).toISOString() } };
}

function saidasSimulaveis(p: Passo): string[] {
  return rotulosDoPasso(p).filter((r) => !(p.tipo === 'pedir_dado' && r === 'invalido' && p.dado === 'texto') && p.saidas[r] !== '@espera');
}

/**
 * Caminho mais curto até um alvo da cobertura (busca em largura): comentário, depois as respostas de teste de cada
 * passo do caminho. Sem alvo, só o comentário. null quando nenhum caminho chega (ex.: dado "texto livre" nunca fica inválido).
 */
export function cenarioParaAlvo(passos: readonly Passo[], palavra: string, alvo?: AlvoCobertura, ctx: ContextoEditor = CONTEXTO_IG): CenarioSimulacao | null {
  const c = cenarioBruto(passos, palavra, alvo, ctx);
  return c ? fechar(c) : null;
}

function cenarioBruto(passos: readonly Passo[], palavra: string, alvo: AlvoCobertura | undefined, ctx: ContextoEditor): CenarioSimulacao | null {
  if (passos.length === 0) return null;
  // WhatsApp: o contato de teste começa com a janela de 24 h aberta, para o texto livre sair; a condição "janela" muda isso.
  const inicio: CenarioSimulacao = { eventos: [{ tipo: 'comentario', texto: palavra }], contato: { etiquetas: [], campos: {}, ...(ctx.canal === 'whatsapp' ? { ultimaMensagemEm: 'aberta', nome: 'Contato de teste', username: 'contato_teste' } : {}) } };
  if (!alvo) return inicio;
  const fila: Array<{ i: number; c: CenarioSimulacao }> = [{ i: 0, c: inicio }];
  const vistos = new Set<number>([0]);
  while (fila.length > 0) {
    const { i, c } = fila.shift()!;
    const p = passos[i]!;
    if (alvo.nodeId === p.id) {
      if (alvo.tipo === 'envio') return c;
      const r = rotulosDoPasso(p).find((x) => x !== 'outro' && rotuloMotor(p, x) === alvo.opcao);
      return r ? seguir(p, r, c.eventos, c.contato, c.emMs) : null;
    }
    for (const r of saidasSimulaveis(p)) {
      const dest = idDoDestino(passos, i, r);
      const j = dest === null ? -1 : passos.findIndex((x) => x.id === dest);
      if (j < 0 || vistos.has(j)) continue;
      vistos.add(j);
      fila.push({ i: j, c: seguir(p, r, c.eventos, c.contato, c.emMs) });
    }
  }
  return null;
}

/** Frase para o que ficou sem cobertura depois de simular tudo o que dava. */
export function textoNaoCobriu(alvos: readonly AlvoCobertura[], passos: readonly Passo[]): string {
  const nome = (id: string) => { const k = passos.findIndex((p) => p.id === id); return k >= 0 ? `passo ${k + 1}` : id; };
  const lista = alvos.map((a) => (a.tipo === 'envio' ? `o ${nome(a.nodeId)}` : `o botão "${a.opcao}" do ${nome(a.nodeId)}`));
  return `A simulação não conseguiu passar por ${lista.join(', ')}. Confira se algum caminho chega até lá e simule de novo.`;
}


// ---- o que o cartão da lista mostra (AutomationsPanel), por chave ----

export interface ChavesEditor { ig: boolean; wa: boolean }
export interface FluxoDoCartao { canal?: 'instagram' | 'whatsapp' | null; oficial?: boolean; editavel: boolean; grafo?: unknown }

const canalDe = (f: Pick<FluxoDoCartao, 'canal'>): Canal => (f.canal === 'whatsapp' ? 'whatsapp' : 'instagram');

/** O editor em lista vale para este fluxo? Cada canal tem a sua chave. */
export const editorDoFluxoLigado = (f: Pick<FluxoDoCartao, 'canal'>, k: ChavesEditor): boolean => (canalDe(f) === 'whatsapp' ? k.wa : k.ig);

/** Só com a chave do WhatsApp o cartão do fluxo do WhatsApp deixa de falar de comentário. Desligada, fica o texto da IG.9a. */
export function linhaDoCartao(f: Pick<FluxoDoCartao, 'canal' | 'oficial'>, k: ChavesEditor, textoComentario: string): string {
  if (canalDe(f) === 'whatsapp' && k.wa) return f.oficial ? 'WhatsApp, número oficial.' : 'WhatsApp, chip.';
  return textoComentario;
}

/** O botão "Editar" do formulário da IG.9a: só some do fluxo do WhatsApp quando a chave do WhatsApp está ligada. */
export const mostraEditarFormulario = (f: FluxoDoCartao, k: ChavesEditor): boolean => f.editavel && !(canalDe(f) === 'whatsapp' && k.wa);

export const mostraEditarPassos = (f: FluxoDoCartao, k: ChavesEditor): boolean => editorDoFluxoLigado(f, k) && lerGrafo(f.grafo, canalDe(f)).ok;

/** Frase quando o fluxo não pode ser editado na tela. Com o editor ligado, diz o motivo específico de `lerGrafo`. */
export function fraseSemEdicao(f: FluxoDoCartao, k: ChavesEditor): string | null {
  if (f.editavel && canalDe(f) !== 'whatsapp') return null;
  if (editorDoFluxoLigado(f, k)) {
    const l = lerGrafo(f.grafo, canalDe(f));
    return l.ok ? null : l.motivo;
  }
  return f.editavel ? null : 'Esta automação foi montada fora da tela e só pode ser editada pela agência.';
}

/** Palavras do gatilho a salvar: o array original, intacto, enquanto o campo não for editado. */
export function palavrasParaSalvar(originais: readonly string[], texto: string, editadas: boolean): string[] {
  return editadas ? lerPalavras(texto) : [...originais];
}

/** Rótulo do modelo atual no seletor quando ele não está na lista carregada. Lista cortada não afirma reprovação. */
export function rotuloModeloForaDaLista(nome: string, idioma: string, truncado: boolean): string {
  return `${nome} (${idioma}), ${truncado ? 'fora da lista carregada' : 'não aprovado'}`;
}
