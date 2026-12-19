/**
 * V3.17 (1B.11): respostas recebidas no número mestre do WhatsApp oficial.
 * - Nunca cria conversa de cliente (chat_conversations exige client_id; o mestre tem scope MASTER).
 * - Atrás da chave WHATSAPP_MASTER_REPLIES_ENABLED (desligada por padrão = comportamento V3.11d).
 * - DECISAO PROVISÓRIA D28 (mais conservadora): SAIR/PARAR/CANCELAR no mestre grava supressão
 *   no escopo da organização (scope = "organization", client_id = NULL) em contact_suppressions.
 * - Abre tarefa interna de sistema para a agência com texto fixo, sem telefone nem texto do remetente.
 * - Nada de telefone ou texto de mensagem em log.
 * - 1.10b-2 (WHATSAPP_OPTOUT_DIRECT_ENABLED=1): o SAIR no mestre também cancela, em todos os clientes da
 *   organização, o envio em massa e a automação ainda na fila para o contato (whatsapp/descadastroFila.ts).
 *   Sem pergunta, como antes: o mestre não atende conversa (coerente com a 1.10b-1, que só pergunta nos chips
 *   do cliente). O botão "Parar promoções" da Meta no mestre segue o mesmo escopo (whatsapp/descadastroDireto.ts).
 * - FIX-cloud-sair: o webhook do Cloud marca o SAIR digitado (optout_candidate). A gravação passa por
 *   gravarSaidaMestre, numa transação com a trava `org:<id>` do contato (travar(), descadastroConfirmacao.ts).
 *   Com WHATSAPP_MASTER_REPLIES_ENABLED desligada o ciclo (inbound.cycle.ts) chama gravarSaidaMestre direto
 *   quando WHATSAPP_OPTOUT_DIRECT_ENABLED=1 (marca optout:mestre_direto, sem tarefa nem resposta); sem ela o
 *   item fica 'adiado:optout_mestre', como na 1.9-boot.
 */
import { logger } from "../../utils/logger.js";
import { contactKey } from "../../utils/phone.js";
import type { EnsureSystemTaskParams } from "../tasks/systemTasks.service.js";
import { optoutDiretoEnabled, pediuSaidaWhatsapp } from "../whatsapp/optout.js";
import { cancelarFilaDoContato } from "../whatsapp/descadastroFila.js";
import { travar } from "../whatsapp/descadastroConfirmacao.js";
import { contactHash, recordSuppression } from "./suppressions.js";

/** Rodapé aprovado em docs/MODELOS_MESTRE.md (15/12). Não alterar sem aprovação do dono. */
export const MASTER_NO_REPLY_TEXT = "Este número não lê respostas. Fale com a agência.";

export const MASTER_REPLY_TASK_TITLE = "Respostas ao número da agência";
export const MASTER_REPLY_TASK_DESC =
  `Chegou uma resposta no número da agência. ${MASTER_NO_REPLY_TEXT} Confira o histórico e retorne pelo canal certo.`;

export const MASTER_OPTOUT_TASK_TITLE = "Pedido de saída no número da agência";
export const MASTER_OPTOUT_TASK_DESC =
  "Um contato pediu para sair pelo número da agência. O descadastro foi gravado para a organização (D28 provisória). Confira os avisos de lead.";

type RawDb = {
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<T>;
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<number>;
};
type TxDb = RawDb & { $transaction<T>(fn: (tx: any) => Promise<T>): Promise<T> }; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Marca do item do mestre 'feito' pelo descadastro direto sem a V3.17 (FIX-cloud-sair). */
export const MARCA_SAIDA_MESTRE = "optout:mestre_direto";

/**
 * Descadastro da organização pedido no número mestre (D28): numa transação, trava `org:<id>` do contato (a
 * mesma travar() do SAIR/SIM/ENTRAR, do botão da Meta e do portão), grava a supressão no escopo da organização
 * e, com WHATSAPP_OPTOUT_DIRECT_ENABLED=1, cancela a fila do contato em todos os clientes da organização.
 * Idempotente: repetir não cria outra linha. Telefone que não vira contato: null (nada gravado).
 */
export async function gravarSaidaMestre(
  db: TxDb,
  m: { itemId: bigint | string; organizationId: string; sender: string },
  agora: Date = new Date(),
): Promise<{ gravada: boolean } | null> {
  const key = contactKey(m.sender);
  if (!key) return null;
  return db.$transaction(async (tx: RawDb) => {
    await travar(tx, `org:${m.organizationId}`, contactHash("whatsapp", key));
    const { criada } = await recordSuppression(tx, {
      channel: "whatsapp",
      scope: "organization",
      clientId: null,
      organizationId: m.organizationId,
      contactKey: key,
      origin: "mensagem",
      sourceItemId: BigInt(m.itemId),
    });
    if (optoutDiretoEnabled()) {
      await cancelarFilaDoContato(tx, {
        escopo: "organization", clientId: null, organizationId: m.organizationId, telefone: m.sender, chave: key,
      }, agora);
    }
    return { gravada: criada };
  });
}

export interface MasterInboundItem {
  id: bigint | string;
  organizationId: string | null;
  externalAccountId: string;
  senderExternalId: string | null;
  dedupeKey: string | null;
  optoutCandidate: boolean;
  eventId: bigint | null;
}

export interface MasterReplyDeps {
  ensure?: (params: EnsureSystemTaskParams) => Promise<unknown>;
}

export interface MasterReplyOutcome {
  handled: boolean;
  outcome: "feito" | "ignorado";
  optout: boolean;
  supressaoGravada: boolean;
  tarefaCriada: boolean;
  autoReplyText: typeof MASTER_NO_REPLY_TEXT;
}

export interface MasterReplyListItem {
  id: string;
  state: string;
  optoutCandidate: boolean;
  providerAt: Date | null;
  createdAt: Date;
}

export function masterRepliesEnabled(): boolean {
  return process.env.WHATSAPP_MASTER_REPLIES_ENABLED === "1";
}

const isObj = (v: unknown): v is Record<string, any> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Texto de uma mensagem da Meta (texto, botão, resposta rápida); também usado pelo webhook (FIX-cloud-sair). */
export function textFromMetaMessage(msg: Record<string, any>): string | null {
  if (msg.type === "text" && typeof msg.text?.body === "string") return msg.text.body;
  if (msg.type === "button") {
    if (typeof msg.button?.text === "string") return msg.button.text;
    if (typeof msg.button?.payload === "string") return msg.button.payload;
  }
  if (msg.type === "interactive" && isObj(msg.interactive?.button_reply)) {
    if (typeof msg.interactive.button_reply.title === "string") return msg.interactive.button_reply.title;
    if (typeof msg.interactive.button_reply.id === "string") return msg.interactive.button_reply.id;
  }
  return null;
}

/** Extrai o texto da mensagem no corpo do webhook da Meta; nunca loga o conteúdo. */
export function extractMetaMessageText(body: unknown, dedupeKey?: string | null): string | null {
  if (!isObj(body) || !Array.isArray(body.entry)) return null;
  const wamid = dedupeKey && dedupeKey.startsWith("message:") ? dedupeKey.slice("message:".length) : null;
  let fallback: string | null = null;
  let total = 0;

  for (const entry of body.entry) {
    if (!isObj(entry) || !Array.isArray(entry.changes)) continue;
    for (const change of entry.changes) {
      const messages = isObj(change) && isObj(change.value) && Array.isArray(change.value.messages)
        ? change.value.messages
        : null;
      if (!messages) continue;
      for (const msg of messages) {
        if (!isObj(msg)) continue;
        total++;
        const txt = textFromMetaMessage(msg);
        if (wamid && msg.id === wamid) return txt;
        if (total === 1) fallback = txt;
      }
    }
  }
  return wamid ? null : total === 1 ? fallback : null;
}

/** Classificação pura: texto exato de saída (D27) ou marca prévia de optout_candidate. */
export function classifyMasterReply(input: {
  text: string | null;
  optoutCandidate: boolean;
}): { isOptout: boolean; autoReplyText: typeof MASTER_NO_REPLY_TEXT } {
  const isOptout = input.text !== null ? pediuSaidaWhatsapp(input.text) : Boolean(input.optoutCandidate);
  return { isOptout, autoReplyText: MASTER_NO_REPLY_TEXT };
}

/**
 * Trata uma resposta recebida no número mestre:
 * - Chave desligada: nada muda (devolve ignorado sem consultar banco nem criar tarefa).
 * - Chave ligada: aplica descadastro organizacional (D28 provisória) quando for palavra de saída
 *   e garante uma tarefa interna da agência com texto fixo. Nunca cria conversa de cliente.
 */
export async function handleMasterInboundReply(
  db: TxDb,
  item: MasterInboundItem,
  deps: MasterReplyDeps = {},
): Promise<MasterReplyOutcome> {
  if (!masterRepliesEnabled()) {
    return {
      handled: false,
      outcome: "ignorado",
      optout: false,
      supressaoGravada: false,
      tarefaCriada: false,
      autoReplyText: MASTER_NO_REPLY_TEXT,
    };
  }
  if (!item.organizationId) {
    logger.warn({ itemId: String(item.id) }, "Resposta ao número mestre sem organização: ignorada");
    return {
      handled: false,
      outcome: "ignorado",
      optout: false,
      supressaoGravada: false,
      tarefaCriada: false,
      autoReplyText: MASTER_NO_REPLY_TEXT,
    };
  }

  let body: unknown = null;
  if (item.eventId !== null) {
    const [ev] = await db.$queryRaw<Array<{ body: unknown }>>`
      SELECT body FROM inbound_events WHERE id = ${item.eventId}`;
    body = ev?.body ?? null;
  }

  const text = extractMetaMessageText(body, item.dedupeKey);
  const { isOptout, autoReplyText } = classifyMasterReply({
    text,
    optoutCandidate: item.optoutCandidate,
  });

  let supressaoGravada = false;
  if (isOptout && item.senderExternalId) {
    const r = await gravarSaidaMestre(db, { itemId: item.id, organizationId: item.organizationId, sender: item.senderExternalId });
    supressaoGravada = r?.gravada ?? false;
  }

  const ensure = deps.ensure ?? (await import("../tasks/systemTasks.service.js")).ensureSystemTask;
  await ensure({
    clientId: null,
    organizationId: item.organizationId,
    sourceRef: isOptout ? `master-optout:${item.organizationId}` : `master-reply:${item.organizationId}`,
    title: isOptout ? MASTER_OPTOUT_TASK_TITLE : MASTER_REPLY_TASK_TITLE,
    descriptionMarkdown: isOptout ? MASTER_OPTOUT_TASK_DESC : MASTER_REPLY_TASK_DESC,
    area: "WHATSAPP",
    priority: isOptout ? "HIGH" : "NORMAL",
    link: "whatsapp",
  });

  logger.info(
    { itemId: String(item.id), organizationId: item.organizationId, optout: isOptout, supressaoGravada },
    "Resposta ao número mestre tratada",
  );

  return {
    handled: true,
    outcome: "feito",
    optout: isOptout,
    supressaoGravada,
    tarefaCriada: true,
    autoReplyText,
  };
}

/** Lista de leitura das respostas ao número mestre da organização (sem telefone nem corpo). */
export async function listMasterReplies(
  db: Pick<RawDb, "$queryRaw"> | undefined,
  organizationId: string,
  limit = 50,
): Promise<MasterReplyListItem[]> {
  const client = db ?? (await import("../../services/db.js")).prisma;
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  const rows = await client.$queryRaw<Array<{
    id: bigint;
    state: string;
    optout_candidate: boolean;
    provider_at: Date | null;
    created_at: Date;
  }>>`
    SELECT id, state, optout_candidate, provider_at, created_at
    FROM inbound_items
    WHERE channel = 'whatsapp' AND scope = 'MASTER' AND kind = 'message'
      AND organization_id = ${organizationId}
    ORDER BY created_at DESC, id DESC
    LIMIT ${safeLimit}`;
  return rows.map((r) => ({
    id: String(r.id),
    state: r.state,
    optoutCandidate: r.optout_candidate,
    providerAt: r.provider_at,
    createdAt: r.created_at,
  }));
}
