/**
 * Regra única de entrada/saída de participante num grupo do lançamento (webhook de participantes).
 * Idempotente: repetir o mesmo evento não muda nada; o contador do grupo só anda quando a
 * pertença ao grupo realmente mudou. LEFT só quando o participante não está em mais nenhum grupo.
 */
export interface ParticipantState {
  groupIds: string[];
  status: string;
}

export interface Transition {
  /** null = nada a gravar no participante */
  next: ParticipantState | null;
  /** -1, 0 ou +1 no member_count do grupo */
  counterDelta: -1 | 0 | 1;
  /** participante novo (não existia) */
  create: boolean;
}

export function participantTransition(current: ParticipantState | null, groupId: string, action: "join" | "leave"): Transition {
  if (action === "leave") {
    if (!current || !current.groupIds.includes(groupId)) return { next: null, counterDelta: 0, create: false };
    const groupIds = current.groupIds.filter((g) => g !== groupId);
    return { next: { groupIds, status: groupIds.length ? current.status : "LEFT" }, counterDelta: -1, create: false };
  }
  if (!current) return { next: { groupIds: [groupId], status: "ACTIVE" }, counterDelta: 1, create: true };
  const inGroup = current.groupIds.includes(groupId);
  if (inGroup && current.status === "ACTIVE") return { next: null, counterDelta: 0, create: false };
  return {
    next: { groupIds: inGroup ? current.groupIds : [...current.groupIds, groupId], status: "ACTIVE" },
    counterDelta: inGroup ? 0 : 1,
    create: false,
  };
}
