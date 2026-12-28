/**
 * IG.dm: leitura e ações da caixa de Direct (as rotas ficam em routes/automationsDirect.routes.ts).
 * Contrato em /srv/gfb-agents/home/reports/IG.dm-desenho.md, seção 4.
 *
 * - Só conversas de conta da lista IG_DM_ACCOUNTS (dmProjecao.contasDaCaixa) e do cliente pedido.
 * - Nenhuma resposta traz token, page id, IGSID nem id externo da conta: o contato sai como @, nome, foto e o
 *   id interno de channel_contacts.
 * - Janela de 24 h calculada aqui (dmRegras.janela); o envio confere de novo antes de chamar a Meta.
 * - Envio da equipe: síncrono, 1 tentativa (POST /{page-id}/messages com o token da Página), idempotente pelo
 *   pedidoId (linha local reservada antes da chamada). Obedece sendAllowed (sends.all, instagram.send e pausa do
 *   cliente); não depende de automations.run (não é automação) nem do descadastro (a tela avisa).
 * - Pausa: channel_contacts.human_takeover_until = PAUSA_ATE_RETOMAR (executor e outbox já seguram);
 *   retomar põe nulo e acorda o que ficou segurado por ela.
 * - Desfazer o PARAR: revokeSuppression (motivo e governance_events; OWNER/ADMIN/SUPER_ADMIN).
 */
import { randomUUID } from "node:crypto";
import { logger } from "../../utils/logger.js";
import { contactHash, revokeSuppression } from "../channels/suppressions.js";
import { sendAllowed } from "../channels/sendAllowed.js";
import { GraphError, graphWrite } from "../organic/organic.graph.js";
import { getPageToken } from "../traffic/traffic.graph.js";
import { classifyIgSendError, SEND_TIMEOUT_MS } from "./instagram.send.js";
import { acordarSeguradas } from "./dmRetomada.js";
import { contasDaCaixa, JANELA_ECO_MS, travarCliente, travarClienteEConversa, type Db, type Tx } from "./dmProjecao.js";
import {
  codificarCursor, decodificarCursor, dmEnvioLigado, janela, maisRecente, PAUSA_ATE_RETOMAR, TEXTO_FORA_DA_JANELA,
  tipoPausa, type DmTipo, type Janela,
} from "./dmRegras.js";

export type Papel = "SUPER_ADMIN" | "OWNER" | "ADMIN" | "GESTOR" | "COLLABORATOR" | "CLIENT";
/** Quem lê, responde, marca lida e pausa (CLIENT fica fora: dado de pessoa, como /api/automations/contacts). */
export const PAPEIS_CAIXA: readonly Papel[] = ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR", "COLLABORATOR"];
/** Quem desfaz o PARAR (regra de revokeSuppression no escopo do cliente). */
export const PAPEIS_DESFAZER: readonly Papel[] = ["SUPER_ADMIN", "OWNER", "ADMIN"];

export interface Contato {
  username: string | null;
  nome: string | null;
  fotoUrl: string | null;
  contatoId: string;
}

type LinhaConv = {
  id: string;
  client_id: string;
  organization_id: string;
  channel_account_id: string;
  page_id: string | null;
  contact_id: string;
  igsid: string;
  username: string | null;
  display_name: string | null;
  profile_pic_url: string | null;
  last_message_at: Date | null;
  last_message_preview: string | null;
  last_message_kind: string | null;
  last_message_direction: string | null;
  conv_inbound: Date | null;
  contact_inbound: Date | null;
  human_takeover_until: Date | null;
  unread_count: number;
};

const contato = (l: LinhaConv): Contato => ({
  username: l.username ? l.username.replace(/^@/, "") : null,
  nome: l.display_name,
  fotoUrl: l.profile_pic_url,
  contatoId: l.contact_id,
});

const janelaDe = (l: LinhaConv, agora: Date): Janela => janela(maisRecente(l.conv_inbound, l.contact_inbound), agora);

async function contasDoCliente(db: Db, clientId: string): Promise<string[]> {
  return (await contasDaCaixa(db)).filter((c) => c.client_id === clientId).map((c) => c.id);
}

async function linhasConversa(db: Db, clientId: string, contas: string[], filtro: { id?: string; cursor?: { t: Date; id: string } | null; limite?: number }): Promise<LinhaConv[]> {
  if (!contas.length) return [];
  const id = filtro.id ?? null;
  const ct = filtro.cursor?.t ?? null;
  const ci = filtro.cursor?.id ?? null;
  return db.$queryRaw<LinhaConv[]>`
    SELECT v.id, v.client_id, v.organization_id, v.channel_account_id, a.page_id, c.id AS contact_id, c.external_id AS igsid,
      c.username, c.display_name, v.profile_pic_url, v.last_message_at, v.last_message_preview, v.last_message_kind,
      v.last_message_direction, v.last_inbound_at AS conv_inbound, c.last_inbound_at AS contact_inbound,
      c.human_takeover_until, v.unread_count
    FROM ig_dm_conversations v
    JOIN channel_contacts c ON c.id = v.channel_contact_id
    JOIN channel_accounts a ON a.id = v.channel_account_id
    WHERE v.client_id = ${clientId} AND v.channel_account_id = ANY(${contas}::text[])
      AND (${id}::text IS NULL OR v.id = ${id}::text)
      AND (${ct}::timestamptz IS NULL OR (COALESCE(v.last_message_at, v.created_at), v.id) < (${ct}::timestamptz, ${ci}::text))
    ORDER BY COALESCE(v.last_message_at, v.created_at) DESC, v.id DESC
    LIMIT ${filtro.limite ?? 1}`;
}

/** Conversa do cliente em conta liberada, ou null (vira 404). */
export async function acharConversa(db: Db, clientId: string, convId: string): Promise<LinhaConv | null> {
  const [l] = await linhasConversa(db, clientId, await contasDoCliente(db, clientId), { id: convId });
  return l ?? null;
}

// ---------------------------------------------------------------- status
export async function statusCaixa(db: Db, clientId: string) {
  const contas = (await contasDaCaixa(db)).filter((c) => c.client_id === clientId);
  if (!contas.length) return { ligada: false, envioLigado: false, contas: [] as unknown[] };
  const sync = await db.$queryRaw<Array<{ channel_account_id: string; account_username: string | null; last_poll_at: Date | null; last_error: string | null; last_ok_at: Date | null }>>`
    SELECT channel_account_id, account_username, last_poll_at, last_ok_at, last_error FROM ig_dm_sync
    WHERE channel_account_id = ANY(${contas.map((c) => c.id)}::text[])`;
  const porConta = new Map(sync.map((s) => [s.channel_account_id, s]));
  return {
    ligada: true,
    envioLigado: dmEnvioLigado(),
    contas: contas.map((c) => {
      const s = porConta.get(c.id);
      return {
        id: c.id,
        username: s?.account_username ?? "",
        ultimaBusca: s?.last_poll_at?.toISOString() ?? null,
        ultimaBuscaOk: s?.last_poll_at ? s.last_error === null : null,
      };
    }),
  };
}

// ---------------------------------------------------------------- opt-out e pausa
type Supressao = { id: string; created_at: Date; origin: string; scope: string } | null;

async function supressaoAtiva(db: Db, l: Pick<LinhaConv, "client_id" | "organization_id" | "igsid">): Promise<Supressao> {
  let hash: string;
  try {
    hash = contactHash("instagram", l.igsid);
  } catch {
    return null; // sem APP_ENCRYPTION_KEY não há como ler (o envio da automação falha fechado no outbox)
  }
  const [s] = await db.$queryRaw<Array<{ id: string; created_at: Date; origin: string; scope: string }>>`
    SELECT id, created_at, origin, scope FROM contact_suppressions
    WHERE channel = 'instagram' AND contact_hash = ${hash} AND revoked_at IS NULL AND state IN ('pending_review', 'confirmed')
      AND ((scope = 'client' AND client_id = ${l.client_id}) OR (scope = 'organization' AND organization_id = ${l.organization_id}))
    ORDER BY (scope = 'client') DESC, created_at ASC LIMIT 1`;
  return s ?? null;
}

async function igsidsSuprimidos(db: Db, clientId: string, orgId: string, igsids: string[]): Promise<Set<string>> {
  if (!igsids.length) return new Set();
  let porHash: Map<string, string>;
  try {
    porHash = new Map(igsids.map((k) => [contactHash("instagram", k), k]));
  } catch {
    return new Set();
  }
  const rows = await db.$queryRaw<Array<{ contact_hash: string }>>`
    SELECT DISTINCT contact_hash FROM contact_suppressions
    WHERE channel = 'instagram' AND contact_hash = ANY(${[...porHash.keys()]}::text[]) AND revoked_at IS NULL
      AND state IN ('pending_review', 'confirmed')
      AND ((scope = 'client' AND client_id = ${clientId}) OR (scope = 'organization' AND organization_id = ${orgId}))`;
  return new Set(rows.map((r) => porHash.get(r.contact_hash)!).filter(Boolean));
}

export async function automacoesDe(db: Db, l: LinhaConv, papel: Papel, agora: Date) {
  const s = await supressaoAtiva(db, l);
  const tipo = tipoPausa(l.human_takeover_until, agora);
  const podeDesfazer = PAPEIS_DESFAZER.includes(papel) && !(s?.scope === "organization" && papel === "ADMIN");
  return {
    optOut: s ? { ativo: true as const, desde: s.created_at.toISOString(), origem: s.origin, podeDesfazer } : { ativo: false as const },
    pausa: {
      ativa: tipo !== null,
      ate: tipo === "atendente" ? l.human_takeover_until!.toISOString() : null,
      tipo,
      podeAlterar: PAPEIS_CAIXA.includes(papel),
    },
  };
}

// ---------------------------------------------------------------- lista
export const LIMITE_LISTA_PADRAO = 30;
export const LIMITE_LISTA_MAX = 100;

export async function listarConversas(db: Db, a: { clientId: string; cursor: string | null; limite: number; agora: Date }) {
  const cursor = a.cursor ? decodificarCursor(a.cursor) : null;
  if (a.cursor && !cursor) return { erro: "CURSOR_INVALIDO" as const };
  const contas = await contasDoCliente(db, a.clientId);
  const linhas = await linhasConversa(db, a.clientId, contas, { cursor, limite: a.limite + 1 });
  const pagina = linhas.slice(0, a.limite);
  const supr = pagina.length ? await igsidsSuprimidos(db, a.clientId, pagina[0].organization_id, pagina.map((l) => l.igsid)) : new Set<string>();
  const ultima = pagina.at(-1);
  return {
    conversas: pagina.map((l) => ({
      id: l.id,
      contaId: l.channel_account_id,
      contato: contato(l),
      ultimaMensagem: l.last_message_at
        ? { texto: l.last_message_preview, tipo: (l.last_message_kind ?? "texto") as DmTipo, direcao: (l.last_message_direction ?? "in") as "in" | "out", em: l.last_message_at.toISOString() }
        : null,
      naoLidas: l.unread_count,
      janela: janelaDe(l, a.agora),
      automacoes: { optOut: supr.has(l.igsid), pausadas: tipoPausa(l.human_takeover_until, a.agora) !== null },
    })),
    proximoCursor: linhas.length > a.limite && ultima ? codificarCursor(ultima.last_message_at ?? new Date(0), ultima.id) : null,
  };
}

// ---------------------------------------------------------------- cabeçalho
function motivoEnvio(j: Janela): string | null {
  if (!dmEnvioLigado()) return "Envio desligado";
  if (!j.aberta) return TEXTO_FORA_DA_JANELA;
  return null;
}

export async function cabecalho(db: Db, l: LinhaConv, papel: Papel, agora: Date) {
  const j = janelaDe(l, agora);
  let motivo = motivoEnvio(j);
  if (!motivo) {
    const v = await sendAllowed({ channel: "instagram", clientId: l.client_id });
    if (!v.ok) motivo = "Envios do Instagram pausados pela agência";
  }
  return {
    id: l.id,
    contato: contato(l),
    janela: { ...j, motivo: j.aberta ? null : TEXTO_FORA_DA_JANELA },
    automacoes: await automacoesDe(db, l, papel, agora),
    podeEnviar: motivo === null,
    motivoNaoEnvia: motivo,
  };
}

// ---------------------------------------------------------------- mensagens
type LinhaMsg = {
  id: string; direction: string; origin: string; kind: string; text: string | null; story_id: string | null; story_url: string | null;
  attachment_type: string | null; attachment_url: string | null; status: string; error_reason: string | null;
  sender_name: string | null; provider_at: Date; updated_at: Date; deleted_at: Date | null;
};

export function mensagemJson(m: LinhaMsg) {
  const apagada = m.deleted_at !== null;
  return {
    id: m.id,
    direcao: m.direction as "in" | "out",
    origem: m.origin,
    tipo: m.kind as DmTipo,
    texto: apagada ? null : m.text,
    story: m.story_id || m.story_url ? { id: m.story_id ?? "", miniaturaUrl: m.story_url } : null,
    anexo: m.attachment_type ? { tipo: m.attachment_type, url: m.attachment_url } : null,
    status: m.status,
    erro: m.error_reason,
    enviadaPor: m.origin === "equipe" ? { nome: m.sender_name ?? "Equipe" } : null,
    em: m.provider_at.toISOString(),
  };
}

export const LIMITE_MSG_PADRAO = 50;
export const LIMITE_MSG_MAX = 100;

export async function lerMensagens(db: Db, convId: string, a: { antes: string | null; depois: string | null; limite: number }) {
  const antes = a.antes ? decodificarCursor(a.antes) : null;
  const depois = a.depois ? decodificarCursor(a.depois) : null;
  if ((a.antes && !antes) || (a.depois && !depois)) return { erro: "CURSOR_INVALIDO" as const };
  let linhas: LinhaMsg[];
  if (depois) {
    linhas = await db.$queryRaw<LinhaMsg[]>`
      SELECT m.id, m.direction, m.origin, m.kind, m.text, m.story_id, m.story_url, m.attachment_type, m.attachment_url, m.status,
        m.error_reason, u.name AS sender_name, m.provider_at, m.updated_at, m.deleted_at
      FROM ig_dm_messages m LEFT JOIN users u ON u.id = m.sent_by_user_id
      WHERE m.conversation_id = ${convId} AND (m.updated_at, m.id) > (${depois.t}::timestamptz, ${depois.id}::text)
      ORDER BY m.updated_at, m.id LIMIT ${a.limite}`;
    const ult = linhas.at(-1);
    return {
      mensagens: [...linhas].sort((x, y) => x.provider_at.getTime() - y.provider_at.getTime() || x.id.localeCompare(y.id)).map(mensagemJson),
      cursorAntes: null,
      cursorDepois: ult ? codificarCursor(ult.updated_at, ult.id) : a.depois,
    };
  }
  const at = antes?.t ?? null;
  const ai = antes?.id ?? null;
  linhas = await db.$queryRaw<LinhaMsg[]>`
    SELECT m.id, m.direction, m.origin, m.kind, m.text, m.story_id, m.story_url, m.attachment_type, m.attachment_url, m.status,
      m.error_reason, u.name AS sender_name, m.provider_at, m.updated_at, m.deleted_at
    FROM ig_dm_messages m LEFT JOIN users u ON u.id = m.sent_by_user_id
    WHERE m.conversation_id = ${convId} AND (${at}::timestamptz IS NULL OR (m.provider_at, m.id) < (${at}::timestamptz, ${ai}::text))
    ORDER BY m.provider_at DESC, m.id DESC LIMIT ${a.limite}`;
  linhas.reverse();
  const primeira = linhas[0];
  let cursorDepois: string | null = null;
  if (!antes) {
    const [mx] = await db.$queryRaw<Array<{ id: string; updated_at: Date }>>`
      SELECT id, updated_at FROM ig_dm_messages WHERE conversation_id = ${convId} ORDER BY updated_at DESC, id DESC LIMIT 1`;
    cursorDepois = mx ? codificarCursor(mx.updated_at, mx.id) : codificarCursor(new Date(0), "");
  }
  return {
    mensagens: linhas.map(mensagemJson),
    cursorAntes: primeira && linhas.length === a.limite ? codificarCursor(primeira.provider_at, primeira.id) : null,
    cursorDepois,
  };
}

async function umaMensagem(db: Db, id: string) {
  const [m] = await db.$queryRaw<LinhaMsg[]>`
    SELECT m.id, m.direction, m.origin, m.kind, m.text, m.story_id, m.story_url, m.attachment_type, m.attachment_url, m.status,
      m.error_reason, u.name AS sender_name, m.provider_at, m.updated_at, m.deleted_at
    FROM ig_dm_messages m LEFT JOIN users u ON u.id = m.sent_by_user_id WHERE m.id = ${id}`;
  return m ? mensagemJson(m) : null;
}

// ---------------------------------------------------------------- envio
export interface DepsEnvio {
  getPageToken: (clientId: string, pageId: string) => Promise<string>;
  /** POST /{page-id}/messages; devolve o message_id (mid). */
  enviar: (p: { pageId: string; token: string; recipientId: string; texto: string }) => Promise<string>;
  sendAllowed: typeof sendAllowed;
  agora: () => Date;
}

const SAFE_ID = /^[A-Za-z0-9_.-]{1,128}$/;

export const depsEnvioPadrao = (): DepsEnvio => ({
  getPageToken: (c, p) => getPageToken(c, p),
  enviar: async ({ pageId, token, recipientId, texto }) => {
    if (!SAFE_ID.test(pageId) || !/^\d{1,30}$/.test(recipientId)) throw new GraphError("Destinatário inválido para envio", "other", 100, undefined, { httpStatus: 400 });
    const r = await graphWrite<{ message_id?: unknown }>("dm", `${pageId}/messages`, token,
      { recipient: { id: recipientId }, message: { text: texto } },
      { singleAttempt: true, skipGlobalThrottle: true, jsonBody: true, timeoutMs: SEND_TIMEOUT_MS });
    const mid = typeof r?.message_id === "string" ? r.message_id.trim() : "";
    if (!mid) throw new GraphError("Resposta da Meta sem message_id", "other", undefined, undefined, { httpStatus: 200 });
    return mid;
  },
  sendAllowed,
  agora: () => new Date(),
});

export type ResultadoEnvio =
  | { http: 200 | 201 | 202; mensagem: ReturnType<typeof mensagemJson> }
  | { http: 404 | 409 | 502; code: string; error: string; mensagem?: ReturnType<typeof mensagemJson> };

/** Texto fixo por classe de erro da Meta (nunca a mensagem crua). */
export function textoErroMeta(acao: string): string {
  switch (acao) {
    case "JANELA_FECHADA": return TEXTO_FORA_DA_JANELA;
    case "PESSOA_INDISPONIVEL": return "A pessoa não pode receber mensagens agora.";
    case "ESPERA": return "Limite de envios da Meta. Tente de novo em alguns minutos.";
    case "TOKEN": return "A conexão com o Instagram precisa ser refeita.";
    case "PERMISSAO": return "Falta permissão da Meta para responder.";
    default: return "A Meta recusou o envio.";
  }
}

export async function enviarMensagem(db: Db, l: LinhaConv, a: { texto: string; pedidoId: string; userId: string }, deps: DepsEnvio): Promise<ResultadoEnvio> {
  const agora = deps.agora();
  const [ja] = await db.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM ig_dm_messages WHERE conversation_id = ${l.id} AND client_request_id = ${a.pedidoId}`;
  if (ja) {
    const m = await umaMensagem(db, ja.id);
    if (m) return { http: 200, mensagem: m };
  }
  if (!dmEnvioLigado()) return { http: 409, code: "ENVIO_DESLIGADO", error: "Envio desligado" };
  if (!janelaDe(l, agora).aberta) return { http: 409, code: "JANELA_FECHADA", error: TEXTO_FORA_DA_JANELA };
  const v = await deps.sendAllowed({ channel: "instagram", clientId: l.client_id });
  if (!v.ok) return { http: 409, code: "ENVIOS_PAUSADOS", error: "Envios do Instagram pausados pela agência" };
  if (!l.page_id) return { http: 502, code: "META_RECUSOU", error: "A conexão com o Instagram precisa ser refeita." };

  // Reserva a linha antes de chamar a Meta: duplo clique com o mesmo pedidoId cai no ON CONFLICT.
  const id = `igm_${randomUUID()}`;
  // Cliente -> conversa -> mensagem (ordem canônica); conversa apagada no meio: nada reservado.
  const n = await db.$transaction(async (tx) => {
    if (!(await travarClienteEConversa(tx, l.client_id, l.id))) return -1;
    return tx.$executeRaw`
      INSERT INTO ig_dm_messages (id, conversation_id, client_id, channel_account_id, mid, direction, origin, kind, text, status,
        sent_by_user_id, client_request_id, via, provider_at, created_at, updated_at)
      VALUES (${id}, ${l.id}, ${l.client_id}, ${l.channel_account_id}, ${`local:${id}`}, 'out', 'equipe', 'texto', ${a.texto},
        'nao_confirmada', ${a.userId}, ${a.pedidoId}, 'envio', ${agora}, ${agora}, ${agora})
      ON CONFLICT (conversation_id, client_request_id) DO NOTHING`;
  });
  if (n === -1) return { http: 404, code: "NOT_FOUND", error: "Conversa não encontrada" };
  if (n === 0) {
    const [outro] = await db.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM ig_dm_messages WHERE conversation_id = ${l.id} AND client_request_id = ${a.pedidoId}`;
    const m = outro ? await umaMensagem(db, outro.id) : null;
    if (!m) return { http: 404, code: "NOT_FOUND", error: "Conversa não encontrada" };
    return { http: 200, mensagem: m };
  }

  let mid: string;
  try {
    const token = await deps.getPageToken(l.client_id, l.page_id);
    // A janela pode fechar enquanto o freio, a reserva e o token andam: confere de novo com o relógio de agora.
    if (!janelaDe(l, deps.agora()).aberta) {
      await db.$executeRaw`
        UPDATE ig_dm_messages SET status = 'falhou', error_reason = ${TEXTO_FORA_DA_JANELA}, updated_at = ${deps.agora()}
        WHERE id = ${id} AND status = 'nao_confirmada'`;
      return estadoAtual(db, id, { http: 409, code: "JANELA_FECHADA", error: TEXTO_FORA_DA_JANELA });
    }
    mid = await deps.enviar({ pageId: l.page_id, token, recipientId: l.igsid, texto: a.texto });
  } catch (err) {
    const e = err instanceof GraphError ? err : null;
    const c = e
      ? classifyIgSendError(e.code, e.subcode, e.message, e.httpStatus)
      : { acao: /token|Página/i.test(String((err as Error)?.message ?? "")) ? "TOKEN" : "OUTRO", motivo: "erro no envio" };
    if (c.acao === "AMBIGUO") {
      await db.$transaction(async (tx) => {
        if (!(await travarClienteEConversa(tx, l.client_id, l.id))) return;
        const n = await tx.$executeRaw`
          UPDATE ig_dm_messages SET error_reason = ${TEXTO_AMBIGUO}, updated_at = ${deps.agora()}
          WHERE id = ${id} AND status = 'nao_confirmada'`;
        if (n) await juntarEcoAnterior(tx, l, id, a.texto, agora, deps.agora());
      });
      await ultimaSaida(db, l.id, a.texto, agora);
      return estadoAtual(db, id, null);
    }
    const texto = textoErroMeta(c.acao);
    await db.$executeRaw`
      UPDATE ig_dm_messages SET status = 'falhou', error_reason = ${texto}, updated_at = ${deps.agora()}
      WHERE id = ${id} AND status = 'nao_confirmada'`;
    if (c.acao === "JANELA_FECHADA") return estadoAtual(db, id, { http: 409, code: "JANELA_FECHADA", error: texto });
    return estadoAtual(db, id, { http: 502, code: "META_RECUSOU", error: texto });
  }

  await confirmarEnvio(db, l, id, mid, deps.agora());
  await ultimaSaida(db, l.id, a.texto, agora);
  return estadoAtual(db, id, null);
}

const TEXTO_AMBIGUO = "Envio não confirmado; confira no Instagram";

/**
 * Resposta da Meta com o mid, sob a mesma trava da conversa que gravarDm usa (eco e confirmação em fila):
 * - eco que chegou antes (origem instagram/automacao, mesmo mid): sai, e a nossa linha fica com o mid;
 * - mid já numa outra linha da equipe (um eco casou pelo texto com um envio que tinha esgotado o tempo): aquela
 *   linha volta a "não confirmada" com o mid local dela; nenhuma linha da equipe é apagada (cada uma guarda o
 *   pedidoId do seu envio);
 * - nossa linha só muda se ainda estiver não confirmada (nunca sobrescreve o que já foi confirmado).
 */
async function confirmarEnvio(db: Db, l: LinhaConv, id: string, mid: string, agora: Date): Promise<void> {
  await db.$transaction(async (tx) => {
    // Cliente -> conversa -> mensagens, como gravarDm e a LGPD (apagarCaixaDm). Conversa apagada (ERASE): nada a
    // confirmar; estadoAtual responde 404 sem erro, mesmo com a Meta tendo aceitado.
    if (!(await travarClienteEConversa(tx, l.client_id, l.id))) return;
    const [nossa] = await tx.$queryRaw<Array<{ mid: string; status: string }>>`
      SELECT mid, status FROM ig_dm_messages WHERE id = ${id} FOR UPDATE`;
    if (!nossa || nossa.mid === mid || nossa.status !== "nao_confirmada") return;
    const outras = await tx.$queryRaw<Array<{ id: string; origin: string }>>`
      SELECT id, origin FROM ig_dm_messages WHERE channel_account_id = ${l.channel_account_id} AND mid = ${mid} AND id <> ${id} FOR UPDATE`;
    for (const o of outras) {
      if (o.origin === "equipe") {
        await tx.$executeRaw`
          UPDATE ig_dm_messages SET mid = ${`local:${o.id}`}, status = 'nao_confirmada', error_reason = ${TEXTO_AMBIGUO}, updated_at = ${agora}
          WHERE id = ${o.id}`;
      } else {
        await tx.$executeRaw`DELETE FROM ig_dm_messages WHERE id = ${o.id} AND origin <> 'equipe'`;
      }
    }
    await tx.$executeRaw`
      UPDATE ig_dm_messages SET mid = ${mid}, status = 'enviada', error_reason = NULL, updated_at = ${agora}
      WHERE id = ${id} AND status = 'nao_confirmada'`;
  });
}

/**
 * Tempo esgotado depois do eco: o eco já virou uma linha própria (origem instagram) enquanto o envio estava em voo.
 * Junta a mais antiga com o mesmo texto, perto da reserva e sem dono, na nossa linha (que fica enviada com o mid).
 */
async function juntarEcoAnterior(tx: Tx, l: LinhaConv, id: string, texto: string, reservadaEm: Date, agora: Date): Promise<void> {
  const [eco] = await tx.$queryRaw<Array<{ id: string; mid: string; provider_at: Date }>>`
    SELECT id, mid, provider_at FROM ig_dm_messages
    WHERE conversation_id = ${l.id} AND direction = 'out' AND origin = 'instagram' AND text IS NOT DISTINCT FROM ${texto}
      AND provider_at >= ${new Date(reservadaEm.getTime() - JANELA_ECO_MS)} AND provider_at <= ${new Date(reservadaEm.getTime() + JANELA_ECO_MS)}
    ORDER BY provider_at LIMIT 1 FOR UPDATE`;
  if (!eco) return;
  await tx.$executeRaw`DELETE FROM ig_dm_messages WHERE id = ${eco.id} AND origin = 'instagram'`;
  await tx.$executeRaw`
    UPDATE ig_dm_messages SET mid = ${eco.mid}, status = 'enviada', error_reason = NULL, provider_at = ${eco.provider_at}, updated_at = ${agora}
    WHERE id = ${id} AND status = 'nao_confirmada'`;
}

/** Estado atual da reserva (nunca TypeError): a linha some só se a conversa foi apagada (LGPD) no meio do envio. */
async function estadoAtual(db: Db, id: string, erro: { http: 409 | 502; code: string; error: string } | null): Promise<ResultadoEnvio> {
  const mensagem = await umaMensagem(db, id);
  if (!mensagem) return { http: 404, code: "NOT_FOUND", error: "Conversa não encontrada" };
  // O eco pode já ter fechado a linha (enviada): vale o estado, não o erro da chamada.
  if (mensagem.status === "enviada") return { http: 201, mensagem };
  if (erro) return { ...erro, mensagem };
  if (mensagem.status === "falhou") return { http: 502, code: "META_RECUSOU", error: mensagem.erro ?? "A Meta recusou o envio.", mensagem };
  return { http: 202, mensagem };
}

async function ultimaSaida(db: Db, convId: string, texto: string, em: Date): Promise<void> {
  await db.$executeRaw`
    UPDATE ig_dm_conversations SET last_message_at = ${em}, last_message_preview = ${Array.from(texto.replace(/\s+/g, " ")).slice(0, 140).join("")},
      last_message_kind = 'texto', last_message_direction = 'out', updated_at = ${em}
    WHERE id = ${convId} AND (last_message_at IS NULL OR last_message_at <= ${em})`;
}

// ---------------------------------------------------------------- lida, pausa, desfazer
/**
 * Lida até a última mensagem recebida já gravada (hora da Meta, não o relógio do servidor), sob a trava da conversa.
 * Mensagem gravada depois (busca atrasada com hora anterior à leitura, ou webhook em corrida) continua não lida
 * se a hora dela for maior que a da última lida.
 */
export async function marcarLida(db: Db, l: { id: string; client_id: string }, agora: Date): Promise<{ naoLidas: number }> {
  const convId = l.id;
  return db.$transaction(async (tx) => {
    if (!(await travarClienteEConversa(tx, l.client_id, convId))) return { naoLidas: 0 };
    const [r] = await tx.$queryRaw<Array<{ n: number }>>`
      WITH ultima AS (SELECT max(provider_at) AS t FROM ig_dm_messages WHERE conversation_id = ${convId} AND direction = 'in')
      UPDATE ig_dm_conversations v SET
        last_read_at = CASE WHEN u.t IS NULL THEN v.last_read_at ELSE GREATEST(COALESCE(v.last_read_at, u.t), u.t) END,
        unread_count = 0, updated_at = ${agora}
      FROM ultima u WHERE v.id = ${convId}
      RETURNING v.unread_count AS n`;
    return { naoLidas: r?.n ?? 0 };
  });
}

export async function definirPausa(db: Db, l: LinhaConv, pausar: boolean, agora: Date): Promise<void> {
  // Pausar: cliente -> contato (só o contato; o executor e a fila leem human_takeover_until ao alugar).
  if (pausar) {
    await db.$transaction(async (tx) => {
      await travarCliente(tx, l.client_id);
      await tx.$executeRaw`UPDATE channel_contacts SET human_takeover_until = ${PAUSA_ATE_RETOMAR}, updated_at = ${agora} WHERE id = ${l.contact_id}`;
    });
    return;
  }
  // Retomar em duas transações, nunca contato e execução juntos: o PARAR/webhook/gatilho travam contato -> execuções
  // e o ERASE do titular trava execuções -> contato; nenhuma ordem única serve aos dois.
  // 1) Cliente e contato: a retomada vale a partir deste commit.
  await db.$transaction(async (tx) => {
    await travarCliente(tx, l.client_id);
    await tx.$executeRaw`UPDATE channel_contacts SET human_takeover_until = NULL, updated_at = ${agora} WHERE id = ${l.contact_id}`;
  });
  // 2) Depois do commit, sem tocar no contato: antecipa o que a pausa segurou, uma linha por comando, em ordem de id
  // (dmRetomada.ts: lock_timeout de 3 s, 2 tentativas, nunca pula). O executor e a fila releem human_takeover_until
  // ao alugar, então antecipar a data basta. Se algo falhar, a retomada continua valendo (rota responde 200) e a
  // rede de segurança no ciclo do executor e da fila acorda o resto.
  try {
    const r = await acordarSeguradas(db, l.contact_id, agora);
    if (r.falhas) logger.warn({ tipo: "instagram_dm_retomar_acordar_pendente", conversa: l.id, falhas: r.falhas }, "Caixa de Direct: retomada com linhas para a rede de segurança");
  } catch (err) {
    logger.warn({ tipo: "instagram_dm_retomar_acordar_falhou", conversa: l.id, err: (err as Error)?.message }, "Caixa de Direct: retomada sem acordar as execuções");
  }
}

export async function desfazerOptOut(db: Db, l: LinhaConv, a: { userId: string; papel: Papel; motivo: string; agora: Date }) {
  const s = await supressaoAtiva(db, l);
  if (!s) return { ok: false as const, http: 409, code: "SEM_OPTOUT", error: "Este contato não pediu para parar." };
  const r = await revokeSuppression(db, {
    target: { by: "id", suppressionId: s.id, organizationId: l.organization_id, channel: "instagram" },
    actorUserId: a.userId,
    actorRole: a.papel as "OWNER" | "ADMIN" | "SUPER_ADMIN",
    reason: a.motivo,
    now: a.agora,
  });
  if (r.status === "forbidden_org_scope") return { ok: false as const, http: 403, code: "FORBIDDEN_ROLE", error: "Só o dono da agência desfaz este pedido." };
  if (r.status === "not_found") return { ok: false as const, http: 409, code: "SEM_OPTOUT", error: "Este contato não pediu para parar." };
  return { ok: true as const };
}

export type { LinhaConv };
