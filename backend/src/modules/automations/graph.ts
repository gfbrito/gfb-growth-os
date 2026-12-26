import { automacoesWhatsAppOn, MOTIVO_NO_SEM_CHAVE, NOS_DA_CHAVE } from "./chave.js";

/**
 * Formato do grafo de automação (fonte única). Mudar este formato depois de publicado
 * exige schemaVersion novo e conversor com teste (plano 3.04).
 */

import { condicoesV2On, MOTIVO_CONDICAO_SEM_CHAVE, usaCondicaoV2, validarSe, type SeCondicao } from "./condicao.js";
import { respostaPublicaLigada } from "./respostaPublica.js";
import { MOTIVO_MODELO_SEM_CHAVE, modelosMotorOn, semModeloValido, validarRefModelo, type RefModelo, type SemModelo } from "./modeloMotor.js";
import { ehCondicaoRef, errosCondicaoRef, passosV1bOn } from "./passosV1b.js";

export const SCHEMA_VERSION = 1 as const;

export const TIPOS_NO = [
  "mensagem",
  "botoes",
  "espera",
  "condicao",
  "etiqueta",
  "campo",
  "humano",
  "pedir_dado",
  "iniciar_lead",
  "mover_etapa",
  "criar_tarefa",
  "fim",
  "resposta_publica",
  "modelo",
] as const;
export type TipoNo = (typeof TIPOS_NO)[number];

/** Variáveis que o texto pode usar como {{nome}}. */
export const VARIAVEIS = ["first_name", "username"] as const;
export type Variavel = (typeof VARIAVEIS)[number];
/** {{ nome }} com ou sem espaço dentro; o grupo 1 é o nome. */
export const RE_VARIAVEL = /\{\{\s*([^{}]*?)\s*\}\}/g;

/** Textos do nó que vão para a pessoa. */
export function textosDoNo(no: No): string[] {
  switch (no.tipo) {
    case "mensagem":
    case "botoes":
      return [no.texto];
    case "pedir_dado":
      return no.textoInvalido === undefined ? [no.texto] : [no.texto, no.textoInvalido];
    default:
      return [];
  }
}

/** O que o nó faz fora do motor. "envio" passa pela janela do canal; "publico" (IG.6/c) responde no comentário, fora da janela. */
export type SideEffect = "nenhum" | "envio" | "contato" | "atendimento" | "crm" | "publico";

export const SIDE_EFFECT_POR_TIPO = {
  mensagem: "envio",
  botoes: "envio",
  espera: "nenhum",
  condicao: "nenhum",
  etiqueta: "contato",
  campo: "contato",
  humano: "atendimento",
  pedir_dado: "envio",
  iniciar_lead: "crm",
  mover_etapa: "crm",
  criar_tarefa: "atendimento",
  fim: "nenhum",
  resposta_publica: "publico",
  modelo: "envio",
} as const satisfies Record<TipoNo, SideEffect>;

/** Etapas do funil (cópia de traffic.stages.ts, que o motor não importa; graph.test confere). */
export const ETAPAS_FUNIL = ["NOVO", "CONTATO", "QUALIFICADO", "VENDA"] as const;
export type EtapaFunil = (typeof ETAPAS_FUNIL)[number];
/** DECISAO PROVISÓRIA (4.4): título da tarefa do passo, como o da tarefa comum. */
export const TITULO_TAREFA_MAX = 200;

type Base<T extends TipoNo> = { id: string; tipo: T; sideEffect: (typeof SIDE_EFFECT_POR_TIPO)[T] };

/**
 * 4.10 (AUTOMATION_WHATSAPP_TEMPLATES_ENABLED): no número oficial com a janela de 24 h fechada sai `modelo`
 * no lugar do texto; sem modelo, `semModelo` decide (padrão "parar").
 * IG.7b/1 (IG_FLOW_STEPS_V1_ENABLED): `imagem` (https) vai sozinha, com texto vazio, só no Instagram; desligada, é ignorada.
 * IG.7b/2 (IG_FLOW_STEPS_V1B_ENABLED): `link` (destino https de domínio liberado) sai no fim do texto como /r/:token,
 * com o destino gravado no servidor (automation_links); desligada, é ignorado.
 */
export type NoMensagem = Base<"mensagem"> & { texto: string; modelo?: RefModelo; semModelo?: SemModelo; imagem?: string; link?: string };
/**
 * Cada opção é também o rótulo da aresta; "outro" pega resposta fora da lista. IG.7b/1: `estilo`
 * escolhe botões ou respostas rápidas (padrão botões); desligada, é ignorado.
 */
export type NoBotoes = Base<"botoes"> & { texto: string; opcoes: string[]; estilo?: "botoes" | "respostas_rapidas" };
export type NoEspera = Base<"espera"> & { horas: number };
export type NoCondicao = Base<"condicao"> & { se: SeCondicao };
export type NoEtiqueta = Base<"etiqueta"> & { etiqueta: string; acao: "adicionar" | "remover" };
export type NoCampo = Base<"campo"> & { campo: string; valor: string };
export type NoHumano = Base<"humano"> & { nota: string };
/**
 * textoInvalido é usado da 2ª passagem em diante. IG.7b/2 (chave ligada, Instagram): resposta errada pede de novo
 * uma vez (com textoInvalido) e, na 2ª errada, segue por "invalido" (o caminho "não informou").
 */
export type NoPedirDado = Base<"pedir_dado"> & {
  texto: string;
  textoInvalido?: string;
  dado: "email" | "telefone" | "texto";
  campo: string;
};
export type NoIniciarLead = Base<"iniciar_lead">;
/**
 * 4.4: muda a etapa do lead da execução pelo caminho do funil. DECISAO PROVISÓRIA: sem
 * DESQUALIFICADO (pede motivo de quem decide) e sem valor de venda.
 */
export type NoMoverEtapa = Base<"mover_etapa"> & { etapa: EtapaFunil };
/** 4.4: tarefa para a equipe, com o título escrito no fluxo. */
export type NoCriarTarefa = Base<"criar_tarefa"> & { titulo: string };
export type NoFim = Base<"fim">;
/** IG.6/c: resposta pública no comentário que abriu a execução (só com IG_PUBLIC_REPLY_ENABLED=1). */
export type NoRespostaPublica = Base<"resposta_publica"> & { texto: string };
/** 4.10: modelo aprovado da Meta, só no número oficial. `semModelo` decide quando não pode sair (padrão "parar"). */
export type NoModelo = Base<"modelo"> & { modelo: RefModelo; semModelo?: SemModelo };

export type No =
  | NoMensagem
  | NoBotoes
  | NoEspera
  | NoCondicao
  | NoEtiqueta
  | NoCampo
  | NoHumano
  | NoPedirDado
  | NoIniciarLead
  | NoMoverEtapa
  | NoCriarTarefa
  | NoFim
  | NoRespostaPublica
  | NoModelo;

export interface Aresta {
  de: string;
  rotulo: string;
  para: string;
}

export interface Gatilho {
  tipo: "comentario";
  palavras: string[];
  /**
   * IG.poll: posts (id de mídia do Instagram) em que o gatilho vale. Ausente ou vazio: qualquer post. Só o gatilho com
   * post marcado faz a consulta pela API (IG_COMMENTS_POLL_ENABLED) ler os comentários daquele post.
   */
  midias?: string[];
}

/** IG.poll: posts por gatilho e forma do id de mídia do Instagram (só dígitos). */
export const MIDIAS_GATILHO_MAX = 20;
export const MIDIA_ID_RE = /^\d{1,40}$/;

/** Erro da lista de posts do gatilho, ou null. Ausente vale como "qualquer post". */
export function erroMidiasGatilho(midias: unknown): string | null {
  if (midias === undefined) return null;
  if (!Array.isArray(midias)) return "posts do gatilho devem ser uma lista";
  if (midias.length > MIDIAS_GATILHO_MAX) return `até ${MIDIAS_GATILHO_MAX} posts por gatilho`;
  if (midias.some((m) => typeof m !== "string" || !MIDIA_ID_RE.test(m))) return "post do gatilho inválido (use o id numérico da mídia)";
  return null;
}

export interface Grafo {
  schemaVersion: typeof SCHEMA_VERSION;
  id: string;
  gatilho: Gatilho;
  inicio: string;
  nos: No[];
  arestas: Aresta[];
}

/** Rótulos de saída por tipo. Em "botoes" os rótulos são as opções, mais "outro" opcional. */
const ROTULOS: Record<TipoNo, readonly string[]> = {
  mensagem: ["proximo"],
  botoes: [],
  espera: ["proximo"],
  condicao: ["sim", "nao"],
  etiqueta: ["proximo"],
  campo: ["proximo"],
  humano: [],
  pedir_dado: ["valido", "invalido"],
  iniciar_lead: ["proximo"],
  mover_etapa: ["proximo"],
  criar_tarefa: ["proximo"],
  fim: [],
  resposta_publica: ["proximo"],
  modelo: ["proximo"],
};

export function rotulosObrigatorios(no: No): string[] {
  return no.tipo === "botoes" ? [...no.opcoes] : [...ROTULOS[no.tipo]];
}

function rotulosAceitos(no: No): string[] {
  return no.tipo === "botoes" ? [...no.opcoes, "outro"] : [...ROTULOS[no.tipo]];
}

export function destino(grafo: Grafo, de: string, rotulo: string): string | null {
  return grafo.arestas.find((a) => a.de === de && a.rotulo === rotulo)?.para ?? null;
}

export function tituloValido(t: unknown): t is string {
  return typeof t === "string" && t.trim().length > 0 && Array.from(t).length <= TITULO_TAREFA_MAX;
}

/** Tipos aceitos agora: `resposta_publica` e `modelo` só com a chave de cada um (desligada = tipo desconhecido, como antes). */
function tipoAceito(tipo: unknown): tipo is TipoNo {
  if (!(TIPOS_NO as readonly unknown[]).includes(tipo)) return false;
  if (tipo === "modelo") return modelosMotorOn();
  return tipo !== "resposta_publica" || respostaPublicaLigada();
}

/** Lista de erros; vazia quando o grafo pode rodar. */
export function validarGrafo(grafo: Grafo, opcoes: { paraExecucao?: boolean } = {}): string[] {
  const erros: string[] = [];
  if (grafo.schemaVersion !== SCHEMA_VERSION) erros.push(`schemaVersion ${String(grafo.schemaVersion)} não suportada`);
  if (grafo.gatilho?.tipo !== "comentario" || !grafo.gatilho.palavras?.length) erros.push("gatilho sem palavra");
  const erroMidias = erroMidiasGatilho(grafo.gatilho?.midias);
  if (erroMidias) erros.push(erroMidias);

  const porId = new Map<string, No>();
  for (const no of grafo.nos) {
    if (porId.has(no.id)) erros.push(`nó repetido: ${no.id}`);
    porId.set(no.id, no);
    if (!tipoAceito(no.tipo)) {
      erros.push(`tipo desconhecido: ${String(no.tipo)}`);
      continue;
    }
    if (no.sideEffect !== SIDE_EFFECT_POR_TIPO[no.tipo]) {
      erros.push(`sideEffect de ${no.id} deve ser ${SIDE_EFFECT_POR_TIPO[no.tipo]}`);
    }
    if ((NOS_DA_CHAVE as readonly string[]).includes(no.tipo) && !automacoesWhatsAppOn()) erros.push(`${MOTIVO_NO_SEM_CHAVE}: ${no.id}`);
    // 4.9: ligada, o `se` é conferido inteiro; desligada, só recusa as chaves novas (o resto fica como era).
    // Execução não revalida a condição: versão já publicada com forma desconhecida avalia "não" (falha fechada), sem lançar.
    if (no.tipo === "condicao" && !opcoes.paraExecucao) {
      // IG.7b/2: origem `ref` do contato, só com a chave ligada (desligada, segue como antes).
      if (passosV1bOn() && ehCondicaoRef(no.se)) erros.push(...errosCondicaoRef(no.id, no.se));
      else if (condicoesV2On()) erros.push(...validarSe(no.id, no.se));
      else if (usaCondicaoV2(no.se)) erros.push(`${MOTIVO_CONDICAO_SEM_CHAVE}: ${no.id}`);
    }
    if (no.tipo === "mover_etapa" && !(ETAPAS_FUNIL as readonly string[]).includes(no.etapa)) erros.push(`etapa inválida em ${no.id}`);
    if (no.tipo === "criar_tarefa" && !tituloValido(no.titulo)) erros.push(`título da tarefa inválido em ${no.id}`);
    if (no.tipo === "resposta_publica" && (typeof no.texto !== "string" || !no.texto.trim())) {
      erros.push(`${no.id} precisa do texto da resposta pública`);
    }
    // 4.10: forma do modelo conferida sempre; com a chave desligada, `modelo` e `semModelo` no nó de mensagem
    // são recusados só na publicação (versão já publicada roda como antes, sem eles).
    if (no.tipo === "modelo") {
      erros.push(...validarRefModelo(no.id, no.modelo));
      if (no.semModelo !== undefined && !semModeloValido(no.semModelo)) erros.push(`semModelo inválido em ${no.id}`);
    }
    if (no.tipo === "mensagem" && (no.modelo !== undefined || no.semModelo !== undefined)) {
      if (modelosMotorOn()) {
        if (no.modelo !== undefined) erros.push(...validarRefModelo(no.id, no.modelo));
        if (no.semModelo !== undefined && !semModeloValido(no.semModelo)) erros.push(`semModelo inválido em ${no.id}`);
      } else if (!opcoes.paraExecucao) erros.push(`${MOTIVO_MODELO_SEM_CHAVE}: ${no.id}`);
    }
    for (const texto of textosDoNo(no)) {
      if (typeof texto !== "string") continue;
      for (const [, nome] of texto.matchAll(RE_VARIAVEL)) {
        if (!(VARIAVEIS as readonly string[]).includes(nome)) erros.push(`variável desconhecida em ${no.id}: ${nome}`);
      }
    }
  }
  if (!porId.has(grafo.inicio)) erros.push(`início ${grafo.inicio} não existe`);

  const vistas = new Set<string>();
  for (const a of grafo.arestas) {
    const de = porId.get(a.de);
    if (!de || !porId.has(a.para)) {
      erros.push(`aresta ${a.de} -> ${a.para} aponta para nó que não existe`);
      continue;
    }
    if (!tipoAceito(de.tipo)) continue;
    if (!rotulosAceitos(de).includes(a.rotulo)) erros.push(`rótulo "${a.rotulo}" não vale para ${de.id}`);
    const k = `${a.de}\u0000${a.rotulo}`;
    if (vistas.has(k)) erros.push(`rótulo "${a.rotulo}" repetido em ${a.de}`);
    vistas.add(k);
  }

  for (const no of porId.values()) {
    if (!tipoAceito(no.tipo)) continue;
    for (const r of rotulosObrigatorios(no)) {
      if (!destino(grafo, no.id, r)) erros.push(`${no.id} precisa da aresta "${r}"`);
    }
  }
  return erros;
}
