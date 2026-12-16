/**
 * Barramento em memória dos eventos da caixa de entrada.
 * Vale para um processo só: com mais de uma réplica, cada uma vê só o que ela publica (N19).
 */
export type InboxEventType = "message.new" | "message.status" | "conversation.updated" | "unread" | "presence";

/** Só ids e prévia curta (L1138). id vazio: evento sem `id:` (presença, 3.2d), não mexe no cursor. */
export type InboxEvent = {
  id: string;
  type: InboxEventType;
  organizationId: string;
  clientId: string;
  data: Record<string, string | number | boolean | null>;
};

type Listener = (ev: InboxEvent) => void;

const listeners = new Set<Listener>();

/** Entrega síncrona, sem guardar o evento. Ouvinte que lança não impede os outros. */
export function publish(ev: InboxEvent): void {
  for (const fn of [...listeners]) {
    try {
      fn(ev);
    } catch {
      // erro de uma conexão não derruba as outras
    }
  }
}

/** Devolve a função que cancela a inscrição. */
export function subscribe(fn: Listener): () => void {
  // Embrulha: a mesma função inscrita duas vezes conta como duas inscrições
  const own: Listener = (ev) => fn(ev);
  listeners.add(own);
  return () => {
    listeners.delete(own);
  };
}

export function subscriberCount(): number {
  return listeners.size;
}
