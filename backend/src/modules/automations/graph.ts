/**
 * Formato do grafo de automação (fonte única). Mudar este formato depois de publicado
 * exige schemaVersion novo e conversor com teste (plano 3.04).
 */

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
  "fim",
] as const;
export type TipoNo = (typeof TIPOS_NO)[number];

/** O que o nó faz fora do motor. "envio" passa pela janela do canal. */
export type SideEffect = "nenhum" | "envio" | "contato" | "atendimento" | "crm";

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
  fim: "nenhum",
} as const satisfies Record<TipoNo, SideEffect>;

type Base<T extends TipoNo> = { id: string; tipo: T; sideEffect: (typeof SIDE_EFFECT_POR_TIPO)[T] };

export type NoMensagem = Base<"mensagem"> & { texto: string };
/** Cada opção é também o rótulo da aresta; "outro" pega resposta fora da lista. */
export type NoBotoes = Base<"botoes"> & { texto: string; opcoes: string[] };
export type NoEspera = Base<"espera"> & { horas: number };
export type NoCondicao = Base<"condicao"> & { se: { etiqueta: string } | { campo: string } };
export type NoEtiqueta = Base<"etiqueta"> & { etiqueta: string; acao: "adicionar" | "remover" };
export type NoCampo = Base<"campo"> & { campo: string; valor: string };
export type NoHumano = Base<"humano"> & { nota: string };
/** textoInvalido é usado da 2ª passagem em diante. */
export type NoPedirDado = Base<"pedir_dado"> & {
  texto: string;
  textoInvalido?: string;
  dado: "email" | "telefone" | "texto";
  campo: string;
};
export type NoIniciarLead = Base<"iniciar_lead">;
export type NoFim = Base<"fim">;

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
  | NoFim;

export interface Aresta {
  de: string;
  rotulo: string;
  para: string;
}

export interface Gatilho {
  tipo: "comentario";
  palavras: string[];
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
  fim: [],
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

/** Lista de erros; vazia quando o grafo pode rodar. */
export function validarGrafo(grafo: Grafo): string[] {
  const erros: string[] = [];
  if (grafo.schemaVersion !== SCHEMA_VERSION) erros.push(`schemaVersion ${String(grafo.schemaVersion)} não suportada`);
  if (grafo.gatilho?.tipo !== "comentario" || !grafo.gatilho.palavras?.length) erros.push("gatilho sem palavra");

  const porId = new Map<string, No>();
  for (const no of grafo.nos) {
    if (porId.has(no.id)) erros.push(`nó repetido: ${no.id}`);
    porId.set(no.id, no);
    if (!(TIPOS_NO as readonly string[]).includes(no.tipo)) {
      erros.push(`tipo desconhecido: ${String(no.tipo)}`);
      continue;
    }
    if (no.sideEffect !== SIDE_EFFECT_POR_TIPO[no.tipo]) {
      erros.push(`sideEffect de ${no.id} deve ser ${SIDE_EFFECT_POR_TIPO[no.tipo]}`);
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
    if (!(TIPOS_NO as readonly string[]).includes(de.tipo)) continue;
    if (!rotulosAceitos(de).includes(a.rotulo)) erros.push(`rótulo "${a.rotulo}" não vale para ${de.id}`);
    const k = `${a.de}\u0000${a.rotulo}`;
    if (vistas.has(k)) erros.push(`rótulo "${a.rotulo}" repetido em ${a.de}`);
    vistas.add(k);
  }

  for (const no of porId.values()) {
    if (!(TIPOS_NO as readonly string[]).includes(no.tipo)) continue;
    for (const r of rotulosObrigatorios(no)) {
      if (!destino(grafo, no.id, r)) erros.push(`${no.id} precisa da aresta "${r}"`);
    }
  }
  return erros;
}
