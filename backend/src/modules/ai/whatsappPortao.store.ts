/**
 * 6.8/1: leitura dos fatos do portão da sugestão no WhatsApp (whatsappPortao.ts) e gravação da mensagem da IA.
 *
 * Geração: `conferirParaSugerir`, sem trava (a geração só cria uma sugestão PENDING; nada sai).
 * Envio: `conferirEnvioSobTrava`, dentro da transação de quem envia. Ordem das travas (ESTADO 18/12, 6.5/1):
 * cliente FOR KEY SHARE, lead FOR KEY SHARE, depois o resto (sugestão FOR UPDATE, conversa FOR KEY SHARE e a trava
 * consultiva do descadastro do contato, a mesma de SAIR, SIM, ENTRAR, botão da Meta e varredor). Com a trava do
 * contato, um descadastro que chega no meio espera o envio terminar ou é visto por ele; nunca os dois às cegas.
 *
 * `gravarMensagemIa` é o único ponto que grava `sender = 'AI'`: só com sugestão aprovada por uma pessoa e com
 * `approved_by_user_id` e `ai_suggestion_id` (CHECK chat_messages_ia_aprovada_chk no banco).
 */
import type { Prisma } from "@prisma/client";
import { contactHash, isSuppressed } from "../channels/suppressions.js";
import { SYSTEM_ORG } from "../push/push.vapid.js";
import { contactKey, phoneVariants } from "../../utils/phone.js";
import { PRAZO_CONFIRMACAO_MS, travar } from "../whatsapp/descadastroConfirmacao.js";
import { MARCA_DESISTIU, MARCA_RESOLVIDO, MARGEM_VARREDURA_MS } from "../whatsapp/descadastroDireto.js";
import { optoutDiretoEnabled } from "../whatsapp/optout.js";
import { sendsGloballyDisabled } from "../whatsapp/sendGate.js";
import {
  TIPO_WHATSAPP, podeEnviarSugestaoWhatsapp, podeSugerirWhatsapp, whatsappSuggestEnabled, whatsappSuggestPrereqsFaltando,
  type EstadoNumero, type FatosPortao, type Veredito,
} from "./whatsappPortao.js";
import { emissorEmCache } from "./whatsappEmissor.js";

type Sql = {
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<T>;
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<number>;
};

export type AlvoConversa = { organizationId: string; clientId: string; conversationId: string };

/** Retenção de inbound_items (1.9): pedido de SAIR mais velho que isto já não existe para ler. */
const RETENCAO_ITENS_MS = 14 * 24 * 3600_000;

type Conversa = { id: string; lead_id: string | null; phone: string; contact_phone: string; chip_key: string; number_id: string | null; last_inbound_at: Date | null };

const isOff = (v: unknown) => !!v && typeof v === "object" && (v as { desligado?: unknown }).desligado === true;

async function lerConversa(db: Sql, a: AlvoConversa, travar: boolean): Promise<Conversa | null> {
  const rows = travar
    ? await db.$queryRaw<Conversa[]>`
      SELECT id, lead_id, phone, contact_phone, chip_key, number_id, last_inbound_at FROM chat_conversations
      WHERE id = ${a.conversationId} AND client_id = ${a.clientId} FOR KEY SHARE`
    : await db.$queryRaw<Conversa[]>`
      SELECT id, lead_id, phone, contact_phone, chip_key, number_id, last_inbound_at FROM chat_conversations
      WHERE id = ${a.conversationId} AND client_id = ${a.clientId}`;
  return rows[0] ?? null;
}

const telefoneDa = (c: Conversa): string | null => {
  const d = (c.phone || c.contact_phone || "").replace(/\D/g, "");
  return d || null;
};

/**
 * SAIR (ou botão da Meta) do contato ainda sem desfecho, no chip do cliente ou no número mestre da organização (D28):
 * não resolvido por supressão gravada ou revogada depois dele (no mestre, só a da organização), por ENTRAR posterior
 * (só no cliente) nem pelas marcas de resolvido ou desistiu.
 * Idade: só item 'feito' sem marca de pendência expira (24 h mais a folga do varredor; com a 1.10b-2, a retenção).
 * Item em qualquer outro estado (recebido, processando, falhou, ignorado) ou com adiado:optout, adiado:optout_mestre ou
 * optout:falha_* continua pendente seja qual for a idade: nada foi gravado para o pedido.
 */
async function sairPendente(db: Sql, a: AlvoConversa, telefone: string, hash: string, agora: Date): Promise<boolean> {
  const fones = [...new Set(phoneVariants(telefone).map((v) => v.replace(/^\+/, "")))];
  if (!fones.length) return false;
  const desde = new Date(agora.getTime() - (optoutDiretoEnabled() ? RETENCAO_ITENS_MS : PRAZO_CONFIRMACAO_MS + MARGEM_VARREDURA_MS));
  const finais = [MARCA_RESOLVIDO, MARCA_DESISTIU];
  const adiados = ["adiado:optout", "adiado:optout_mestre"];
  const [r] = await db.$queryRaw<Array<{ id: bigint }>>`
    SELECT i.id FROM inbound_items i
    WHERE i.channel = 'whatsapp' AND i.optout_candidate AND i.organization_id = ${a.organizationId}
      AND ((i.scope = 'CLIENT' AND i.client_id = ${a.clientId}) OR i.scope = 'MASTER')
      AND i.sender_external_id = ANY(${fones})
      AND (i.last_error IS NULL OR NOT (i.last_error = ANY(${finais})))
      AND (i.created_at >= ${desde} OR i.state <> 'feito'
        OR i.last_error = ANY(${adiados}) OR i.last_error LIKE 'optout:falha_%')
      AND NOT EXISTS (
        SELECT 1 FROM contact_suppressions s
        WHERE s.channel = 'whatsapp' AND s.contact_hash = ${hash} AND s.organization_id = ${a.organizationId}
          AND (s.scope = 'organization' OR (i.scope = 'CLIENT' AND s.scope = 'client' AND s.client_id = ${a.clientId}))
          AND (s.created_at >= i.created_at OR s.revoked_at >= i.created_at))
      AND NOT (i.scope = 'CLIENT' AND EXISTS (
        SELECT 1 FROM inbound_items e
        WHERE e.channel = 'whatsapp' AND e.scope = 'CLIENT' AND e.kind = 'message_entrar'
          AND e.client_id = ${a.clientId} AND e.organization_id = ${a.organizationId}
          AND e.sender_external_id = ANY(${fones})
          AND (e.created_at > i.created_at OR (e.created_at = i.created_at AND e.id > i.id))))
    LIMIT 1`;
  return !!r;
}

/** Opt-out antigo do CRM (leads.whatsapp_opt_out): o lead da conversa ou qualquer lead do cliente com o telefone. */
async function optOutDoLead(db: Sql, clientId: string, leadId: string | null, telefone: string): Promise<boolean> {
  const fones = phoneVariants(telefone);
  const [r] = await db.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM leads
    WHERE client_id = ${clientId} AND whatsapp_opt_out IS TRUE
      AND (id = ${leadId ?? ""} OR phone = ANY(${fones}))
    LIMIT 1`;
  return !!r;
}

async function estadoDoNumero(db: Sql, clientId: string, c: Conversa): Promise<{ estado: EstadoNumero; telefone: string | null; telefonesConta: string[] }> {
  let estado: EstadoNumero = "ok";
  let telefone: string | null = null;
  const telefonesConta: string[] = [];
  if (c.number_id) {
    // B2 das revisões da 6.8/3: o telefone da própria conta (o verificado na Meta da conta oficial, do cache, e o do chip
    // ligado a ela), não só o do chip da conversa: a conta oficial sai pela Cloud API sem chip nenhum.
    const [conta] = await db.$queryRaw<Array<{ status: string; client_id: string | null; external_id: string; chip_phone: string | null }>>`
      SELECT ca.status, ca.client_id, ca.external_id,
        (SELECT wi.phone FROM whatsapp_instances wi WHERE wi.channel_account_id = ca.id) AS chip_phone
      FROM channel_accounts ca WHERE ca.id = ${c.number_id} AND ca.channel = 'whatsapp'`;
    if (!conta || conta.status !== "active" || conta.client_id !== clientId) estado = "liberado";
    const verificado = conta ? emissorEmCache(c.number_id, conta.external_id) : null;
    if (verificado) telefonesConta.push(verificado);
    if (conta?.chip_phone) telefonesConta.push(conta.chip_phone);
  }
  if (c.chip_key) {
    const [chip] = await db.$queryRaw<Array<{ status: string; phone: string }>>`
      SELECT status, phone FROM whatsapp_instances WHERE instance_key = ${c.chip_key}`;
    if (chip) {
      telefone = chip.phone || null;
      if (chip.status === "QUARANTINED" && estado === "ok") estado = "quarentena";
    }
  }
  return { estado, telefone, telefonesConta };
}

async function lerFatos(db: Sql, a: AlvoConversa, c: Conversa, cliente: { status: string; paused: boolean }, agora: Date, env: NodeJS.ProcessEnv): Promise<FatosPortao> {
  const telefone = telefoneDa(c);
  const chave = telefone ? contactKey(telefone) : null;
  let descadastrado = false;
  let pendente = false;
  if (chave) {
    // Sem APP_ENCRYPTION_KEY o hash lança e o erro sobe: falha fechada.
    const hash = contactHash("whatsapp", chave);
    descadastrado = await isSuppressed(db, { channel: "whatsapp", clientId: a.clientId, organizationId: a.organizationId, contactKey: chave })
      || await optOutDoLead(db, a.clientId, c.lead_id, telefone!);
    pendente = await sairPendente(db, a, telefone!, hash, agora);
  }
  const chaves = await db.$queryRaw<Array<{ key: string; value: unknown }>>`
    SELECT key, value FROM app_settings WHERE organization_id = ${SYSTEM_ORG} AND key IN ('sends.all', 'ai.run')`;
  const off = (k: string) => chaves.some((r) => r.key === k && isOff(r.value));
  const [base] = await db.$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM knowledge_items WHERE organization_id = ${a.organizationId} AND client_id = ${a.clientId} AND is_active`;
  const numero = await estadoDoNumero(db, a.clientId, c);
  return {
    agora,
    chaveLigada: whatsappSuggestEnabled(env),
    prereqsFaltando: whatsappSuggestPrereqsFaltando(env),
    clienteStatus: cliente.status,
    temBase: (base?.n ?? 0) > 0,
    telefoneContato: telefone,
    telefoneContatoAlt: c.contact_phone && c.contact_phone !== c.phone ? c.contact_phone : null,
    telefoneChip: numero.telefone,
    telefonesConta: numero.telefonesConta,
    descadastrado,
    sairPendente: pendente,
    freio: { geral: sendsGloballyDisabled(), chaveEnvios: off("sends.all"), ia: off("ai.run"), cliente: cliente.paused, numero: numero.estado },
    ultimaDoContatoEm: c.last_inbound_at,
  };
}

/** `numeroConversa`: number_id da conversa (6.8/3: a linha de modelo tem de sair pela conta oficial da própria conversa). */
export type Conferencia = { conversa: true; veredito: Veredito; fatos: FatosPortao; numeroConversa?: string | null } | { conversa: false };

/** Geração: lê sem trava. `conversa: false` quando a conversa não é do cliente. */
export async function conferirParaSugerir(db: Sql, a: AlvoConversa, agora = new Date(), env: NodeJS.ProcessEnv = process.env): Promise<Conferencia> {
  const [cli] = await db.$queryRaw<Array<{ status: string; paused: boolean }>>`
    SELECT status, whatsapp_sends_paused_at IS NOT NULL AS paused FROM clients WHERE id = ${a.clientId} AND organization_id = ${a.organizationId}`;
  if (!cli) return { conversa: false };
  const c = await lerConversa(db, a, false);
  if (!c) return { conversa: false };
  const fatos = await lerFatos(db, a, c, cli, agora, env);
  return { conversa: true, veredito: podeSugerirWhatsapp(fatos), fatos, numeroConversa: c.number_id };
}

/**
 * Envio: dentro da transação de quem envia, antes de gravar a mensagem e a linha da fila. Trava na ordem do
 * cabeçalho e confere tudo de novo, mais a aprovação humana da sugestão.
 */
export async function conferirEnvioSobTrava(
  tx: Sql, a: AlvoConversa & { sugestaoId: string }, agora = new Date(), env: NodeJS.ProcessEnv = process.env,
): Promise<Conferencia> {
  const [cli] = await tx.$queryRaw<Array<{ status: string; paused: boolean }>>`
    SELECT status, whatsapp_sends_paused_at IS NOT NULL AS paused FROM clients
    WHERE id = ${a.clientId} AND organization_id = ${a.organizationId} FOR KEY SHARE`;
  if (!cli) return { conversa: false };
  // O lead vem da conversa: lido sem trava, travado, e conferido de novo depois da trava da conversa.
  const antes = await lerConversa(tx, a, false);
  if (!antes) return { conversa: false };
  if (antes.lead_id) await tx.$queryRaw`SELECT 1 FROM leads WHERE id = ${antes.lead_id} AND client_id = ${a.clientId} FOR KEY SHARE`;
  const [sug] = await tx.$queryRaw<Array<{ status: string; reviewed_by_id: string | null; type: string }>>`
    SELECT status, reviewed_by_id, type FROM ai_suggestions
    WHERE id = ${a.sugestaoId} AND client_id = ${a.clientId} AND organization_id = ${a.organizationId} FOR UPDATE`;
  const c = await lerConversa(tx, a, true);
  if (!c) return { conversa: false };
  const telefone = telefoneDa(c);
  const chave = telefone ? contactKey(telefone) : null;
  if (chave) {
    const hash = contactHash("whatsapp", chave);
    // Mesmas chaves do descadastro: escopo do cliente e, para o número mestre, da organização (descadastroDireto.ts).
    await travar(tx, a.clientId, hash);
    await travar(tx, `org:${a.organizationId}`, hash);
  }
  const fatos = await lerFatos(tx, a, c, cli, agora, env);
  // Lead trocado entre a leitura e a trava: recusa (pede para tentar de novo) em vez de seguir com a ordem quebrada.
  if (c.lead_id !== antes.lead_id) {
    return { conversa: true, fatos, veredito: { ok: false, code: "CONFLITO", motivo: "A conversa mudou durante o envio. Tente de novo.", soModelo: false, recusas: [] } };
  }
  const aprov = sug ? { status: sug.status, reviewedById: sug.reviewed_by_id, type: sug.type } : { status: "", reviewedById: null, type: "" };
  return { conversa: true, veredito: podeEnviarSugestaoWhatsapp(fatos, aprov), fatos };
}

export class MensagemIaRecusada extends Error {
  constructor(motivo: string) {
    super(motivo);
    this.name = "MensagemIaRecusada";
  }
}

/**
 * Grava a mensagem da IA na conversa. Único caminho de `sender = 'AI'`: confere na mesma transação que a sugestão é
 * do mesmo cliente e da mesma conversa, do tipo WhatsApp, foi aprovada (APPROVED ou EDITED) e que quem aprovou é
 * `aprovadoPor`. 6.8/2 (condição 5 da revisão): o texto vem da linha da sugestão, travada aqui (`edited_output`, senão
 * `output`), nunca de quem chama. Quem chama já passou por `conferirEnvioSobTrava` na mesma transação.
 */
export async function gravarMensagemIa(
  tx: Prisma.TransactionClient,
  m: {
    id: string; conversationId: string; clientId: string; sugestaoId: string; aprovadoPor: string;
    status: string; outboxId?: string | null; colunas?: Record<string, unknown>;
    /** 6.8/3: o texto da mensagem a partir do texto travado (o corpo do modelo preenchido). Nunca texto de quem chama. */
    montar?: (texto: string) => string;
  },
) {
  const [s] = await tx.$queryRaw<Array<{ status: string; reviewed_by_id: string | null; type: string; output: string; edited_output: string | null; conversation_id: string | null }>>`
    SELECT status, reviewed_by_id, type, output, edited_output, conversation_id FROM ai_suggestions
    WHERE id = ${m.sugestaoId} AND client_id = ${m.clientId} FOR UPDATE`;
  if (!s || s.type !== TIPO_WHATSAPP || (s.status !== "APPROVED" && s.status !== "EDITED") || !s.reviewed_by_id || s.reviewed_by_id !== m.aprovadoPor) {
    throw new MensagemIaRecusada("mensagem da IA sem aprovação humana");
  }
  if (s.conversation_id !== m.conversationId) throw new MensagemIaRecusada("sugestão de outra conversa");
  const texto = s.edited_output ?? s.output;
  if (!texto.trim()) throw new MensagemIaRecusada("sugestão sem texto");
  const final = m.montar ? m.montar(texto) : texto;
  if (!final.trim()) throw new MensagemIaRecusada("sugestão sem texto");
  return tx.chatMessage.create({
    data: {
      ...(m.colunas ?? {}),
      id: m.id,
      conversationId: m.conversationId,
      sender: "AI",
      text: final,
      status: m.status,
      outboxId: m.outboxId ?? null,
      createdByUserId: m.aprovadoPor,
      aiSuggestionId: m.sugestaoId,
      approvedByUserId: m.aprovadoPor,
    },
  });
}
