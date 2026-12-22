/**
 * 6.8/3: resposta da IA fora da janela de 24 h do WhatsApp. Parte pura (banco em whatsappReply.store.ts).
 *
 * Fora da janela, a Meta bloqueia texto livre: a resposta aprovada nunca sai como texto. Com a chave
 * AI_WHATSAPP_OUTSIDE_WINDOW_ENABLED=1 (desligada por padrão) ela pode sair dentro de um modelo aprovado da Cloud API:
 * o modelo de AI_WHATSAPP_OUTSIDE_WINDOW_TEMPLATE ("nome" ou "nome:idioma", padrão pt_BR), na conta oficial da própria
 * conversa, APPROVED, presente na Meta, de utilidade e com uma variável só, de texto, no corpo. O texto aprovado vai
 * nessa variável, limpo pela regra da Meta e conferido pelo validateTemplateParams. Sem modelo adequado, a sugestão fica
 * marcada "fora da janela: precisa de modelo" e não é despachada.
 *
 * Chave desligada: tudo igual à 6.8/2 (fora da janela recusa a geração e a aprovação, e o despacho não manda).
 */
import type { TemplateComponent } from "../channels/cloudApiGateway.js";
import { validateTemplateParams, type ParamSlot } from "../channels/templateParams.js";
import { corpoDoModelo, limparValor } from "../inbox/janelaModelosRegras.js";
import { MOTIVO_PRECISA_MODELO, type Recusa, type Veredito } from "./whatsappPortao.js";

/** Marca da sugestão que não pode sair: fora da janela e sem modelo adequado. */
export { MOTIVO_PRECISA_MODELO };
/** Teto do corpo do modelo já preenchido (limite do corpo na Meta). */
export const CORPO_MODELO_MAX = 1024;

export function modeloForaJanelaEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.AI_WHATSAPP_OUTSIDE_WINDOW_ENABLED === "1";
}

export type ModeloConfigurado = { nome: string; idioma: string };

/** Nome e idioma do modelo configurado; null quando ausente ou inválido. */
export function modeloConfigurado(env: NodeJS.ProcessEnv = process.env): ModeloConfigurado | null {
  const raw = String(env.AI_WHATSAPP_OUTSIDE_WINDOW_TEMPLATE ?? "").trim();
  if (!raw) return null;
  const [nome, idioma = "pt_BR", ...resto] = raw.split(":").map((s) => s.trim());
  if (resto.length || !/^[a-z0-9_]{1,512}$/.test(nome) || !/^[a-z]{2,3}(?:_[A-Z]{2})?$/.test(idioma)) return null;
  return { nome, idioma };
}

export interface ModeloLinhaIa {
  name: string;
  language: string;
  category: string;
  status: string;
  missingSince: Date | null;
  components: unknown;
  parameterSpec: unknown;
}

export type ModeloMontado = { ok: true; components: TemplateComponent[]; corpo: string } | { ok: false; motivo: string };

/** A única variável do modelo: de texto, no corpo, obrigatória. Qualquer outra coisa a preencher: não serve. */
function slotUnico(spec: unknown): { slot: ParamSlot } | { motivo: string } {
  if (!Array.isArray(spec)) return { motivo: "modelo sem a lista de variáveis" };
  const obrigatorios = (spec as ParamSlot[]).filter((s) => !s.optional);
  if (obrigatorios.length !== 1) return { motivo: "o modelo precisa ter uma variável só, no corpo" };
  const [slot] = obrigatorios;
  if (slot.component !== "body" || slot.params.length !== 1 || !slot.params[0].accept.includes("text")) {
    return { motivo: "o modelo precisa ter uma variável só, de texto, no corpo" };
  }
  return { slot };
}

/**
 * O modelo serve para a resposta da IA? Sem texto (na geração), confere só o modelo. Com texto, monta os componentes
 * (texto limpo: sem quebra de linha, tabulação nem espaços repetidos), confere pelo validateTemplateParams e devolve o
 * corpo preenchido, que é o que a conversa mostra.
 */
export function montarModeloIa(row: ModeloLinhaIa | null, texto: string | null): ModeloMontado {
  if (!row) return { ok: false, motivo: "modelo não sincronizado para a conta oficial desta conversa" };
  if (row.missingSince) return { ok: false, motivo: "modelo sumiu da Meta na última sincronização" };
  if (row.status !== "APPROVED") return { ok: false, motivo: `modelo não aprovado na Meta (${row.status})` };
  if (row.category !== "UTILITY") return { ok: false, motivo: `modelo fora da categoria de utilidade (${row.category})` };
  const u = slotUnico(row.parameterSpec);
  if ("motivo" in u) return { ok: false, motivo: u.motivo };
  const corpoBase = corpoDoModelo(row.components);
  if (!corpoBase) return { ok: false, motivo: "modelo sem corpo" };
  if (texto === null) return { ok: true, components: [], corpo: corpoBase };
  const valor = limparValor(texto);
  if (!valor) return { ok: false, motivo: "resposta sem texto" };
  const p = u.slot.params[0];
  const components: TemplateComponent[] = [
    { type: "body", parameters: [{ type: "text", text: valor, ...(p.name ? { parameter_name: p.name } : {}) }] },
  ];
  const check = validateTemplateParams(row.parameterSpec as ParamSlot[], components);
  if (!check.ok) return { ok: false, motivo: `variáveis do modelo inválidas: ${check.erros.join("; ")}` };
  const corpo = corpoBase.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, () => valor);
  if (corpo.length > CORPO_MODELO_MAX) return { ok: false, motivo: `a resposta não cabe no modelo (até ${CORPO_MODELO_MAX} caracteres com o texto do modelo)` };
  return { ok: true, components, corpo };
}

/** Como a resposta aprovada sai, a partir do veredito do portão (6.8/1). */
export type Saida =
  | { via: "texto" }
  | { via: "modelo" }
  | { via: "precisaModelo"; motivo: string }
  | { via: "recusa"; code: string; motivo: string; recusas: Recusa[] };

/**
 * Fora da janela, só modelo: texto livre nunca. Com a chave desligada ou com qualquer outra recusa junto (descadastro,
 * SAIR, freio...), recusa como antes. Com a chave ligada e a janela como único motivo: modelo adequado ou a marca.
 */
export function decidirSaida(v: Veredito, ligada: boolean, modeloAdequado: boolean): Saida {
  if (v.ok) return { via: "texto" };
  if (!v.soModelo || !ligada) return { via: "recusa", code: v.code, motivo: v.motivo, recusas: v.recusas };
  return modeloAdequado ? { via: "modelo" } : { via: "precisaModelo", motivo: MOTIVO_PRECISA_MODELO };
}

/** Texto da tela quando não há modelo adequado (geração e estado). */
export const TEXTO_SEM_MODELO =
  "Fora da janela de 24 horas desde a última mensagem do contato: precisa de modelo aprovado, e esta conversa não tem modelo adequado.";
