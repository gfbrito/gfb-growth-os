/**
 * Web Push: envio aos aparelhos inscritos (push_subscriptions) e escolha de destinatários por evento.
 *
 * - sendToUser(userId, payload): todos os aparelhos do usuário.
 * - notifyEvent(event, { organizationId, clientId?, payload, ... }): destinatários = usuários ativos da
 *   organização que (1) podem receber o evento (público do evento, ver EVENT_RULES), (2) têm acesso ao
 *   cliente e ao módulo do evento (OWNER/ADMIN/SUPER_ADMIN veem tudo; os demais por client_members e
 *   client_members.modules, mesma regra de middlewares/access.ts), (3) não desligaram o evento e
 *   (4) não restringiram a lista de clientes (client_ids null = todos os que acessam).
 * - Público: alerta_conta e metrica_ruim são só da equipe da agência (OWNER/ADMIN/GESTOR);
 *   lead_novo e tarefa_atribuida também para usuários do cliente (CLIENT/COLLABORATOR), sempre só dos
 *   próprios clientes e com o módulo liberado; aprovacao_pendente só para CLIENT (quem aprova);
 *   relatorio_disponivel só para usuários do cliente (CLIENT/COLLABORATOR).
 * - Resposta do serviço de push: 404/410 → inscrição apagada; outro erro → failures + 1 (apagada na 5ª);
 *   sucesso → last_success_at e failures = 0.
 * - No máximo SEND_CONCURRENCY envios em paralelo. Nunca lança para quem chama.
 * - PUSH_DISABLED=1 desliga todos os envios (dev local). Em NODE_ENV=test só envia com transporte falso.
 * - Deduplicação persistente (push_dedupe): takeDedupe(chave, janela) com INSERT ... ON CONFLICT atômico
 *   (vale entre réplicas e reinícios).
 */
import webpush from "web-push";
import { Prisma, UserRole } from "@prisma/client";
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { isUnrestrictedRole, sanitizeModules, tabsGranted, type ModuleKey } from "../../middlewares/access.js";
import { getVapidKeys } from "./push.vapid.js";
import { PUSH_EVENTS, normalizePayload, readClientIds, readEventPrefs, type PushEvent, type PushPayload } from "./push.validation.js";

export const SEND_CONCURRENCY = 8;
export const MAX_FAILURES = 5;
export const DEFAULT_TTL_S = 24 * 3600;

export type Urgency = "very-low" | "low" | "normal" | "high";
export interface SendOpts {
  /** Segundos que o serviço de push guarda a mensagem se o aparelho estiver fora. */
  ttl?: number;
  urgency?: Urgency;
  /**
   * FIX-lead-cliente (V6-6): conferência do chamador (ex.: o lead ainda é deste cliente), feita em cada envio depois de
   * todas as consultas nossas e logo antes de entregar o payload ao transporte. false = não envia.
   */
  authorize?: () => Promise<boolean>;
}

/** Opções que chegam ao transporte. */
export type TransportOpts = { ttl: number; urgency: Urgency; authorize?: () => Promise<boolean> };

export interface SendSummary {
  sent: number;
  failed: number;
  removed: number;
}

// ---------------------------------------------------------------------------
// Público dos eventos (puro)
// ---------------------------------------------------------------------------

/** Equipe da agência. GESTOR é interno mas restrito aos clientes vinculados (client_members). */
const INTERNAL_ROLES = new Set<UserRole>([UserRole.SUPER_ADMIN, UserRole.OWNER, UserRole.ADMIN, UserRole.GESTOR]);
export const isInternalRole = (r: UserRole) => INTERNAL_ROLES.has(r);

interface EventRule {
  /** Papéis que podem receber (e ligar nas preferências). */
  roles: ReadonlySet<UserRole>;
  /** Módulo exigido do usuário restrito no cliente; "traffic:leads" = aba Leads do Tráfego. */
  access: ModuleKey | "traffic:leads" | null;
}

const CLIENT_SIDE = [UserRole.CLIENT, UserRole.COLLABORATOR];
const ALL = new Set<UserRole>([...INTERNAL_ROLES, ...CLIENT_SIDE]);
export const EVENT_RULES: Record<PushEvent, EventRule> = {
  lead_novo: { roles: ALL, access: "traffic:leads" },
  alerta_conta: { roles: INTERNAL_ROLES, access: null },
  metrica_ruim: { roles: INTERNAL_ROLES, access: null },
  tarefa_atribuida: { roles: ALL, access: "tasks" },
  aprovacao_pendente: { roles: new Set([UserRole.CLIENT]), access: "tasks" },
  relatorio_disponivel: { roles: new Set(CLIENT_SIDE), access: "reports" },
  // 3.5: só o responsável da conversa, e só se ainda vê o WhatsApp do cliente
  mensagem_recebida: { roles: ALL, access: "whatsapp" },
};

/** Eventos atrás de chave: com a chave desligada não aparecem nas preferências. */
const EVENT_SWITCH: Partial<Record<PushEvent, () => boolean>> = {
  mensagem_recebida: () => process.env.PUSH_MENSAGEM_RECEBIDA_ENABLED === "1",
};

/** Eventos que o papel pode ligar (GET /api/push/preferences → available). */
export function availableEvents(role: UserRole): PushEvent[] {
  return PUSH_EVENTS.filter((e) => EVENT_RULES[e].roles.has(role) && (EVENT_SWITCH[e]?.() ?? true));
}

function grantsAccess(modules: readonly string[], need: EventRule["access"]): boolean {
  if (need === null) return modules.length > 0;
  if (need === "traffic:leads") {
    const tabs = tabsGranted(modules, "traffic");
    return tabs === null || tabs.includes("leads");
  }
  return modules.includes(need);
}

export interface RecipientMember {
  userId: string;
  role: UserRole;
  isActive: boolean;
}
export interface RecipientInput {
  event: PushEvent;
  clientId: string | null;
  members: RecipientMember[];
  /** userId → client_members.modules do cliente do evento (só restritos precisam). */
  clientModules: Map<string, string[]>;
  /** userId → preferência gravada (sem linha = tudo ligado, todos os clientes). */
  prefs: Map<string, { events: unknown; clientIds: unknown }>;
  /** Restringe a estes usuários (ex.: responsável pela tarefa). */
  onlyUserIds?: string[] | null;
  excludeUserIds?: string[] | null;
  /** Tarefa visível ao cliente: false → usuários do cliente não recebem (tarefa interna). */
  clientVisible?: boolean;
}

/** Quem recebe o evento (puro; testado em push.test.ts). */
export function resolveRecipients(inp: RecipientInput): string[] {
  const rule = EVENT_RULES[inp.event];
  const only = inp.onlyUserIds ? new Set(inp.onlyUserIds) : null;
  const exclude = new Set(inp.excludeUserIds ?? []);
  const out: string[] = [];
  for (const m of inp.members) {
    if (!m.isActive || exclude.has(m.userId) || (only && !only.has(m.userId))) continue;
    if (!rule.roles.has(m.role)) continue;
    const clientSide = !isInternalRole(m.role);
    if (clientSide && inp.clientVisible === false) continue;
    if (!isUnrestrictedRole(m.role)) {
      // Restrito: só eventos de um cliente seu, com o módulo do evento liberado
      if (!inp.clientId) continue;
      const mods = inp.clientModules.get(m.userId);
      if (!mods || !grantsAccess(sanitizeModules(mods), rule.access)) continue;
    }
    const pref = inp.prefs.get(m.userId);
    if (pref) {
      if (!readEventPrefs(pref.events)[inp.event]) continue;
      const ids = readClientIds(pref.clientIds);
      if (ids && inp.clientId && !ids.includes(inp.clientId)) continue;
    }
    out.push(m.userId);
  }
  return [...new Set(out)];
}

// ---------------------------------------------------------------------------
// Dependências (os testes trocam por falsos, sem banco e sem rede)
// ---------------------------------------------------------------------------

export interface SubRow {
  id: string;
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  failures: number;
}

/** Resultado do serviço de push: status HTTP (2xx = entregue) ou erro de rede (status 0). */
export interface TransportResult {
  statusCode: number;
  body?: string;
  /** V6-6: a conferência do chamador recusou; nada saiu. */
  revoked?: boolean;
}
export type PushTransport = (sub: SubRow, payload: string, opts: TransportOpts) => Promise<TransportResult>;

export interface PushDeps {
  transport: PushTransport;
  subsForUsers(userIds: string[]): Promise<SubRow[]>;
  markSuccess(id: string, at: Date): Promise<void>;
  markFailure(id: string, error: string): Promise<number>;
  remove(id: string): Promise<void>;
  members(organizationId: string): Promise<RecipientMember[]>;
  clientOrg(clientId: string): Promise<string | null>;
  clientModules(clientId: string, userIds: string[]): Promise<Map<string, string[]>>;
  prefs(userIds: string[]): Promise<Map<string, { events: unknown; clientIds: unknown }>>;
  takeDedupe(key: string, windowMs: number, now: Date): Promise<boolean>;
  /** Devolve a vaga tomada em `at` (só a deste envio). Opcional: sem ela a janela fica gasta. */
  releaseDedupe?(key: string, at: Date): Promise<void>;
  now(): Date;
}

/** Transporte real (web-push). Erro HTTP vira statusCode; erro de rede, 0. */
export const webPushTransport: PushTransport = async (sub, payload, opts) => {
  const v = await getVapidKeys();
  // V6-6: depois da consulta das chaves VAPID, logo antes do envio
  if (opts.authorize && !(await opts.authorize())) return { statusCode: 0, revoked: true };
  try {
    const r = await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, {
      TTL: opts.ttl,
      urgency: opts.urgency,
      timeout: 10_000,
      vapidDetails: { subject: v.subject, publicKey: v.publicKey, privateKey: v.privateKey },
    });
    return { statusCode: r.statusCode };
  } catch (err) {
    const e = err as { statusCode?: number; body?: string; message?: string };
    return { statusCode: typeof e.statusCode === "number" ? e.statusCode : 0, body: String(e.body ?? e.message ?? "").slice(0, 200) };
  }
};

const SUB_SELECT = { id: true, userId: true, endpoint: true, p256dh: true, auth: true, failures: true } as const;

export const prismaPushDeps: Omit<PushDeps, "transport"> = {
  subsForUsers: (userIds) => (userIds.length ? prisma.pushSubscription.findMany({ where: { userId: { in: userIds } }, select: SUB_SELECT }) : Promise.resolve([])),
  markSuccess: async (id, at) => {
    await prisma.pushSubscription.updateMany({ where: { id }, data: { lastSuccessAt: at, failures: 0, lastError: null } });
  },
  markFailure: async (id, error) => {
    const rows = await prisma.$queryRaw<Array<{ failures: number }>>`
      UPDATE push_subscriptions SET failures = failures + 1, last_error = ${error.slice(0, 300)}, updated_at = now()
      WHERE id = ${id} RETURNING failures`;
    return rows[0]?.failures ?? MAX_FAILURES;
  },
  remove: async (id) => {
    await prisma.pushSubscription.deleteMany({ where: { id } });
  },
  members: async (organizationId) => {
    const rows = await prisma.organizationMember.findMany({ where: { organizationId }, select: { userId: true, role: true, user: { select: { isActive: true } } } });
    return rows.map((r) => ({ userId: r.userId, role: r.role, isActive: r.user.isActive }));
  },
  clientOrg: async (clientId) => (await prisma.client.findUnique({ where: { id: clientId }, select: { organizationId: true } }))?.organizationId ?? null,
  clientModules: async (clientId, userIds) => {
    if (!userIds.length) return new Map();
    const rows = await prisma.clientMember.findMany({ where: { clientId, userId: { in: userIds } }, select: { userId: true, modules: true } });
    return new Map(rows.map((r) => [r.userId, r.modules]));
  },
  prefs: async (userIds) => {
    if (!userIds.length) return new Map();
    const rows = await prisma.pushPreference.findMany({ where: { userId: { in: userIds } }, select: { userId: true, events: true, clientIds: true } });
    return new Map(rows.map((r) => [r.userId, { events: r.events, clientIds: r.clientIds }]));
  },
  takeDedupe: async (key, windowMs, now) => {
    const cutoff = new Date(now.getTime() - windowMs);
    const rows = await prisma.$queryRaw<Array<{ key: string }>>`
      INSERT INTO push_dedupe (key, sent_at) VALUES (${key}, ${now})
      ON CONFLICT (key) DO UPDATE SET sent_at = EXCLUDED.sent_at WHERE push_dedupe.sent_at <= ${cutoff}
      RETURNING key`;
    if (Math.random() < 0.02) {
      // Faxina ocasional: travas com mais de 60 dias não servem mais
      void prisma.$executeRaw`DELETE FROM push_dedupe WHERE sent_at < ${new Date(now.getTime() - 60 * 86400_000)}`.catch(() => undefined);
    }
    return rows.length > 0;
  },
  releaseDedupe: async (key, at) => {
    await prisma.$executeRaw`DELETE FROM push_dedupe WHERE key = ${key} AND sent_at = ${at}`;
  },
  now: () => new Date(),
};

let testTransport: PushTransport | null = null;
let depsOverride: Partial<PushDeps> | null = null;

/** Só para testes: troca dependências (transporte, banco). null volta ao padrão. */
export function setPushDepsForTests(d: Partial<PushDeps> | null): void {
  depsOverride = d;
  testTransport = d?.transport ?? null;
}

function deps(): PushDeps {
  return { ...prismaPushDeps, transport: webPushTransport, ...(depsOverride ?? {}) } as PushDeps;
}

/** Envio desligado: PUSH_DISABLED=1, ou NODE_ENV=test sem transporte falso. */
export function pushDisabled(): boolean {
  if (process.env.PUSH_DISABLED === "1") return true;
  return process.env.NODE_ENV === "test" && !testTransport;
}

// ---------------------------------------------------------------------------
// Envio
// ---------------------------------------------------------------------------

async function eachLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/** Envia o payload às inscrições e trata a resposta de cada uma. Nunca lança. */
export async function sendToSubscriptions(subs: SubRow[], payload: PushPayload, opts: SendOpts = {}, d: PushDeps = deps()): Promise<SendSummary> {
  const sum: SendSummary = { sent: 0, failed: 0, removed: 0 };
  if (!subs.length || pushDisabled()) return sum;
  const body = JSON.stringify(normalizePayload(payload));
  const o: TransportOpts = { ttl: Math.max(0, Math.floor(opts.ttl ?? DEFAULT_TTL_S)), urgency: opts.urgency ?? "normal", ...(opts.authorize ? { authorize: opts.authorize } : {}) };
  let revoked = false;
  await eachLimit(subs, SEND_CONCURRENCY, async (s) => {
    try {
      // V6-6: conferência do chamador antes de cada envio (o transporte real confere de novo depois das chaves VAPID)
      if (revoked || (o.authorize && !(await o.authorize()))) {
        if (!revoked) logger.warn({ subId: s.id }, "Web Push: envio cancelado pelo chamador (autorização retirada)");
        revoked = true;
        return;
      }
      const r = await d.transport(s, body, o);
      if (r.revoked) {
        revoked = true;
        return;
      }
      if (r.statusCode >= 200 && r.statusCode < 300) {
        sum.sent++;
        await d.markSuccess(s.id, d.now());
        return;
      }
      sum.failed++;
      if (r.statusCode === 404 || r.statusCode === 410) {
        // Inscrição expirada ou cancelada no aparelho
        await d.remove(s.id);
        sum.removed++;
        return;
      }
      const failures = await d.markFailure(s.id, `HTTP ${r.statusCode || "rede"}${r.body ? `: ${r.body}` : ""}`);
      if (failures >= MAX_FAILURES) {
        await d.remove(s.id);
        sum.removed++;
      }
      logger.warn({ subId: s.id, status: r.statusCode, failures }, "Web Push: envio recusado");
    } catch (err) {
      sum.failed++;
      logger.warn({ subId: s.id, err: (err as Error)?.message }, "Web Push: falha no envio");
    }
  });
  return sum;
}

/** Push para todos os aparelhos do usuário. Nunca lança. */
export async function sendToUser(userId: string, payload: PushPayload, opts: SendOpts = {}): Promise<SendSummary> {
  return sendToUsers([userId], payload, opts);
}

/** Push para vários usuários (sem filtro de preferência: mensagens manuais e regras). Nunca lança. */
export async function sendToUsers(userIds: string[], payload: PushPayload, opts: SendOpts = {}, d: PushDeps = deps()): Promise<SendSummary> {
  try {
    if (pushDisabled() || !userIds.length) return { sent: 0, failed: 0, removed: 0 };
    return await sendToSubscriptions(await d.subsForUsers(userIds), payload, opts, d);
  } catch (err) {
    logger.error({ err: (err as Error)?.message }, "Web Push: falha ao enviar");
    return { sent: 0, failed: 0, removed: 0 };
  }
}

export interface NotifyEventInput {
  organizationId?: string | null;
  clientId?: string | null;
  payload: PushPayload;
  opts?: SendOpts;
  /** Só estes usuários (ex.: responsável pela tarefa). */
  onlyUserIds?: string[];
  /** Nunca estes (ex.: quem fez a mudança). */
  excludeUserIds?: string[];
  /** Tarefa visível ao cliente? false = usuários do cliente não recebem. */
  clientVisible?: boolean;
  /** Deduplicação persistente: no máximo um envio por chave na janela. */
  dedupe?: { key: string; windowMs: number };
}

export interface NotifyEventResult extends SendSummary {
  recipients: number;
  deduped: boolean;
}

const dedupeReleaseOnFail = () => process.env.PUSH_DEDUPE_RELEASE_ON_FAIL === "1";

/** Push de um evento para quem deve recebê-lo. Nunca lança. */
export async function notifyEvent(event: PushEvent, inp: NotifyEventInput, d: PushDeps = deps()): Promise<NotifyEventResult> {
  const res: NotifyEventResult = { sent: 0, failed: 0, removed: 0, recipients: 0, deduped: false };
  try {
    if (pushDisabled()) return res;
    const clientId = inp.clientId ?? null;
    let org = inp.organizationId ?? null;
    if (clientId) {
      const real = await d.clientOrg(clientId);
      if (!real || (org && org !== real)) return res; // cliente sumiu ou de outra organização
      org = real;
    }
    if (!org) return res;
    const members = await d.members(org);
    const pre = members.filter((m) => m.isActive && (!inp.onlyUserIds || inp.onlyUserIds.includes(m.userId)));
    if (!pre.length) return res;
    const restricted = pre.filter((m) => !isUnrestrictedRole(m.role)).map((m) => m.userId);
    const [clientModules, prefs] = await Promise.all([
      clientId ? d.clientModules(clientId, restricted) : Promise.resolve(new Map<string, string[]>()),
      d.prefs(pre.map((m) => m.userId)),
    ]);
    const userIds = resolveRecipients({
      event, clientId, members: pre, clientModules, prefs,
      onlyUserIds: inp.onlyUserIds ?? null, excludeUserIds: inp.excludeUserIds ?? null, clientVisible: inp.clientVisible,
    });
    res.recipients = userIds.length;
    if (!userIds.length) return res;
    // Dedupe só depois de saber que há destinatário (não gasta a janela à toa)
    const takenAt = d.now();
    const taken = !!inp.dedupe && (await d.takeDedupe(inp.dedupe.key, inp.dedupe.windowMs, takenAt));
    if (inp.dedupe && !taken) {
      res.deduped = true;
      return res;
    }
    try {
      Object.assign(res, await sendToUsers(userIds, inp.payload, inp.opts ?? {}, d));
    } finally {
      // D25 provisória: a janela só fica gasta se algo saiu
      if (taken && inp.dedupe && res.sent === 0 && dedupeReleaseOnFail() && d.releaseDedupe) {
        await d.releaseDedupe(inp.dedupe.key, takenAt).then(
          () => logger.info({ event, clientId, deduped: false, devolvida: true }, "Web Push: janela de dedupe devolvida"),
          (err) => logger.warn({ event, err: (err as Error)?.message }, "Web Push: falha ao devolver a janela"),
        );
      }
    }
    logger.info({ event, clientId, recipients: res.recipients, sent: res.sent, failed: res.failed }, "Web Push: evento enviado");
  } catch (err) {
    logger.error({ event, err: (err as Error)?.message }, "Web Push: falha no evento");
  }
  return res;
}

/** Erro de chave única do Prisma (upsert concorrente). */
export const isUniqueViolation = (err: unknown) => err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
