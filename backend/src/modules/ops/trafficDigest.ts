/**
 * Resumo diário de alertas de tráfego (P1-20, ADS-9, CS-6).
 *
 * Todo dia a partir das 08:00 BRT (uma vez por dia; conferido pelo monitor a cada 5 min), avalia os
 * alertas do "Atenção agora" (buildAlertas → traffic.alerts.ts, o mesmo cálculo da tela) de cada
 * conta de anúncios dos clientes ativos com token válido e manda UM e-mail/WhatsApp ao operador
 * (OPS_ALERT_EMAIL / OPS_ALERT_WHATSAPP) só com os alertas crítico/alto NOVOS, por cliente.
 * "Novo" = não estava no resumo anterior daquela conta. Sem nada novo, nada é enviado.
 * Estado em app_settings "ops.trafficDigest" { lastDate, seen: { "<clientId>|<conta>": [ids] } }.
 * TRAFFIC_DIGEST_DISABLED=1 desliga.
 */
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { buildAlertas } from "../traffic/traffic.analytics.js";
import { normAct } from "../traffic/traffic.scheduler.js";
import type { AlertaDTO } from "../traffic/traffic.types.js";
import { sendOpsMessage } from "./alertOps.js";

export const DIGEST_KEY = "ops.trafficDigest";
export const DIGEST_HOUR_BRT = 8;
const BRT_OFFSET_MS = -3 * 3600_000;
const SEVERE = new Set(["critico", "alto"]);

export interface DigestState {
  lastDate: string | null;
  seen: Record<string, string[]>;
}

export interface DigestEntry {
  cliente: string;
  conta: string;
  contaNome: string | null;
  alertas: AlertaDTO[];
}

/** "YYYY-MM-DD" e hora em BRT. */
export function brtClock(now: Date): { date: string; hour: number } {
  const b = new Date(now.getTime() + BRT_OFFSET_MS);
  return { date: b.toISOString().slice(0, 10), hour: b.getUTCHours() };
}

/** Hora de mandar: 08:00 BRT ou depois, e ainda não mandou hoje. */
export function digestDue(now: Date, lastDate: string | null): boolean {
  const { date, hour } = brtClock(now);
  return hour >= DIGEST_HOUR_BRT && lastDate !== date;
}

/** Só crítico/alto. */
export function severeAlerts(alertas: AlertaDTO[]): AlertaDTO[] {
  return alertas.filter((a) => SEVERE.has(a.gravidade));
}

/** Alertas graves que não estavam no resumo anterior desta conta. */
export function newSevereAlerts(alertas: AlertaDTO[], seenBefore: readonly string[] | undefined): AlertaDTO[] {
  const prev = new Set(seenBefore ?? []);
  return severeAlerts(alertas).filter((a) => !prev.has(a.id));
}

export function parseDigestState(v: unknown): DigestState {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const seen: Record<string, string[]> = {};
  if (o.seen && typeof o.seen === "object") {
    for (const [k, ids] of Object.entries(o.seen as Record<string, unknown>)) {
      if (Array.isArray(ids)) seen[k] = ids.filter((x): x is string => typeof x === "string");
    }
  }
  return { lastDate: typeof o.lastDate === "string" ? o.lastDate : null, seen };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const LABEL: Record<string, string> = { critico: "CRÍTICO", alto: "ALTO" };

/** Texto e HTML do resumo (puro). */
export function buildDigest(date: string, entries: DigestEntry[]): { subject: string; text: string; html: string } {
  const total = entries.reduce((n, e) => n + e.alertas.length, 0);
  const crit = entries.reduce((n, e) => n + e.alertas.filter((a) => a.gravidade === "critico").length, 0);
  const [y, m, d] = date.split("-");
  const subject = `[Growth OS] Tráfego ${d}/${m}/${y}: ${total} alerta(s) novo(s)${crit ? `, ${crit} crítico(s)` : ""} em ${entries.length} conta(s)`;
  const lines: string[] = [];
  const blocks: string[] = [];
  for (const e of entries) {
    const head = `${e.cliente} · ${e.contaNome ?? e.conta}`;
    lines.push(head);
    const items: string[] = [];
    for (const a of e.alertas) {
      const ent = a.entidade ? ` (${a.entidade.nome})` : "";
      lines.push(`  [${LABEL[a.gravidade] ?? a.gravidade}] ${a.titulo}${ent}`);
      lines.push(`    ${a.descricao}`);
      if (a.acao) lines.push(`    O que fazer: ${a.acao}`);
      items.push(
        `<li><strong>[${esc(LABEL[a.gravidade] ?? a.gravidade)}] ${esc(a.titulo)}</strong>${esc(ent)}<br>${esc(a.descricao)}${a.acao ? `<br><em>O que fazer:</em> ${esc(a.acao)}` : ""}</li>`
      );
    }
    lines.push("");
    blocks.push(`<h3 style="margin:16px 0 4px">${esc(head)}</h3><ul style="margin:0;padding-left:18px">${items.join("")}</ul>`);
  }
  const foot = "Só aparecem alertas crítico/alto que não estavam no resumo anterior. Detalhes na aba Tráfego de cada cliente.";
  return {
    subject,
    text: `Alertas novos de tráfego (${d}/${m}/${y}):\n\n${lines.join("\n")}\n${foot}`,
    html: `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222">${blocks.join("")}<p style="color:#666;margin-top:16px">${esc(foot)}</p></div>`,
  };
}

async function digestOrgId(): Promise<string | null> {
  if (process.env.OPS_ALERT_ORG_ID) return process.env.OPS_ALERT_ORG_ID;
  const org = await prisma.organization.findFirst({ orderBy: { createdAt: "asc" }, select: { id: true } });
  return org?.id ?? null;
}

let running = false;

/** Tarefa do monitor (ops/monitor.ts). */
export async function runTrafficDigest(now: Date = new Date()): Promise<void> {
  if (running || process.env.TRAFFIC_DIGEST_DISABLED === "1" || process.env.NODE_ENV === "test") return;
  const orgId = await digestOrgId();
  if (!orgId) return;
  const row = await prisma.appSetting.findUnique({ where: { organizationId_key: { organizationId: orgId, key: DIGEST_KEY } } });
  const state = parseDigestState(row?.value);
  if (!digestDue(now, state.lastDate)) return;
  running = true;
  try {
    const { date } = brtClock(now);
    const clients = await prisma.client.findMany({
      where: { organizationId: orgId, isActive: true, metaTokenValid: true, AND: [{ metaToken: { not: null } }, { NOT: { metaToken: "" } }], NOT: { selectedAdAccountIds: { isEmpty: true } } },
      select: { id: true, name: true, tradeName: true, selectedAdAccountIds: true, selectedAdAccounts: true, targetCplCents: true, adBudgetCents: true, monthlyLeadsGoal: true, mainResultType: true },
      orderBy: { name: "asc" },
    });
    const seen: Record<string, string[]> = {};
    const entries: DigestEntry[] = [];
    for (const c of clients) {
      const nomes = new Map<string, string>();
      for (const a of Array.isArray(c.selectedAdAccounts) ? (c.selectedAdAccounts as Array<{ id?: string; account_id?: string; name?: unknown }>) : []) {
        const id = normAct(String(a?.id ?? a?.account_id ?? ""));
        if (id && typeof a?.name === "string") nomes.set(id, a.name);
      }
      for (const conta of [...new Set(c.selectedAdAccountIds.map(normAct))].filter((x) => /^act_\d+$/.test(x))) {
        const k = `${c.id}|${conta}`;
        try {
          const r = await buildAlertas({
            clientId: c.id,
            conta,
            client: { targetCplCents: c.targetCplCents, adBudgetCents: c.adBudgetCents, monthlyLeadsGoal: c.monthlyLeadsGoal, mainResultType: c.mainResultType, metaTokenOk: true },
          });
          seen[k] = severeAlerts(r.alertas).map((a) => a.id);
          const novos = newSevereAlerts(r.alertas, state.seen[k]);
          if (novos.length) entries.push({ cliente: c.tradeName || c.name, conta, contaNome: nomes.get(conta) ?? null, alertas: novos });
        } catch (err) {
          // Conta com erro mantém o que já tinha sido visto (não reenviar tudo amanhã)
          if (state.seen[k]) seen[k] = state.seen[k];
          logger.warn({ clientId: c.id, conta, err: (err as Error)?.message?.slice(0, 200) }, "Resumo de tráfego: falha ao avaliar alertas");
        }
      }
    }
    if (entries.length) {
      const d = buildDigest(date, entries);
      const r = await sendOpsMessage(d.subject, d.text, d.html);
      if (!r.sent) logger.error({ errors: r.errors }, "Resumo de tráfego: nenhum destino recebeu");
      else logger.info({ contas: entries.length, alertas: entries.reduce((n, e) => n + e.alertas.length, 0) }, "Resumo de tráfego enviado");
    } else {
      logger.info("Resumo de tráfego: nenhum alerta crítico/alto novo");
    }
    const value = { lastDate: date, seen };
    await prisma.appSetting.upsert({
      where: { organizationId_key: { organizationId: orgId, key: DIGEST_KEY } },
      create: { organizationId: orgId, key: DIGEST_KEY, value },
      update: { value },
    });
  } finally {
    running = false;
  }
}
