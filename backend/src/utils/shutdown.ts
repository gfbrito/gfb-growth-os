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

/** Marca o shutdown e cancela todos os timers registrados. Devolve quantos foram cancelados. */
export function stopTrackedTimers(): number {
  shuttingDown = true;
  const n = timers.size;
  // clearTimeout também cancela setInterval no Node
  for (const t of timers) clearTimeout(t);
  timers.clear();
  return n;
}
