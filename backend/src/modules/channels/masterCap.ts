/**
 * V3.14b (C3): teto diário do número mestre oficial e recusa de categoria MARKETING.
 * - Tudo atrás de WHATSAPP_MASTER_CAP_ENABLED=1 E WHATSAPP_TEMPLATES_ENABLED=1 (desligadas por padrão).
 *   Ligar só WHATSAPP_MASTER_CAP_ENABLED sem WHATSAPP_TEMPLATES_ENABLED não derruba o mestre: mantém o
 *   comportamento anterior e avisa uma vez no log.
 * - Teto padrão conservador: 250 envios/dia (faixa inicial da Meta; D79 ainda aberta, R18 estima ~60/dia).
 * - ADMIN só pode configurar o teto para baixo; OWNER/SUPER_ADMIN podem ajustar com motivo em governance_events.
 * - Reserva de vaga atômica no Postgres (INSERT ... ON CONFLICT DO UPDATE em app_settings por organização e conta),
 *   sem migração, resistente a concorrência, com alerta único ao cruzar 80% do teto no dia (BRT) e devolução de vaga
 *   em recusa definitiva 4xx da Meta que não seja limite.
 * - Sem import de services/db.js, config/env.ts ou utils/logger.ts no topo (unitário roda sem variáveis).
 */

/** "1" indica que a chave WHATSAPP_MASTER_CAP_ENABLED está ligada no ambiente. */
export function masterCapEnabled(): boolean {
  return process.env.WHATSAPP_MASTER_CAP_ENABLED === "1";
}

/**
 * V3.14b efetivamente ativa: exige WHATSAPP_MASTER_CAP_ENABLED=1 E WHATSAPP_TEMPLATES_ENABLED=1.
 * Sem WHATSAPP_TEMPLATES_ENABLED, o teto e a recusa permanecem inativos para não derrubar o mestre.
 */
export function masterGuardActive(
  capOn: boolean = masterCapEnabled(),
  templatesOn: boolean = process.env.WHATSAPP_TEMPLATES_ENABLED === "1",
): boolean {
  return capOn && templatesOn;
}

let warnedMissingTemplates = false;

/** Registra aviso uma única vez quando WHATSAPP_MASTER_CAP_ENABLED=1 está sem WHATSAPP_TEMPLATES_ENABLED=1. */
export function warnMasterCapMissingTemplatesOnce(log: MasterCapLogger): boolean {
  if (warnedMissingTemplates) return false;
  warnedMissingTemplates = true;
  log.warn(
    { tipo: "whatsapp_master_cap_sem_templates" },
    "WHATSAPP_MASTER_CAP_ENABLED=1 exige WHATSAPP_TEMPLATES_ENABLED=1; teto do mestre e recusa de MARKETING ficam inativos",
  );
  return true;
}

/** Só para testes: limpa a trava do aviso único de dependência de chaves. */
export function resetMasterCapWarnForTests(): void {
  warnedMissingTemplates = false;
}

/** Valor padrão conservador do teto diário do número mestre (faixa inicial da Meta; provisório até D79). */
export const MASTER_DAILY_CAP_DEFAULT = 250;
export const MASTER_DAILY_CAP_MIN = 1;
export const MASTER_DAILY_CAP_HARD_MAX = 10_000;
export const MASTER_CAP_ALERT_PCT = 80;
export const MASTER_COUNT_RETENTION_DAYS = 7;

export const MASTER_CAP_KEY_PREFIX = "whatsapp.master.cap:";
export const MASTER_COUNT_KEY_PREFIX = "whatsapp.master.count:";

export const MASTER_MARKETING_REFUSED_TEXT =
  "Modelo da categoria MARKETING recusado no número mestre da agência. Ajuste a categoria do modelo para utilidade na Meta antes de enviar pelo mestre.";

export function masterCapReachedText(cap: number): string {
  return `Teto diário do número mestre atingido (${cap} envios hoje). Novos envios pelo mestre ficam recusados até a meia-noite.`;
}

export function masterCapAlertText(sentToday: number, dailyCap: number): string {
  const pct = dailyCap > 0 ? Math.min(100, Math.floor((sentToday * 100) / dailyCap)) : 100;
  return `Número da agência: ${pct}% do teto de hoje (${sentToday} de ${dailyCap} envios). Ao atingir o teto, novos envios pelo mestre ficam recusados até a meia-noite.`;
}

export function masterMarketingReclassifiedText(templateName: string, language: string): string {
  return `Número da agência: o modelo ${templateName} (${language}) foi classificado como MARKETING pela Meta e ficou bloqueado no número mestre.`;
}

const BRT_OFFSET_MS = 3 * 3600_000;

/** Dia no fuso de Brasília (YYYY-MM-DD, UTC-3 fixo), igual a sendGate.ts e db.ts. */
export function brtDayKey(now: Date = new Date()): string {
  return new Date(now.getTime() - BRT_OFFSET_MS).toISOString().slice(0, 10);
}

/** Quantidade a partir da qual o alerta de 80% dispara no dia. */
export function masterCapAlertThreshold(cap: number): number {
  const safe = Math.max(MASTER_DAILY_CAP_MIN, Math.floor(cap));
  return Math.max(1, Math.ceil((safe * MASTER_CAP_ALERT_PCT) / 100));
}

export function masterCapKey(cloudAccountId: string): string {
  return `${MASTER_CAP_KEY_PREFIX}${cloudAccountId}`;
}

export function masterCountKey(cloudAccountId: string, day: string): string {
  return `${MASTER_COUNT_KEY_PREFIX}${cloudAccountId}:${day}`;
}

/** Códigos de erro da Meta ligados a limite de taxa, spam ou excesso de envios (não devolvem vaga do teto). */
export const META_RATE_LIMIT_CODES: ReadonlySet<number> = new Set([4, 80007, 130429, 131048, 131049, 131056]);

/**
 * Decide se a resposta da Meta deve devolver a vaga reservada no teto diário:
 * - Devolve só em recusa definitiva (ambiguo === false) com HTTP 4xx que não seja 429 nem código de limite da Meta.
 * - Ambíguo (timeout, rede, 2xx inválido), 5xx, 429 ou limite nunca devolvem vaga.
 */
export function shouldRefundMasterCapSlot(res: {
  ok: boolean;
  ambiguo?: boolean;
  httpStatus?: number | null;
  code?: number | null;
}): boolean {
  if (res.ok) return false;
  if (res.ambiguo !== false) return false;
  const status = res.httpStatus;
  if (typeof status !== "number" || status < 400 || status >= 500 || status === 429) return false;
  if (typeof res.code === "number" && META_RATE_LIMIT_CODES.has(res.code)) return false;
  return true;
}

export interface TemplateWebhookUpdate {
  wabaId: string;
  field: "template_category_update" | "message_template_status_update";
  name: string;
  language: string;
  metaTemplateId: string | null;
  newCategory: string | null;
  newStatus: string | null;
  statusReason: string | null;
}

/** Situações de modelo reconhecidas pela sincronização com a Meta. */
export const SYNC_TEMPLATE_STATUSES: ReadonlySet<string> = new Set([
  "APPROVED",
  "PENDING",
  "REJECTED",
  "PAUSED",
  "DISABLED",
]);

/**
 * Converte `event` do webhook `message_template_status_update` para a situação gravada na sincronização.
 * - REINSTATED vira APPROVED (volta a liberar o envio).
 * - FLAGGED e qualquer valor desconhecido retornam null (ignorados; não alteram o status).
 */
export function mapTemplateWebhookStatus(rawEvent: unknown): string | null {
  if (typeof rawEvent !== "string") return null;
  const up = rawEvent.trim().toUpperCase();
  if (up === "REINSTATED") return "APPROVED";
  return SYNC_TEMPLATE_STATUSES.has(up) ? up : null;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function nonEmptyStr(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function idStr(v: unknown): string | null {
  if (typeof v === "string" && v.trim()) return v.trim();
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return null;
}

/**
 * Extrai atualizações de categoria (`template_category_update`) e de situação
 * (`message_template_status_update`) do corpo do webhook da Meta. Pura.
 * Cada evento carrega só o campo que lhe pertence (categoria OU situação/motivo).
 */
export function extractTemplateWebhookUpdates(body: unknown): TemplateWebhookUpdate[] {
  const root = asRecord(body);
  if (!root || !Array.isArray(root.entry)) return [];
  const out: TemplateWebhookUpdate[] = [];
  for (const rawEntry of root.entry) {
    const entry = asRecord(rawEntry);
    const wabaId = nonEmptyStr(entry?.id);
    if (!wabaId || !Array.isArray(entry?.changes)) continue;
    for (const rawChange of entry.changes) {
      const change = asRecord(rawChange);
      const field = nonEmptyStr(change?.field);
      const val = asRecord(change?.value);
      if (!val) continue;
      if (field === "template_category_update") {
        const name = nonEmptyStr(val.message_template_name);
        const language = nonEmptyStr(val.message_template_language);
        const newCategory = nonEmptyStr(val.new_category ?? val.category)?.toUpperCase() ?? null;
        if (!name || !language || !newCategory) continue;
        out.push({
          wabaId,
          field,
          name,
          language,
          metaTemplateId: idStr(val.message_template_id),
          newCategory,
          newStatus: null,
          statusReason: null,
        });
      } else if (field === "message_template_status_update") {
        const name = nonEmptyStr(val.message_template_name);
        const language = nonEmptyStr(val.message_template_language);
        const newStatus = mapTemplateWebhookStatus(val.event);
        if (!name || !language || !newStatus) continue;
        const reason = nonEmptyStr(val.reason);
        out.push({
          wabaId,
          field,
          name,
          language,
          metaTemplateId: idStr(val.message_template_id),
          newCategory: null,
          newStatus,
          statusReason: reason && reason.toUpperCase() !== "NONE" ? reason : null,
        });
      }
    }
  }
  return out;
}

export type CapChangeVerdict =
  | { ok: true; nextCap: number }
  | { ok: false; status: 400 | 403; code: string; error: string };

/**
 * Valida pedido de alteração do teto diário do número mestre:
 * - Usuário restrito (scoped) ou fora de OWNER/SUPER_ADMIN/ADMIN: 403.
 * - ADMIN: só pode reduzir (requestedCap <= currentCap); tentativa de subir retorna 403.
 * - OWNER/SUPER_ADMIN: pode ajustar dentro da faixa permitida, sempre com motivo obrigatório.
 */
export function validateMasterCapChange(params: {
  role: string | null | undefined;
  scoped: boolean;
  currentCap: number;
  requestedCap: unknown;
  motivo: unknown;
}): CapChangeVerdict {
  if (params.scoped) {
    return { ok: false, status: 403, code: "FORBIDDEN", error: "Apenas a agência pode alterar o teto do número mestre." };
  }
  const role = String(params.role ?? "");
  const isOwner = role === "OWNER" || role === "SUPER_ADMIN";
  const isAdmin = role === "ADMIN";
  if (!isOwner && !isAdmin) {
    return { ok: false, status: 403, code: "FORBIDDEN", error: "Sem permissão para alterar o teto do número mestre." };
  }
  const cap = typeof params.requestedCap === "number" ? params.requestedCap : Number(params.requestedCap);
  if (!Number.isInteger(cap) || cap < MASTER_DAILY_CAP_MIN || cap > MASTER_DAILY_CAP_HARD_MAX) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_CAP",
      error: `Teto diário inválido. Informe um número inteiro entre ${MASTER_DAILY_CAP_MIN} e ${MASTER_DAILY_CAP_HARD_MAX}.`,
    };
  }
  const motivo = typeof params.motivo === "string" ? params.motivo.trim() : "";
  if (!motivo) {
    return { ok: false, status: 400, code: "MOTIVO_OBRIGATORIO", error: "Informe o motivo da alteração do teto." };
  }
  if (isAdmin && cap > params.currentCap) {
    return {
      ok: false,
      status: 403,
      code: "CAP_INCREASE_FORBIDDEN",
      error: `ADMIN só pode reduzir o teto diário do número mestre (atual: ${params.currentCap}). Peça ao OWNER para aumentar.`,
    };
  }
  return { ok: true, nextCap: cap };
}

function parseStoredCap(value: unknown): number {
  if (!value || typeof value !== "object" || Array.isArray(value)) return MASTER_DAILY_CAP_DEFAULT;
  const raw = (value as { dailyCap?: unknown }).dailyCap;
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(n) || n < MASTER_DAILY_CAP_MIN || n > MASTER_DAILY_CAP_HARD_MAX) return MASTER_DAILY_CAP_DEFAULT;
  return n;
}

function parseStoredCount(value: unknown): number {
  if (!value || typeof value !== "object" || Array.isArray(value)) return 0;
  const raw = (value as { count?: unknown }).count;
  const n = typeof raw === "number" ? raw : Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : 0;
}

export interface MasterCapLogger {
  info: (obj: Record<string, unknown>, msg: string) => void;
  warn: (obj: Record<string, unknown>, msg: string) => void;
}

export type MasterCapReservation =
  | { ok: true; skipped?: boolean; sentToday?: number; dailyCap?: number; alerted80?: boolean }
  | { ok: false; motivo: string; dailyCap: number; sentToday: number };

export interface ReserveMasterCapDeps {
  db?: Awaited<typeof import("../../services/db.js")>["prisma"];
  log?: MasterCapLogger;
  alertOps?: (key: string, message: string) => Promise<void> | void;
  now?: () => Date;
}

async function getPrisma(db?: ReserveMasterCapDeps["db"]) {
  return db ?? (await import("../../services/db.js")).prisma;
}

async function getLogger(log?: MasterCapLogger): Promise<MasterCapLogger> {
  return log ?? (await import("../../utils/logger.js")).logger;
}

async function fireAlert(
  alertFn: ReserveMasterCapDeps["alertOps"],
  key: string,
  message: string,
  log: MasterCapLogger,
): Promise<void> {
  try {
    const fn = alertFn ?? (await import("../ops/alertOps.js")).alertOps;
    await fn(key, message);
  } catch (err) {
    log.warn({ tipo: "whatsapp_master_alerta_falhou", alertKey: key, err: String((err as Error)?.message ?? err).slice(0, 120) }, "WhatsApp mestre: falha ao disparar alerta");
  }
}

export interface MasterDailyStatus {
  cloudAccountId: string;
  organizationId: string;
  day: string;
  dailyCap: number;
  defaultCap: number;
  sentToday: number;
  remaining: number;
  alertThreshold: number;
}

/** Lê a situação do teto diário de uma conta mestre da organização (null se não existir ou for de outra organização). */
export async function readMasterDailyStatus(
  organizationId: string,
  cloudAccountId: string,
  deps: { db?: ReserveMasterCapDeps["db"]; now?: () => Date } = {},
): Promise<MasterDailyStatus | null> {
  const prisma = await getPrisma(deps.db);
  const acc = await prisma.whatsAppCloudAccount.findUnique({
    where: { id: cloudAccountId },
    select: { id: true, channelAccount: { select: { organizationId: true, scope: true, channel: true } } },
  });
  if (!acc || acc.channelAccount.channel !== "whatsapp" || acc.channelAccount.scope !== "MASTER" || acc.channelAccount.organizationId !== organizationId) {
    return null;
  }
  const day = brtDayKey((deps.now ?? (() => new Date()))());
  const [capRow, countRow] = await Promise.all([
    prisma.appSetting.findUnique({ where: { organizationId_key: { organizationId, key: masterCapKey(cloudAccountId) } }, select: { value: true } }),
    prisma.appSetting.findUnique({ where: { organizationId_key: { organizationId, key: masterCountKey(cloudAccountId, day) } }, select: { value: true } }),
  ]);
  const dailyCap = parseStoredCap(capRow?.value);
  const sentToday = parseStoredCount(countRow?.value);
  return {
    cloudAccountId,
    organizationId,
    day,
    dailyCap,
    defaultCap: MASTER_DAILY_CAP_DEFAULT,
    sentToday,
    remaining: Math.max(0, dailyCap - sentToday),
    alertThreshold: masterCapAlertThreshold(dailyCap),
  };
}

export type SetMasterCapResult =
  | { ok: true; previousCap: number; dailyCap: number; day: string; sentToday: number; remaining: number }
  | { ok: false; status: 400 | 403 | 404; code: string; error: string };

/**
 * Configura o teto diário do número mestre da organização (exige WHATSAPP_MASTER_CAP_ENABLED=1 e WHATSAPP_TEMPLATES_ENABLED=1).
 * ADMIN só pode reduzir; OWNER/SUPER_ADMIN podem subir ou baixar. Sempre grava em governance_events.
 */
export async function setMasterDailyCap(
  params: {
    organizationId: string;
    cloudAccountId: string;
    actorUserId: string;
    role: string | null | undefined;
    scoped: boolean;
    requestedCap: unknown;
    motivo: unknown;
  },
  deps: { db?: ReserveMasterCapDeps["db"]; log?: MasterCapLogger; now?: () => Date; enabled?: () => boolean } = {},
): Promise<SetMasterCapResult> {
  if (!(deps.enabled ?? (() => masterGuardActive()))()) {
    return { ok: false, status: 404, code: "NOT_FOUND", error: "Não encontrado" };
  }
  const prisma = await getPrisma(deps.db);
  const log = await getLogger(deps.log);
  const now = (deps.now ?? (() => new Date()))();
  const day = brtDayKey(now);
  const capKey = masterCapKey(params.cloudAccountId);
  const cntKey = masterCountKey(params.cloudAccountId, day);

  const result = await prisma.$transaction(async (tx): Promise<SetMasterCapResult> => {
    const acc = await tx.whatsAppCloudAccount.findUnique({
      where: { id: params.cloudAccountId },
      select: { id: true, channelAccount: { select: { organizationId: true, scope: true, channel: true } } },
    });
    if (
      !acc ||
      acc.channelAccount.channel !== "whatsapp" ||
      acc.channelAccount.scope !== "MASTER" ||
      acc.channelAccount.organizationId !== params.organizationId
    ) {
      return { ok: false, status: 404, code: "MASTER_ACCOUNT_NOT_FOUND", error: "Conta oficial mestre não encontrada" };
    }

    // Trava a linha de configuração (se existir) para serializar alterações concorrentes de teto.
    const locked = await tx.$queryRaw<Array<{ value: unknown }>>`
      SELECT value FROM app_settings
      WHERE organization_id = ${params.organizationId} AND key = ${capKey}
      FOR UPDATE`;
    const currentCap = parseStoredCap(locked[0]?.value);

    const check = validateMasterCapChange({
      role: params.role,
      scoped: params.scoped,
      currentCap,
      requestedCap: params.requestedCap,
      motivo: params.motivo,
    });
    if (!check.ok) return check;

    const motivo = String(params.motivo).trim().slice(0, 500);
    const nextValue = { dailyCap: check.nextCap, updatedAt: now.toISOString(), updatedBy: params.actorUserId };
    await tx.appSetting.upsert({
      where: { organizationId_key: { organizationId: params.organizationId, key: capKey } },
      create: { organizationId: params.organizationId, key: capKey, value: nextValue, updatedBy: params.actorUserId },
      update: { value: nextValue, updatedBy: params.actorUserId },
    });

    const target = `master.dailyCap:${params.cloudAccountId}`;
    const before = JSON.stringify({ dailyCap: currentCap });
    const after = JSON.stringify({ dailyCap: check.nextCap });
    await tx.$executeRaw`
      INSERT INTO governance_events (organization_id, client_id, actor_user_id, kind, target, before, after, motivo)
      VALUES (${params.organizationId}, NULL, ${params.actorUserId}, 'teto', ${target}, ${before}::jsonb, ${after}::jsonb, ${motivo})`;

    const countRow = await tx.appSetting.findUnique({
      where: { organizationId_key: { organizationId: params.organizationId, key: cntKey } },
      select: { value: true },
    });
    const sentToday = parseStoredCount(countRow?.value);
    return {
      ok: true,
      previousCap: currentCap,
      dailyCap: check.nextCap,
      day,
      sentToday,
      remaining: Math.max(0, check.nextCap - sentToday),
    };
  });

  if (result.ok) {
    log.info(
      {
        audit: "whatsapp.master.cap.updated",
        organizationId: params.organizationId,
        cloudAccountId: params.cloudAccountId,
        actorUserId: params.actorUserId,
        previousCap: result.previousCap,
        dailyCap: result.dailyCap,
      },
      "WhatsApp mestre: teto diário atualizado",
    );
  }
  return result;
}

/**
 * Reserva atomicamente 1 vaga no teto diário do número mestre.
 * - Contas que não são MASTER passam sem contar (skipped: true).
 * - Usa um único INSERT ... ON CONFLICT DO UPDATE no Postgres para garantir exatidão sob concorrência.
 * - Ao cruzar 80% do teto pela primeira vez no dia, dispara alerta ao operador (sem bloquear o envio).
 */
export async function reserveMasterDailySlot(
  account: { id: string; organizationId?: string | null; scope?: string | null },
  deps: ReserveMasterCapDeps = {},
): Promise<MasterCapReservation> {
  const prisma = await getPrisma(deps.db);
  const log = await getLogger(deps.log);
  const now = (deps.now ?? (() => new Date()))();

  let organizationId = account.organizationId ?? null;
  let scope = account.scope ?? null;
  if (!organizationId || !scope) {
    const row = await prisma.whatsAppCloudAccount.findUnique({
      where: { id: account.id },
      select: { channelAccount: { select: { organizationId: true, scope: true, channel: true } } },
    });
    if (!row || row.channelAccount.channel !== "whatsapp") {
      log.warn({ tipo: "whatsapp_master_teto_conta_ausente", cloudAccountId: account.id }, "WhatsApp mestre: conta não encontrada para conferir teto diário");
      return { ok: false, motivo: "conta oficial não encontrada para conferir o teto diário", dailyCap: 0, sentToday: 0 };
    }
    organizationId = row.channelAccount.organizationId;
    scope = row.channelAccount.scope;
  }

  if (scope.toUpperCase() !== "MASTER") {
    return { ok: true, skipped: true };
  }

  const day = brtDayKey(now);
  const capKey = masterCapKey(account.id);
  const cntKey = masterCountKey(account.id, day);

  const rows = await prisma.$queryRaw<Array<{ count: number; alert_80_at: number | null; daily_cap: number }>>`
    WITH cfg AS (
      SELECT LEAST(GREATEST(
        COALESCE(
          (SELECT (value->>'dailyCap')::int
             FROM app_settings
            WHERE organization_id = ${organizationId}
              AND key = ${capKey}
              AND (value->>'dailyCap') ~ '^[0-9]+$'),
          ${MASTER_DAILY_CAP_DEFAULT}
        ),
        ${MASTER_DAILY_CAP_MIN}
      ), ${MASTER_DAILY_CAP_HARD_MAX})::int AS cap
    ),
    thr AS (
      SELECT cap, GREATEST(1, CEIL((cap * ${MASTER_CAP_ALERT_PCT})::numeric / 100)::int)::int AS thr80
      FROM cfg
    )
    INSERT INTO app_settings (organization_id, key, value, updated_at)
    SELECT
      ${organizationId},
      ${cntKey},
      jsonb_build_object('count', 1, 'alert80At', CASE WHEN 1 >= thr.thr80 THEN 1 ELSE NULL END),
      now()
    FROM thr
    ON CONFLICT (organization_id, key)
    DO UPDATE SET
      value = jsonb_build_object(
        'count',
        (CASE WHEN (app_settings.value->>'count') ~ '^[0-9]+$' THEN (app_settings.value->>'count')::int ELSE 0 END) + 1,
        'alert80At',
        COALESCE(
          CASE WHEN (app_settings.value->>'alert80At') ~ '^[0-9]+$' THEN (app_settings.value->>'alert80At')::int ELSE NULL END,
          CASE
            WHEN (CASE WHEN (app_settings.value->>'count') ~ '^[0-9]+$' THEN (app_settings.value->>'count')::int ELSE 0 END) + 1 >= (SELECT thr80 FROM thr)
            THEN (CASE WHEN (app_settings.value->>'count') ~ '^[0-9]+$' THEN (app_settings.value->>'count')::int ELSE 0 END) + 1
            ELSE NULL
          END
        )
      ),
      updated_at = now()
    WHERE (CASE WHEN (app_settings.value->>'count') ~ '^[0-9]+$' THEN (app_settings.value->>'count')::int ELSE 0 END) < (SELECT cap FROM thr)
    RETURNING
      (value->>'count')::int AS count,
      CASE WHEN (value->>'alert80At') ~ '^[0-9]+$' THEN (value->>'alert80At')::int ELSE NULL END AS alert_80_at,
      (SELECT cap FROM thr) AS daily_cap`;

  if (rows.length === 0) {
    const [capRow, countRow] = await Promise.all([
      prisma.appSetting.findUnique({ where: { organizationId_key: { organizationId, key: capKey } }, select: { value: true } }),
      prisma.appSetting.findUnique({ where: { organizationId_key: { organizationId, key: cntKey } }, select: { value: true } }),
    ]);
    const dailyCap = parseStoredCap(capRow?.value);
    const sentToday = parseStoredCount(countRow?.value);
    log.warn(
      { tipo: "whatsapp_master_teto_atingido", organizationId, cloudAccountId: account.id, day, sentToday, dailyCap },
      "WhatsApp mestre: teto diário atingido; envio recusado",
    );
    return { ok: false, motivo: masterCapReachedText(dailyCap), dailyCap, sentToday };
  }

  const { count, alert_80_at: alert80At, daily_cap: dailyCap } = rows[0];
  const alerted80 = alert80At !== null && alert80At === count;
  if (alerted80) {
    const msg = masterCapAlertText(count, dailyCap);
    log.warn(
      { tipo: "whatsapp_master_teto_80pct", organizationId, cloudAccountId: account.id, day, sentToday: count, dailyCap },
      "WhatsApp mestre: atingiu 80% do teto diário",
    );
    await fireAlert(deps.alertOps, `master-cap:${organizationId}:${account.id}:${day}`, msg, log);
  }
  return { ok: true, sentToday: count, dailyCap, alerted80 };
}

/**
 * Devolve atomicamente 1 vaga ao contador diário do número mestre após recusa definitiva 4xx da Meta
 * (sem limite e sem ambiguidade). Preserva alert80At e nunca baixa abaixo de zero.
 */
export async function releaseMasterDailySlot(
  account: { id: string; organizationId?: string | null; scope?: string | null },
  deps: Pick<ReserveMasterCapDeps, "db" | "log" | "now"> = {},
): Promise<boolean> {
  const prisma = await getPrisma(deps.db);
  const log = await getLogger(deps.log);
  const now = (deps.now ?? (() => new Date()))();

  let organizationId = account.organizationId ?? null;
  let scope = account.scope ?? null;
  if (!organizationId || !scope) {
    const row = await prisma.whatsAppCloudAccount.findUnique({
      where: { id: account.id },
      select: { channelAccount: { select: { organizationId: true, scope: true, channel: true } } },
    });
    if (!row || row.channelAccount.channel !== "whatsapp") return false;
    organizationId = row.channelAccount.organizationId;
    scope = row.channelAccount.scope;
  }
  if (scope.toUpperCase() !== "MASTER") return false;

  const day = brtDayKey(now);
  const cntKey = masterCountKey(account.id, day);
  const rows = await prisma.$queryRaw<Array<{ count: number }>>`
    UPDATE app_settings
       SET value = jsonb_set(
             value,
             '{count}',
             to_jsonb(GREATEST(0, (CASE WHEN (value->>'count') ~ '^[0-9]+$' THEN (value->>'count')::int ELSE 0 END) - 1)),
             true
           ),
           updated_at = now()
     WHERE organization_id = ${organizationId}
       AND key = ${cntKey}
       AND (CASE WHEN (value->>'count') ~ '^[0-9]+$' THEN (value->>'count')::int ELSE 0 END) > 0
     RETURNING (value->>'count')::int AS count`;

  if (rows.length > 0) {
    log.info(
      { tipo: "whatsapp_master_teto_vaga_devolvida", organizationId, cloudAccountId: account.id, day, sentToday: rows[0].count },
      "WhatsApp mestre: vaga devolvida após recusa definitiva da Meta",
    );
    return true;
  }
  return false;
}
