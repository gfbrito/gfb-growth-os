/** Única fonte da chave de idempotência de um passo. Ninguém monta a chave à mão. */

export const MAX_PASSAGENS = 3;

export interface StepKeyInput {
  clientId: string;
  runId: string;
  nodeId: string;
  /** Número da visita da execução a este nó, de 1 a 3. */
  passagem: number;
}

export function stepKey({ clientId, runId, nodeId, passagem }: StepKeyInput): string {
  for (const [nome, v] of [["clientId", clientId], ["runId", runId], ["nodeId", nodeId]] as const) {
    if (typeof v !== "string" || v === "") throw new Error(`stepKey: ${nome} vazio`);
  }
  if (!Number.isInteger(passagem) || passagem < 1 || passagem > MAX_PASSAGENS) {
    throw new Error(`stepKey: passagem ${passagem} fora de 1..${MAX_PASSAGENS}`);
  }
  // encodeURIComponent escapa ":", então partes com ":" não colidem.
  return [clientId, runId, nodeId].map(encodeURIComponent).join(":") + `:${passagem}`;
}
