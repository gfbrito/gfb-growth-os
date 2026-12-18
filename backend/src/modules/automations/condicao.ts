/**
 * 4.9: condições novas do nó `condicao`, atrás de AUTOMATION_CONDITIONS_V2_ENABLED (ausente = nada muda).
 * Lógica pura: sem banco, sem relógio (o tempo vem em `agora`) e sem import de canal.
 *
 * Tipos (cada `se` tem exatamente uma chave):
 *  - etiqueta / campo: da IG.4b, inalterados (a "tag" da 4.9 é a etiqueta do contato).
 *  - etapa:       etapa do funil do lead do contato.
 *  - origem:      origem do lead (Lead.origin: ORGANIC, ADS, INDICATION, IMPORT, MANUAL; em ads_leads, ORGANIC se is_organic, senão ADS).
 *  - horario:     faixa de horas [de, ate) e dias da semana, no fuso de Brasília.
 *  - janela:      "aberta" = a janela de 24 h do canal está aberta (mesma fonte do envio: ultimaMensagemEm).
 *  - descadastrado: o contato pediu para sair (contact_suppressions).
 *
 * FALHA FECHADA: condição desconhecida ou dado ausente (lead não achado, lead ambíguo, etapa ou origem
 * sem valor, hora inválida) responde "nao", nunca "sim". O mesmo vale para etiqueta e campo ausentes.
 * Nenhuma condição manda mensagem: o portão de envio continua valendo depois dela.
 */
import { janelaDeContatoAberta, type ContatoCanal } from "./policy.js";

export const condicoesV2On = () => process.env.AUTOMATION_CONDITIONS_V2_ENABLED === "1";
export const MOTIVO_CONDICAO_SEM_CHAVE = "condição exige AUTOMATION_CONDITIONS_V2_ENABLED";

/** Mesmas etapas de traffic.stages.ts (LEAD_STAGES); aqui a leitura inclui DESQUALIFICADO. */
export const ETAPAS_CONDICAO = ["NOVO", "CONTATO", "QUALIFICADO", "VENDA", "DESQUALIFICADO"] as const;
/** Origens do lead: enum de Lead.origin; ads_leads só produz ORGANIC (is_organic) ou ADS. */
export const ORIGENS_CONDICAO = ["ORGANIC", "ADS", "INDICATION", "IMPORT", "MANUAL"] as const;
export const DIAS_SEMANA = ["dom", "seg", "ter", "qua", "qui", "sex", "sab"] as const;

export type Horario = { de: number; ate: number; dias?: number[] };
export type SeCondicao =
  | { etiqueta: string }
  | { campo: string }
  | { etapa: string }
  | { origem: string }
  | { horario: Horario }
  | { janela: "aberta" }
  | { descadastrado: true }
  /** IG.7b/2 (IG_FLOW_STEPS_V1B_ENABLED): origem ref do contato (ig.me); conferida em passosV1b.ts. */
  | { ref: string };

/** Chaves novas da 4.9 (as da IG.4b não entram aqui). */
export const CHAVES_V2 = ["etapa", "origem", "horario", "janela", "descadastrado"] as const;
const CHAVES_TODAS = ["etiqueta", "campo", ...CHAVES_V2] as const;

const ehObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const inteiro = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

/** True se o `se` usa alguma chave da 4.9. */
export function usaCondicaoV2(se: unknown): boolean {
  return ehObj(se) && CHAVES_V2.some((k) => Object.hasOwn(se, k));
}

/** Erros do `se` quando a chave está ligada (lista vazia = válido). Só texto fixo: nada do contato. */
export function validarSe(id: string, se: unknown): string[] {
  if (!ehObj(se)) return [`condição de ${id} sem tipo`];
  const chaves = Object.keys(se);
  if (chaves.length !== 1 || !(CHAVES_TODAS as readonly string[]).includes(chaves[0]!)) {
    return [`condição de ${id} deve ter exatamente um tipo conhecido`];
  }
  const k = chaves[0]!;
  const v = se[k];
  switch (k) {
    case "etiqueta":
    case "campo":
      return typeof v === "string" && v.trim() ? [] : [`condição de ${id}: ${k} vazio`];
    case "etapa":
      return typeof v === "string" && (ETAPAS_CONDICAO as readonly string[]).includes(v) ? [] : [`etapa inválida na condição de ${id}`];
    case "origem":
      return typeof v === "string" && (ORIGENS_CONDICAO as readonly string[]).includes(v) ? [] : [`origem inválida na condição de ${id}`];
    case "janela":
      return v === "aberta" ? [] : [`janela inválida na condição de ${id} (use "aberta")`];
    case "descadastrado":
      return v === true ? [] : [`descadastrado inválido na condição de ${id} (use true)`];
    case "horario": {
      if (!ehObj(v)) return [`horário inválido na condição de ${id}`];
      const erros: string[] = [];
      if (!inteiro(v.de, 0, 23) || !inteiro(v.ate, 0, 24)) erros.push(`horas do horário de ${id} vão de 0 a 23 (fim até 24)`);
      else if (v.de === v.ate) erros.push(`horário de ${id} com início igual ao fim`);
      if (v.dias !== undefined && (!Array.isArray(v.dias) || v.dias.length === 0 || !v.dias.every((d) => inteiro(d, 0, 6)))) {
        erros.push(`dias do horário de ${id} vão de 0 (domingo) a 6 (sábado)`);
      }
      return erros;
    }
    default:
      return [`condição de ${id} desconhecida`];
  }
}

/** Hora cheia e dia da semana (0 = domingo) em America/Sao_Paulo, sem horário de verão desde 2019. */
export function horaBrt(agora: Date): { hora: number; minuto: number; dia: number } {
  if (!(agora instanceof Date) || Number.isNaN(agora.getTime())) return { hora: Number.NaN, minuto: Number.NaN, dia: -1 };
  const p = new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", hourCycle: "h23", hour: "numeric", minute: "numeric", weekday: "short" }).formatToParts(agora);
  const get = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  const dia = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday"));
  return { hora: Number(get("hour")), minuto: Number(get("minute")), dia };
}

export interface ResultadoCondicao {
  sim: boolean;
  /** Linha do simulador, sem dado pessoal além do que o próprio fluxo escreveu. */
  texto: string;
}

const pad = (n: number) => String(n).padStart(2, "0");
const nomeDia = (d: number) => DIAS_SEMANA[d] ?? "?";
const faixa = (h: Horario) => `${pad(h.de)}h às ${pad(h.ate)}h${h.dias?.length ? ` (${[...new Set(h.dias)].sort().map(nomeDia).join(", ")})` : ", todos os dias"}`;

/** Avalia o `se` (chave ligada). Qualquer forma fora da lista responde "nao" (falha fechada). */
export function avaliarCondicaoV2(se: unknown, contato: ContatoCanal, agora: Date): ResultadoCondicao {
  const erro = usaCondicaoV2(se) ? validarSe("nó", se) : ["não é da 4.9"];
  if (erro.length) return { sim: false, texto: "Condição não reconhecida: segue por \"não\"." };
  const s = se as Record<string, unknown>;
  if ("etapa" in s) {
    const atual = contato.lead?.etapa ?? null;
    if (!atual) return { sim: false, texto: `Condição: lead está na etapa ${String(s.etapa)}? não (lead ou etapa não encontrados).` };
    const sim = atual === s.etapa;
    return { sim, texto: `Condição: lead está na etapa ${String(s.etapa)}? ${sim ? "sim" : `não (está em ${atual})`}.` };
  }
  if ("origem" in s) {
    const atual = contato.lead?.origem ?? null;
    if (!atual) return { sim: false, texto: `Condição: origem do lead é ${String(s.origem)}? não (lead ou origem não encontrados).` };
    const sim = atual === s.origem;
    return { sim, texto: `Condição: origem do lead é ${String(s.origem)}? ${sim ? "sim" : `não (é ${atual})`}.` };
  }
  if ("horario" in s) {
    const h = s.horario as Horario;
    const { hora, minuto, dia } = horaBrt(agora);
    if (!Number.isFinite(hora) || !Number.isFinite(minuto) || dia < 0) return { sim: false, texto: `Condição: dentro do horário ${faixa(h)}? não (hora não lida).` };
    // Faixa [de, ate); de > ate atravessa a meia-noite e vale para o dia em que a faixa COMEÇOU.
    const h0 = hora;
    const dentroHoras = h.de < h.ate ? h0 >= h.de && h0 < h.ate : h0 >= h.de || h0 < h.ate;
    const diaDaFaixa = h.de > h.ate && h0 < h.ate ? (dia + 6) % 7 : dia;
    const sim = dentroHoras && (!h.dias?.length || h.dias.includes(diaDaFaixa));
    return { sim, texto: `Condição: dentro do horário ${faixa(h)}, hora de Brasília ${pad(hora)}:${pad(minuto)} (${nomeDia(dia)})? ${sim ? "sim" : "não"}.` };
  }
  if ("janela" in s) {
    const sim = janelaDeContatoAberta(contato.ultimaMensagemEm, agora);
    return { sim, texto: `Condição: janela de 24 h aberta? ${sim ? "sim" : "não"}.` };
  }
  if ("descadastrado" in s) {
    return { sim: contato.saiu === true, texto: `Condição: contato descadastrado? ${contato.saiu === true ? "sim" : "não"}.` };
  }
  return { sim: false, texto: "Condição não reconhecida: segue por \"não\"." };
}

/** O grafo tem condição de etapa ou origem (as únicas que precisam do lead). */
export function grafoUsaLead(grafo: { nos: Array<{ tipo: string; se?: unknown }> }): boolean {
  return grafo.nos.some((n) => n.tipo === "condicao" && ehObj(n.se) && (Object.hasOwn(n.se, "etapa") || Object.hasOwn(n.se, "origem")));
}
