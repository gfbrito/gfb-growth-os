/**
 * IG.dm: projeção da entrada do Instagram na caixa de Direct (ig_dm_conversations / ig_dm_messages).
 *
 * Fontes: itens `message`/`echo` gravados pelo webhook (lidos no corpo do evento, enquanto ele existe) e os
 * eventos montados pela busca periódica (dmBusca.ts). Deduplica pelo mid: UNIQUE (channel_account_id, mid).
 * Só conta da lista IG_DM_ACCOUNTS, ativa, do cliente (scope CLIENT) e do app instagram; com a caixa desligada
 * não grava nada. Não muda o estado dos inbound_items (o motor continua dono deles).
 * Eco: o envio da equipe já gravou a linha com o mid; o eco de envio "não confirmado" fecha a linha local
 * (mesmo texto, até 2 min); o eco de linha da fila da automação vira origem `automacao`; o resto, `instagram`.
 * Só SQL cru: o cliente Prisma gerado é compartilhado. Log só com ids e contagens.
 */
import { randomUUID } from "node:crypto";
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { acharMessaging } from "./instagram.webhook.js";
import { contasLiberadas, dmCaixaLigada, lerDm, previa, retencaoDias, type DmLida } from "./dmRegras.js";

export type Db = typeof prisma;
export type Tx = Parameters<Parameters<Db["$transaction"]>[0]>[0];
type Sql = Pick<Tx, "$queryRaw" | "$executeRaw">;

/**
 * Ordem canônica das travas (a mesma de eraseClientData/offboarding em crm/privacy.service.ts): cliente
 * (FOR KEY SHARE aqui; a exclusão do cliente segura FOR UPDATE), contato, conversa (FOR UPDATE), mensagens.
 * Toda transação da caixa que grava começa por esta função antes de tocar em contato, conversa ou mensagem.
 */
export async function travarCliente(tx: Sql, clientId: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 FROM clients WHERE id = ${clientId} FOR KEY SHARE`;
}

/** Cliente e depois a conversa (FOR UPDATE). Devolve se a conversa ainda existe. */
export async function travarClienteEConversa(tx: Sql, clientId: string, convId: string): Promise<boolean> {
  await travarCliente(tx, clientId);
  const [c] = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM ig_dm_conversations WHERE id = ${convId} FOR UPDATE`;
  return !!c;
}

/** Eco do envio sem confirmação fecha a linha local se chegar até este tempo depois. */
export const JANELA_ECO_MS = 2 * 60_000;

export interface ContaDm {
  id: string;
  external_id: string;
  client_id: string;
  organization_id: string;
  page_id: string | null;
}

/** Contas liberadas (lista + ativa + CLIENT + app instagram). `ids` restringe a busca. */
export async function contasDaCaixa(db: Sql, ids?: string[]): Promise<ContaDm[]> {
  const lista = [...contasLiberadas()].filter((id) => !ids || ids.includes(id));
  if (!lista.length) return [];
  return db.$queryRaw<ContaDm[]>`
    SELECT id, external_id, client_id, organization_id, page_id FROM channel_accounts
    WHERE id = ANY(${lista}::text[]) AND channel = 'instagram' AND status = 'active' AND scope = 'CLIENT'
      AND meta_app_key = 'instagram' AND client_id IS NOT NULL`;
}

export interface ResultadoProjecao {
  novas: number;
  repetidas: number;
  ignoradas: number;
}

const zero = (): ResultadoProjecao => ({ novas: 0, repetidas: 0, ignoradas: 0 });

/** Contato, conversa e mensagem numa transação. Devolve se a mensagem é nova. */
export async function gravarDm(db: Db, conta: ContaDm, d: DmLida, via: "webhook" | "poll" | "envio", agora: Date = new Date()): Promise<boolean> {
  return db.$transaction(async (tx) => {
    await travarCliente(tx, conta.client_id);
    await tx.$executeRaw`
      INSERT INTO channel_contacts (id, channel_account_id, client_id, organization_id, channel, external_id, created_at, updated_at)
      VALUES (${`cc_${randomUUID()}`}, ${conta.id}, ${conta.client_id}, ${conta.organization_id}, 'instagram', ${d.contato}, ${agora}, ${agora})
      ON CONFLICT (channel_account_id, external_id) DO NOTHING`;
    const [ct] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM channel_contacts WHERE channel_account_id = ${conta.id} AND external_id = ${d.contato}`;
    // A hora da pessoa nunca fica no futuro (relógio do provedor adiantado não abre a janela).
    const horaPessoa = d.em.getTime() > agora.getTime() ? agora : d.em;
    if (d.direcao === "in") {
      await tx.$executeRaw`
        UPDATE channel_contacts SET last_inbound_at = GREATEST(last_inbound_at, ${horaPessoa}), updated_at = ${agora}
        WHERE id = ${ct.id}`;
    }
    await tx.$executeRaw`
      INSERT INTO ig_dm_conversations (id, organization_id, client_id, channel_account_id, channel_contact_id, created_at, updated_at)
      VALUES (${`igc_${randomUUID()}`}, ${conta.organization_id}, ${conta.client_id}, ${conta.id}, ${ct.id}, ${agora}, ${agora})
      ON CONFLICT (channel_contact_id) DO NOTHING`;
    const [conv] = await tx.$queryRaw<Array<{ id: string; last_read_at: Date | null }>>`
      SELECT id, last_read_at FROM ig_dm_conversations WHERE channel_contact_id = ${ct.id} FOR UPDATE`;

    const [ja] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM ig_dm_messages WHERE channel_account_id = ${conta.id} AND mid = ${d.mid}`;
    if (ja) return false;

    let origem: "contato" | "automacao" | "instagram" = "contato";
    if (d.direcao === "out") {
      // Envio da equipe que terminou sem confirmação (tempo esgotado: error_reason preenchido, mid ainda local):
      // o eco com o mesmo texto fecha essa linha. Envio ainda em voo (error_reason nulo) nunca casa pelo texto:
      // a resposta da Meta traz o mid e a confirmação (sob a mesma trava da conversa) junta o eco pelo mid.
      const [local] = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM ig_dm_messages
        WHERE conversation_id = ${conv.id} AND direction = 'out' AND origin = 'equipe' AND status = 'nao_confirmada'
          AND error_reason IS NOT NULL AND mid LIKE 'local:%' AND text IS NOT DISTINCT FROM ${d.texto}
          AND created_at >= ${new Date(d.em.getTime() - JANELA_ECO_MS)} AND created_at <= ${new Date(d.em.getTime() + JANELA_ECO_MS)}
        ORDER BY created_at LIMIT 1 FOR UPDATE`;
      if (local) {
        await tx.$executeRaw`
          UPDATE ig_dm_messages SET mid = ${d.mid}, status = 'enviada', error_reason = NULL, provider_at = ${d.em}, updated_at = ${agora}
          WHERE id = ${local.id} AND status = 'nao_confirmada'`;
        return false;
      }
      const [daFila] = await tx.$queryRaw<Array<{ ok: number }>>`
        SELECT 1 AS ok FROM instagram_outbox WHERE channel_account_id = ${conta.id} AND provider_message_id = ${d.mid} LIMIT 1`;
      origem = daFila ? "automacao" : "instagram";
    }

    const n = await tx.$executeRaw`
      INSERT INTO ig_dm_messages (id, conversation_id, client_id, channel_account_id, mid, direction, origin, kind, text,
        story_id, story_url, attachment_type, attachment_url, status, via, provider_at, deleted_at, created_at, updated_at)
      VALUES (${`igm_${randomUUID()}`}, ${conv.id}, ${conta.client_id}, ${conta.id}, ${d.mid}, ${d.direcao}, ${origem}, ${d.tipo},
        ${d.texto}, ${d.storyId}, ${d.storyUrl}, ${d.anexoTipo}, ${d.anexoUrl}, ${d.direcao === "in" ? "recebida" : "enviada"},
        ${via}, ${d.em}, ${d.apagada ? agora : null}, ${agora}, ${agora})
      ON CONFLICT (channel_account_id, mid) DO NOTHING`;
    if (n === 0) return false;

    const naoLida = d.direcao === "in" && (!conv.last_read_at || d.em.getTime() > conv.last_read_at.getTime());
    await tx.$executeRaw`
      UPDATE ig_dm_conversations SET
        last_message_at = CASE WHEN last_message_at IS NULL OR last_message_at <= ${d.em} THEN ${d.em} ELSE last_message_at END,
        last_message_preview = CASE WHEN last_message_at IS NULL OR last_message_at <= ${d.em} THEN ${previa(d.tipo, d.texto)} ELSE last_message_preview END,
        last_message_kind = CASE WHEN last_message_at IS NULL OR last_message_at <= ${d.em} THEN ${d.tipo} ELSE last_message_kind END,
        last_message_direction = CASE WHEN last_message_at IS NULL OR last_message_at <= ${d.em} THEN ${d.direcao} ELSE last_message_direction END,
        last_inbound_at = CASE WHEN ${d.direcao} = 'in' THEN GREATEST(last_inbound_at, ${horaPessoa}) ELSE last_inbound_at END,
        unread_count = unread_count + ${naoLida ? 1 : 0},
        updated_at = ${agora}
      WHERE id = ${conv.id}`;
    return true;
  });
}

/** Eventos de messaging (formato do webhook) de uma conta já liberada. */
export async function projetarEventos(db: Db, conta: ContaDm, eventos: unknown[], via: "webhook" | "poll", agora: Date = new Date()): Promise<ResultadoProjecao> {
  const r = zero();
  for (const ev of eventos) {
    const d = lerDm(conta.external_id, ev, agora);
    if (!d) {
      r.ignoradas++;
      continue;
    }
    if (await gravarDm(db, conta, d, via, agora)) r.novas++;
    else r.repetidas++;
  }
  return r;
}

type LinhaItem = { id: bigint; channel_account_id: string; external_account_id: string; dedupe_key: string; via: string; created_at: Date; body: unknown };

/** Itens de inbound_items (message/echo) das contas liberadas, lidos no corpo do evento. */
export async function projetarItens(db: Db, ids: bigint[], agora: Date = new Date()): Promise<ResultadoProjecao> {
  const r = zero();
  if (!dmCaixaLigada() || !ids.length) return r;
  const contas = new Map((await contasDaCaixa(db)).map((c) => [c.id, c]));
  if (!contas.size) return r;
  const linhas = await db.$queryRaw<LinhaItem[]>`
    SELECT i.id, i.channel_account_id, i.external_account_id, i.dedupe_key, i.via, i.created_at, e.body
    FROM inbound_items i JOIN inbound_events e ON e.id = i.event_id
    WHERE i.id = ANY(${ids.map(String)}::bigint[]) AND i.channel = 'instagram' AND i.kind IN ('message', 'echo')
      AND i.channel_account_id = ANY(${[...contas.keys()]}::text[]) AND e.body IS NOT NULL
    ORDER BY i.id`;
  for (const l of linhas) {
    const conta = contas.get(l.channel_account_id)!;
    const ev = acharMessaging(l.body, l.external_account_id, l.dedupe_key);
    const d = ev ? lerDm(conta.external_id, ev, l.created_at) : null;
    if (!d) {
      r.ignoradas++;
      continue;
    }
    if (await gravarDm(db, conta, d, l.via === "poll" ? "poll" : "webhook", agora)) r.novas++;
    else r.repetidas++;
  }
  return r;
}

/** Depois do commit do webhook (instagramDeps). Sem a caixa ligada, nada. */
export async function projetarDepoisDoWebhook(ids: bigint[]): Promise<ResultadoProjecao> {
  if (!dmCaixaLigada()) return zero();
  const r = await projetarItens(prisma, ids);
  if (r.novas) logger.info({ tipo: "instagram_dm_projecao", ...r }, "Caixa de Direct: mensagens do webhook");
  return r;
}

/**
 * Reconciliação: itens message/echo dos últimos 7 dias, de conta liberada, com corpo ainda guardado e sem linha
 * na caixa (falha da projeção depois do webhook, ou conta liberada depois). Até `limite` por rodada.
 */
export async function reconciliar(db: Db, agora: Date = new Date(), limite = 200): Promise<ResultadoProjecao> {
  if (!dmCaixaLigada()) return zero();
  const contas = await contasDaCaixa(db);
  if (!contas.length) return zero();
  const desde = new Date(agora.getTime() - 7 * 24 * 3600_000);
  const ids = await db.$queryRaw<Array<{ id: bigint }>>`
    SELECT i.id FROM inbound_items i JOIN inbound_events e ON e.id = i.event_id
    WHERE i.channel = 'instagram' AND i.kind IN ('message', 'echo') AND i.created_at >= ${desde}
      AND i.channel_account_id = ANY(${contas.map((c) => c.id)}::text[]) AND e.body IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM ig_dm_messages m
        WHERE m.channel_account_id = i.channel_account_id AND m.mid = substring(i.dedupe_key from '^[a-z_]+:(.*)$'))
    ORDER BY i.id LIMIT ${limite}`;
  return projetarItens(db, ids.map((x) => x.id), agora);
}

export const RETENCAO_LOTE = 1000;
export const RETENCAO_MAX_LOTES = 50;

/**
 * Retenção (IG_DM_RETENTION_DAYS, padrão 90): apaga mensagens velhas (em lotes, de todas as contas, liberadas
 * ou não) e a prévia velha da conversa; conversa sem mensagem recebida guardada fica sem não lidas.
 * Roda com a caixa ligada, com ou sem a busca (ciclo diário de retenção e rodada da busca).
 */
export async function aplicarRetencao(db: Db, agora: Date = new Date(), lote = RETENCAO_LOTE, maxLotes = RETENCAO_MAX_LOTES): Promise<{ mensagens: number; previas: number }> {
  const corte = new Date(agora.getTime() - retencaoDias() * 24 * 3600_000);
  // Cada comando é uma transação curta de uma tabela só e nunca espera trava de outro (SKIP LOCKED): a linha
  // travada por uma gravação ou pela exclusão fica para a próxima rodada. Sem espera, não fecha ciclo com a
  // ordem cliente -> contato -> conversa -> mensagens dos escritores e da LGPD.
  let mensagens = 0;
  const afetadas = new Set<string>(); // conversas que perderam recebidas: não lidas a recalcular
  for (let i = 0; i < maxLotes; i++) {
    const apagadas = await db.$queryRaw<Array<{ conversation_id: string; direction: string }>>`
      DELETE FROM ig_dm_messages WHERE id IN (
        SELECT id FROM ig_dm_messages WHERE provider_at < ${corte} ORDER BY id LIMIT ${lote} FOR UPDATE SKIP LOCKED)
      RETURNING conversation_id, direction`;
    for (const a of apagadas) if (a.direction === "in") afetadas.add(a.conversation_id);
    mensagens += apagadas.length;
    if (apagadas.length < lote) break;
  }
  const previas = await db.$executeRaw`
    UPDATE ig_dm_conversations SET last_message_preview = NULL, updated_at = ${agora}
    WHERE id IN (SELECT id FROM ig_dm_conversations WHERE last_message_at < ${corte} AND last_message_preview IS NOT NULL
      ORDER BY id FOR UPDATE SKIP LOCKED)`;
  // Também as conversas com mais não lidas do que recebidas depois da última lida (leitura sem trava, só para achar
  // candidatas: inclui a que ficou travada numa rodada anterior). O valor certo vem do recálculo sob trava.
  const sobrando = await db.$queryRaw<Array<{ id: string }>>`
    SELECT v.id FROM ig_dm_conversations v
    WHERE v.unread_count > 0 AND v.unread_count > (SELECT count(*) FROM ig_dm_messages m
      WHERE m.conversation_id = v.id AND m.direction = 'in' AND (v.last_read_at IS NULL OR m.provider_at > v.last_read_at))
    ORDER BY v.id LIMIT ${RETENCAO_LOTE}`;
  for (const x of sobrando) afetadas.add(x.id);
  for (const convId of [...afetadas].sort()) await recalcularNaoLidas(db, convId, agora);
  return { mensagens, previas };
}

/**
 * Não lidas = recebidas que ainda existem depois da última lida. Numa transação curta: cliente (FOR KEY SHARE)
 * e conversa (FOR UPDATE), ambos SKIP LOCKED (travada fica para a próxima rodada; nunca espera); o recálculo vem
 * num comando separado, depois da trava, com snapshot novo que já enxerga toda recebida gravada antes dela.
 */
async function recalcularNaoLidas(db: Db, convId: string, agora: Date): Promise<void> {
  const executar = async (tx: Sql) => {
    const [v] = await tx.$queryRaw<Array<{ client_id: string }>>`SELECT client_id FROM ig_dm_conversations WHERE id = ${convId}`;
    if (!v) return;
    const [cli] = await tx.$queryRaw<Array<{ ok: number }>>`SELECT 1 AS ok FROM clients WHERE id = ${v.client_id} FOR KEY SHARE SKIP LOCKED`;
    if (!cli) return;
    const [conv] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM ig_dm_conversations WHERE id = ${convId} AND unread_count > 0 FOR UPDATE SKIP LOCKED`;
    if (!conv) return;
    await tx.$executeRaw`
      UPDATE ig_dm_conversations v SET updated_at = ${agora}, unread_count = (
        SELECT count(*)::int FROM ig_dm_messages m
        WHERE m.conversation_id = v.id AND m.direction = 'in' AND (v.last_read_at IS NULL OR m.provider_at > v.last_read_at))
      WHERE v.id = ${convId}`;
  };
  await db.$transaction((tx) => executar(tx));
}

/** Ciclo diário de retenção (ops/dataRetention): só com a caixa ligada; independe da busca. */
export async function retencaoDoCiclo(agora: Date = new Date()): Promise<{ mensagens: number; previas: number } | undefined> {
  if (!dmCaixaLigada()) return undefined;
  return aplicarRetencao(prisma, agora);
}
