/**
 * 1.21: prova de permissão para mensagem de WhatsApp (plano L1032, R15 L4).
 *
 * A prova são 4 campos gravados juntos, em leads ou channel_contacts: whatsapp_opt_in_at, _source,
 * _text_version e _category. Nunca um sem os outros (CHECK "todos ou nenhum", migração 1.21).
 * Nada aqui infere prova de dado antigo, de consent_at, de base legal nem da origem do lead: só um
 * evento real grava (formulário do site com a caixa marcada, pergunta de permissão respondida no
 * formulário da Meta, contato que iniciou a conversa, declaração do operador no cadastro manual).
 *
 * Escrita automática só preenche quem não tem prova ou sobe utility para marketing; nunca rebaixa nem
 * troca uma prova por outra da mesma categoria (a primeira fica como registro). O operador, na edição
 * manual do lead, substitui ou anula de propósito.
 *
 * Portão (WHATSAPP_MARKETING_PROOF_ENABLED=1): envio de marketing (FONTES_MARKETING) para contato sem
 * prova de categoria marketing não sai (SKIPPED). Desligada, nada muda no envio.
 */
import { contactKey, phoneVariants } from "../../utils/phone.js";

/** Lista fechada aprovada pelo coordenador em 17/12/2026 (CHECK da 1.21-e). */
export const ORIGENS_PERMISSAO = [
  "formulario_site",
  "meta_lead_ads",
  "whatsapp_contato",
  "instagram_dm",
  "checkout",
  "importacao",
  "cadastro_manual",
] as const;
export type OrigemPermissao = (typeof ORIGENS_PERMISSAO)[number];

export const CATEGORIAS_PERMISSAO = ["marketing", "utility"] as const;
export type CategoriaPermissao = (typeof CATEGORIAS_PERMISSAO)[number];

/**
 * Origens que o operador pode declarar no cadastro manual. meta_lead_ads e whatsapp_contato ficam de
 * fora: só o sistema grava, a partir do formulário respondido ou da mensagem recebida.
 */
export const ORIGENS_DECLARAVEIS: readonly OrigemPermissao[] = ["cadastro_manual", "formulario_site", "checkout", "importacao", "instagram_dm"];

export interface ProvaPermissao {
  em: Date;
  origem: OrigemPermissao;
  versaoTexto: string;
  categoria: CategoriaPermissao;
}

const VERSAO_MAX = 120;

export const isOrigemPermissao = (v: unknown): v is OrigemPermissao =>
  typeof v === "string" && (ORIGENS_PERMISSAO as readonly string[]).includes(v);
export const isCategoriaPermissao = (v: unknown): v is CategoriaPermissao =>
  typeof v === "string" && (CATEGORIAS_PERMISSAO as readonly string[]).includes(v);

/** Versão do texto: texto curto, sem espaço nas pontas e sem quebra de linha. Vazio é recusado. */
export function versaoValida(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  if (!t || t.length > VERSAO_MAX || /[\r\n]/.test(t)) return null;
  return t;
}

/** Os 4 campos sempre juntos (o CHECK todos-ou-nenhum recusa o resto). */
export function colunasDaProva(p: ProvaPermissao) {
  return {
    whatsappOptInAt: p.em,
    whatsappOptInSource: p.origem,
    whatsappOptInTextVersion: p.versaoTexto,
    whatsappOptInCategory: p.categoria,
  };
}

export const COLUNAS_SEM_PROVA = {
  whatsappOptInAt: null,
  whatsappOptInSource: null,
  whatsappOptInTextVersion: null,
  whatsappOptInCategory: null,
} as const;

/** Escrita automática: grava se não há prova ou se sobe utility para marketing. Pura. */
export function deveGravar(atual: { whatsappOptInAt: Date | null; whatsappOptInCategory: string | null } | null, nova: ProvaPermissao): boolean {
  if (!atual || !atual.whatsappOptInAt) return true;
  return nova.categoria === "marketing" && atual.whatsappOptInCategory !== "marketing";
}

// ---------------------------------------------------------------------------
// Fontes de prova (puras)
// ---------------------------------------------------------------------------

/**
 * Formulário do site: só com a caixa de permissão marcada (true literal) e a versão do texto que estava
 * ao lado da caixa. Caixa ausente, desmarcada ou "on" sem versão: sem prova.
 */
export function provaDoFormularioSite(input: { caixaMarcada: unknown; versaoTexto: unknown; categoria?: unknown }, em: Date): ProvaPermissao | null {
  if (input.caixaMarcada !== true) return null;
  const versaoTexto = versaoValida(input.versaoTexto);
  if (!versaoTexto) return null;
  const categoria = input.categoria === undefined ? "marketing" : input.categoria;
  if (!isCategoriaPermissao(categoria)) return null;
  return { em, origem: "formulario_site", versaoTexto, categoria };
}

/**
 * Contato que iniciou a conversa no WhatsApp: prova de utility (responder e avisar), não de marketing.
 * Não há texto aceito; a versão registra o fato.
 */
export const VERSAO_CONTATO_INICIOU = "contato_iniciou_conversa";
export function provaDaConversaDoContato(em: Date): ProvaPermissao {
  return { em, origem: "whatsapp_contato", versaoTexto: VERSAO_CONTATO_INICIOU, categoria: "utility" };
}

/**
 * Formulário da Meta (Lead Ads): o formulário sozinho NÃO é permissão. Só vale a pergunta própria de
 * permissão, criada no formulário com a chave PERGUNTA_PERMISSAO_META, respondida com uma das
 * RESPOSTAS_SIM_META. A versão do texto é o id do formulário: formulário publicado na Meta não muda
 * de texto (editar cria outro formulário, outro id).
 */
export const PERGUNTA_PERMISSAO_META = "permissao_whatsapp";
export const RESPOSTAS_SIM_META = ["sim", "sim, autorizo", "autorizo", "yes", "true"] as const;

const semAcento = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");

export function provaDoFormularioMeta(fieldData: unknown, form: { formId: string | null | undefined; respondidoEm: Date }): ProvaPermissao | null {
  const formId = versaoValida(form.formId ?? "");
  if (!formId || !Array.isArray(fieldData)) return null;
  const campo = fieldData.find((f) => f && typeof f === "object" && String((f as { name?: unknown }).name ?? "").trim().toLowerCase() === PERGUNTA_PERMISSAO_META);
  if (!campo) return null;
  const valores = (campo as { values?: unknown }).values;
  if (!Array.isArray(valores) || valores.length !== 1) return null;
  const resposta = semAcento(String(valores[0] ?? "")).trim().toLowerCase();
  if (!(RESPOSTAS_SIM_META as readonly string[]).includes(resposta)) return null;
  return { em: form.respondidoEm, origem: "meta_lead_ads", versaoTexto: `meta_form:${formId}`, categoria: "marketing" };
}

export type ResultadoDeclaracao = { ok: true; prova: ProvaPermissao } | { ok: false; erro: string };

export const ERRO_DECLARACAO = {
  FORMATO: "Permissão para mensagens: envie origem, categoria e versão do texto.",
  ORIGEM: "Permissão para mensagens: origem inválida.",
  CATEGORIA: "Permissão para mensagens: categoria inválida (marketing ou utility).",
  VERSAO: "Permissão para mensagens: informe a versão do texto que o contato aceitou.",
} as const;

/** Cadastro manual: o operador declara a origem (ORIGENS_DECLARAVEIS), a categoria e a versão do texto. */
export function provaDeclarada(input: unknown, em: Date): ResultadoDeclaracao {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, erro: ERRO_DECLARACAO.FORMATO };
  const i = input as Record<string, unknown>;
  if (!isOrigemPermissao(i.origem) || !ORIGENS_DECLARAVEIS.includes(i.origem)) return { ok: false, erro: ERRO_DECLARACAO.ORIGEM };
  if (!isCategoriaPermissao(i.categoria)) return { ok: false, erro: ERRO_DECLARACAO.CATEGORIA };
  const versaoTexto = versaoValida(i.versaoTexto);
  if (!versaoTexto) return { ok: false, erro: ERRO_DECLARACAO.VERSAO };
  return { ok: true, prova: { em, origem: i.origem, versaoTexto, categoria: i.categoria } };
}

// ---------------------------------------------------------------------------
// Escrita (dentro da transação de quem chama)
// ---------------------------------------------------------------------------

type Exec = { $executeRaw(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<number> };
type Query = { $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<T> };

/**
 * Grava a prova no lead, os 4 campos num UPDATE só: só se não há prova ou se sobe utility para
 * marketing, decidido no próprio WHERE (duas escritas em corrida não se sobrepõem). Devolve true se gravou.
 * A edição manual (crm.controller updateLead) substitui ou anula pelo Prisma, com colunasDaProva.
 */
export async function gravarProvaLeadTx(db: Exec, ref: { clientId: string; leadId: string }, p: ProvaPermissao): Promise<boolean> {
  const n = await db.$executeRaw`
    UPDATE leads SET whatsapp_opt_in_at = ${p.em}, whatsapp_opt_in_source = ${p.origem},
      whatsapp_opt_in_text_version = ${p.versaoTexto}, whatsapp_opt_in_category = ${p.categoria}
    WHERE id = ${ref.leadId} AND client_id = ${ref.clientId}
      AND (whatsapp_opt_in_at IS NULL OR (${p.categoria}::text = 'marketing' AND whatsapp_opt_in_category IS DISTINCT FROM 'marketing'))`;
  return n > 0;
}

/** Mesma regra para o contato do canal (channel_contacts), sempre escrita automática. */
export async function gravarProvaContatoTx(db: Exec, ref: { clientId: string; contatoId: string }, p: ProvaPermissao): Promise<boolean> {
  const n = await db.$executeRaw`
    UPDATE channel_contacts SET whatsapp_opt_in_at = ${p.em}, whatsapp_opt_in_source = ${p.origem},
      whatsapp_opt_in_text_version = ${p.versaoTexto}, whatsapp_opt_in_category = ${p.categoria}, updated_at = CURRENT_TIMESTAMP
    WHERE id = ${ref.contatoId} AND client_id = ${ref.clientId}
      AND (whatsapp_opt_in_at IS NULL OR (${p.categoria}::text = 'marketing' AND whatsapp_opt_in_category IS DISTINCT FROM 'marketing'))`;
  return n > 0;
}

// ---------------------------------------------------------------------------
// Portão de envio
// ---------------------------------------------------------------------------

export function provaMarketingExigida(): boolean {
  return process.env.WHATSAPP_MARKETING_PROOF_ENABLED === "1";
}

/**
 * Tipos da whatsapp_outbox que são marketing: envio em massa do CRM e mensagem de lançamento.
 * Fora: CHAT e LAUNCH_INBOX (resposta), LEAD_NOTIFY (equipe), UTILITY_TEMPLATE (utility), OPTOUT_* e
 * AUTOMATION (D31 provisória: só para quem escreveu nas últimas 24 h, conversa aberta pelo contato).
 */
export const FONTES_MARKETING: readonly string[] = ["CRM_BROADCAST", "LAUNCH_MESSAGE"];

/** A linha precisa de prova de marketing? Só para contato (grupo não tem titular único). Pura. */
export function exigeProvaDeMarketing(row: { sourceType: string; recipientKind: string }): boolean {
  return row.recipientKind === "CONTACT" && FONTES_MARKETING.includes(row.sourceType);
}

/** Há prova de categoria marketing para este telefone no cliente (lead ou contato do WhatsApp)? */
export async function temProvaDeMarketing(db: Query, clientId: string, phone: string): Promise<boolean> {
  const variantes = phoneVariants(phone);
  const chave = contactKey(phone);
  if (!variantes.length && !chave) return false;
  const [r] = await db.$queryRaw<Array<{ ok: boolean }>>`
    SELECT (
      EXISTS (SELECT 1 FROM leads WHERE client_id = ${clientId} AND phone = ANY(${variantes}::text[])
        AND whatsapp_opt_in_category = 'marketing' AND whatsapp_opt_in_at IS NOT NULL)
      OR EXISTS (SELECT 1 FROM channel_contacts WHERE client_id = ${clientId} AND channel = 'whatsapp'
        AND external_id = ${chave ?? ""} AND whatsapp_opt_in_category = 'marketing' AND whatsapp_opt_in_at IS NOT NULL)
    ) AS ok`;
  return r?.ok === true;
}
