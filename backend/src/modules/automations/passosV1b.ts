/**
 * IG.7b/2: passos v1, parte 2 (plano final, linha 286): condição pela origem `ref` do contato, pedir e-mail ou
 * telefone com 2 tentativas (palavra de saída, depois pedido de ajuda, depois validação), resposta da pessoa
 * retomando a execução parada em botões ou pedir dado, e link rastreado `/r/:token`. Etiqueta, campo e passar
 * para humano (tarefa e push da IG.7a-h) já existiam e seguem iguais.
 * Tudo atrás de IG_FLOW_STEPS_V1B_ENABLED ("1" liga), que só vale com IG_FLOW_STEPS_V1_ENABLED também ligada
 * (falha fechada, revisão da IG.7b/2: as regras de texto da /1 e a escolha por número valem sempre que a /2 vale).
 * Desligada (ou sem a /1), nada muda: `link` no nó e `{ ref }` na condição
 * são ignorados como antes, o pedir dado segue pela aresta "invalido" a cada resposta errada e a resposta da
 * pessoa não retoma execução. Só no Instagram (o WhatsApp da 4.4 e 4.10 segue como está).
 * Módulo puro: sem banco, sem relógio e sem import de canal.
 */
import type { Grafo, No } from "./graph.js";
import type { ContatoCanal } from "./policy.js";
import { normalizar } from "./match.js";
import { createHash } from "node:crypto";

/** Depende da IG.7b/1: sem IG_FLOW_STEPS_V1_ENABLED a /2 fica desligada (combinação sem as regras de texto da /1). */
export const passosV1bOn = (): boolean => process.env.IG_FLOW_STEPS_V1B_ENABLED === "1" && process.env.IG_FLOW_STEPS_V1_ENABLED === "1";

/** Respostas erradas aceitas no pedir dado antes de seguir por "invalido" (o caminho "não informou"). */
export const TENTATIVAS_DADO = 2;

/**
 * DECISAO PROVISÓRIA (IG.7b/2): mensagem inteira que pede atendimento de gente no passo que espera texto livre.
 * Comparada sem acento e caixa, como a palavra de saída.
 */
export const PEDIDOS_AJUDA = ["humano", "atendente", "atendimento", "falar com humano", "falar com atendente", "falar com uma pessoa", "quero falar com uma pessoa"];

export function pediuAjuda(texto: string): boolean {
  const t = normalizar(texto).replace(/[.@]/g, " ").replace(/\s+/g, " ").trim();
  return PEDIDOS_AJUDA.includes(t);
}

/** Nota do passo "humano" quando a pessoa pede atendimento no meio do pedir dado (texto fixo, sem dado da pessoa). */
export const NOTA_AJUDA = "A pessoa pediu atendimento enquanto o robô pedia um dado.";

/** Sufixos do nó nas linhas extras do pedir dado (o índice único é por execução, nó e passagem). */
export const SUFIXO_DADO = "#dado";
export const SUFIXO_AJUDA = "#ajuda";

/**
 * Id da linha extra (dado gravado, pedido de ajuda) sem colidir com nó do grafo nem com outra linha extra.
 * - Grafo sem "#" em id nenhum (a publicação com a /2 recusa "#"): `<nó><sufixo>`. Os ids dos nós não têm "#",
 *   então nenhum nó tem esse nome e o corte no 1º "#" devolve nó e sufixo (injetivo).
 * - Versão antiga com "#" em algum id: `<k+1 "#"><ação>:<nó>`, com k = maior quantidade de "#" no começo de um id
 *   do grafo. Nenhum nó começa com k+1 "#", e o prefixo fixo do grafo + ação sem ":" + nó é injetivo.
 * Determinístico: o grafo da versão não muda.
 */
export function idAuxiliar(grafo: Pick<Grafo, "nos">, noId: string, sufixo: string): string {
  const ids = grafo.nos.map((n) => String(n.id));
  if (!ids.some((id) => id.includes("#"))) return `${noId}${sufixo}`;
  const k = Math.max(0, ...ids.map((id) => /^#*/.exec(id)![0].length));
  return `${"#".repeat(k)}${sufixo}:${noId}`;
}

/** Mesmos limites do contato (efeito.ts: CAMPO_VALOR_MAX_CHARS e CAMPOS_MAX; o teste confere que batem). */
export const DADO_VALOR_MAX_CHARS = 500;
export const CAMPOS_MAX_CONTATO = 50;
const EMAIL_MAX = 254;
const EMAIL_LOCAL = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const EMAIL_ROTULO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
/** Telefone: só dígitos e a formatação de costume (espaço, hífen, ponto, parênteses e "+" no começo). */
const TELEFONE = /^\+?[\d\s().-]+$/;

/**
 * Resposta do pedir dado já no formato gravado no contato, ou null se não vale: e-mail com estrutura e tamanhos de
 * verdade (em minúsculas), telefone com 10 a 13 dígitos e só caracteres de formatação (guardado só com os dígitos),
 * texto de 1 a 500 caracteres. O que passa aqui cabe no campo do contato (campoValido).
 */
export function validarDado(dado: "email" | "telefone" | "texto", valor: string): string | null {
  const v = valor.trim();
  if (!v || Array.from(v).length > DADO_VALOR_MAX_CHARS) return null;
  if (dado === "email") {
    if (v.length > EMAIL_MAX || /\s/.test(v)) return null;
    const arroba = v.lastIndexOf("@");
    const local = v.slice(0, arroba);
    const dominio = v.slice(arroba + 1);
    if (arroba < 1 || local.length > 64 || !EMAIL_LOCAL.test(local)) return null;
    const rotulos = dominio.split(".");
    if (rotulos.length < 2 || !rotulos.every((r) => EMAIL_ROTULO.test(r)) || !/^[A-Za-z]{2,63}$/.test(rotulos.at(-1)!)) return null;
    return v.toLowerCase();
  }
  if (dado === "telefone") {
    if (!TELEFONE.test(v)) return null;
    const d = v.replace(/\D/g, "");
    return d.length >= 10 && d.length <= 13 ? d : null;
  }
  return v;
}

/** Marca da pergunta no payload dos botões: hash curto da chave do passo que enviou (não expõe execução nem cliente). */
export function refDaPergunta(chavePasso: string): string {
  return createHash("sha256").update(`ig-pergunta:v1:${chavePasso}`).digest("base64url").slice(0, 16);
}

/** Payload de botão ou resposta rápida: número da opção e, se veio, a marca da pergunta. */
export const PAYLOAD_OPCAO_RE = /^opcao:(\d{1,2})(?::([A-Za-z0-9_-]{16}))?$/;

// ---------------------------------------------------------------- condição pela origem `ref`

/** Mesmo tamanho máximo do ref lido do ig.me (instagram/messagingTrigger.ts). */
export const REF_MAX = 512;

export function ehCondicaoRef(se: unknown): se is { ref: string } {
  return typeof se === "object" && se !== null && !Array.isArray(se) && Object.hasOwn(se, "ref");
}

export function errosCondicaoRef(id: string, se: unknown): string[] {
  if (!ehCondicaoRef(se)) return [];
  if (Object.keys(se).length !== 1) return [`condição de ${id} deve ter exatamente um tipo conhecido`];
  const v = (se as { ref: unknown }).ref;
  if (typeof v !== "string" || !v.trim() || v !== v.trim() || v.length > REF_MAX) return [`ref inválido na condição de ${id}`];
  return [];
}

/** "Veio pelo link ig.me com este ref": compara com a origem gravada no contato (a primeira vence). Sem origem: "não". */
export function avaliarCondicaoRef(se: { ref: unknown }, contato: Pick<ContatoCanal, "origemRef">): { sim: boolean; texto: string } {
  const alvo = typeof se.ref === "string" ? se.ref : "";
  const atual = contato.origemRef ?? null;
  const sim = alvo !== "" && atual === alvo;
  return { sim, texto: `Condição: contato veio pelo link ig.me com ref "${alvo}"? ${sim ? "sim" : atual ? "não (veio por outro ref)" : "não (sem ref de origem)"}.` };
}

// ---------------------------------------------------------------- link rastreado

/** Lugar do link no texto do efeito; o envio troca pela URL /r/:token/:ref. Caractere de controle: nunca vem do editor. */
export const MARCA_LINK = "\u0001link\u0001";
/** Texto que a simulação mostra no lugar da URL rastreada. */
export const LINK_SIMULADO = "[link rastreado /r/...]";
/** Maior id de execução aceito na URL (REF_CLIQUE_RE em linkRastreado.ts) e tamanho do token e da assinatura. */
const LINK_EXECUCAO_MAX = 64;
const LINK_TOKEN_CHARS = 32;
const LINK_ASSINATURA_CHARS = 22;

/** Bytes da URL rastreada no pior caso com a base configurada, mais a quebra de linha antes dela. */
export function reservaLinkBytes(baseUrl: string): number {
  return Buffer.byteLength(baseUrl, "utf8") + "/r/".length + LINK_TOKEN_CHARS + 1 + LINK_EXECUCAO_MAX + 1 + LINK_ASSINATURA_CHARS + 1;
}
export const LINK_URL_MAX = 2000;

/** DECISAO PROVISÓRIA (IG.7b/2): encurtadores conhecidos escondem o destino e não entram, mesmo liberados na lista. */
export const ENCURTADORES = [
  "bit.ly", "bitly.com", "tinyurl.com", "t.co", "goo.gl", "ow.ly", "is.gd", "buff.ly", "cutt.ly", "rebrand.ly", "s.id",
  "shorturl.at", "rb.gy", "t.ly", "tiny.cc", "bl.ink", "encurtador.com.br", "l.instagram.com", "lnkd.in", "linktr.ee",
  "beacons.ai", "short.io", "v.gd", "x.co", "u.to", "clck.ru",
];

/**
 * Domínio na forma que o clique compara: a mesma rotina do host da URL (minúsculas e punycode para nome com
 * acento), sem ponto no fim.
 */
export function normalizarDominio(d: string): string {
  const t = d.trim().toLowerCase().replace(/\.+$/, "");
  try {
    return new URL(`https://${t}/`).hostname.replace(/\.+$/, "");
  } catch {
    return t;
  }
}

/** Domínio válido para a lista do ADMIN: só nome (sem esquema, caminho, porta ou usuário), com ponto e até 253 caracteres. */
export function dominioValido(d: unknown): d is string {
  if (typeof d !== "string" || !/^[^\s/:@?#\\]+$/.test(d.trim())) return false;
  const n = normalizarDominio(d);
  return n.length <= 253 && /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/.test(n);
}

function host(u: string): string | null {
  try {
    const url = new URL(u);
    return url.protocol === "https:" && !url.username && !url.password && !url.port ? normalizarDominio(url.hostname) : null;
  } catch {
    return null;
  }
}

/** Formato do destino: https, sem usuário, senha ou porta fora da padrão (":443" é a própria https), com domínio de verdade e até 2000 caracteres. */
export function linkValido(u: unknown): u is string {
  if (typeof u !== "string" || u !== u.trim() || !u || u.length > LINK_URL_MAX) return false;
  const h = host(u);
  return h !== null && h.includes(".") && !/^[\d.]+$/.test(h) && !h.startsWith("[");
}

const casaDominio = (h: string, d: string) => h === d || h.endsWith(`.${d}`);

export function ehEncurtador(u: string): boolean {
  const h = host(u);
  return h !== null && ENCURTADORES.some((d) => casaDominio(h, d));
}

/** O host do destino é um domínio da lista ou subdomínio dele. */
export function dominioPermitido(u: string, lista: readonly string[]): boolean {
  const h = host(u);
  return h !== null && lista.some((d) => casaDominio(h, normalizarDominio(d)));
}

/** Nós de mensagem com link (formato não conferido). */
export function nosComLink(grafo: Grafo): Array<{ id: string; link: unknown }> {
  return grafo.nos
    .filter((n) => n.tipo === "mensagem" && (n as { link?: unknown }).link !== undefined)
    .map((n) => ({ id: n.id, link: (n as { link?: unknown }).link }));
}

// ---------------------------------------------------------------- publicação

const CAMPO_CHAVE = /^[a-z0-9_]{1,40}$/;
const DADOS = ["email", "telefone", "texto"];

/**
 * Regras da IG.7b/2 na publicação (com a chave ligada), sem banco. Os domínios liberados do link são
 * conferidos à parte (linkRastreado.ts), na mesma transação da publicação.
 * `bytesPiorCaso` e `utilBytes` vêm da IG.7b/1 (limite do Direct).
 */
export function errosPassosV1b(grafo: Grafo, limite: { bytesPiorCaso: (t: string) => number; utilBytes: number; baseUrl: string }): string[] {
  const erros: string[] = [];
  for (const no of grafo.nos as Array<No & Record<string, unknown>>) {
    // "#" fica para as linhas extras do pedir dado (idAuxiliar).
    if (typeof no.id === "string" && no.id.includes("#")) erros.push(`${no.id}: o id do passo não pode ter "#"`);
    if (no.tipo === "pedir_dado") {
      if (!DADOS.includes(no.dado as string)) erros.push(`${no.id}: dado pedido deve ser email, telefone ou texto`);
      if (typeof no.campo !== "string" || !CAMPO_CHAVE.test(no.campo)) erros.push(`${no.id}: campo do contato deve ter de 1 a 40 letras minúsculas, números ou _`);
      const invalido = grafo.arestas.find((a) => a.de === no.id && a.rotulo === "invalido");
      if (invalido?.para === no.id) erros.push(`${no.id}: o robô já pede de novo uma vez; o caminho "não informou" (invalido) não pode voltar para o mesmo passo`);
    }
    if (no.tipo === "mensagem" && no.link !== undefined) {
      const link = no.link;
      if (!linkValido(link)) erros.push(`link de ${no.id} precisa de endereço https válido (sem usuário, senha ou porta)`);
      else if (ehEncurtador(link)) erros.push(`link de ${no.id} usa encurtador; ponha o endereço final`);
      if (no.imagem !== undefined) erros.push(`${no.id}: a imagem vai sozinha; ponha o link num passo de mensagem seguinte`);
      if (!/^https:\/\/[^/]+$/.test(limite.baseUrl)) erros.push(`${no.id}: endereço público do painel (PUBLIC_BASE_URL) não configurado; o link rastreado não publica`);
      if (typeof no.texto !== "string" || no.texto.trim() === "") erros.push(`${no.id} precisa de texto para levar o link`);
      else if (limite.bytesPiorCaso(no.texto) + reservaLinkBytes(limite.baseUrl) > limite.utilBytes) erros.push(`texto de ${no.id} com o link passa do limite do Direct`);
    }
  }
  return erros;
}
