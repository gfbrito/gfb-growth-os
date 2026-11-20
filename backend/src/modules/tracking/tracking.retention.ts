/**
 * Retenção da coleta do site (DB-4, LGPD-2, LGPD-3). Job diário dentro do processo:
 * - apaga events_raw e checkout_intents com mais de 90 dias (em lotes, pelo índice de created_at);
 * - checkout_intents com mais de 7 dias (prazo em que a Meta ainda aceita o Purchase) ficam sem PII
 *   em claro: IP vira HMAC com chave (utils/ipHash.ts), lead_email/lead_phone viram SHA-256;
 * - events_raw que ainda tenha IP em claro (gravado antes desta versão) vira hash;
 * - avisa o operador (alertOps) se algum pixel ativo está com código de teste da Meta: com ele,
 *   os eventos reais entram como teste e não otimizam a campanha (TRK-14).
 * Heartbeat "tracking-retention" no /health/ready; TRACKING_RETENTION_DISABLED=1 desliga.
 */
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { trackTimer } from "../../utils/shutdown.js";
import { beatFail, beatOk, beatStart, registerScheduler } from "../ops/heartbeat.js";
import { alertOps } from "../ops/alertOps.js";
import { hashIpKeyed } from "../../utils/ipHash.js";

export const RETENTION_DAYS = 90;
export const INTENT_PII_DAYS = 7;
const BATCH = 5000;
/** Teto de lotes por tabela por execução (o resto fica para o dia seguinte). */
const MAX_BATCHES = 200;
const TICK_MS = 24 * 3600_000;
const FIRST_TICK_MS = 15 * 60_000;

/** Datas de corte. Pura. */
export function retentionCutoffs(now: Date): { purgeBefore: Date; anonymizeIntentsBefore: Date } {
  return {
    purgeBefore: new Date(now.getTime() - RETENTION_DAYS * 86400_000),
    anonymizeIntentsBefore: new Date(now.getTime() - INTENT_PII_DAYS * 86400_000),
  };
}

/** Texto do aviso de código de teste ativo (null se não houver). Pura. */
export function testCodeAlertText(pixels: Array<{ pixelId: string; testCode: string | null; clientName: string }>): string | null {
  const active = pixels.filter((p) => p.testCode);
  if (!active.length) return null;
  const list = active.map((p) => `${p.clientName} (pixel ${p.pixelId}, código ${p.testCode})`).join("; ");
  return `Código de teste da Meta ativo em ${active.length} pixel(s): ${list}. Enquanto estiver preenchido, os eventos reais entram como teste e não otimizam as campanhas. Apague o código na tela do pixel depois do teste.`;
}

async function deleteInBatches(table: "events_raw" | "checkout_intents", before: Date): Promise<number> {
  let total = 0;
  for (let i = 0; i < MAX_BATCHES; i++) {
    const n =
      table === "events_raw"
        ? await prisma.$executeRaw`DELETE FROM "events_raw" WHERE "id" IN (SELECT "id" FROM "events_raw" WHERE "created_at" < ${before} LIMIT ${BATCH})`
        : await prisma.$executeRaw`DELETE FROM "checkout_intents" WHERE "id" IN (SELECT "id" FROM "checkout_intents" WHERE "created_at" < ${before} LIMIT ${BATCH})`;
    total += n;
    if (n < BATCH) break;
  }
  return total;
}

const IP_BATCH = 1000;

/**
 * Troca o IP em claro pelo hash com chave (utils/ipHash.ts), em lotes. Hash antigo (hex de 64,
 * inclusive o SHA-256 puro de antes) fica como está. `before` null = a tabela inteira.
 */
async function hashIpsInBatches(table: "events_raw" | "checkout_intents", before: Date | null): Promise<number> {
  const hex = "^[0-9a-f]{64}$";
  let total = 0;
  for (let i = 0; i < MAX_BATCHES; i++) {
    const rows: Array<{ id: string; ip_address: string }> =
      table === "events_raw"
        ? await prisma.$queryRaw`SELECT "id", "ip_address" FROM "events_raw" WHERE "ip_address" IS NOT NULL AND "ip_address" !~ ${hex} LIMIT ${IP_BATCH}`
        : await prisma.$queryRaw`SELECT "id", "ip_address" FROM "checkout_intents" WHERE "created_at" < ${before ?? new Date(0)} AND "ip_address" IS NOT NULL AND "ip_address" !~ ${hex} LIMIT ${IP_BATCH}`;
    if (!rows.length) break;
    const ids = rows.map((r) => r.id);
    const hashes = rows.map((r) => hashIpKeyed(r.ip_address) ?? "");
    const n =
      table === "events_raw"
        ? await prisma.$executeRaw`UPDATE "events_raw" AS t SET "ip_address" = v.h FROM unnest(${ids}::text[], ${hashes}::text[]) AS v(id, h) WHERE t."id" = v.id`
        : await prisma.$executeRaw`UPDATE "checkout_intents" AS t SET "ip_address" = v.h FROM unnest(${ids}::text[], ${hashes}::text[]) AS v(id, h) WHERE t."id" = v.id`;
    total += n;
    if (rows.length < IP_BATCH) break;
  }
  return total;
}

export async function runTrackingRetentionOnce(now = new Date()): Promise<Record<string, number>> {
  const { purgeBefore, anonymizeIntentsBefore } = retentionCutoffs(now);
  const eventsDeleted = await deleteInBatches("events_raw", purgeBefore);
  const intentsDeleted = await deleteInBatches("checkout_intents", purgeBefore);
  const hex = "^[0-9a-f]{64}$";
  // IP: HMAC com chave calculado aqui (o Postgres não tem a chave); e-mail/telefone: SHA-256 (formato da Meta)
  const intentsIpHashed = await hashIpsInBatches("checkout_intents", anonymizeIntentsBefore);
  const intentsAnonymized = await prisma.$executeRaw`
    UPDATE "checkout_intents" SET
      "lead_email" = CASE WHEN "lead_email" IS NULL OR "lead_email" ~ ${hex} THEN "lead_email" ELSE encode(sha256(convert_to(lower(trim("lead_email")), 'UTF8')), 'hex') END,
      "lead_phone" = CASE WHEN "lead_phone" IS NULL OR "lead_phone" ~ ${hex} THEN "lead_phone" ELSE encode(sha256(convert_to(regexp_replace("lead_phone", ${"[^0-9]"}, '', 'g'), 'UTF8')), 'hex') END
    WHERE "created_at" < ${anonymizeIntentsBefore}
      AND (("lead_email" IS NOT NULL AND "lead_email" !~ ${hex})
        OR ("lead_phone" IS NOT NULL AND "lead_phone" !~ ${hex}))`;
  const eventsIpHashed = await hashIpsInBatches("events_raw", null);

  const pixels = await prisma.clientPixel.findMany({
    where: { isActive: true, testCode: { not: null } },
    select: { pixelId: true, testCode: true, client: { select: { name: true } } },
  });
  const warn = testCodeAlertText(pixels.filter((p) => p.testCode?.trim()).map((p) => ({ pixelId: p.pixelId, testCode: p.testCode, clientName: p.client.name })));
  if (warn) void alertOps("tracking-test-code", warn);

  return { eventsDeleted, intentsDeleted, intentsAnonymized, intentsIpHashed, eventsIpHashed, pixelsWithTestCode: pixels.length };
}

let started = false;
let ticking = false;

async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  beatStart("tracking-retention");
  try {
    const stats = await runTrackingRetentionOnce();
    beatOk("tracking-retention");
    logger.info(stats, "Retenção do rastreamento do site");
  } catch (err) {
    beatFail("tracking-retention", err);
    logger.error({ err: (err as Error)?.message }, "Retenção do rastreamento: falha");
  } finally {
    ticking = false;
  }
}

/** Chamado no boot (server.ts). TRACKING_RETENTION_DISABLED=1 desliga. */
export function startTrackingRetention(): void {
  if (started) return;
  if (process.env.NODE_ENV === "test" || process.env.TRACKING_RETENTION_DISABLED === "1") return;
  started = true;
  registerScheduler("tracking-retention", { intervalMs: TICK_MS, firstDelayMs: FIRST_TICK_MS, maxRunMs: 2 * 3600_000 });
  const first = trackTimer(setTimeout(() => {
    void tick();
    const iv = trackTimer(setInterval(() => void tick(), TICK_MS));
    iv.unref?.();
  }, FIRST_TICK_MS));
  first.unref?.();
}
