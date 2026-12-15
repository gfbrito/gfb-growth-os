import { logger } from "../../utils/logger.js";

export const LOTE_PARALELO = 4;
export const PRAZO_LINHA_MS = 40_000;
export const INICIO_MAX_MS = 90_000;
export const LOTE_TAMANHO = 40;
export const CHIP_LENTO_HOLD = "segurado: o chip demorou para responder, nova tentativa em 1 min";

type Row = { id: string; clientId: string; instanceKey: string | null };
type Options<T extends Row> = {
  process: (row: T) => Promise<string>;
  holdRest: (ids: string[], reason: string, until: Date, now: Date) => Promise<void>;
  stop: () => boolean;
  deadline?: (ms: number) => Promise<void>;
  now?: () => Date;
};

const defaultDeadline = (ms: number) => new Promise<void>(resolve => {
  AbortSignal.timeout(ms).addEventListener("abort", () => resolve(), { once: true });
});

const runningChips = new Set<string>();
const runningRows = new Set<string>();
const runningClients = new Set<string>();

export async function runLote<T extends Row>(rows: T[], options: Options<T>): Promise<Record<string, number>> {
  const { process, holdRest, stop, deadline = defaultDeadline, now = () => new Date() } = options;
  const start = now().getTime();
  const pending = [...rows];
  const chips = new Set<string>();
  const clients = new Set<string>();
  const slow = new Set<string>();
  const active = new Set<Promise<void>>();
  const stats: Record<string, number> = {};
  const count = (key: string, n = 1) => { stats[key] = (stats[key] ?? 0) + n; };
  const chipKey = (row: T) => row.instanceKey === null ? `sem-chip:${row.id}` : `chip:${row.instanceKey}`;

  const launch = (row: T) => {
    const chip = chipKey(row);
    chips.add(chip);
    runningChips.add(chip);
    runningRows.add(row.id);
    runningClients.add(row.clientId);
    clients.add(row.clientId);
    const task = (async () => {
      const work = (async () => process(row))().then(
        value => ({ kind: "done" as const, value }),
        err => ({ kind: "error" as const, err }),
      );
      void work.then(() => { runningChips.delete(chip); runningRows.delete(row.id); runningClients.delete(row.clientId); });
      const result = await Promise.race([work, deadline(PRAZO_LINHA_MS).then(() => ({ kind: "timeout" as const }))]);
      if (result.kind === "timeout") {
        count("PRAZO_LINHA");
        slow.add(chip);
        void work.then(result => {
          if (result.kind === "error") logger.error({ outboxId: row.id, err: (result.err as Error)?.message }, "WhatsApp: erro ao processar envio após prazo");
        });
        const ids = pending.filter(r => chipKey(r) === chip).map(r => r.id);
        if (ids.length && !stop()) {
          for (let i = pending.length - 1; i >= 0; i--) if (chipKey(pending[i]) === chip) pending.splice(i, 1);
          count("CHIP_LENTO", ids.length);
          try {
            const heldAt = now();
            const hold = holdRest(ids, CHIP_LENTO_HOLD, new Date(heldAt.getTime() + 60_000), heldAt);
            await Promise.race([hold, deadline(5_000)]);
          }
          catch (err) { logger.error({ err: (err as Error)?.message }, "WhatsApp: erro ao segurar chip lento"); }
        }
      } else if (result.kind === "error") {
        logger.error({ outboxId: row.id, err: (result.err as Error)?.message }, "WhatsApp: erro ao processar envio");
      } else count(result.value);
      clients.delete(row.clientId);
      if (!slow.has(chip)) chips.delete(chip);
    })();
    active.add(task);
    void task.finally(() => active.delete(task)).catch(() => undefined);
  };

  while (pending.length || active.size) {
    while (pending.length && active.size < LOTE_PARALELO) {
      if (stop()) { count("PARADO_DESLIGANDO", pending.length); pending.length = 0; break; }
      if (now().getTime() - start >= INICIO_MAX_MS) { count("PROXIMO_CICLO", pending.length); pending.length = 0; break; }
      const i = pending.findIndex((row, index) => !chips.has(chipKey(row)) && !runningChips.has(chipKey(row)) && !runningRows.has(row.id) && !runningClients.has(row.clientId) && !clients.has(row.clientId) &&
        !pending.slice(0, index).some(earlier => chipKey(earlier) === chipKey(row)));
      if (i < 0) break;
      launch(pending.splice(i, 1)[0]);
    }
    if (active.size) await Promise.race(active).catch(err => { logger.error({ err: (err as Error)?.message }, "WhatsApp: erro no lote"); });
    else { if (pending.length) count("PROXIMO_CICLO", pending.length); break; }
  }
  return stats;
}
