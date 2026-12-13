/**
 * Grafos e cenários de exemplo para o simulador (demonstração de 23/12).
 * A conversa esperada fica em conversa-esperada.txt; o teste compara as duas.
 */
import { writeFileSync } from "node:fs";
import type { Grafo } from "./graph.js";
import type { ContaCanal, ContatoCanal } from "./policy.js";
import { simular, type EntradaSimulador, type OpcoesSimulacao } from "./simulador.js";

const LINK = "https://exemplo.com/guia";

/** Comentou QUERO: manda o guia e termina. */
export const grafoGuia: Grafo = {
  schemaVersion: 1,
  id: "guia",
  gatilho: { tipo: "comentario", palavras: ["QUERO"] },
  inicio: "guia",
  nos: [
    { id: "guia", tipo: "mensagem", sideEffect: "envio", texto: `Oi! Vi seu comentário. O guia está aqui: ${LINK}` },
    { id: "fim", tipo: "fim", sideEffect: "nenhum" },
  ],
  arestas: [{ de: "guia", rotulo: "proximo", para: "fim" }],
};

/** Manda o guia, espera 25 h e pergunta se a pessoa conseguiu ver. */
export const grafoLembrete: Grafo = {
  schemaVersion: 1,
  id: "guia-lembrete",
  gatilho: { tipo: "comentario", palavras: ["QUERO"] },
  inicio: "guia",
  nos: [
    { id: "guia", tipo: "mensagem", sideEffect: "envio", texto: `Oi! Vi seu comentário. O guia está aqui: ${LINK}` },
    { id: "espera", tipo: "espera", sideEffect: "nenhum", horas: 25 },
    { id: "lembrete", tipo: "mensagem", sideEffect: "envio", texto: "Conseguiu abrir o guia?" },
    { id: "fim", tipo: "fim", sideEffect: "nenhum" },
  ],
  arestas: [
    { de: "guia", rotulo: "proximo", para: "espera" },
    { de: "espera", rotulo: "proximo", para: "lembrete" },
    { de: "lembrete", rotulo: "proximo", para: "fim" },
  ],
};

/** Pede o e-mail; se vier inválido, pede de novo. */
export const grafoEmail: Grafo = {
  schemaVersion: 1,
  id: "email",
  gatilho: { tipo: "comentario", palavras: ["QUERO"] },
  inicio: "pede_email",
  nos: [
    {
      id: "pede_email",
      tipo: "pedir_dado",
      sideEffect: "envio",
      dado: "email",
      campo: "email",
      texto: "Oi! Me manda seu e-mail que eu envio as aulas.",
      textoInvalido: "Esse e-mail parece incompleto. Pode mandar de novo?",
    },
    { id: "marca", tipo: "etiqueta", sideEffect: "contato", etiqueta: "quer-aulas", acao: "adicionar" },
    { id: "lead", tipo: "iniciar_lead", sideEffect: "crm" },
    { id: "obrigado", tipo: "mensagem", sideEffect: "envio", texto: "Pronto, anotei. As aulas chegam no seu e-mail." },
    { id: "fim", tipo: "fim", sideEffect: "nenhum" },
  ],
  arestas: [
    { de: "pede_email", rotulo: "valido", para: "marca" },
    { de: "pede_email", rotulo: "invalido", para: "pede_email" },
    { de: "marca", rotulo: "proximo", para: "lead" },
    { de: "lead", rotulo: "proximo", para: "obrigado" },
    { de: "obrigado", rotulo: "proximo", para: "fim" },
  ],
};

const conta: ContaCanal = { id: "conta-ig-demo", provider: "instagram", scope: "instagram_manage_messages" };
const contato = (): ContatoCanal => ({ id: "pessoa-demo", ultimaMensagemEm: null, saiu: false, etiquetas: [], campos: {} });
const em = (iso: string) => new Date(iso);
const op = (grafo: Grafo): OpcoesSimulacao => ({ grafo, clientId: "cliente-demo", conta, contato: contato() });
const comentarioQuero: EntradaSimulador = {
  evento: { id: "ig-comment-1", tipo: "comentario", texto: "QUERO o guia!", em: em("2026-12-13T10:00:00Z") },
};

export interface Cenario {
  titulo: string;
  opcoes: OpcoesSimulacao;
  entradas: EntradaSimulador[];
}

export const cenarios: Cenario[] = [
  {
    titulo: "Comentário com a palavra QUERO",
    opcoes: op(grafoGuia),
    entradas: [comentarioQuero],
  },
  {
    titulo: "O mesmo comentário chega 2 vezes",
    opcoes: op(grafoGuia),
    entradas: [comentarioQuero, comentarioQuero],
  },
  {
    titulo: "Pessoa respondeu SAIR",
    opcoes: op(grafoLembrete),
    entradas: [
      comentarioQuero,
      { evento: { id: "ig-msg-1", tipo: "mensagem", texto: "SAIR", em: em("2026-12-13T10:05:00Z") } },
      { evento: { id: "ig-comment-2", tipo: "comentario", texto: "quero", em: em("2026-12-14T09:00:00Z") } },
    ],
  },
  {
    titulo: "Última mensagem da pessoa há 25 h",
    opcoes: op(grafoLembrete),
    entradas: [comentarioQuero, { evento: { id: "tick-1", tipo: "tempo", em: em("2026-12-14T11:00:00Z") } }],
  },
  {
    titulo: "Pedir e-mail, inválido, pedir de novo",
    opcoes: op(grafoEmail),
    entradas: [
      comentarioQuero,
      { evento: { id: "ig-msg-1", tipo: "mensagem", texto: "joao@", em: em("2026-12-13T10:02:00Z") } },
      { reprocessar: true },
      { evento: { id: "ig-msg-2", tipo: "mensagem", texto: "joao@exemplo.com", em: em("2026-12-13T10:03:00Z") } },
    ],
  },
];

function resumo(envios: number, bloqueados: number): string {
  const msg = envios === 1 ? "1 mensagem enviada" : `${envios} mensagens enviadas`;
  return bloqueados ? `${msg}, ${bloqueados} repetição barrada pela chave do passo.` : `${msg}.`;
}

export function textoDosCenarios(): string {
  const partes = ["Simulação do motor do Instagram. Nada foi enviado de verdade. Horários em UTC.", ""];
  for (const c of cenarios) {
    const r = simular(c.opcoes, c.entradas);
    partes.push(`== ${c.titulo} ==`, ...r.linhas, `Resumo: ${resumo(r.envios.length, r.bloqueados.length)}`, "");
  }
  return partes.join("\n");
}

export function gravarConversa(arquivo: string): void {
  writeFileSync(arquivo, textoDosCenarios(), "utf8");
}
