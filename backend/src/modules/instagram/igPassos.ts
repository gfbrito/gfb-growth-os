/**
 * IG.7b/1: corpo do Direct com imagem, botões ou respostas rápidas, montado a partir do efeito
 * gravado no passo (automation_run_steps.effect), sem coluna nova na fila. Puro: sem banco e sem rede.
 * INFERÊNCIA (documentação da Meta, sem chamada real): formatos do Send API do Instagram.
 */
import { MAX_OPCOES, ROTULO_OPCAO_MAX, TEXTO_BOTOES_MAX, urlImagemValida } from "../automations/passosV1.js";
import { passosV1bOn, refDaPergunta } from "../automations/passosV1b.js";

export type MensagemDirect =
  | { text: string }
  | { text: string; quick_replies: Array<{ content_type: "text"; title: string; payload: string }> }
  | { attachment: { type: "image"; payload: { url: string } } }
  | { attachment: { type: "template"; payload: { template_type: "button"; text: string; buttons: Array<{ type: "postback"; title: string; payload: string }> } } };

/**
 * Payload do botão: número da opção (a resposta chega com o título, que o motor já casa). IG.7b/2 (chave ligada):
 * mais a marca da pergunta (hash da chave do passo), para o clique num botão antigo não responder outra pergunta.
 */
const payloadDe = (pergunta: string | null) => (i: number) => (pergunta ? `opcao:${i + 1}:${pergunta}` : `opcao:${i + 1}`);

function opcoesDoEfeito(ef: Record<string, unknown>): string[] | null {
  const o = ef.opcoes;
  if (!Array.isArray(o) || o.length === 0 || o.some((x) => typeof x !== "string" || !x.trim() || Array.from(x).length > ROTULO_OPCAO_MAX)) return null;
  return o as string[];
}

/**
 * Corpo da mensagem do Direct. `texto` é o da linha da fila (já com variáveis, alternativa e aviso).
 * Efeito sem nada de v1, ou fora do formato: só texto, como antes.
 */
export function montarMensagemDirect(texto: string, efeito: unknown, chavePasso?: string): MensagemDirect {
  const ef = typeof efeito === "object" && efeito !== null ? (efeito as Record<string, unknown>) : {};
  const payload = payloadDe(chavePasso && passosV1bOn() ? refDaPergunta(chavePasso) : null);
  if (ef.imagem !== undefined) {
    if (!urlImagemValida(ef.imagem)) throw new Error("imagem do passo fora do formato");
    return { attachment: { type: "image", payload: { url: ef.imagem } } };
  }
  const opcoes = opcoesDoEfeito(ef);
  if (!opcoes) return { text: texto };
  if (ef.estilo === "respostas_rapidas" && opcoes.length <= MAX_OPCOES.respostas_rapidas) {
    return { text: texto, quick_replies: opcoes.map((title, i) => ({ content_type: "text", title, payload: payload(i) })) };
  }
  // Modelo de botões: até 3 e texto até 640; fora disso, só texto (a alternativa já vai nele).
  if (ef.estilo === "botoes" && opcoes.length <= MAX_OPCOES.botoes && Array.from(texto).length <= TEXTO_BOTOES_MAX) {
    return { attachment: { type: "template", payload: { template_type: "button", text: texto, buttons: opcoes.map((title, i) => ({ type: "postback", title, payload: payload(i) })) } } };
  }
  return { text: texto };
}
