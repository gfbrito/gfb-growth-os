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

export const TEXTO_PASSO_MAX = 1000;
/** Limite da Meta para o texto de um botão (o servidor ainda não confere este limite). */
export const BOTAO_MAX = 20;
export const BOTOES_QTD_MAX = 3;
export const ESPERA_HORAS_MAX = 24;
export const TITULO_TAREFA_MAX = 200;
export const ETAPAS = ['NOVO', 'CONTATO', 'QUALIFICADO', 'VENDA'] as const;
export const NOME_ETAPA: Record<string, string> = { NOVO: 'Novo', CONTATO: 'Em contato', QUALIFICADO: 'Qualificado', VENDA: 'Venda' };
export const VARIAVEIS = ['first_name', 'username'] as const;

export type TipoPasso =
  | 'mensagem' | 'botoes' | 'espera' | 'condicao' | 'etiqueta' | 'campo' | 'humano'
  | 'pedir_dado' | 'iniciar_lead' | 'mover_etapa' | 'criar_tarefa' | 'resposta_publica';

/** Destino de uma saída: o próximo da lista, o fim, "continua esperando" (sem aresta, só no "outro" dos botões) ou o id de um passo. */
export type Destino = '@proximo' | '@fim' | '@espera' | string;

export interface Passo {
  id: string;
  tipo: TipoPasso;
  texto: string;
  textoInvalido: string;
  opcoes: string[];
  horas: string;
  condTipo: 'etiqueta' | 'campo';
  condValor: string;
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
];

const POR_TIPO = new Map<string, ItemCatalogo>(CATALOGO.map((c) => [c.tipo, c]));
export const nomeDoTipo = (t: string): string => POR_TIPO.get(t)?.nome ?? t;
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

export function textoDoRotulo(p: Pick<Passo, 'tipo' | 'opcoes'>, chave: string): string {
  if (p.tipo === 'botoes') {
    if (chave === 'outro') return 'Se responder outra coisa';
    const t = rotuloMotor(p, chave);
    return t ? `Se clicar em "${t}"` : `Se clicar no botão ${Number(chave.slice(1)) + 1}`;
  }
  const rotulo = chave;
  if (p.tipo === 'condicao') return rotulo === 'sim' ? 'Se tiver' : 'Se não tiver';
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
    condValor: '', etiqueta: '', acao: 'adicionar', campo: '', valor: '', nota: '', dado: 'email', etapa: 'CONTATO', titulo: '', saidas: {},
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

/** Erros de um passo, em frases para a pessoa. Lista vazia = passo pronto. */
export function errosDoPasso(p: Passo): string[] {
  const e: string[] = [];
  const add = (m: string | null) => { if (m) e.push(m); };
  switch (p.tipo) {
    case 'mensagem': add(erroDoTexto(p.texto, 'Escreva o texto da mensagem.')); break;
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
      else if (h > ESPERA_HORAS_MAX) e.push(`A espera não pode passar de ${ESPERA_HORAS_MAX} horas, a janela de resposta do Instagram.`);
      break;
    }
    case 'condicao':
      if (!p.condValor.trim()) e.push(p.condTipo === 'etiqueta' ? 'Escreva o nome da etiqueta.' : 'Escreva o nome do campo.');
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

export interface ErrosEditor {
  palavras?: string;
  geral: string[];
  porPasso: Record<string, string[]>;
}

export function validarEditor(palavrasTexto: string, passos: readonly Passo[]): ErrosEditor {
  const out: ErrosEditor = { geral: [], porPasso: {} };
  const pal = validarFormulario({ nome: 'x', palavras: palavrasTexto, resposta: 'x' }).palavras;
  if (pal) out.palavras = pal;
  else if (lerPalavras(palavrasTexto).length > PALAVRAS_MAX) out.palavras = `Use até ${PALAVRAS_MAX} palavras.`;
  if (passos.length === 0) out.geral.push('Acrescente pelo menos um passo.');
  for (const p of passos) {
    const e = errosDoPasso(p);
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
  gatilho: { tipo: 'comentario'; palavras: string[] };
  inicio: string;
  nos: NoGrafo[];
  arestas: ArestaGrafo[];
}


function montarNo(p: Passo): NoGrafo {
  const base = { id: p.id, tipo: p.tipo, sideEffect: POR_TIPO.get(p.tipo)!.sideEffect };
  switch (p.tipo) {
    case 'mensagem': case 'resposta_publica': return { ...base, texto: p.texto };
    case 'botoes': return { ...base, texto: p.texto, opcoes: [...p.opcoes] };
    case 'espera': return { ...base, horas: Number(p.horas) };
    case 'condicao': return { ...base, se: p.condTipo === 'etiqueta' ? { etiqueta: p.condValor } : { campo: p.condValor } };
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

export function montarGrafo(flowId: string, palavras: readonly string[], passos: readonly Passo[]): GrafoMotor {
  const usados = new Set(passos.map((p) => p.id));
  let idFim = 'fim';
  while (usados.has(idFim)) idFim += '_';
  const nos: NoGrafo[] = passos.map(montarNo);
  nos.push({ id: idFim, tipo: 'fim', sideEffect: 'nenhum' });
  const arestas: ArestaGrafo[] = [];
  passos.forEach((p, i) => {
    for (const r of rotulosDoPasso(p)) {
      if (p.saidas[r] === '@espera') continue; // sem aresta: o motor continua esperando a resposta
      arestas.push({ de: p.id, rotulo: rotuloMotor(p, r), para: idDoDestino(passos, i, r) ?? idFim });
    }
  });
  return { schemaVersion: 1, id: flowId, gatilho: { tipo: 'comentario', palavras: [...palavras] }, inicio: passos[0]?.id ?? idFim, nos, arestas };
}

export type LeituraGrafo =
  | { ok: true; palavras: string[]; passos: Passo[] }
  | { ok: false; motivo: string };

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Condição que o editor sabe mostrar: só etiqueta ou só campo (as condições da 4.9, como etapa e horário, ficam fora). */
function seSimples(se: unknown): boolean {
  if (!se || typeof se !== 'object') return false;
  const k = Object.keys(se as Record<string, unknown>);
  return k.length === 1 && (k[0] === 'etiqueta' || k[0] === 'campo') && typeof (se as Record<string, unknown>)[k[0]] === 'string';
}

function lerNo(n: Record<string, unknown>): Passo | null {
  const tipo = str(n.tipo);
  if (!POR_TIPO.has(tipo)) return null;
  if (tipo === 'condicao' && !seSimples(n.se)) return null;
  const p = passoVazio(tipo as TipoPasso, str(n.id));
  switch (tipo) {
    case 'mensagem': case 'resposta_publica': p.texto = str(n.texto); break;
    case 'botoes': p.texto = str(n.texto); p.opcoes = Array.isArray(n.opcoes) ? n.opcoes.map(str) : []; break;
    case 'espera': p.horas = String(typeof n.horas === 'number' ? n.horas : 1); break;
    case 'condicao': {
      const se = (n.se ?? {}) as Record<string, unknown>;
      if (typeof se.etiqueta === 'string') { p.condTipo = 'etiqueta'; p.condValor = se.etiqueta; }
      else { p.condTipo = 'campo'; p.condValor = str(se.campo); }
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
export function lerGrafo(g: unknown): LeituraGrafo {
  const grafo = g as { gatilho?: { tipo?: unknown; palavras?: unknown }; inicio?: unknown; nos?: unknown; arestas?: unknown } | null;
  if (!grafo || typeof grafo !== 'object' || grafo.gatilho?.tipo !== 'comentario' || !Array.isArray(grafo.nos) || !Array.isArray(grafo.arestas)) {
    return { ok: false, motivo: 'Esta automação tem um formato que o editor em lista não abre.' };
  }
  const nos = grafo.nos as Array<Record<string, unknown>>;
  const fins = new Set(nos.filter((n) => n?.tipo === 'fim').map((n) => str(n.id)));
  const lidos = new Map<string, Passo>();
  for (const n of nos) {
    if (n?.tipo === 'fim') continue;
    const p = lerNo(n);
    if (!p) {
      return { ok: false, motivo: str(n?.tipo) === 'condicao'
        ? 'Esta automação tem uma condição (etapa, origem ou horário) que o editor em lista ainda não abre.'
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

export interface EventoSimulado { tipo: 'comentario' | 'mensagem' | 'tempo'; texto?: string; avancarHoras?: number }
export interface CenarioSimulacao {
  eventos: EventoSimulado[];
  contato: { etiquetas: string[]; campos: Record<string, string> };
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

/** Eventos e contato de teste para sair do passo por uma saída. */
function seguir(p: Passo, r: string, eventos: EventoSimulado[], contato: CenarioSimulacao['contato']): CenarioSimulacao {
  const ev = [...eventos];
  const ct = { etiquetas: [...contato.etiquetas], campos: { ...contato.campos } };
  if (p.tipo === 'espera') ev.push({ tipo: 'tempo', avancarHoras: (Number(p.horas) || 1) + 1 });
  else if (p.tipo === 'botoes') ev.push({ tipo: 'mensagem', texto: r === 'outro' ? 'zzz fora das opções' : rotuloMotor(p, r) });
  else if (p.tipo === 'pedir_dado') ev.push({ tipo: 'mensagem', texto: r === 'valido' ? EXEMPLO_DADO[p.dado] : 'x' });
  else if (p.tipo === 'condicao' && r === 'sim') {
    if (p.condTipo === 'etiqueta') ct.etiquetas.push(p.condValor.trim());
    else ct.campos[p.condValor.trim()] = 'sim';
  }
  return { eventos: ev, contato: ct };
}

function saidasSimulaveis(p: Passo): string[] {
  return rotulosDoPasso(p).filter((r) => !(p.tipo === 'pedir_dado' && r === 'invalido' && p.dado === 'texto') && p.saidas[r] !== '@espera');
}

/**
 * Caminho mais curto até um alvo da cobertura (busca em largura): comentário, depois as respostas de teste de cada
 * passo do caminho. Sem alvo, só o comentário. null quando nenhum caminho chega (ex.: dado "texto livre" nunca fica inválido).
 */
export function cenarioParaAlvo(passos: readonly Passo[], palavra: string, alvo?: AlvoCobertura): CenarioSimulacao | null {
  if (passos.length === 0) return null;
  const inicio: CenarioSimulacao = { eventos: [{ tipo: 'comentario', texto: palavra }], contato: { etiquetas: [], campos: {} } };
  if (!alvo) return inicio;
  const fila: Array<{ i: number; c: CenarioSimulacao }> = [{ i: 0, c: inicio }];
  const vistos = new Set<number>([0]);
  while (fila.length > 0) {
    const { i, c } = fila.shift()!;
    const p = passos[i]!;
    if (alvo.nodeId === p.id) {
      if (alvo.tipo === 'envio') return c;
      const r = rotulosDoPasso(p).find((x) => x !== 'outro' && rotuloMotor(p, x) === alvo.opcao);
      return r ? seguir(p, r, c.eventos, c.contato) : null;
    }
    for (const r of saidasSimulaveis(p)) {
      const dest = idDoDestino(passos, i, r);
      const j = dest === null ? -1 : passos.findIndex((x) => x.id === dest);
      if (j < 0 || vistos.has(j)) continue;
      vistos.add(j);
      fila.push({ i: j, c: seguir(p, r, c.eventos, c.contato) });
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
