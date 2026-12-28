/**
 * IG.dm: busca periódica do Direct pela Graph, para a caixa funcionar sem webhook (Acesso Padrão: o webhook só
 * chega para quem tem função no app). Só contas da lista IG_DM_ACCOUNTS.
 *
 * Por conta: GET /{page-id}/conversations?platform=instagram (atualizadas desde a última busca, menos 5 min de
 * folga; na primeira, 7 dias) e GET /{conversation-id}?fields=messages{...} (só as 20 mais recentes têm detalhe).
 * As mensagens viram um corpo no formato do webhook e passam pelo MESMO gravador do webhook (inbound_items com
 * via = 'poll', mesma dedupe_key, mesmo SAIR/PARAR) e pela mesma projeção da caixa (dedupe pelo mid).
 * Também: @ da própria conta, nome/@/foto do contato (User Profile API, renovada a cada 24 h), reconciliação
 * e retenção. Token só em memória; erro gravado é código curto. Log só com ids e contagens.
 * Sobe no boot (boot/schedulers.ts) só com IG_DM_INBOX_ENABLED=1 e IG_DM_POLL_ENABLED=1; freio IG_DM_POLL_DISABLED.
 */
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { trackTimer } from "../../utils/shutdown.js";
import { registerScheduler, runTick } from "../ops/heartbeat.js";
import { GraphError, graphGet } from "../organic/organic.graph.js";
import { getPageToken } from "../traffic/traffic.graph.js";
import { gravarCorpoInstagram } from "./instagram.webhook.js";
import { aplicarRetencao, contasDaCaixa, projetarEventos, reconciliar, type ContaDm, type Db, type ResultadoProjecao } from "./dmProjecao.js";
import { corpoDaBusca, dmBuscaLigada, dmCaixaLigada, type GraphMsg } from "./dmRegras.js";

export const NOME_AGENDA_DM = "ig-dm-poll";
export const TICK_DM_MS = 60_000;
export const PRIMEIRO_TICK_DM_MS = 30_000;
export const PRIMEIRA_BUSCA_DIAS = 7;
export const FOLGA_MS = 5 * 60_000;
export const MAX_CONVERSAS = 25;
export const PERFIL_VALIDADE_MS = 24 * 3600_000;
const SAFE_ID = /^[A-Za-z0-9_.-]{1,128}$/;
const CAMPOS_MSG = "messages.limit(20){id,created_time,from,to,message,story,attachments,is_unsupported}";

export interface DepsBusca {
  db: Db;
  getPageToken: (clientId: string, pageId: string) => Promise<string>;
  graphGet: <T = any>(path: string, token: string, params?: Record<string, string | number>) => Promise<T>;
  gravarCorpo: typeof gravarCorpoInstagram;
  agora: () => Date;
}

export const depsBuscaPadrao = (): DepsBusca => ({
  db: prisma,
  getPageToken: (c, p) => getPageToken(c, p),
  graphGet,
  gravarCorpo: gravarCorpoInstagram,
  agora: () => new Date(),
});

export interface ResultadoBusca extends ResultadoProjecao {
  conversas: number;
  itensNovos: number;
  erro: string | null;
}

/** Código curto do erro (nunca a mensagem da Meta, que pode trazer dado). */
export function codigoErro(err: unknown): string {
  if (err instanceof GraphError) return `graph_${err.kind}${err.code ? `_${err.code}` : ""}`.slice(0, 40);
  const n = String((err as Error)?.name ?? "Error");
  return /token|Página|pagina/i.test(String((err as Error)?.message ?? "")) ? "token" : n.slice(0, 40);
}

type ConvGraph = { id?: unknown; updated_time?: unknown };

/** Uma conta: conversas atualizadas, mensagens, gravação, projeção, perfis e estado. */
export async function buscarConta(conta: ContaDm, deps: DepsBusca): Promise<ResultadoBusca> {
  const db = deps.db;
  const agora = deps.agora();
  const out: ResultadoBusca = { novas: 0, repetidas: 0, ignoradas: 0, conversas: 0, itensNovos: 0, erro: null };
  await db.$executeRaw`
    INSERT INTO ig_dm_sync (channel_account_id, created_at, updated_at) VALUES (${conta.id}, ${agora}, ${agora})
    ON CONFLICT (channel_account_id) DO NOTHING`;
  const [estado] = await db.$queryRaw<Array<{ last_updated_time: Date | null; account_username: string | null }>>`
    SELECT last_updated_time, account_username FROM ig_dm_sync WHERE channel_account_id = ${conta.id}`;
  let maior = estado?.last_updated_time ?? null;
  try {
    if (!conta.page_id || !SAFE_ID.test(conta.page_id)) throw new Error("conta sem página");
    const token = await deps.getPageToken(conta.client_id, conta.page_id);
    if (!estado?.account_username) {
      const me = await deps.graphGet<{ username?: unknown }>(conta.external_id, token, { fields: "username" }).catch(() => null);
      const u = typeof me?.username === "string" ? me.username.slice(0, 60) : null;
      if (u) await db.$executeRaw`UPDATE ig_dm_sync SET account_username = ${u}, updated_at = ${agora} WHERE channel_account_id = ${conta.id}`;
    }
    const desde = maior ? new Date(maior.getTime() - FOLGA_MS) : new Date(agora.getTime() - PRIMEIRA_BUSCA_DIAS * 24 * 3600_000);
    const lista = await deps.graphGet<{ data?: ConvGraph[] }>(`${conta.page_id}/conversations`, token, {
      platform: "instagram", fields: "id,updated_time", limit: MAX_CONVERSAS,
    });
    for (const c of Array.isArray(lista?.data) ? lista.data : []) {
      const id = typeof c?.id === "string" && SAFE_ID.test(c.id) ? c.id : null;
      const quando = typeof c?.updated_time === "string" ? new Date(c.updated_time) : null;
      if (!id || !quando || Number.isNaN(quando.getTime()) || quando.getTime() < desde.getTime()) continue;
      out.conversas++;
      const det = await deps.graphGet<{ messages?: { data?: GraphMsg[] } }>(id, token, { fields: CAMPOS_MSG });
      const msgs = Array.isArray(det?.messages?.data) ? det.messages.data : [];
      // Mais antigas primeiro: a prévia e a janela ficam com a última.
      msgs.sort((a, b) => String(a.created_time ?? "").localeCompare(String(b.created_time ?? "")));
      const corpo = corpoDaBusca(conta.external_id, msgs, agora);
      const g = await deps.gravarCorpo(corpo, "poll");
      out.itensNovos += g.novos;
      const p = await projetarEventos(db, conta, corpo.entry[0].messaging, "poll", agora);
      out.novas += p.novas;
      out.repetidas += p.repetidas;
      out.ignoradas += p.ignoradas;
      const pessoa = msgs.map((m) => String(m.from?.id ?? "")).find((x) => x && x !== conta.external_id)
        ?? msgs.map((m) => String(m.to?.data?.[0]?.id ?? "")).find((x) => x && x !== conta.external_id);
      if (pessoa) {
        await db.$executeRaw`
          UPDATE ig_dm_conversations v SET graph_conversation_id = ${id}
          FROM channel_contacts c
          WHERE v.channel_contact_id = c.id AND c.channel_account_id = ${conta.id} AND c.external_id = ${pessoa}
            AND v.graph_conversation_id IS DISTINCT FROM ${id}`;
      }
      if (!maior || quando.getTime() > maior.getTime()) maior = quando;
    }
    await atualizarPerfis(db, conta, token, deps, agora);
    await db.$executeRaw`
      UPDATE ig_dm_sync SET last_poll_at = ${agora}, last_ok_at = ${agora},
        last_updated_time = GREATEST(last_updated_time, ${maior}::timestamptz), last_error = NULL, updated_at = ${agora}
      WHERE channel_account_id = ${conta.id}`;
  } catch (err) {
    // O cursor não anda no erro: as conversas que ficaram para trás nesta rodada voltam na próxima.
    out.erro = codigoErro(err);
    await db.$executeRaw`
      UPDATE ig_dm_sync SET last_poll_at = ${agora}, last_error = ${out.erro}, updated_at = ${agora}
      WHERE channel_account_id = ${conta.id}`;
  }
  return out;
}

/** Nome, @ e foto do contato (User Profile API) quando faltam ou têm mais de 24 h. Até 20 por rodada. */
export async function atualizarPerfis(db: Db, conta: ContaDm, token: string, deps: Pick<DepsBusca, "graphGet">, agora: Date): Promise<number> {
  const velhos = await db.$queryRaw<Array<{ conv_id: string; contact_id: string; external_id: string }>>`
    SELECT v.id AS conv_id, c.id AS contact_id, c.external_id FROM ig_dm_conversations v
    JOIN channel_contacts c ON c.id = v.channel_contact_id
    WHERE v.channel_account_id = ${conta.id}
      AND (v.profile_fetched_at IS NULL OR v.profile_fetched_at < ${new Date(agora.getTime() - PERFIL_VALIDADE_MS)})
    ORDER BY v.last_message_at DESC NULLS LAST LIMIT 20`;
  let n = 0;
  for (const v of velhos) {
    if (!/^\d{1,30}$/.test(v.external_id)) continue;
    const p = await deps.graphGet<{ name?: unknown; username?: unknown; profile_pic?: unknown }>(v.external_id, token, { fields: "name,username,profile_pic" })
      .catch(() => null);
    const nome = typeof p?.name === "string" ? p.name.slice(0, 120) : null;
    const user = typeof p?.username === "string" ? p.username.replace(/^@/, "").slice(0, 60) : null;
    const foto = typeof p?.profile_pic === "string" && /^https:\/\//.test(p.profile_pic) ? p.profile_pic.slice(0, 2000) : null;
    await db.$executeRaw`UPDATE ig_dm_conversations SET profile_fetched_at = ${agora}, profile_pic_url = COALESCE(${foto}, profile_pic_url) WHERE id = ${v.conv_id}`;
    if (nome || user) {
      await db.$executeRaw`
        UPDATE channel_contacts SET username = COALESCE(${user}, username), display_name = COALESCE(${nome}, display_name), updated_at = ${agora}
        WHERE id = ${v.contact_id}`;
    }
    n++;
  }
  return n;
}

/** Uma rodada: contas liberadas (todas ou as do cliente), reconciliação e retenção. */
export async function rodadaBusca(deps: DepsBusca = depsBuscaPadrao(), soContas?: string[]): Promise<ResultadoBusca[]> {
  if (!dmCaixaLigada()) return [];
  const contas = await contasDaCaixa(deps.db, soContas);
  const out: ResultadoBusca[] = [];
  for (const c of contas) {
    const r = await buscarConta(c, deps);
    out.push(r);
    logger.info({ tipo: "instagram_dm_busca", conta: c.id, conversas: r.conversas, novas: r.novas, itens_novos: r.itensNovos, erro: r.erro }, "Caixa de Direct: busca");
  }
  if (!soContas) {
    const rec = await reconciliar(deps.db, deps.agora());
    if (rec.novas) logger.info({ tipo: "instagram_dm_reconciliacao", ...rec }, "Caixa de Direct: reconciliação");
    const ret = await aplicarRetencao(deps.db, deps.agora());
    if (ret.mensagens || ret.previas) logger.info({ tipo: "instagram_dm_retencao", ...ret }, "Caixa de Direct: retenção");
  }
  return out;
}

/** "Atualizar agora": no máximo 1 por cliente a cada 15 s (memória do processo). */
export const INTERVALO_SYNC_MS = 15_000;
const ultimaSync = new Map<string, number>();
export function podeSincronizar(clientId: string, agora = Date.now()): boolean {
  const t = ultimaSync.get(clientId);
  if (t !== undefined && agora - t < INTERVALO_SYNC_MS) return false;
  ultimaSync.set(clientId, agora);
  return true;
}
export function resetSyncParaTeste(): void {
  ultimaSync.clear();
}

let iniciado = false;

/** Chamado no boot (SCHEDULERS). Sem as chaves, ou em teste, não faz nada. */
export function startBuscaDm(): void {
  if (iniciado || process.env.NODE_ENV === "test" || !dmBuscaLigada()) return;
  iniciado = true;
  registerScheduler(NOME_AGENDA_DM, { intervalMs: TICK_DM_MS, firstDelayMs: PRIMEIRO_TICK_DM_MS, maxRunMs: 5 * TICK_DM_MS });
  const rodar = () => void runTick(NOME_AGENDA_DM, () => rodadaBusca(), { maxRunMs: 5 * TICK_DM_MS });
  const first = trackTimer(setTimeout(() => {
    rodar();
    const iv = trackTimer(setInterval(rodar, TICK_DM_MS));
    iv.unref?.();
  }, PRIMEIRO_TICK_DM_MS));
  first.unref?.();
}
