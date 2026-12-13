/**
 * Registro de módulos: fila de saída, política de canal, fim de envio e privacidade de cada módulo.
 * Só tipos e mapas em memória; não importa nenhum módulo. Quem preenche é boot/modules.ts.
 * O formato fino de windowFor é da IG.3c e da 4.10; aqui os tipos são genéricos.
 */

export type ChannelPolicy = {
  channel: string;
  windowFor?: (contact: unknown, now: Date) => unknown;
  validateStep?: (step: unknown) => string[];
  triggerTypes?: readonly string[];
  variables?: readonly string[];
};

export type OutboundQueue = {
  channel: string;
  enqueue: (item: unknown) => Promise<unknown>;
};

/** Chamado quando a saída de um item com este sourceType termina. */
export type OutboxCompletion = (tx: unknown, row: unknown) => Promise<unknown>;

/** Titular a apagar: pelo Lead ou pela chave do canal (telefone em dígitos, IGSID ou @usuario). */
export type ContactRef = { leadId: string } | { channel: "whatsapp" | "instagram"; key: string };

export type PrivacyHandler = {
  tables: readonly string[];
  eraseClient?: (tx: unknown, clientId: string) => Promise<unknown>;
  eraseContact?: (tx: unknown, clientId: string, contact: ContactRef) => Promise<unknown>;
};

export type ModuleDescriptor = {
  name: string;
  channel?: ChannelPolicy;
  outboundQueue?: OutboundQueue;
  /** Chave: sourceType da linha da fila. */
  outboxCompletion?: Readonly<Record<string, OutboxCompletion>>;
  privacy?: PrivacyHandler;
};

const modules = new Set<string>();
const policies = new Map<string, { module: string; policy: ChannelPolicy }>();
const queues = new Map<string, { module: string; queue: OutboundQueue }>();
const completions = new Map<string, { module: string; fn: OutboxCompletion }>();
const privacy: { module: string; handler: PrivacyHandler }[] = [];

/** Valida a lista inteira antes de gravar: se recusar, nada dela entra. */
export function registerModules(list: readonly ModuleDescriptor[]): void {
  const names = new Set(modules);
  const pol = new Map([...policies].map(([k, v]) => [k, v.module]));
  const que = new Map([...queues].map(([k, v]) => [k, v.module]));
  const src = new Map([...completions].map(([k, v]) => [k, v.module]));

  for (const m of list) {
    if (names.has(m.name)) throw new Error(`registerModules: módulo "${m.name}" repetido`);
    names.add(m.name);
    if (m.channel) {
      const prev = pol.get(m.channel.channel);
      if (prev) throw new Error(`registerModules: canal "${m.channel.channel}" repetido (${prev} e ${m.name})`);
      pol.set(m.channel.channel, m.name);
    }
    if (m.outboundQueue) {
      const prev = que.get(m.outboundQueue.channel);
      if (prev) throw new Error(`registerModules: fila do canal "${m.outboundQueue.channel}" repetida (${prev} e ${m.name})`);
      que.set(m.outboundQueue.channel, m.name);
    }
    for (const sourceType of Object.keys(m.outboxCompletion ?? {})) {
      const prev = src.get(sourceType);
      if (prev) throw new Error(`registerModules: sourceType "${sourceType}" repetido (${prev} e ${m.name})`);
      src.set(sourceType, m.name);
    }
  }

  for (const m of list) {
    modules.add(m.name);
    if (m.channel) policies.set(m.channel.channel, { module: m.name, policy: m.channel });
    if (m.outboundQueue) queues.set(m.outboundQueue.channel, { module: m.name, queue: m.outboundQueue });
    for (const [sourceType, fn] of Object.entries(m.outboxCompletion ?? {})) {
      completions.set(sourceType, { module: m.name, fn });
    }
    if (m.privacy) privacy.push({ module: m.name, handler: m.privacy });
  }
}

export function getChannelPolicy(channel: string): ChannelPolicy | undefined {
  return policies.get(channel)?.policy;
}

export function getOutboundQueue(channel: string): OutboundQueue | undefined {
  return queues.get(channel)?.queue;
}

export function getOutboxCompletion(sourceType: string): OutboxCompletion | undefined {
  return completions.get(sourceType)?.fn;
}

/** Na ordem de registro. */
export function getPrivacyHandlers(): readonly { module: string; handler: PrivacyHandler }[] {
  return privacy.map((p) => ({ ...p }));
}
