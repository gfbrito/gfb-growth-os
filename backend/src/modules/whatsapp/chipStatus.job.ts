/**
 * Status do chip pela EvoGo/Evolution (whatsapp_instances.status).
 *
 * A cada 5 min (e sob demanda, pelo botão "Atualizar status") pergunta ao gateway se cada chip está conectado
 * e grava o resultado. Regras:
 *   - EvoGo: o token define UM chip; só o chip `instanceKey` da configuração é consultado. Os demais ficam manuais.
 *   - Evolution: todos os chips (GET /instance/connectionState/<instância>).
 *   - QUARANTINED (falhas de envio) só sai por decisão humana: a consulta não o sobrescreve.
 *   - Resposta incompreensível ou gateway fora do ar: o status não muda (nunca "chuta").
 *   - Chip que cai (CONNECTED -> outro) gera alertOps e a tarefa "Reconectar chip"; ao voltar, a tarefa fecha.
 * O SendGate já só envia por chip CONNECTED, então passa a confiar neste status.
 * CHIP_STATUS_JOB_DISABLED=1 desliga o agendador (o botão sob demanda continua).
 */
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { trackTimer } from "../../utils/shutdown.js";
import { alertOps } from "../ops/alertOps.js";
import { beatFail, beatOk, beatStart, registerScheduler } from "../ops/heartbeat.js";
import { ensureSystemTask, resolveSystemTask } from "../tasks/systemTasks.service.js";
import { createGateway, gatewayReportsStatusFor, loadGatewayConfig, type ChipState, type GatewayConfig, type WhatsAppGateway } from "./gateway.js";

const TICK_MS = 5 * 60_000;
const FIRST_TICK_MS = 90_000;
export const JOB_NAME = "whatsapp-chip-status";

export interface ChipRow {
  instanceKey: string;
  name: string;
  clientId: string | null;
  status: string;
}

/** Chips que o gateway informa (os outros ficam com o status manual). Pura. */
export function chipsToProbe<T extends { instanceKey: string }>(cfg: GatewayConfig | null, chips: T[]): T[] {
  return chips.filter((c) => gatewayReportsStatusFor(cfg, c.instanceKey));
}

/** Novo status a gravar (null = não mexe) e a transição para o alerta. Pura. */
export function decideChipStatus(current: string, reported: ChipState): { next: string | null; transition: "down" | "up" | null } {
  if (current === "QUARANTINED") return { next: null, transition: null };
  if (current === reported) return { next: null, transition: null };
  const wasUp = current === "CONNECTED";
  return { next: reported, transition: reported === "CONNECTED" ? "up" : wasUp ? "down" : null };
}

export interface ChipResult {
  instanceKey: string;
  status: string;
  source: "gateway" | "erro" | "manual";
  changed: boolean;
  detail: string;
}

export interface RefreshDeps {
  load: (organizationId: string) => Promise<GatewayConfig | null>;
  make: (cfg: GatewayConfig) => WhatsAppGateway;
  listChips: (organizationId: string) => Promise<ChipRow[]>;
  save: (instanceKey: string, from: string, to: string, organizationId: string) => Promise<boolean>;
  onDown: (chip: ChipRow, detail: string) => Promise<void>;
  onUp: (chip: ChipRow) => Promise<void>;
}

/** Consulta o gateway e atualiza os chips. `only`: limita a estes instanceKey (visão do usuário restrito). */
export async function refreshChipStatuses(
  organizationId: string,
  opts: { only?: string[] } = {},
  deps: RefreshDeps = defaultDeps,
): Promise<ChipResult[]> {
  const cfg = await deps.load(organizationId);
  const all = await deps.listChips(organizationId);
  const scoped = opts.only ? all.filter((c) => opts.only!.includes(c.instanceKey)) : all;
  if (!cfg) return scoped.map((c) => ({ instanceKey: c.instanceKey, status: c.status, source: "manual", changed: false, detail: "WhatsApp não configurado" }));
  const gw = deps.make(cfg);
  const probe = new Set(chipsToProbe(cfg, scoped).map((c) => c.instanceKey));
  const out: ChipResult[] = [];
  for (const chip of scoped) {
    if (!probe.has(chip.instanceKey)) {
      out.push({ instanceKey: chip.instanceKey, status: chip.status, source: "manual", changed: false, detail: "o gateway não informa o status deste chip" });
      continue;
    }
    try {
      const rep = await gw.getStatus(chip.instanceKey);
      const d = decideChipStatus(chip.status, rep.state);
      let changed = false;
      if (d.next) {
        changed = await deps.save(chip.instanceKey, chip.status, d.next, organizationId);
        if (changed && d.transition === "down") await deps.onDown(chip, rep.detail);
        if (changed && d.transition === "up") await deps.onUp(chip);
      }
      out.push({ instanceKey: chip.instanceKey, status: changed && d.next ? d.next : chip.status, source: "gateway", changed, detail: rep.detail });
    } catch (err) {
      out.push({ instanceKey: chip.instanceKey, status: chip.status, source: "erro", changed: false, detail: String((err as Error)?.message ?? err).slice(0, 200) });
    }
  }
  return out;
}

async function chipScope(organizationId: string) {
  const clients = await prisma.client.findMany({ where: { organizationId }, select: { id: true } });
  return { OR: [
    { clientId: { in: clients.map((c) => c.id) }, OR: [{ organizationId: null }, { organizationId }] },
    { clientId: null, organizationId },
  ] };
}

const defaultDeps: RefreshDeps = {
  load: (organizationId) => loadGatewayConfig(organizationId, { withChipTokens: true }),
  make: (cfg) => createGateway(cfg),
  listChips: async (organizationId) =>
    prisma.whatsAppInstance.findMany({ where: await chipScope(organizationId), select: { instanceKey: true, name: true, clientId: true, status: true }, orderBy: { id: "asc" } }),
  // Só grava se o status ainda é o lido (não atropela quarentena ou ação manual no meio da consulta)
  save: async (instanceKey, from, to, organizationId) => (await prisma.whatsAppInstance.updateMany({ where: { instanceKey, status: from, AND: [await chipScope(organizationId)] }, data: { status: to } })).count > 0,
  onDown: async (chip, detail) => {
    await ensureSystemTask({
      clientId: chip.clientId,
      instanceKey: chip.instanceKey,
      sourceRef: `instance-down:${chip.instanceKey}`,
      title: `Reconectar chip ${chip.name || chip.instanceKey}`,
      area: "WHATSAPP",
      priority: "URGENT",
      link: "whatsapp:heater",
    });
    void alertOps(`chip-down:${chip.instanceKey}`, `Chip de WhatsApp "${chip.name || chip.instanceKey}" caiu (${detail}). Os envios por ele ficam segurados até reconectar.`);
  },
  onUp: async (chip) => {
    await resolveSystemTask(`instance-down:${chip.instanceKey}`);
  },
};

let started = false;
let ticking = false;

/** Um ciclo do agendador: todas as organizações. Se toda consulta falhar, o heartbeat registra falha. */
export async function runChipStatusOnce(): Promise<void> {
  const orgs = await prisma.organization.findMany({ select: { id: true } });
  let probed = 0;
  let failed = 0;
  let lastErr = "";
  for (const o of orgs) {
    for (const r of await refreshChipStatuses(o.id)) {
      if (r.source === "manual") continue;
      probed++;
      if (r.source === "erro") {
        failed++;
        lastErr = r.detail;
        logger.warn({ instanceKey: r.instanceKey, detail: r.detail }, "Status do chip: gateway não respondeu");
      } else if (r.changed) {
        logger.info({ instanceKey: r.instanceKey, status: r.status }, "Status do chip atualizado pelo gateway");
      }
    }
  }
  if (probed > 0 && failed === probed) throw new Error(`gateway sem resposta: ${lastErr}`);
}

async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  beatStart(JOB_NAME);
  try {
    await runChipStatusOnce();
    beatOk(JOB_NAME);
  } catch (err) {
    beatFail(JOB_NAME, err);
    logger.error({ err: (err as Error)?.message }, "Status do chip: falha no ciclo");
  } finally {
    ticking = false;
  }
}

/** Chamado no boot (server.ts). */
export function startChipStatusJob(): void {
  if (started) return;
  if (process.env.NODE_ENV === "test" || process.env.CHIP_STATUS_JOB_DISABLED === "1") return;
  started = true;
  registerScheduler(JOB_NAME, { intervalMs: TICK_MS, firstDelayMs: FIRST_TICK_MS, maxRunMs: 10 * 60_000 });
  const first = trackTimer(
    setTimeout(() => {
      void tick();
      const iv = trackTimer(setInterval(() => void tick(), TICK_MS));
      iv.unref?.();
    }, FIRST_TICK_MS),
  );
  first.unref?.();
}
