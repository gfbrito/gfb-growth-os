/**
 * IG.7b/1: passos v1, parte 1 (plano final, linha 286): mensagem com texto, imagem, botões e
 * respostas rápidas com a alternativa "responda 1 ou 2"; esperar que não passe da janela; variáveis.
 * Tudo atrás de IG_FLOW_STEPS_V1_ENABLED ("1" liga). Desligada, o motor faz o mesmo que antes:
 * `imagem` e `estilo` no nó são ignorados, o número não escolhe opção e a publicação não confere
 * as regras abaixo. Módulo puro: sem banco e sem relógio.
 */
import { RE_VARIAVEL, VARIAVEIS, type Grafo, type No } from "./graph.js";

export const passosV1On = (): boolean => process.env.IG_FLOW_STEPS_V1_ENABLED === "1";

/** Botões (modelo de botões da Meta, postback) ou respostas rápidas (quick_replies). */
export const ESTILOS_OPCOES = ["botoes", "respostas_rapidas"] as const;
export type EstiloOpcoes = (typeof ESTILOS_OPCOES)[number];

/** INFERÊNCIA (documentação da Meta, sem chamada real): até 3 botões e 13 respostas rápidas, rótulo de até 20 caracteres. */
export const MAX_OPCOES: Record<EstiloOpcoes, number> = { botoes: 3, respostas_rapidas: 13 };
export const ROTULO_OPCAO_MAX = 20;
/**
 * INFERÊNCIA (Meta): texto do Direct até 1000 bytes UTF-8 (IG.7b/2: contado em bytes, não em caracteres).
 * TODO(IG.7b/2): conferir o limite na conta de teste antes de ligar a chave; se for outro, mude só esta constante.
 */
export const TEXTO_MAX_BYTES = 1000;
/** INFERÊNCIA (Meta): o modelo de botões aceita até 640 caracteres. TODO(IG.7b/2): conferir se também é em bytes. */
export const TEXTO_BOTOES_MAX = 640;
export const URL_IMAGEM_MAX = 2000;
/** DECISAO PROVISÓRIA (IG.7b/1): soma das esperas até um envio, desde a última fala da pessoa, com 1 h de folga na janela de 24 h. */
export const ESPERA_MAX_H = 23;
/** Espaço guardado no Direct para o aviso de mensagem automática (D95), em bytes. */
const RESERVA_AVISO = 40;
/** Pior caso de uma variável preenchida ({{first_name}} até 40, {{username}} com @). */
const VARIAVEL_MAX_CHARS = 41;
/**
 * Pior caso em bytes: {{first_name}} tem até 40 caracteres de até 4 bytes; {{username}} do Instagram só
 * tem letras, números, ponto e sublinhado (até 30) mais o @.
 */
const VARIAVEL_MAX_BYTES: Record<string, number> = { first_name: 40 * 4, username: 31 };

/** Texto fixo da alternativa para quem usa o computador (ou o Instagram que não mostra botão). */
export const ALTERNATIVA_TITULO = "Responda com o número da opção:";

/** "Responda com o número da opção:\n1. Sim\n2. Não". */
export function textoAlternativa(opcoes: readonly string[]): string {
  return [ALTERNATIVA_TITULO, ...opcoes.map((o, i) => `${i + 1}. ${o}`)].join("\n");
}

/** Texto do nó de botões com a alternativa embaixo, depois de uma linha em branco. */
export function comAlternativa(texto: string, opcoes: readonly string[]): string {
  const t = texto.trimEnd();
  return t ? `${t}\n\n${textoAlternativa(opcoes)}` : textoAlternativa(opcoes);
}

/** "2" ou "2." ou " 2 " escolhe a 2ª opção; fora do intervalo, null. */
export function opcaoPorNumero(texto: string, opcoes: readonly string[]): string | null {
  const m = /^\s*(\d{1,2})\s*[.)]?\s*$/.exec(texto);
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 && n <= opcoes.length ? (opcoes[n - 1] ?? null) : null;
}

export function estiloDoNo(no: { estilo?: unknown }): EstiloOpcoes {
  return no.estilo === "respostas_rapidas" ? "respostas_rapidas" : "botoes";
}

const chars = (s: string) => Array.from(s).length;

/** Tamanho no pior caso, em caracteres: cada variável vale o maior valor que pode receber. */
function tamanhoPiorCaso(texto: string): number {
  return chars(texto.replace(RE_VARIAVEL, "x".repeat(VARIAVEL_MAX_CHARS)));
}

/** Tamanho no pior caso, em bytes UTF-8 (limite do Direct). Variável desconhecida conta como a maior. */
export function bytesPiorCaso(texto: string): number {
  let extra = 0;
  const sem = texto.replace(RE_VARIAVEL, (_m, nome: string) => {
    extra += VARIAVEL_MAX_BYTES[nome] ?? VARIAVEL_MAX_BYTES.first_name!;
    return "";
  });
  return Buffer.byteLength(sem, "utf8") + extra;
}

/** Limite do texto do Direct, em bytes, já sem o espaço do aviso automático. */
export const TEXTO_DIRECT_UTIL_BYTES = TEXTO_MAX_BYTES - RESERVA_AVISO;

/**
 * Chave solta ("{{nome", "{first_name}}" ou "{first_name}") apareceria crua para a pessoa.
 * IG.7b/2: uma chave só de cada lado em volta de um nome também é recusada.
 */
export function temChaveSolta(texto: string): boolean {
  const sem = texto.replace(RE_VARIAVEL, (m, nome: string) => ((VARIAVEIS as readonly string[]).includes(nome) ? "" : m));
  return /\{\{|\}\}/.test(sem) || /\{\s*[A-Za-z_][A-Za-z0-9_]*\s*\}/.test(sem);
}

export function urlImagemValida(u: unknown): u is string {
  if (typeof u !== "string" || u !== u.trim() || u.length === 0 || u.length > URL_IMAGEM_MAX) return false;
  let url: URL;
  try {
    url = new URL(u);
  } catch {
    return false;
  }
  return url.protocol === "https:" && !url.username && !url.password && url.hostname.includes(".");
}

/** Nós que esperam a pessoa responder: depois deles a janela recomeça. */
const ESPERA_PESSOA = new Set(["botoes", "pedir_dado"]);

/**
 * Primeiros envios a partir do início, sem passar por nó que espera a pessoa. Com gatilho de
 * comentário, eles saem como resposta privada, que só leva texto.
 */
export function primeirosEnvios(grafo: Grafo): No[] {
  const porId = new Map(grafo.nos.map((n) => [n.id, n]));
  const vistos = new Set<string>();
  const achados: No[] = [];
  const fila = [grafo.inicio];
  while (fila.length) {
    const id = fila.shift()!;
    if (vistos.has(id)) continue;
    vistos.add(id);
    const no = porId.get(id);
    if (!no) continue;
    if (no.sideEffect === "envio") {
      achados.push(no);
      continue;
    }
    for (const a of grafo.arestas) if (a.de === id) fila.push(a.para);
  }
  return achados;
}

/**
 * Espera que passa da janela: soma das horas de espera entre um ponto em que a pessoa falou
 * (início ou resposta a botões/pedir dado) e um envio. Laço conta até a 3ª passagem por nó.
 */
function errosDeJanela(grafo: Grafo): string[] {
  const porId = new Map(grafo.nos.map((n) => [n.id, n]));
  const saidas = (id: string) => grafo.arestas.filter((a) => a.de === id).map((a) => a.para);
  // Um erro por nó de envio: o laço não repete a mesma frase a cada volta.
  const erros = new Map<string, string>();
  const origens = [grafo.inicio, ...grafo.nos.filter((n) => ESPERA_PESSOA.has(n.tipo)).flatMap((n) => saidas(n.id))];
  for (const origem of origens) {
    // Melhor (maior) soma já vista por nó a partir desta origem: evita explorar de novo caminho com soma menor.
    const maior = new Map<string, number>();
    const pilha: Array<{ id: string; horas: number; esperas: string[]; profundidade: number }> = [
      { id: origem, horas: 0, esperas: [], profundidade: 0 },
    ];
    while (pilha.length) {
      const atual = pilha.pop()!;
      const no = porId.get(atual.id);
      if (!no || atual.profundidade > grafo.nos.length * 3) continue;
      if ((maior.get(no.id) ?? -1) >= atual.horas) continue;
      maior.set(no.id, atual.horas);
      let horas = atual.horas;
      let esperas = atual.esperas;
      if (no.tipo === "espera" && typeof no.horas === "number" && Number.isFinite(no.horas) && no.horas > 0) {
        horas += no.horas;
        esperas = [...esperas, no.id];
      }
      if (no.sideEffect === "envio" && atual.horas > ESPERA_MAX_H && !erros.has(no.id)) {
        erros.set(no.id, `espera de ${atual.horas} h antes de ${no.id} passa da janela de 24 h (máximo ${ESPERA_MAX_H} h; esperas: ${atual.esperas.join(", ")})`);
      }
      // Botões e pedir dado esperam a pessoa: a janela recomeça (essa saída já é uma origem).
      if (ESPERA_PESSOA.has(no.tipo) || no.tipo === "humano" || no.tipo === "fim") continue;
      for (const para of saidas(no.id)) pilha.push({ id: para, horas, esperas, profundidade: atual.profundidade + 1 });
    }
  }
  return [...erros.values()];
}

/** Regras da IG.7b/1 conferidas na publicação (com a chave ligada). Lista vazia = pode publicar. */
export function errosPassosV1(grafo: Grafo): string[] {
  const erros: string[] = [];
  for (const no of grafo.nos) {
    if (no.tipo === "espera") {
      if (typeof no.horas !== "number" || !Number.isFinite(no.horas) || no.horas <= 0) erros.push(`espera ${no.id} precisa de horas maior que zero`);
      else if (no.horas > ESPERA_MAX_H) erros.push(`espera ${no.id} de ${no.horas} h passa da janela de 24 h (máximo ${ESPERA_MAX_H} h)`);
    }
    if (no.tipo === "mensagem") {
      const imagem = (no as { imagem?: unknown }).imagem;
      if (imagem !== undefined) {
        if (!urlImagemValida(imagem)) erros.push(`imagem de ${no.id} precisa de endereço https válido`);
        if (typeof no.texto === "string" && no.texto.trim() !== "") erros.push(`${no.id}: a imagem vai sozinha; ponha o texto num passo de mensagem seguinte`);
        if ((no as { modelo?: unknown }).modelo !== undefined) erros.push(`${no.id}: imagem e modelo do WhatsApp não vão no mesmo passo`);
      } else if (typeof no.texto !== "string" || no.texto.trim() === "") {
        erros.push(`${no.id} precisa de texto`);
      }
    }
    if (no.tipo === "botoes") {
      const estilo = (no as { estilo?: unknown }).estilo;
      if (estilo !== undefined && !(ESTILOS_OPCOES as readonly unknown[]).includes(estilo)) erros.push(`estilo de ${no.id} inválido`);
      const max = MAX_OPCOES[estiloDoNo(no)];
      if (!Array.isArray(no.opcoes) || no.opcoes.length < 1 || no.opcoes.length > max) erros.push(`${no.id} precisa de 1 a ${max} opções`);
      const vistas = new Set<string>();
      for (const o of Array.isArray(no.opcoes) ? no.opcoes : []) {
        if (typeof o !== "string" || o.trim() === "" || o !== o.trim()) {
          erros.push(`opção vazia ou com espaço nas pontas em ${no.id}`);
          continue;
        }
        if (chars(o) > ROTULO_OPCAO_MAX) erros.push(`opção "${o}" de ${no.id} passa de ${ROTULO_OPCAO_MAX} caracteres`);
        if (/^\d+$/.test(o)) erros.push(`opção "${o}" de ${no.id} não pode ser só número (o número escolhe a opção)`);
        if (/\{\{|\}\}/.test(o)) erros.push(`opção "${o}" de ${no.id} não aceita variável`);
        const k = o.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
        if (vistas.has(k)) erros.push(`opção "${o}" repetida em ${no.id}`);
        vistas.add(k);
      }
      if (typeof no.texto !== "string" || no.texto.trim() === "") erros.push(`${no.id} precisa de texto`);
      else if (Array.isArray(no.opcoes) && no.opcoes.every((o) => typeof o === "string")) {
        // O texto do botão é o que a Meta mostra no modelo; o Direct leva a alternativa junto.
        if (tamanhoPiorCaso(no.texto) > TEXTO_BOTOES_MAX) erros.push(`texto de ${no.id} passa de ${TEXTO_BOTOES_MAX} caracteres`);
        if (bytesPiorCaso(comAlternativa(no.texto, no.opcoes)) > TEXTO_DIRECT_UTIL_BYTES) erros.push(`texto de ${no.id} com a alternativa passa do limite do Direct`);
      }
    }
    if ((no.tipo === "mensagem" || no.tipo === "pedir_dado") && typeof no.texto === "string" && bytesPiorCaso(no.texto) > TEXTO_DIRECT_UTIL_BYTES) {
      erros.push(`texto de ${no.id} passa do limite do Direct`);
    }
    // IG.7b/2: o texto da 2ª tentativa do pedir dado também vai para o Direct.
    const textoInvalido = (no as { textoInvalido?: unknown }).textoInvalido;
    if (no.tipo === "pedir_dado" && typeof textoInvalido === "string" && bytesPiorCaso(textoInvalido) > TEXTO_DIRECT_UTIL_BYTES) {
      erros.push(`texto de nova tentativa de ${no.id} passa do limite do Direct`);
    }
    for (const t of [(no as { texto?: unknown }).texto, (no as { textoInvalido?: unknown }).textoInvalido]) {
      if (typeof t === "string" && temChaveSolta(t)) erros.push(`chave solta no texto de ${no.id}: use {{first_name}} ou {{username}}`);
    }
  }
  // Com gatilho de comentário o 1º envio é resposta privada: só texto.
  for (const no of primeirosEnvios(grafo)) {
    if (no.tipo === "mensagem" && (no as { imagem?: unknown }).imagem !== undefined) {
      erros.push(`${no.id}: a imagem não pode ser o primeiro envio (a resposta ao comentário só leva texto)`);
    }
  }
  erros.push(...errosDeJanela(grafo));
  return erros;
}

/** Fluxo do WhatsApp: imagem e estilo de botões são do Instagram e não publicam. */
export function errosPassosSoInstagram(grafo: Grafo): string[] {
  const erros: string[] = [];
  for (const no of grafo.nos) {
    if (no.tipo === "mensagem" && (no as { imagem?: unknown }).imagem !== undefined) erros.push(`${no.id}: imagem só existe no Instagram`);
    if (no.tipo === "botoes" && (no as { estilo?: unknown }).estilo !== undefined) erros.push(`${no.id}: botões e respostas rápidas só existem no Instagram`);
  }
  return erros;
}
