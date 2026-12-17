/**
 * 4.10: passo "enviar modelo" e regra da janela de 24 h no motor do WhatsApp (número oficial).
 * Tudo atrás de AUTOMATION_WHATSAPP_TEMPLATES_ENABLED=1; desligada, o nó `modelo` não existe e
 * o nó `mensagem` não aceita `modelo` nem `semModelo` na publicação (na execução, são ignorados).
 *
 * Regras (plano mestre, linha 4.10):
 *  - número oficial, janela aberta: texto livre;
 *  - número oficial, janela fechada: só modelo aprovado. O nó `mensagem` com `modelo` manda o modelo;
 *    sem modelo, o passo fica "pulado, sem modelo" e a execução segue ou para conforme `semModelo`
 *    (padrão "parar"). Botões e pedido de dado fora da janela param a execução com motivo legível;
 *  - nó `modelo`: manda sempre o modelo aprovado (dentro ou fora da janela);
 *  - número não oficial (chip EvoGo/Evolution): sem janela da Meta e sem modelo; vale a D31 de hoje
 *    (só manda para quem escreveu nas últimas 24 h), sem mudança.
 * Módulo puro (sem banco): o motor não importa whatsapp; quem confere o modelo é a porta registrada.
 */
import { RE_VARIAVEL, VARIAVEIS } from "./graph.js";

/** "1" liga o passo de modelo e a regra da janela da 4.10. Ausente: nada muda. */
export const modelosMotorOn = (): boolean => process.env.AUTOMATION_WHATSAPP_TEMPLATES_ENABLED === "1";

export const MOTIVO_MODELO_SEM_CHAVE = "modelo exige AUTOMATION_WHATSAPP_TEMPLATES_ENABLED";

/**
 * Mesmo ponto do portão da fila (sendGate.ts, WHATSAPP_OFFICIAL_WINDOW_ENABLED) e da faixa da 3.1c:
 * no número oficial o texto livre deixa de sair 10 min antes das 24 h. O motor manda o modelo a partir daí,
 * em vez de pôr na fila um texto que o portão recusaria.
 */
export const MARGEM_JANELA_OFICIAL_MS = 10 * 60_000;

/** O que fazer quando o passo não pode sair (sem modelo, modelo recusado ou número não oficial). */
export const SEM_MODELO = ["seguir", "parar"] as const;
export type SemModelo = (typeof SEM_MODELO)[number];

/** Modelo escolhido no passo: nome e idioma da Meta e um valor por variável (pode usar {{first_name}}). */
export interface RefModelo {
  nome: string;
  idioma: string;
  valores: string[];
}

/** Limites do passo (mesmos da escolha de modelo na conversa, 3.1c). */
export const VALOR_MODELO_MAX = 500;
export const VALORES_MODELO_MAX = 20;
const NOME_RE = /^[a-z0-9_]{1,512}$/;
const IDIOMA_RE = /^[A-Za-z]{2,3}(_[A-Za-z0-9]{2,8})?$/;

/** Motivos legíveis (vão para `reason` da execução, `outcome` do passo e o simulador). */
export const MOTIVO_MODELO = {
  janelaSemModelo: "janela de 24 h fechada e o passo não tem modelo aprovado",
  janelaInterativo: "janela de 24 h fechada: botões e pedido de dado só saem com a janela aberta",
  naoOficial: "modelo só sai pelo número oficial",
  variavelVazia: "variável do modelo ficou sem valor",
} as const;

/** Texto do passo pulado (outcome do passo e linha do simulador). */
export const pulado = (motivo: string): string => `pulado: ${motivo}`;

export function semModeloValido(v: unknown): v is SemModelo {
  return typeof v === "string" && (SEM_MODELO as readonly string[]).includes(v);
}

/** Erros de forma do modelo do passo `id` (a existência na Meta é conferida na publicação, pela porta). */
export function validarRefModelo(id: string, ref: unknown): string[] {
  if (!ref || typeof ref !== "object" || Array.isArray(ref)) return [`modelo inválido em ${id}`];
  const r = ref as Record<string, unknown>;
  const erros: string[] = [];
  if (typeof r.nome !== "string" || !NOME_RE.test(r.nome)) erros.push(`nome do modelo inválido em ${id}`);
  if (typeof r.idioma !== "string" || !IDIOMA_RE.test(r.idioma)) erros.push(`idioma do modelo inválido em ${id}`);
  if (!Array.isArray(r.valores) || r.valores.length > VALORES_MODELO_MAX) {
    erros.push(`variáveis do modelo inválidas em ${id}`);
    return erros;
  }
  for (const v of r.valores) {
    if (typeof v !== "string" || !v.trim() || Array.from(v).length > VALOR_MODELO_MAX) {
      erros.push(`variável do modelo vazia ou longa demais em ${id}`);
      continue;
    }
    for (const [, nome] of v.matchAll(RE_VARIAVEL)) {
      if (!(VARIAVEIS as readonly string[]).includes(nome)) erros.push(`variável desconhecida em ${id}: ${nome}`);
    }
  }
  return erros;
}

/** Modelos usados no grafo (nó `modelo` e fallback do nó `mensagem`), na ordem dos nós. */
export function modelosDoGrafo(nos: ReadonlyArray<{ id: string; tipo: string } & Record<string, unknown>>): Array<{ nodeId: string; modelo: RefModelo }> {
  const out: Array<{ nodeId: string; modelo: RefModelo }> = [];
  for (const n of nos) {
    if ((n.tipo === "modelo" || n.tipo === "mensagem") && n.modelo && typeof n.modelo === "object") {
      out.push({ nodeId: n.id, modelo: n.modelo as RefModelo });
    }
  }
  return out;
}

/** Janela de 24 h do número oficial, com a margem do portão. Mesma fonte (lastInboundAt) da 3.1c e da 4.9. */
export function janelaOficialAberta(ultimaMensagemEm: Date | null, agora: Date): boolean {
  const t = ultimaMensagemEm?.getTime();
  return t !== undefined && Number.isFinite(t) && t <= agora.getTime() && agora.getTime() < t + 24 * 3600_000 - MARGEM_JANELA_OFICIAL_MS;
}
