/**
 * 1.9/1: processador de itens do WhatsApp para o ciclo de entrada (1.6).
 *
 * Item `message` de chip CLIENT: acha ou cria a conversa pela chave (cliente, número, contato) da 1.7-c,
 * grava a mensagem em chat_messages (direction IN, origin INBOUND, provider_message_id, message_at,
 * number_id, client_id) sem duplicar, anda lastInboundAt (marcarEntrada) e, com INBOX_SSE_ENABLED=1,
 * publica "message.new" no barramento da caixa de entrada. Mensagem nova (não o eco) dispara, depois do
 * commit e sem esperar, o push ao responsável da conversa (3.5, PUSH_MENSAGEM_RECEBIDA_ENABLED=1).
 *
 * Idempotência por (number_id, provider_message_id) sem índice único: trava consultiva da transação
 * sobre a chave e releitura dentro da conversa (índice conversation_id). O ciclo já não repete o mesmo
 * item (inbound_items_dedupe_uniq); a trava cobre o reprocesso depois de queda e dois ciclos em corrida.
 *
 * DECISAO PROVISÓRIA D17 (conservadora): nada de conteúdo do contato é gravado. O texto fica vazio,
 * o nome do contato não é lido (contact_name "Contato") e o corpo do evento não é aberto; só
 * metadados (ids, hora do provedor, telefone como chave da conversa). Gravar o texto espera a D17
 * respondida e a 1.22 publicada. Com isso `kind` fica nulo (o tipo só se sabe lendo o corpo).
 *
 * Mestre (V3.11d) e item sem contato (grupo, lista de transmissão) são ignorados com motivo.
 * Pedido de descadastro (1.10b-1): sem WHATSAPP_SUPPRESSIONS_ENABLED=1 fica ignorado com last_error
 * 'adiado:optout' (adiadosEntrada.ts devolve o item depois; o ciclo nem roda assim, tratamentosProntos()).
 * Só com WHATSAPP_SUPPRESSIONS_ENABLED=1 (1.9-boot): descadastra direto, sem perguntar, como a entrada antiga
 * (optout.ts: registrarSaidaDiretaWhatsapp); item 'feito' sem virar mensagem. Com as duas,
 * SAIR/PARAR/CANCELAR, SIM (kind message_sim) e ENTRAR (kind message_entrar) vão para
 * descadastroConfirmacao.ts (pergunta, confirmação em 24 h, volta de destinatário de aviso). Item consumido
 * fecha 'feito' sem virar mensagem na conversa; SIM sem pedido e ENTRAR de quem não é destinatário de
 * aviso seguem como mensagem comum.
 * Receipt/status (1.8a-status): statusMensagem.ts (Entregue/Lida em delivery_status, só avança). Itens
 * ignorados antes com 'adiado:status' voltam pelo devolverAdiados.
 *
 * 1.9/2, eco `fromMe` (item kind 'echo', chave `echo:<id>`): o que o próprio chip mandou.
 *  - O id já está na fila (whatsapp_outbox do mesmo cliente: painel, lançamento, resposta da caixa) ou já
 *    há mensagem do mesmo cliente e número com esse id: só confirma ('feito'), nada é gravado.
 *  - Não está: se há envio da fila em andamento (SENDING ou RETRY) para o mesmo contato pelo mesmo chip e
 *    o item tem menos de 5 min, lança EcoAguardandoFila e o ciclo tenta de novo (1, 2, 4 min): o executor
 *    ainda pode estar gravando o id (plano 1.8a: eco com id sem dono espera até 5 min).
 *  - Senão foi mandada pelo celular: grava uma vez OUT, origin PHONE, sender AGENT, status SENT, texto
 *    vazio (D17), na conversa (cliente, número, contato), sob a mesma trava consultiva da entrada.
 *  Limite registrado: envio da fila que terminou SENT sem id do provedor não é reconhecido pelo eco e vira
 *  PHONE (sem texto, D17, não há como casar sem arriscar engolir mensagem real do celular). FAILED/NOT_SENT
 *  sem id também não seguram o eco.
 *  Busca por (number_id, provider_message_id): índice único chat_messages_number_provider_message_uq (1.9-1-e).
 * O motivo de todo item ignorado vai para last_error. Log só com ids e motivo; texto, telefone e nome nunca.
 *
 * 1.12 (INBOUND_MEDIA_QUEUE_ENABLED=1): mensagem nova com mídia ganha um inbound_media_job na MESMA transação
 * que grava a chat_message (ON CONFLICT DO NOTHING); nada é baixado aqui. Do corpo do evento sai só a
 * referência da mídia (media/inboundMedia.fila.ts: refDoItem), nunca o conteúdo. Desligada, nada muda.
 *
 * Relógio do provedor: provider_at no futuro é limitado a agora + 5 min antes de message_at e de marcarEntrada.
 *
 * Boot (1.9-boot): channels/whatsappInbound.agenda.ts chama registrarEntradaWhatsapp(), que só registra com
 * WHATSAPP_INBOUND_CYCLE_ENABLED=1 e sem trava (channels/whatsappInbound.cycle.ts: tratamentosProntos()).
 */
import { randomUUID } from "node:crypto";
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { contactKey } from "../../utils/phone.js";
import { registerInboundHandler, type InboundHandler, type InboundItem, type InboundResult } from "../channels/inbound.cycle.js";
import { entradaWhatsappPodeRodar, tratamentosProntos, type TratamentoEntrada } from "../channels/whatsappInbound.cycle.js";
import { publish } from "../inbox/bus.js";
import { inboxSseEnabled } from "../inbox/sse.js";
import { dispararPushMensagem } from "../push/push.mensagem.js";
import { acharOuCriarConversa, marcarEntrada, marcarSaida } from "./chatIdentity.js";
import { marcarEntradaResposta, marcarRespostaHumana } from "../inbox/marcosResposta.js";
import { conversationSituationEnabled } from "../inbox/situacaoRegras.js";
import { chatCursorEnabled, tocarConversas, travarEscrita } from "../inbox/chatCursor.js";
import { processarStatus, lerChaveStatus, type EstadoEntrega, type MotivoStatus } from "./statusMensagem.js";
import { KIND_ENTRAR, KIND_SIM, MARCA_SAIDA_DIRETA, optoutDiretoEnabled, registrarSaidaDiretaWhatsapp, suppressionRevokeEnabled, suppressionsEnabled } from "./optout.js";
import { KIND_OPTOUT_META, MARCA_BOTAO_META, tratarOptoutMeta } from "./descadastroDireto.js";
import { tratarPalavraDescadastro, type AcaoDescadastro, type Palavra } from "./descadastroConfirmacao.js";
import { pricingMeterEnabled, precoDoStatus, type PrecoStatus } from "../channels/messagePricing.js";
import { criarJobMidia, refDoItem } from "../media/inboundMedia.fila.js";

export const entradaLigada = () => process.env.WHATSAPP_INBOUND_CYCLE_ENABLED === "1";

export type MotivoIgnorado =
  | "tipo_nao_tratado"
  | "item_sumiu"
  | "mestre"
  | "sem_dono"
  | "sem_contato"
  | "sem_id_provedor"
  | "conta_divergente"
  | "adiado:echo"
  | "adiado:status"
  | "adiado:optout"
  | MotivoStatus;

/** Folga para relógio do provedor adiantado. */
export const FOLGA_RELOGIO_MS = 5 * 60_000;

/** min(hora do provedor, agora + 5 min): mensagem "do futuro" não empurra lastInboundAt nem a ordem. */
export function limitarRelogio(at: Date, agora: Date = new Date()): Date {
  const teto = agora.getTime() + FOLGA_RELOGIO_MS;
  return at.getTime() > teto ? new Date(teto) : at;
}

type Db = typeof prisma;

type Linha = {
  event_id: bigint | null;
  scope: string;
  kind: string;
  client_id: string | null;
  organization_id: string | null;
  channel_account_id: string | null;
  external_account_id: string;
  sender_external_id: string | null;
  dedupe_key: string;
  provider_at: Date | null;
  created_at: Date;
  optout_candidate: boolean;
  meta_app_key: string | null;
};

const ID_PROVEDOR_RE = /^message:([A-Za-z0-9_.:-]{1,128})$/;
const ID_ECO_RE = /^echo:([A-Za-z0-9_.:-]{1,128})$/;

/** `message:<id>` vira o id do provedor; chave por hash (provedor sem id) não serve para idempotência. */
export function idDoProvedor(dedupeKey: string): string | null {
  return ID_PROVEDOR_RE.exec(dedupeKey)?.[1] ?? null;
}

/** `echo:<id>` vira o id do provedor (eco fromMe, 1.9/2). */
export function idDoEco(dedupeKey: string): string | null {
  return ID_ECO_RE.exec(dedupeKey)?.[1] ?? null;
}

/** Quanto o eco espera um envio da fila em andamento antes de ser tratado como mandado pelo celular. */
export const ESPERA_FILA_MS = 5 * 60_000;

/** Eco sem id conhecido com envio da fila em andamento: o ciclo tenta de novo. Sem dado pessoal na mensagem. */
export class EcoAguardandoFila extends Error {
  constructor() {
    super("eco aguardando a fila");
    this.name = "EcoAguardandoFila";
  }
}

function ignorar(itemId: string, motivo: MotivoIgnorado): InboundResult {
  logger.info({ itemId, motivo }, "Entrada WhatsApp: item ignorado");
  return "ignorado";
}

export interface ResultadoEntrada {
  resultado: InboundResult;
  motivo?: MotivoIgnorado;
  conversationId?: string;
  messageId?: string;
  gravou?: boolean;
  /** Só no eco: 'fila' = id da fila; 'mensagem' = já gravada; 'celular' = gravada agora ou antes como PHONE. */
  eco?: "fila" | "mensagem" | "celular";
  /** Só no status (1.8a-status): o estado de entrega que o item trouxe e se a mensagem mudou. */
  status?: { estado: EstadoEntrega | null; mudou: boolean };
  /** Só no descadastro (1.10b-1): o que foi feito com SAIR, SIM ou ENTRAR. */
  descadastro?: { acao: AcaoDescadastro | "descadastrou_direto"; enfileirou?: boolean; gravou?: boolean };
  /** Só no botão "Parar promoções" da Meta (1.10b-2). */
  optoutMeta?: { acao: "descadastrou" | "ja_descadastrado"; gravou: boolean; fila: number };
  /** 1.10b-2: marca do item 'feito' em last_error (contador da entrada); ex.: optout:atrasado */
  marca?: string;
}

/** SAIR, SIM ou ENTRAR com a chave da 1.10b-1 ligada; senão null. */
function palavraDoItem(it: Pick<Linha, "optout_candidate" | "kind">): Palavra | null {
  if (!suppressionRevokeEnabled()) return null;
  if (it.optout_candidate) return "sair";
  if (it.kind === KIND_SIM) return "sim";
  if (it.kind === KIND_ENTRAR) return "entrar";
  return null;
}

/** Processa um item; devolve detalhes para teste. O processador do ciclo usa só `resultado`. */
export async function processarEntrada(item: Pick<InboundItem, "id">, db: Db = prisma, agora: Date = new Date()): Promise<ResultadoEntrada> {
  if (!entradaLigada()) throw new Error("entrada de WhatsApp desligada");
  const ig = (motivo: MotivoIgnorado): ResultadoEntrada => ({ resultado: ignorar(item.id, motivo), motivo });

  // A linha é relida do banco: o item entregue ao processador não traz escopo, organização nem hora.
  const [it] = await db.$queryRaw<Linha[]>`
    SELECT scope, kind, client_id, organization_id, channel_account_id, external_account_id,
      sender_external_id, dedupe_key, provider_at, created_at, optout_candidate, event_id, meta_app_key
    FROM inbound_items WHERE id = ${BigInt(item.id)} AND channel = 'whatsapp'`;
  if (!it) return ig("item_sumiu");
  if (it.kind === KIND_OPTOUT_META) return processarOptoutMeta(db, item.id, it, agora, ig);
  if (it.scope === "MASTER") return ig("mestre");
  if (it.kind === "status") {
    if (it.scope !== "CLIENT" || !it.client_id || !it.organization_id || !it.channel_account_id) return ig("sem_dono");
    const contaStatus = await contaDoItem(db, it);
    if (!contaStatus) return ig("conta_divergente");
    const preco = pricingMeterEnabled() ? await precoDoItem(db, it) : null;
    const r = await processarStatus(db, {
      preco,
      clientId: it.client_id, organizationId: it.organization_id, numberId: it.channel_account_id,
      dedupeKey: it.dedupe_key, sender: it.sender_external_id, chipKey: contaStatus.instance_key ?? it.external_account_id,
      quando: limitarRelogio(it.provider_at ?? it.created_at, agora), idade: agora.getTime() - it.created_at.getTime(),
    });
    return r.motivo ? { ...ig(r.motivo), messageId: r.messageId, status: r.status } : { resultado: "feito", messageId: r.messageId, status: r.status };
  }
  if (it.optout_candidate && !suppressionsEnabled()) return ig("adiado:optout");
  const palavra = palavraDoItem(it);
  const eco = it.kind === "echo";
  // SIM e ENTRAR gravados com a chave ligada continuam mensagem comum se a chave for desligada depois.
  const mensagem = it.kind === "message" || it.kind === KIND_SIM || it.kind === KIND_ENTRAR || it.optout_candidate;
  if (!mensagem && !eco) return ig("tipo_nao_tratado");
  if (it.scope !== "CLIENT" || !it.client_id || !it.organization_id || !it.channel_account_id) return ig("sem_dono");
  if (!it.sender_external_id) return ig("sem_contato");
  const telefone = `+${it.sender_external_id}`;
  const chave = contactKey(telefone);
  if (!chave) return ig("sem_contato");
  const providerMessageId = eco ? idDoEco(it.dedupe_key) : idDoProvedor(it.dedupe_key);
  // SAIR não precisa do id do provedor: descadastro direto ou pergunta (1.10b-1) seguem sem ele.
  if (!providerMessageId && !it.optout_candidate) return ig("sem_id_provedor");

  const conta = await contaDoItem(db, it);
  if (!conta) return ig("conta_divergente");

  let descadastro: ResultadoEntrada["descadastro"];
  // 1.9-boot: chave da 1.10b-1 desligada = descadastro direto, sem pergunta (como a entrada antiga).
  if (it.optout_candidate && !suppressionRevokeEnabled()) {
    const r = await registrarSaidaDiretaWhatsapp(db, {
      clientId: it.client_id, organizationId: it.organization_id, chave, itemId: item.id, telefone: it.sender_external_id,
    }, agora);
    logger.info({ itemId: item.id, clientId: it.client_id, acao: "descadastrou_direto", gravou: r.gravada, fila: r.fila, execucoes: r.execucoes }, "Entrada WhatsApp: descadastro");
    return { resultado: "feito", descadastro: { acao: "descadastrou_direto", gravou: r.gravada }, marca: MARCA_SAIDA_DIRETA };
  }
  if (palavra) {
    const r = await tratarPalavraDescadastro(db, palavra, {
      itemId: item.id,
      clientId: it.client_id,
      organizationId: it.organization_id,
      numberId: it.channel_account_id,
      chipKey: conta.instance_key ?? it.external_account_id,
      sender: it.sender_external_id,
      chave,
      recebidoEm: it.created_at,
      entradaEm: limitarRelogio(it.provider_at ?? it.created_at, agora),
    }, agora);
    logger.info({ itemId: item.id, clientId: it.client_id, palavra, acao: r.acao, enfileirou: r.enfileirou }, "Entrada WhatsApp: descadastro");
    descadastro = { acao: r.acao, enfileirou: r.enfileirou, gravou: r.gravou };
    if (r.consumiu) return { resultado: "feito", descadastro, ...(r.marca ? { marca: r.marca } : {}) };
    if (!providerMessageId) return { ...ig("sem_id_provedor"), descadastro };
  }
  if (!providerMessageId) return ig("sem_id_provedor");

  const clientId = it.client_id;
  const numberId = it.channel_account_id;
  const organizationId = it.organization_id;
  const quando = limitarRelogio(it.provider_at ?? it.created_at, agora);
  const chipKey = conta.instance_key ?? it.external_account_id;
  const conversa = () => acharOuCriarConversa(db, { clientId, numberId, contactKey: chave }, {
    phone: telefone,
    contactName: "Contato",
    contactPhone: telefone,
    chipKey,
    stage: "Atendimento",
    lastMessage: "",
    lastMessageTime: "",
    tags: [],
    at: quando,
  });

  if (eco) {
    return processarEco(db, {
      clientId, numberId, organizationId, chave, chipKey, providerMessageId, quando,
      idade: agora.getTime() - it.created_at.getTime(), conversa,
    });
  }

  const conv = await conversa();
  // 1.12: referência da mídia lida antes da transação (null com a chave desligada, sem consulta)
  const midia = await refDoItem(db, { eventId: it.event_id, metaAppKey: it.meta_app_key, channelAccountId: numberId }, providerMessageId);

  // 2.1c: a reabertura grava a conversa; com o cursor, a trava dele vem antes de qualquer trava de linha
  const cursorReabre = conversationSituationEnabled() && chatCursorEnabled();
  const gravada = await db.$transaction(async (tx) => {
    if (cursorReabre) await travarEscrita(tx, clientId);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`chat_in:${numberId}:${providerMessageId}`}, 0))`;
    const [ja] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM chat_messages
      WHERE conversation_id = ${conv.id} AND number_id = ${numberId} AND provider_message_id = ${providerMessageId}
      LIMIT 1`;
    if (ja) return { id: ja.id, nova: false, reabriu: null };
    const id = `msg_${randomUUID()}`;
    await tx.$executeRaw`
      INSERT INTO chat_messages
        (id, conversation_id, client_id, number_id, direction, kind, origin, message_at, provider_message_id,
         sender, text, status)
      VALUES (${id}, ${conv.id}, ${clientId}, ${numberId}, 'IN', NULL, 'INBOUND', ${quando}, ${providerMessageId},
         'CONTACT', '', 'RECEIVED')`;
    await tx.$executeRaw`UPDATE chat_conversations SET unread_count = unread_count + 1 WHERE id = ${conv.id}`;
    await marcarEntrada(tx, conv.id, quando);
    // 2.1c: primeira entrada e reabertura (CONVERSATION_SITUATION_ENABLED; desligada não faz nada)
    const reabriu = await marcarEntradaResposta(tx, conv.id, "INBOUND", quando);
    if (reabriu && cursorReabre) await tocarConversas(tx, clientId, [conv.id]);
    if (midia) {
      await criarJobMidia(tx, {
        inboundItemId: BigInt(item.id), clientId, organizationId, channelAccountId: numberId, messageId: id,
        providerMessageId, provedor: midia.provedor, mediaRef: midia.mediaRef,
      });
    }
    return { id, nova: true, reabriu };
  });

  if (gravada.nova && inboxSseEnabled()) {
    publish({
      id: gravada.id,
      type: "message.new",
      organizationId,
      clientId,
      data: { conversationId: conv.id, messageId: gravada.id, numberId },
    });
  }
  // 3.5: push ao responsável, fora da transação e sem esperar; falha no push não volta para cá
  if (gravada.nova) pushAposGravar({ conversationId: conv.id, clientId, organizationId });
  if (gravada.reabriu && inboxSseEnabled()) {
    publish({
      id: `cev_${randomUUID()}`,
      type: "conversation.updated",
      organizationId,
      clientId,
      data: { conversationId: conv.id, situation: gravada.reabriu },
    });
  }
  return { resultado: "feito", conversationId: conv.id, messageId: gravada.id, gravou: gravada.nova, ...(descadastro ? { descadastro } : {}) };
}

/**
 * 1.10b-2: botão "Parar promoções" da Meta (descadastroDireto.ts). Chave desligada depois de gravado o item:
 * fica 'adiado:optout' (não se perde; a retenção guarda). Mestre: escopo da organização (D28), com ou sem
 * WHATSAPP_MASTER_REPLIES_ENABLED (FIX-cloud-sair: antes, sem ela, ficava 'ignorado' por "mestre", motivo que
 * nada devolve, e o pedido se perdia; agora segue o SAIR digitado no mestre, ver inbound.cycle.ts).
 */
async function processarOptoutMeta(db: Db, itemId: string, it: Linha, agora: Date, ig: (m: MotivoIgnorado) => ResultadoEntrada): Promise<ResultadoEntrada> {
  if (!optoutDiretoEnabled()) return ig("adiado:optout");
  if (!it.organization_id || !it.channel_account_id || (it.scope !== "CLIENT" && it.scope !== "MASTER")) return ig("sem_dono");
  if (it.scope === "CLIENT" && !it.client_id) return ig("sem_dono");
  if (!it.sender_external_id) return ig("sem_contato");
  const chave = contactKey(`+${it.sender_external_id}`);
  if (!chave) return ig("sem_contato");
  if (it.scope === "CLIENT") {
    if (!(await contaDoItem(db, it))) return ig("conta_divergente");
  } else {
    const [mestre] = await db.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM channel_accounts
      WHERE id = ${it.channel_account_id} AND channel = 'whatsapp' AND scope = 'MASTER' AND organization_id = ${it.organization_id}`;
    if (!mestre) return ig("conta_divergente");
  }
  const r = await tratarOptoutMeta(db, {
    itemId, scope: it.scope, clientId: it.scope === "CLIENT" ? it.client_id : null, organizationId: it.organization_id,
    sender: it.sender_external_id, chave,
  }, agora);
  logger.info({ itemId, clientId: it.client_id, escopo: it.scope, acao: r.acao, fila: r.fila.fila, execucoes: r.fila.execucoes }, "Entrada WhatsApp: botão Parar promoções da Meta");
  return { resultado: "feito", optoutMeta: { acao: r.acao, gravou: r.gravou, fila: r.fila.fila }, marca: MARCA_BOTAO_META };
}

/** Só depois do commit; nunca lança (nem com erro síncrono do push). */
export function pushAposGravar(c: { conversationId: string; clientId: string; organizationId: string }, disparar: typeof dispararPushMensagem = dispararPushMensagem): void {
  try {
    disparar(c);
  } catch (err) {
    logger.warn({ conversationId: c.conversationId, err: (err as Error)?.message }, "Entrada WhatsApp: falha ao disparar o push");
  }
}

type Consulta = Pick<Db, "$queryRaw">;

/** V3.13b: preço deste status no corpo do webhook que o trouxe (event_id do próprio item); sem corpo (limpo) = nada. */
async function precoDoItem(q: Consulta, it: Pick<Linha, "event_id" | "dedupe_key" | "external_account_id">): Promise<PrecoStatus | null> {
  const chave = lerChaveStatus(it.dedupe_key);
  if (!chave || it.event_id === null) return null;
  const [ev] = await q.$queryRaw<Array<{ body: unknown }>>`SELECT body FROM inbound_events WHERE id = ${it.event_id} AND channel = 'whatsapp'`;
  return ev ? precoDoStatus(ev.body, { phoneNumberId: it.external_account_id, providerMessageId: chave.providerMessageId, estado: chave.estado }) : null;
}

/** Isolamento: a conta do número ainda é do mesmo cliente, da mesma organização, e o cliente é da organização. */
async function contaDoItem(q: Consulta, it: Pick<Linha, "channel_account_id" | "client_id" | "organization_id">): Promise<{ instance_key: string | null } | null> {
  const [conta] = await q.$queryRaw<Array<{ instance_key: string | null }>>`
    SELECT (SELECT i.instance_key FROM whatsapp_instances i
            WHERE i.channel_account_id = c.id AND i.organization_id = c.organization_id
              AND i.client_id = c.client_id
            ORDER BY i.instance_key LIMIT 1) AS instance_key
    FROM channel_accounts c JOIN clients cl ON cl.id = c.client_id
    WHERE c.id = ${it.channel_account_id} AND c.channel = 'whatsapp' AND c.scope = 'CLIENT'
      AND c.client_id = ${it.client_id} AND c.organization_id = ${it.organization_id}
      AND cl.organization_id = ${it.organization_id}`;
  return conta ?? null;
}

/**
 * whatsapp_outbox.recipient pode estar com DDI ("5511...") ou sem (legado de 10/11 dígitos, "11...").
 * Compara as duas leituras: só dígitos (ganha 55 se tiver 10/11) e com "+" (DDI já presente, estrangeiro).
 */
export function mesmoContato(recipient: string, chave: string): boolean {
  const d = recipient.replace(/\D/g, "");
  return contactKey(d) === chave || contactKey(`+${d}`) === chave;
}

/** Id do provedor já conhecido no cliente: na fila (qualquer envio) ou numa mensagem do mesmo número. */
async function ecoConhecido(q: Consulta, clientId: string, numberId: string, pid: string): Promise<{ eco: "fila" | "mensagem" | "celular"; id: string } | null> {
  const [m] = await q.$queryRaw<Array<{ id: string; origin: string | null }>>`
    SELECT id, origin FROM chat_messages
    WHERE number_id = ${numberId} AND provider_message_id = ${pid} AND client_id = ${clientId}
    ORDER BY id LIMIT 1`;
  if (m) return { eco: m.origin === "PHONE" ? "celular" : "mensagem", id: m.id };
  const [f] = await q.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM whatsapp_outbox WHERE client_id = ${clientId} AND provider_message_id = ${pid} LIMIT 1`;
  return f ? { eco: "fila", id: f.id } : null;
}

interface DadosEco {
  clientId: string;
  numberId: string;
  organizationId: string;
  chave: string;
  chipKey: string;
  providerMessageId: string;
  quando: Date;
  idade: number;
  conversa: () => Promise<{ id: string }>;
}

/** 1.9/2: eco fromMe. Ver o cabeçalho. */
async function processarEco(db: Db, e: DadosEco): Promise<ResultadoEntrada> {
  const { clientId, numberId, providerMessageId: pid } = e;
  const conhecido = await ecoConhecido(db, clientId, numberId, pid);
  if (conhecido) {
    return { resultado: "feito", eco: conhecido.eco, messageId: conhecido.eco === "fila" ? undefined : conhecido.id, gravou: false };
  }

  if (e.idade < ESPERA_FILA_MS) {
    // Envio da fila ainda sem resultado gravado para o mesmo contato e chip: o id pode chegar daqui a pouco.
    const voando = await db.$queryRaw<Array<{ recipient: string }>>`
      SELECT recipient FROM whatsapp_outbox
      WHERE client_id = ${clientId} AND status IN ('SENDING', 'RETRY') AND recipient_kind = 'CONTACT'
        AND (channel_account_id = ${numberId} OR instance_key = ${e.chipKey})`;
    if (voando.some((r) => mesmoContato(r.recipient, e.chave))) throw new EcoAguardandoFila();
  }

  const conv = await e.conversa();
  const gravada = await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`chat_in:${numberId}:${pid}`}, 0))`;
    const ja = await ecoConhecido(tx, clientId, numberId, pid);
    if (ja) return { ...ja, nova: false };
    const id = `msg_${randomUUID()}`;
    const criou = await tx.$executeRaw`
      INSERT INTO chat_messages
        (id, conversation_id, client_id, number_id, direction, kind, origin, message_at, provider_message_id,
         sender, text, status)
      VALUES (${id}, ${conv.id}, ${clientId}, ${numberId}, 'OUT', NULL, 'PHONE', ${e.quando}, ${pid},
         'AGENT', '', 'SENT')
      ON CONFLICT (number_id, provider_message_id) WHERE provider_message_id IS NOT NULL AND number_id IS NOT NULL
      DO NOTHING`;
    // Índice único da 1.9-1-e: a mesma (number_id, id) já gravada por outro cliente (chip trocou de dono) não duplica.
    if (!criou) return { eco: "mensagem" as const, id: "", nova: false };
    await marcarSaida(tx, conv.id, e.quando);
    // 2.1c: resposta pelo celular conta como primeira resposta humana
    await marcarRespostaHumana(tx, conv.id, "PHONE", e.quando);
    return { eco: "celular" as const, id, nova: true };
  });

  if (gravada.nova && inboxSseEnabled()) {
    publish({
      id: gravada.id,
      type: "message.new",
      organizationId: e.organizationId,
      clientId,
      data: { conversationId: conv.id, messageId: gravada.id, numberId },
    });
  }
  if (gravada.nova) logger.info({ messageId: gravada.id, conversationId: conv.id }, "Entrada WhatsApp: eco do celular gravado");
  return {
    resultado: "feito",
    eco: gravada.eco,
    conversationId: gravada.nova ? conv.id : undefined,
    messageId: gravada.eco === "fila" || !gravada.id ? undefined : gravada.id,
    gravou: gravada.nova,
  };
}

/** Processador no formato do ciclo (1.6). */
export const processarItemWhatsapp: InboundHandler = async (item) => {
  const r = await processarEntrada(item);
  if (r.resultado === "feito" && r.marca) return { feito: r.marca };
  return r.resultado === "ignorado" && r.motivo ? { ignorado: r.motivo } : r.resultado;
};

/** Registra o processador só com a chave do ciclo ligada e sem trava. Chamado pelo agendador do boot (1.9-boot). */
export function registrarEntradaWhatsapp(
  register: typeof registerInboundHandler = registerInboundHandler,
  prontos: readonly TratamentoEntrada[] = tratamentosProntos(),
): boolean {
  if (!entradaWhatsappPodeRodar(prontos)) return false;
  register("whatsapp", processarItemWhatsapp);
  return true;
}
