/**
 * Chip da agência (sem cliente): a quem ele atende.
 * WHATSAPP_SHARED_CHIP_ONLY_LISTED_ENABLED=1 restringe aos clientes de WHATSAPP_SHARED_CHIP_CLIENTS (ids por vírgula).
 * Desligada, serve qualquer cliente (D111 provisória b). Lê o ambiente a cada chamada.
 */
import { notSentText } from "./sendGate.js";

// Tipos da fila que não são de cliente; hoje toda linha é de cliente (LAUNCH_MESSAGE, LAUNCH_INBOX, CHAT).
export const TIPOS_DE_SISTEMA: readonly string[] = [];

export const SHARED_CHIP_REFUSED = notSentText("o chip da agência não atende este cliente");

export const sharedChipOnlyListed = () => process.env.WHATSAPP_SHARED_CHIP_ONLY_LISTED_ENABLED === "1";

/** A propriedade do chip é sempre conferida, inclusive com gateway por chip desligado. */
export function chipPertenceAoCliente(chip: { clientId: string | null; organizationId: string | null }, client: { organizationId: string } | null): boolean {
  if (!client?.organizationId) return false;
  return chip.clientId === null
    ? chip.organizationId === client.organizationId
    : chip.organizationId === null || chip.organizationId === client.organizationId;
}

/** Ids da lista, sem espaços nem itens vazios. Vazia = nenhum cliente. */
export function clientesDoChipCompartilhado(): Set<string> {
  return new Set((process.env.WHATSAPP_SHARED_CHIP_CLIENTS ?? "").split(",").map((s) => s.trim()).filter(Boolean));
}

/** O chip pode mandar esta linha? Chip com cliente segue a regra de sempre: só o mesmo cliente. */
export function chipCompartilhadoServe(a: { chipClientId: string | null; rowClientId: string; sourceType: string }): boolean {
  if (a.chipClientId !== null) return a.chipClientId === a.rowClientId;
  if (!sharedChipOnlyListed()) return true;
  return TIPOS_DE_SISTEMA.includes(a.sourceType) || clientesDoChipCompartilhado().has(a.rowClientId);
}
