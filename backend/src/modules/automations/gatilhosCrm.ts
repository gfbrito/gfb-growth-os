/**
 * Gatilhos do CRM (4.3): varredura que transforma lead novo, mudança de etapa e etiqueta aplicada
 * em execução por emitTrigger. Tudo lido do banco por SQL (sem import de crm nem de traffic).
 * Sem agendador e sem chamador em produção; desligada sem a chave automations.run (L580).
 * DECISAO PROVISÓRIA D31: chip não oficial não recebe lead criado nem etapa; etiqueta só com
 * entrada do contato nas últimas 24 h. Só eventos depois da publicação e das últimas 24 h.
 * Log: só ids de cliente e fluxo e contagens.
 */
import { genId, prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { contactKey } from "../../utils/phone.js";
import { automationsRunOn, contatoDescadastrado } from "../channels/sendAllowed.js";
import type { Sql } from "./executor.js";
import { emitTrigger } from "./index.js";
import { AUTOR_SISTEMA } from "./chave.js";
import { guardaDesligada } from "./leadDono.js";

/** 4.4: autor das mudanças de etapa feitas pelo motor; o gatilho etapa_mudou ignora (sem laço entre fluxos). */
export { AUTOR_SISTEMA };

export const GATILHOS_CRM = ["lead_criado", "etapa_mudou", "etiqueta_aplicada"] as const;
/** Registrados para a 4.3-b, sem código: mensagem_recebida espera a 1.9/1, sem_resposta a 1.7-c, aniversario a D33. */
export const GATILHOS_CRM_DEPOIS = ["mensagem_recebida", "sem_resposta", "aniversario"] as const;
export type GatilhoCrm = (typeof GATILHOS_CRM)[number];

export const JANELA_MS = 24 * 3600_000;
export const INTERVALO_PADRAO_S = 86_400;

export const chaveLeadCriado = (leadId: string) => `lead-criado:${leadId}`;
export const chaveEtapa = (eventoId: string) => `etapa:${eventoId}`;
export const chaveEtiqueta = (passoKey: string) => `etiqueta:${passoKey}`;

/** Só vale evento depois da publicação e das últimas 24 h: nada de lista fria. */
export function inicioJanela(publicadaEm: Date, agora: Date): Date {
  return new Date(Math.max(publicadaEm.getTime(), agora.getTime() - JANELA_MS));
}

/** Valores aceitos em `keywords`; lista vazia não dispara. lead_criado não filtra (null). */
export function filtroDoGatilho(kind: GatilhoCrm, keywords: string[]): string[] | null {
  if (kind === "lead_criado") return null;
  const limpos = keywords.map((k) => k.trim()).filter(Boolean);
  return kind === "etapa_mudou" ? limpos.map((k) => k.toUpperCase()) : limpos;
}

export interface ContextoD31 {
  canal: "whatsapp" | "instagram";
  /** Conta com whatsapp_cloud_accounts ligado. */
  oficial: boolean;
  agora: Date;
  ultimaEntrada?: Date | null;
}

/**
 * true = não cria. Instagram não acha a pessoa pelo telefone: recusa lead e etapa.
 * Chip não oficial: recusa lead e etapa; etiqueta só se o contato escreveu nas últimas 24 h.
 */
export function recusaD31(kind: GatilhoCrm, c: ContextoD31): boolean {
  if (kind !== "etiqueta_aplicada") return c.canal !== "whatsapp" || !c.oficial;
  if (c.canal !== "whatsapp" || c.oficial) return false;
  return !c.ultimaEntrada || c.agora.getTime() - c.ultimaEntrada.getTime() > JANELA_MS;
}

export interface ContagemGatilho {
  criadas: number;
  repetidas: number;
  recusadas_d31: number;
  sem_telefone: number;
  intervalo: number;
  descadastrado: number;
  /** Já há execução aberta do fluxo para o contato. */
  aberta: number;
}
export type ResultadoVarredura =
  | { bloqueado: "automations.run" }
  | { porGatilho: Record<GatilhoCrm, ContagemGatilho> };

type Db = typeof prisma;

type GatilhoDb = {
  id: string;
  flow_id: string;
  client_id: string;
  organization_id: string;
  kind: GatilhoCrm;
  keywords: string[];
  min_interval_seconds: number;
  channel_account_id: string;
  canal: "whatsapp" | "instagram";
  oficial: boolean;
  published_at: Date;
};

/** Um evento pronto para virar execução. */
type Candidato = {
  triggerKey: string;
  em: Date;
  /** Contato que já existe (etiqueta) ou telefone do lead (lead e etapa). */
  contatoId?: string;
  externalId?: string;
  telefone?: string | null;
  adId?: string | null;
  ultimaEntrada?: Date | null;
  /** 4.4: lead do CRM (lead criado e etapa), para o passo mover etapa. */
  leadId?: string;
};

const zerada = (): ContagemGatilho => ({
  criadas: 0, repetidas: 0, recusadas_d31: 0, sem_telefone: 0, intervalo: 0, descadastrado: 0, aberta: 0,
});

export async function varrerGatilhosCrm(
  db: Db,
  opts: { agora: Date; lote?: number },
): Promise<ResultadoVarredura> {
  if (!(await automationsRunOn(db))) return { bloqueado: "automations.run" };
  const agora = opts.agora;
  const lote = opts.lote ?? 200;
  const porGatilho = { lead_criado: zerada(), etapa_mudou: zerada(), etiqueta_aplicada: zerada() };

  const gatilhos = await db.$queryRaw<GatilhoDb[]>`
    SELECT t.id, t.flow_id, t.client_id, t.organization_id, t.kind, t.keywords, t.min_interval_seconds,
      a.id AS channel_account_id, a.channel AS canal, v.published_at,
      EXISTS (SELECT 1 FROM whatsapp_cloud_accounts w WHERE w.channel_account_id = a.id) AS oficial
    FROM automation_triggers t
    JOIN clients c ON c.id = t.client_id AND c.organization_id = t.organization_id
    JOIN automation_flows f ON f.id = t.flow_id AND f.client_id = t.client_id AND f.organization_id = t.organization_id
    JOIN automation_flow_versions v ON v.id = f.current_version_id AND v.flow_id = f.id
    JOIN channel_accounts a ON a.id = f.channel_account_id AND a.client_id = f.client_id
      AND a.organization_id = f.organization_id
    WHERE t.kind IN ('lead_criado', 'etapa_mudou', 'etiqueta_aplicada') AND t.enabled
      AND f.status = 'no_ar' AND v.published_at IS NOT NULL AND v.published_at <= ${agora}
      AND a.status = 'active' AND a.scope <> 'MASTER'
    ORDER BY t.created_at, t.id`;

  for (const g of gatilhos) {
    const n = porGatilho[g.kind];
    const antes = { ...n };
    await varrerGatilho(db, g, agora, lote, n);
    const delta = Object.fromEntries(Object.entries(n).map(([k, v]) => [k, v - antes[k as keyof ContagemGatilho]]));
    logger.info({ clientId: g.client_id, flowId: g.flow_id, gatilho: g.kind, ...delta }, "Varredura do gatilho do CRM");
  }
  return { porGatilho };
}

async function varrerGatilho(db: Db, g: GatilhoDb, agora: Date, lote: number, n: ContagemGatilho): Promise<void> {
  const desde = inicioJanela(g.published_at, agora);
  const filtro = filtroDoGatilho(g.kind, g.keywords);
  if (filtro && filtro.length === 0) return;

  const candidatos = await buscar(db, g, desde, agora, lote, filtro);
  for (const c of candidatos) {
    if (recusaD31(g.kind, { canal: g.canal, oficial: g.oficial, agora, ultimaEntrada: c.ultimaEntrada })) {
      n.recusadas_d31++;
      continue;
    }
    const externalId = c.externalId ?? contactKey(c.telefone);
    if (!externalId) {
      n.sem_telefone++;
      continue;
    }
    const intervaloMs = (g.min_interval_seconds ?? INTERVALO_PADRAO_S) * 1000;
    const [u] = await db.$queryRaw<Array<{ ultima: Date | null }>>`
      SELECT max(r.created_at) AS ultima FROM automation_runs r
      JOIN channel_contacts ct ON ct.id = r.channel_contact_id
      WHERE r.flow_id = ${g.flow_id} AND ct.channel_account_id = ${g.channel_account_id} AND ct.external_id = ${externalId}`;
    if (u?.ultima && agora.getTime() - u.ultima.getTime() < intervaloMs) {
      n.intervalo++;
      continue;
    }
    // Sem APP_ENCRYPTION_KEY lança: a varredura para em vez de passar sem conferir.
    const saiu = await contatoDescadastrado(db, {
      channel: g.canal,
      clientId: g.client_id,
      organizationId: g.organization_id,
      contactKey: externalId,
    });
    if (saiu) {
      n.descadastrado++;
      continue;
    }
    const r = await db.$transaction((tx) => criar(tx, g, c, externalId, agora));
    n[r]++;
  }
}

async function buscar(
  db: Db,
  g: GatilhoDb,
  desde: Date,
  agora: Date,
  lote: number,
  filtro: string[] | null,
): Promise<Candidato[]> {
  if (g.kind === "lead_criado") {
    const rows = await db.$queryRaw<Array<{ id: string; phone: string | null; ad_id: string | null; em: Date }>>`
      SELECT l.id, l.phone, l.ad_id, l.created_time AS em FROM ads_leads l
      WHERE l.client_id = ${g.client_id} AND l.erased_at IS NULL
        AND l.created_time > ${desde} AND l.created_time <= ${agora}
        AND NOT EXISTS (SELECT 1 FROM automation_runs r WHERE r.flow_id = ${g.flow_id} AND r.trigger_key = 'lead-criado:' || l.id)
        AND (${guardaDesligada()} OR l.routing_state = 'OWNED')
      ORDER BY l.created_time, l.id
      LIMIT ${lote}`;
    return rows.map((l) => ({ triggerKey: chaveLeadCriado(l.id), em: l.em, telefone: l.phone, adId: l.ad_id, leadId: l.id }));
  }
  if (g.kind === "etapa_mudou") {
    const rows = await db.$queryRaw<Array<{ id: string; lead_id: string; phone: string | null; ad_id: string | null; em: Date }>>`
      SELECT e.id, l.id AS lead_id, l.phone, l.ad_id, e.created_at AS em FROM ads_lead_stage_events e
      JOIN ads_leads l ON l.client_id = e.client_id AND l.id = e.lead_id
      WHERE e.client_id = ${g.client_id} AND l.erased_at IS NULL AND e.to_stage = ANY(${filtro})
        AND e.user_id IS DISTINCT FROM ${AUTOR_SISTEMA}
        AND e.created_at > ${desde} AND e.created_at <= ${agora}
        AND NOT EXISTS (SELECT 1 FROM automation_runs r WHERE r.flow_id = ${g.flow_id} AND r.trigger_key = 'etapa:' || e.id)
        AND (${guardaDesligada()} OR l.routing_state = 'OWNED')
      ORDER BY e.created_at, e.id
      LIMIT ${lote}`;
    return rows.map((e) => ({ triggerKey: chaveEtapa(e.id), em: e.em, telefone: e.phone, adId: e.ad_id, leadId: e.lead_id }));
  }
  const rows = await db.$queryRaw<
    Array<{ chave: string; em: Date; contato_id: string; external_id: string; last_inbound_at: Date | null }>
  >`
    SELECT s.idempotency_key AS chave, coalesce(s.done_at, s.created_at) AS em,
      ct.id AS contato_id, ct.external_id,
      -- 4.4: a entrada do WhatsApp fica na conversa (1.9/1), não no contato.
      GREATEST(ct.last_inbound_at, (SELECT max(cc.last_inbound_at) FROM chat_conversations cc
        WHERE cc.client_id = ct.client_id AND cc.number_id = ct.channel_account_id AND cc.contact_key = ct.external_id)) AS last_inbound_at
    FROM automation_run_steps s
    JOIN automation_runs r ON r.id = s.run_id AND r.client_id = s.client_id
    JOIN channel_contacts ct ON ct.id = r.channel_contact_id AND ct.channel_account_id = r.channel_account_id
    WHERE s.client_id = ${g.client_id} AND s.organization_id = ${g.organization_id}
      AND r.organization_id = ${g.organization_id} AND ct.client_id = ${g.client_id}
      AND r.channel_account_id = ${g.channel_account_id} AND r.flow_id <> ${g.flow_id}
      AND s.simulated = false AND s.state = 'feito'
      AND s.effect->>'tipo' = 'etiqueta' AND s.effect->>'acao' = 'adicionar' AND s.effect->>'etiqueta' = ANY(${filtro})
      AND coalesce(s.done_at, s.created_at) > ${desde} AND coalesce(s.done_at, s.created_at) <= ${agora}
      AND NOT EXISTS (SELECT 1 FROM automation_runs x WHERE x.flow_id = ${g.flow_id} AND x.trigger_key = 'etiqueta:' || s.idempotency_key)
    ORDER BY em, s.id
    LIMIT ${lote}`;
  return rows.map((s) => ({
    triggerKey: chaveEtiqueta(s.chave),
    em: s.em,
    contatoId: s.contato_id,
    externalId: s.external_id,
    ultimaEntrada: s.last_inbound_at,
  }));
}

/** Acha ou cria o contato e chama emitTrigger, na mesma transação. */
async function criar(
  tx: Sql,
  g: GatilhoDb,
  c: Candidato,
  externalId: string,
  agora: Date,
): Promise<"criadas" | "repetidas" | "aberta"> {
  let contatoId = c.contatoId;
  if (!contatoId) {
    const origem = c.adId ?? null;
    await tx.$executeRaw`
      INSERT INTO channel_contacts (id, channel_account_id, client_id, organization_id, channel, external_id,
        origin_kind, origin_ref, origin_at, updated_at)
      VALUES (${genId("ctt")}, ${g.channel_account_id}, ${g.client_id}, ${g.organization_id}, 'whatsapp', ${externalId},
        'anuncio', ${origem}, ${agora}, ${agora})
      ON CONFLICT (channel_account_id, external_id) DO NOTHING`;
    const [ct] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM channel_contacts
      WHERE channel_account_id = ${g.channel_account_id} AND external_id = ${externalId} AND client_id = ${g.client_id}`;
    if (!ct) return "aberta";
    contatoId = ct.id;
  }
  const r = await emitTrigger(tx, {
    clientId: g.client_id,
    organizationId: g.organization_id,
    flowId: g.flow_id,
    channelAccountId: g.channel_account_id,
    channelContactId: contatoId,
    evento: { id: c.triggerKey, tipo: "tempo", em: c.em },
    triggerKey: c.triggerKey,
    agora,
    leadRef: c.leadId ?? null,
  });
  if (r.criada) return "criadas";
  const [ja] = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM automation_runs WHERE flow_id = ${g.flow_id} AND trigger_key = ${c.triggerKey}`;
  return ja ? "repetidas" : "aberta";
}
