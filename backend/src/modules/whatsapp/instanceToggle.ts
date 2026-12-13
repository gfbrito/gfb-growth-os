export const CHIP_STATUSES = ["CONNECTED", "DISCONNECTED", "QR_READY", "QUARANTINED"] as const;
export type ChipStatus = (typeof CHIP_STATUSES)[number];

export type TogglePlan =
  | { status: ChipStatus; zerarFalhas: boolean; fecharTarefa: boolean }
  | { erro: "INVALID_STATUS" };

/** Decide o novo status do chip. Sair de QUARANTINED é a liberação manual. */
export function planToggle(atual: string, pedido: unknown): TogglePlan {
  let status: ChipStatus;
  if (pedido === undefined || pedido === null || pedido === "") {
    status = atual === "CONNECTED" ? "DISCONNECTED" : "CONNECTED";
  } else if (typeof pedido === "string" && (CHIP_STATUSES as readonly string[]).includes(pedido)) {
    status = pedido as ChipStatus;
  } else {
    return { erro: "INVALID_STATUS" };
  }
  const liberou = atual === "QUARANTINED" && status !== "QUARANTINED";
  return { status, zerarFalhas: liberou, fecharTarefa: liberou };
}
