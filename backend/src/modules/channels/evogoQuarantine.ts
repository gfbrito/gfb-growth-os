import type { EnsureSystemTaskParams } from "../tasks/systemTasks.service.js";

type Chip = { instanceKey: string; organizationId: string; clientId: string | null; name: string };
type Deps = { quarantine: () => Promise<void>; ensure: (p: EnsureSystemTaskParams) => Promise<unknown>; done: () => Promise<void> };

/** DECISAO PROVISÓRIA: ambos os eventos exigem intervenção humana antes de liberar o chip. */
export async function processarEventoChip(enabled: boolean, kind: string, chip: Chip, deps: Deps): Promise<void> {
  if (!enabled || (kind !== "chip_banido" && kind !== "chip_deslogado")) return;
  await deps.quarantine();
  await deps.ensure({
    clientId: chip.clientId, instanceKey: chip.instanceKey, organizationId: chip.organizationId,
    sourceRef: `instance-quarantine:${chip.instanceKey}`,
    title: `Verificar chip ${chip.name}`, area: "WHATSAPP", priority: "URGENT", link: "whatsapp:heater",
    descriptionMarkdown: `A EvoGo informou ${kind === "chip_banido" ? "banimento temporário" : "desconexão"}. O chip está em quarentena e precisa de verificação.`,
  });
  await deps.done();
}
