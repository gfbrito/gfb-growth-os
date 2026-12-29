/**
 * IG.7a-h: passar para humano. Para cada execução em `humano`, cria a tarefa ao responsável do cliente,
 * avisa em 0 h, 4 h e 20 h e encerra quando a janela de 24 h fecha sem resposta. Um ciclo é uma chamada,
 * atrás de automations.run; nenhum agendador chama esta função. Push só depois do commit, 1 por aviso.
 * SQL cru: o cliente Prisma gerado pode não ter as tabelas do motor.
 */
import { genId, prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { automationsRunOn } from "../channels/sendAllowed.js";
import { atribuicaoLeituraLigada, titularVigente } from "../governance/titular.js";
import { notifyEvent } from "../push/push.service.js";
import { pushUrls } from "../push/push.validation.js";

export const LOTE_HANDOFF = 50;
export const H = 3_600_000;
export const JANELA_MS = 24 * H;
export const AVISO_4H_MS = 4 * H;
export const AVISO_20H_MS = 20 * H;
export const PUSH_DEDUPE_MS = 48 * H;
export const TRECHO_MAX = 140;
/** DECISAO PROVISÓRIA: `expirada` não existe no CHECK; vira `parada` com este motivo. */
export const MOTIVO_SEM_RESPOSTA = "sem resposta da equipe";
export const LINK_DIRECT = "https://www.instagram.com/direct/inbox/";

export type Aviso = "inicial" | "4h" | "20h" | "fim";
export type Marca = Aviso | "respondida";

export interface RunHandoff {
  handoffAt: Date;
  janelaFechaEm: Date;
  avisos: readonly string[];
  respondida: boolean;
}

/** Próximo passo do handoff. Respondida ou já encerrada: nada, nunca mais. */
export function proximoAviso(run: RunHandoff, agora: Date): Aviso | null {
  const feitos = new Set(run.avisos);
  if (run.respondida || feitos.has("respondida") || feitos.has("fim")) return null;
  if (agora.getTime() >= run.janelaFechaEm.getTime()) return "fim";
  if (!feitos.has("inicial")) return "inicial";
  const passou = agora.getTime() - run.handoffAt.getTime();
  if (feitos.has("20h")) return null;
  if (passou >= AVISO_20H_MS) return "20h";
  if (!feitos.has("4h") && passou >= AVISO_4H_MS) return "4h";
  return null;
}

/** Fecha 24 h depois da última mensagem da pessoa; sem ela, 24 h depois do handoff. */
export function janelaFechaEm(handoffAt: Date, lastInboundAt: Date | null): Date {
  return new Date((lastInboundAt ?? handoffAt).getTime() + JANELA_MS);
}

const quem = (username: string | null) => (username ? `@${username}` : "a pessoa");

export function tituloTarefa(username: string | null): string {
  return `Responder ${quem(username)} no Direct`;
}

export function trecho(texto: string | null | undefined): string | null {
  const limpo = (texto ?? "").replace(/\s+/g, " ").trim();
  if (!limpo) return null;
  const chars = [...limpo];
  return chars.length <= TRECHO_MAX ? limpo : `${chars.slice(0, TRECHO_MAX - 3).join("")}...`;
}

export function descricaoTarefa(texto: string | null | undefined): string {
  const t = trecho(texto);
  return `${t ? `Mensagem: "${t}"\n\n` : ""}Abrir o Direct: ${LINK_DIRECT}`;
}

export function textoPush(aviso: Exclude<Aviso, "fim">, username: string | null): { title: string; body: string } {
  const q = quem(username);
  if (aviso === "inicial") return { title: "Pessoa pediu atendimento no Instagram", body: `${q} espera resposta no Direct.` };
  if (aviso === "4h") return { title: "Ainda sem resposta no Direct", body: `${q} espera há 4 h.` };
  return { title: "Conversa fecha em 4 h", body: `Depois disso só dá para responder se ${q} mandar mensagem de novo.` };
}

const PRIORIDADE: Record<"4h" | "20h", string> = { "4h": "HIGH", "20h": "URGENT" };

const isObj = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Eco da conta no corpo do webhook: "humano" (sem app_id), "app" (com app_id) ou null (corpo sem a mensagem).
 * DECISAO PROVISÓRIA: eco com app_id é envio de app, inclusive da própria automação.
 */
export function origemDoEco(body: unknown, mid: string): "humano" | "app" | null {
  const entries = isObj(body) && Array.isArray(body.entry) ? body.entry : [];
  for (const e of entries) {
    const msgs = isObj(e) && Array.isArray(e.messaging) ? e.messaging : [];
    for (const m of msgs) {
      const msg = isObj(m) ? m.message : null;
      if (!isObj(msg) || msg.is_echo !== true || String(msg.mid ?? "") !== mid) continue;
      const app = msg.app_id;
      return app === undefined || app === null || app === "" ? "humano" : "app";
    }
  }
  return null;
}

type Db = typeof prisma;
type Tx = Parameters<Parameters<Db["$transaction"]>[0]>[0];

export interface EstadoHandoff {
  tarefaId?: string;
  avisos: Marca[];
}

type Linha = {
  id: string;
  client_id: string;
  organization_id: string;
  channel_account_id: string;
  handoff_at: Date;
  state: { handoff?: EstadoHandoff; evento?: { tipo?: string; texto?: string } } | null;
  external_id: string | null;
  username: string | null;
  last_inbound_at: Date | null;
};

export interface PushPendente {
  runId: string;
  aviso: Exclude<Aviso, "fim">;
  clientId: string;
  organizationId: string;
  tarefaId: string;
  managerId: string | null;
  username: string | null;
}

export interface ContagensHandoff {
  vistas: number;
  tarefas: number;
  avisos: number;
  encerradas: number;
  respondidas: number;
  puladas: number;
  pushes: number;
  falhas: number;
}
export type ResultadoHandoff = ContagensHandoff | { bloqueado: "automations.run" };

export interface HandoffOpts {
  agora: Date;
  db?: Db;
  notify?: typeof notifyEvent;
  lote?: number;
  /** Só teste: roda dentro da transação, depois de marcar. */
  antesDoCommit?: (runId: string, marca: Marca) => Promise<void> | void;
}

/**
 * Resposta humana: tarefa DONE ou eco sem app_id depois do handoff (corpo limpo não conta).
 * DECISAO PROVISÓRIA: tarefa apagada também encerra os avisos.
 */
async function respondida(tx: Tx, r: Linha, tarefaId: string | undefined): Promise<boolean> {
  if (tarefaId) {
    const [t] = await tx.$queryRaw<Array<{ status: string; deleted_at: Date | null }>>`
      SELECT status, deleted_at FROM tasks WHERE id = ${tarefaId}`;
    if (!t || t.deleted_at || t.status === "DONE") return true;
  }
  if (!r.external_id) return false;
  const ecos = await tx.$queryRaw<Array<{ dedupe_key: string; body: unknown }>>`
    SELECT i.dedupe_key, e.body
    FROM inbound_items i JOIN inbound_events e ON e.id = i.event_id
    WHERE i.channel = 'instagram' AND i.kind = 'echo'
      AND i.client_id = ${r.client_id} AND i.channel_account_id = ${r.channel_account_id}
      AND i.sender_external_id = ${r.external_id}
      AND coalesce(i.provider_at, i.created_at) > ${r.handoff_at}
      AND e.body IS NOT NULL
    ORDER BY i.id DESC
    LIMIT 200`;
  return ecos.some((e) => e.dedupe_key.startsWith("echo:") && origemDoEco(e.body, e.dedupe_key.slice(5)) === "humano");
}

async function gravarMarca(tx: Tx, runId: string, h: EstadoHandoff, agora: Date): Promise<void> {
  await tx.$executeRaw`
    UPDATE automation_runs
    SET state = jsonb_set(coalesce(state, '{}'::jsonb), '{handoff}', ${JSON.stringify(h)}::jsonb), updated_at = ${agora}
    WHERE id = ${runId}`;
}

async function criarTarefa(tx: Tx, r: Linha, managerId: string | null, agora: Date): Promise<string> {
  const ref = `automation_run:${r.id}`;
  const texto = r.state?.evento?.tipo !== "tempo" ? r.state?.evento?.texto : null;
  const [nova] = await tx.$queryRaw<Array<{ id: string }>>`
    INSERT INTO tasks (id, organization_id, client_id, title, description_markdown, status, priority, visibility, source, source_ref,
      assigned_user_id, link, created_at, updated_at)
    VALUES (${genId("task")}, ${r.organization_id}, ${r.client_id}, ${tituloTarefa(r.username)}, ${descricaoTarefa(texto)}, 'TODO', 'NORMAL',
      'INTERNAL', 'SYSTEM', ${ref}, ${managerId}, ${LINK_DIRECT}, ${agora}, ${agora})
    ON CONFLICT (source_ref) WHERE source = 'SYSTEM' AND source_ref IS NOT NULL AND deleted_at IS NULL AND status <> 'DONE'
    DO NOTHING
    RETURNING id`;
  if (nova) return nova.id;
  const [existente] = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM tasks WHERE source = 'SYSTEM' AND source_ref = ${ref} AND deleted_at IS NULL AND status <> 'DONE' LIMIT 1`;
  return existente.id;
}

/**
 * Responsável pelo cliente. Desligada: clients.manager_id. Com GOV_ASSIGNMENT_READ_ENABLED=1 (GT.11): o titular
 * vigente em `agora`; sem titular é null, sem cair no campo legado.
 */
async function responsavel(tx: Tx, clientId: string, agora: Date): Promise<string | null> {
  if (atribuicaoLeituraLigada()) return (await titularVigente(clientId, agora, tx))?.userId ?? null;
  const [cli] = await tx.$queryRaw<Array<{ manager_id: string | null }>>`SELECT manager_id FROM clients WHERE id = ${clientId}`;
  return cli?.manager_id ?? null;
}

type Passo = { marca: Marca | null; push: PushPendente | null };

/** Uma execução, numa transação curta e sem rede. Devolve o push a mandar depois do commit. */
async function processar(db: Db, runId: string, o: HandoffOpts): Promise<Passo> {
  return db.$transaction(async (tx) => {
    const [r] = await tx.$queryRaw<Linha[]>`
      SELECT r.id, r.client_id, r.organization_id, r.channel_account_id, r.handoff_at, r.state,
             c.external_id, c.username, c.last_inbound_at
      FROM automation_runs r
      LEFT JOIN channel_contacts c ON c.id = r.channel_contact_id AND c.client_id = r.client_id
      WHERE r.id = ${runId} AND r.status = 'humano' AND r.handoff_at IS NOT NULL
      FOR UPDATE OF r SKIP LOCKED`;
    if (!r) return { marca: null, push: null };
    const h: EstadoHandoff = { tarefaId: r.state?.handoff?.tarefaId, avisos: [...(r.state?.handoff?.avisos ?? [])] };
    const base = { handoffAt: r.handoff_at, janelaFechaEm: janelaFechaEm(r.handoff_at, r.last_inbound_at), avisos: h.avisos, respondida: false };
    if (h.avisos.includes("fim") || h.avisos.includes("respondida")) return { marca: null, push: null };

    // O lote só traz execução com passo vencido ou tarefa fechada; a resposta vem antes de qualquer aviso.
    let marca: Marca | null;
    if (await respondida(tx, r, h.tarefaId)) {
      marca = "respondida";
    } else {
      marca = proximoAviso(base, o.agora);
      if (!marca) return { marca: null, push: null };
    }

    const managerId = await responsavel(tx, r.client_id, o.agora);
    // O alerta "sem titular" é da GT.23a; até lá fica o registro (só ids).
    if (marca === "inicial" && !managerId && atribuicaoLeituraLigada()) {
      logger.warn({ runId: r.id, clientId: r.client_id }, "Handoff: cliente sem titular vigente");
    }

    if (marca === "inicial") {
      h.tarefaId = await criarTarefa(tx, r, managerId, o.agora);
    } else if ((marca === "4h" || marca === "20h") && h.tarefaId) {
      await tx.$executeRaw`
        UPDATE tasks SET priority = ${PRIORIDADE[marca]}, updated_at = ${o.agora}
        WHERE id = ${h.tarefaId} AND deleted_at IS NULL AND status <> 'DONE'`;
    } else if (marca === "fim") {
      await tx.$executeRaw`
        UPDATE automation_runs
        SET status = 'parada', reason = ${MOTIVO_SEM_RESPOSTA}, finished_at = coalesce(finished_at, ${o.agora}),
            locked_until = NULL, lock_owner = NULL, next_run_at = NULL, updated_at = ${o.agora}
        WHERE id = ${r.id}`;
    }
    h.avisos.push(marca);
    await gravarMarca(tx, r.id, h, o.agora);
    await o.antesDoCommit?.(r.id, marca);

    const comPush = marca === "inicial" || marca === "4h" || marca === "20h";
    const push: PushPendente | null =
      comPush && h.tarefaId
        ? { runId: r.id, aviso: marca as PushPendente["aviso"], clientId: r.client_id, organizationId: r.organization_id, tarefaId: h.tarefaId, managerId, username: r.username }
        : null;
    return { marca, push };
  });
}

/** DECISAO PROVISÓRIA: sem gerente, vai para os usuários internos da organização (regra do evento). */
export function pedidoPush(p: PushPendente): Parameters<typeof notifyEvent>[1] {
  return {
    clientId: p.clientId,
    organizationId: p.organizationId,
    ...(p.managerId ? { onlyUserIds: [p.managerId] } : {}),
    clientVisible: false,
    payload: { ...textoPush(p.aviso, p.username), url: pushUrls.task(p.tarefaId, p.clientId), tag: `handoff-${p.runId}` },
    opts: { ttl: 4 * 3600, urgency: "high" },
    dedupe: { key: `handoff:${p.runId}:${p.aviso}`, windowMs: PUSH_DEDUPE_MS },
  };
}

/** Um ciclo do handoff. Sem automations.run ligada, não toca em nada. */
export async function runHandoffOnce(o: HandoffOpts): Promise<ResultadoHandoff> {
  const db = o.db ?? prisma;
  if (!(await automationsRunOn(db))) return { bloqueado: "automations.run" };
  const notify = o.notify ?? notifyEvent;
  const cont: ContagensHandoff = { vistas: 0, tarefas: 0, avisos: 0, encerradas: 0, respondidas: 0, puladas: 0, pushes: 0, falhas: 0 };
  const a4 = new Date(o.agora.getTime() - AVISO_4H_MS);
  const a20 = new Date(o.agora.getTime() - AVISO_20H_MS);
  const fecha = new Date(o.agora.getTime() - JANELA_MS);
  // Só execuções com passo vencido ou tarefa fechada: as que esperam entre avisos não ocupam o lote.
  const ids = await db.$queryRaw<Array<{ id: string }>>`
    SELECT r.id FROM automation_runs r
    LEFT JOIN channel_contacts c ON c.id = r.channel_contact_id AND c.client_id = r.client_id
    CROSS JOIN LATERAL (SELECT coalesce(r.state->'handoff'->'avisos', '[]'::jsonb) AS av) x
    WHERE r.status = 'humano' AND r.handoff_at IS NOT NULL
      AND NOT x.av ?| ARRAY['fim', 'respondida']
      AND (NOT x.av ? 'inicial'
        OR (r.handoff_at <= ${a4} AND NOT x.av ?| ARRAY['4h', '20h'])
        OR (r.handoff_at <= ${a20} AND NOT x.av ? '20h')
        OR coalesce(c.last_inbound_at, r.handoff_at) <= ${fecha}
        OR NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id = r.state->'handoff'->>'tarefaId'
                       AND t.deleted_at IS NULL AND t.status <> 'DONE'))
    ORDER BY r.handoff_at, r.id
    LIMIT ${o.lote ?? LOTE_HANDOFF}`;
  for (const { id } of ids) {
    cont.vistas++;
    let passo: Passo;
    try {
      passo = await processar(db, id, o);
    } catch (err) {
      cont.falhas++;
      // Só o código: a mensagem do banco pode trazer a linha inteira (título com o @).
      const code = (err as { code?: unknown })?.code;
      logger.error({ runId: id, code: typeof code === "string" ? code : "erro" }, "Handoff: falha na execução");
      continue;
    }
    if (!passo.marca) {
      cont.puladas++;
      continue;
    }
    if (passo.marca === "inicial") cont.tarefas++;
    else if (passo.marca === "fim") cont.encerradas++;
    else if (passo.marca === "respondida") cont.respondidas++;
    else cont.avisos++;
    logger.info({ runId: id, aviso: passo.marca }, "Handoff: aviso marcado");
    if (passo.push) {
      await notify("tarefa_atribuida", pedidoPush(passo.push));
      cont.pushes++;
    }
  }
  logger.info(cont, "Handoff: ciclo");
  return cont;
}
