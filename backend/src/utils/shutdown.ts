/**
 * Registro dos timers dos agendadores (Instagram, Meta Ads, leads Meta, avisos)
 * para o desligamento gracioso em server.ts: no SIGTERM/SIGINT os timers são
 * cancelados e nenhum tick novo começa enquanto o processo fecha.
 */
const timers = new Set<NodeJS.Timeout>();
let shuttingDown = false;

/** Registra um setTimeout/setInterval de agendador. Depois do shutdown, cancela na hora. */
export function trackTimer<T extends NodeJS.Timeout>(timer: T): T {
  if (shuttingDown) clearTimeout(timer);
  else timers.add(timer);
  return timer;
}

export function isShuttingDown(): boolean {
  return shuttingDown;
}

/** Com SHUTDOWN_WAIT_TICKS=1, depois do sinal os laços não reservam item novo. Sem a chave, sempre false. */
export function stopClaiming(): boolean {
  return shuttingDown && process.env.SHUTDOWN_WAIT_TICKS === "1";
}

/** Só para teste: volta ao estado antes do sinal. */
export function resetShutdownForTest(): void {
  shuttingDown = false;
  timers.clear();
}

/** Marca o shutdown e cancela todos os timers registrados. Devolve quantos foram cancelados. */
export function stopTrackedTimers(): number {
  shuttingDown = true;
  const n = timers.size;
  // clearTimeout também cancela setInterval no Node
  for (const t of timers) clearTimeout(t);
  timers.clear();
  return n;
}

type Log = {
  info: (obj: object, msg?: string) => void;
  warn: (obj: object, msg?: string) => void;
  error: (obj: object, msg?: string) => void;
};

export interface ShutdownDeps {
  /** Para de aceitar conexões; resolve quando as requisições em voo terminam. */
  closeServer: () => Promise<void>;
  closeAllConnections: () => void;
  /** Em produção, waitInFlight do heartbeat. */
  waitTicks: (ms: number) => Promise<{ pending: number }>;
  disconnectDb: () => Promise<void>;
  exit: (code: number) => void;
  log: Log;
  drainMs: number;
  timeoutMs: number;
  /** SHUTDOWN_WAIT_TICKS=1: espera os ciclos de runTick antes de fechar o banco. */
  waitTicksEnabled: boolean;
}

// Por deps: server.ts monta um só; os testes, um por caso.
const started = new WeakSet<ShutdownDeps>();

/**
 * Desligamento do SIGTERM/SIGINT: para os agendadores, fecha o HTTP (corta as conexões
 * presas ao fim de drainMs), com a chave espera os ciclos em andamento dentro da mesma
 * janela, fecha o banco e sai com 0. Passou de timeoutMs: sai com 1.
 */
export async function gracefulShutdown(signal: string, deps: ShutdownDeps): Promise<void> {
  if (started.has(deps)) return;
  started.add(deps);
  const { log, drainMs, timeoutMs } = deps;
  const startedAt = Date.now();
  log.info({ signal }, "Sinal recebido; encerrando com segurança...");

  const timers = stopTrackedTimers();
  const force = setTimeout(() => {
    log.error({ timeoutMs }, "Encerramento passou do limite; saindo à força");
    deps.exit(1);
  }, timeoutMs);
  force.unref();
  log.info({ timers }, "Agendadores parados");

  const cut = setTimeout(() => deps.closeAllConnections(), drainMs);
  cut.unref();
  await deps.closeServer();
  clearTimeout(cut);
  log.info({}, "Server closed.");

  if (deps.waitTicksEnabled) {
    const left = Math.max(0, drainMs - (Date.now() - startedAt));
    try {
      const { pending } = await deps.waitTicks(left);
      if (pending > 0) log.warn({ pendentes: pending }, "Ciclos ainda rodando no fim da drenagem; fechando o banco assim mesmo");
      else log.info({ pendentes: 0 }, "Ciclos em andamento terminaram");
    } catch (err) {
      log.warn({ err: (err as Error)?.message }, "Falha ao esperar os ciclos; seguindo o encerramento");
    }
  }

  try {
    await deps.disconnectDb();
  } catch (err) {
    log.warn({ err: (err as Error)?.message }, "Falha ao desconectar do banco");
  }
  clearTimeout(force);
  deps.exit(0);
}
