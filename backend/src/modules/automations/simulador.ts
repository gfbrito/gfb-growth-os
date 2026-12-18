/**
 * Simulador: roda decideNext sobre uma lista de eventos e escreve a conversa.
 * Não envia nada. O dedupe aqui é em memória; a garantia real vem com a tabela (índice único).
 */
import { decideNext, MOTIVO, novaExecucao, type Efeito, type Evento, type Execucao, type Variaveis } from "./engine.js";
import type { Grafo } from "./graph.js";
import { opcaoEscolhida } from "./match.js";
import { modelosMotorOn } from "./modeloMotor.js";
import { opcaoPorNumero, passosV1On } from "./passosV1.js";
import { LINK_SIMULADO, MARCA_LINK } from "./passosV1b.js";
import { politicaInstagramSimulada, type ContaCanal, type ContatoCanal, type PoliticaCanal } from "./policy.js";

export type EntradaSimulador =
  | { evento: Evento }
  /** O executor caiu depois de enviar e antes de gravar: repete o último passo com o estado anterior. */
  | { reprocessar: true };

export interface OpcoesSimulacao {
  grafo: Grafo;
  clientId: string;
  conta: ContaCanal;
  contato: ContatoCanal;
  politica?: PoliticaCanal;
  /** Mesmos valores que o executor tira do contato (variaveisDoContato). */
  variaveis?: Variaveis;
  /** Padrão true. false serve só para provar que o dedupe é que segura o segundo disparo. */
  dedupeEventos?: boolean;
}

export interface ResultadoSimulacao {
  linhas: string[];
  /** Efeitos aplicados (cada chave uma vez). */
  efeitos: Efeito[];
  envios: Extract<Efeito, { tipo: "enviar" }>[];
  /** Efeitos repetidos, barrados pela chave do passo. */
  bloqueados: Efeito[];
  execucoes: Execucao[];
  /** Ramos de botão exercitados nesta simulação, no formato "nodeId:opcao". */
  ramosBotoes: string[];
}

const hora = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, "0");
  return `[${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}]`;
};

function descreverEvento(e: Evento): string {
  if (e.tipo === "comentario") return `Pessoa comentou no post: "${e.texto}"`;
  if (e.tipo === "mensagem") return `Pessoa respondeu no Direct: "${e.texto}"`;
  return "Relógio: conferindo se a espera acabou.";
}

function descreverEfeito(e: Efeito): string {
  switch (e.tipo) {
    case "enviar":
      // 4.10: modelo aprovado do WhatsApp (número oficial).
      if (e.modelo) return `Robô (modelo aprovado "${e.modelo.nome}", ${e.modelo.idioma})` + (e.modelo.valores.length ? `: variáveis "${e.modelo.valores.join('" | "')}"` : "") + ".";
      if (e.imagem !== undefined) return `Robô (Direct): imagem ${e.imagem}`;
      // IG.7b/2: a URL rastreada só existe na hora de enfileirar.
      if (e.link) return `Robô (Direct): "${e.texto.split(MARCA_LINK).join(LINK_SIMULADO)}"`;
      if (e.estilo === "respostas_rapidas") return `Robô (Direct): "${e.texto}" [respostas rápidas: ${e.opcoes?.join(" | ") ?? ""}]`;
      return `Robô (Direct): "${e.texto}"` + (e.opcoes ? ` [botões: ${e.opcoes.join(" | ")}]` : "");
    case "pular":
      return `Passo pulado: ${e.motivo}. A automação segue.`;
    case "etiqueta":
      return `Robô ${e.acao === "adicionar" ? "pôs" : "tirou"} a etiqueta "${e.etiqueta}".`;
    case "campo":
      return e.dadoDaPessoa ? `Robô gravou a resposta em ${e.campo}: "${e.valor}".` : `Robô gravou ${e.campo} = "${e.valor}".`;
    case "humano":
      return `Conversa passada para a equipe: "${e.nota}".`;
    case "responder_publico":
      return `Robô (resposta pública no comentário): "${e.texto}"`;
    case "iniciar_lead": {
      const dados = Object.entries(e.campos).map(([k, v]) => `${k}: ${v}`).join(", ");
      return `Robô criou o lead no CRM${dados ? ` (${dados})` : ""}.`;
    }
    case "mover_etapa":
      return `Robô mudou a etapa do lead para ${e.etapa}.`;
    case "criar_tarefa":
      return `Robô criou a tarefa para a equipe: "${e.titulo}".`;
  }
}

export function simular(opcoes: OpcoesSimulacao, entradas: EntradaSimulador[]): ResultadoSimulacao {
  const { grafo, clientId, conta } = opcoes;
  const politica = opcoes.politica ?? politicaInstagramSimulada;
  const dedupe = opcoes.dedupeEventos ?? true;
  // IG.7b/1 é só do Instagram.
  const v1 = passosV1On() && conta.provider !== "whatsapp";
  let contato: ContatoCanal = structuredClone(opcoes.contato);

  const linhas: string[] = [];
  const efeitos: Efeito[] = [];
  const bloqueados: Efeito[] = [];
  const execucoes: Execucao[] = [];
  const ramosBotoes = new Set<string>();
  const eventosVistos = new Set<string>();
  const chavesFeitas = new Set<string>();
  let atual: Execucao | null = null;
  let ultimo: { antes: Execucao; evento: Evento } | null = null;

  const rodar = (antes: Execucao, evento: Evento) => {
    const { efeitos: novos, proximoEstado, avaliacoes } = decideNext({ grafo, execucao: antes, evento, contato, politica, agora: evento.em, variaveis: opcoes.variaveis });
    const h = hora(evento.em);
    let enviou = false;
    for (const av of avaliacoes ?? []) linhas.push(`${h} ${av.texto}`);
    for (const ef of novos) {
      if (chavesFeitas.has(ef.chave)) {
        bloqueados.push(ef);
        linhas.push(`${h} Passo já feito (mesma chave): nada repetido.`);
        continue;
      }
      chavesFeitas.add(ef.chave);
      efeitos.push(ef);
      if (ef.tipo === "enviar") enviou = true;
      linhas.push(`${h} ${descreverEfeito(ef)}`);
      if (ef.tipo === "etiqueta") {
        contato = {
          ...contato,
          etiquetas: ef.acao === "adicionar" ? [...new Set([...contato.etiquetas, ef.etiqueta])] : contato.etiquetas.filter((x) => x !== ef.etiqueta),
        };
      }
      if (ef.tipo === "campo") contato = { ...contato, campos: { ...contato.campos, [ef.campo]: ef.valor } };
    }
    const no = grafo.nos.find((n) => n.id === proximoEstado.noAtual);
    if (proximoEstado.status === "parada" && !enviou) linhas.push(`${h} Robô não enviou nada. Motivo: ${proximoEstado.motivo}.`);
    if (proximoEstado.status === "parada" && proximoEstado.motivo === MOTIVO.saida) contato = { ...contato, saiu: true };
    if (proximoEstado.status === "esperando" && no?.tipo === "espera" && proximoEstado.esperandoDesde === evento.em.toISOString()) {
      linhas.push(`${h} Robô espera ${no.horas} h antes do próximo passo.`);
    }
    // IG.7b/1: botões e pedir dado esperam a pessoa; a linha diz o que ela pode responder.
    if (v1 && proximoEstado.status === "esperando" && no?.tipo === "botoes" && enviou) {
      linhas.push(`${h} Robô espera a resposta: ${no.opcoes.map((o, i) => `"${o}" ou ${i + 1}`).join(", ")}.`);
    }
    if (v1 && proximoEstado.status === "parada" && !enviou && proximoEstado.motivo === "janela de 24 h") {
      linhas.push(`${h} Passo pulado, janela fechada: nada sai para o Instagram.`);
    }
    if (proximoEstado.status === "concluida" && antes.status !== "concluida") linhas.push(`${h} Automação terminou.`);
    if (proximoEstado.status === "nova" && proximoEstado.motivo === MOTIVO.semGatilho) {
      linhas.push(`${h} Comentário sem a palavra do gatilho: nada a fazer.`);
    }
    return proximoEstado;
  };

  for (const entrada of entradas) {
    if ("reprocessar" in entrada) {
      if (!ultimo) continue;
      linhas.push(`${hora(ultimo.evento.em)} Executor repetiu o último passo (caiu antes de gravar).`);
      atual = rodar(ultimo.antes, ultimo.evento);
      execucoes[execucoes.length - 1] = atual;
      continue;
    }
    const { evento } = entrada;
    if (dedupe && eventosVistos.has(evento.id)) {
      linhas.push(`${hora(evento.em)} Evento repetido (${evento.id}): ignorado.`);
      continue;
    }
    eventosVistos.add(evento.id);
    linhas.push(`${hora(evento.em)} ${descreverEvento(evento)}`);
    // 4.12: no WhatsApp (4.10) o "comentário" do teste é só o gatilho; não abre a janela de 24 h.
    if (evento.tipo !== "tempo" && !(conta.provider === "whatsapp" && modelosMotorOn() && evento.tipo === "comentario")) {
      const ult = contato.ultimaMensagemEm;
      if (!ult || ult < evento.em) contato = { ...contato, ultimaMensagemEm: evento.em };
    }

    const terminou = !atual || ["concluida", "parada", "humano"].includes(atual.status);
    if (terminou && evento.tipo === "comentario") {
      // Reentrada cria execução nova.
      atual = novaExecucao({ clientId, runId: `run-${execucoes.length + 1}`, grafo, conta });
      execucoes.push(atual);
    }
    if (!atual) continue;
    const antes = atual;
    if (antes.status === "esperando" && antes.noAtual && evento.tipo === "mensagem") {
      const noEsp = grafo.nos.find((n) => n.id === antes.noAtual);
      if (noEsp?.tipo === "botoes") {
        const esc = opcaoEscolhida(evento.texto, noEsp.opcoes) ?? (v1 ? opcaoPorNumero(evento.texto, noEsp.opcoes) : null);
        if (esc) ramosBotoes.add(`${noEsp.id}:${esc}`);
      }
    }
    atual = rodar(antes, evento);
    execucoes[execucoes.length - 1] = atual;
    ultimo = { antes, evento };
  }

  const envios = efeitos.filter((e): e is Extract<Efeito, { tipo: "enviar" }> => e.tipo === "enviar");
  return { linhas, efeitos, envios, bloqueados, execucoes, ramosBotoes: [...ramosBotoes].sort() };
}
