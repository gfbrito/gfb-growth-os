/**
 * Limite de tentativas de login (em memória; suficiente para 1 réplica).
 *
 * - Por IP real (req.ip, depende de TRUST_PROXY): bloqueio duro depois de
 *   IP_MAX_FAILURES falhas na janela. Para força bruta de uma origem.
 * - Por e-mail: atraso progressivo, nunca bloqueio. Quem sabe o e-mail do dono
 *   não consegue mais travá-lo; só deixa o login dele alguns segundos mais lento.
 * - Poda periódica e teto de entradas: e-mails arbitrários no corpo não fazem o
 *   Map crescer sem limite.
 * - A tentativa é reservada (contada) ANTES do bcrypt, de forma síncrona: uma
 *   rajada em paralelo não passa toda pela checagem com o contador em zero.
 *   Login certo desfaz a reserva.
 * - IPv6 é agrupado por /64 (quem tem um /64 não ganha IPs ilimitados).
 */
import { isIP } from "node:net";
export const LOGIN_WINDOW_MS = 15 * 60 * 1000;
export const IP_MAX_FAILURES = 20;
export const EMAIL_FREE_FAILURES = 3;
export const EMAIL_BASE_DELAY_MS = 500;
export const EMAIL_MAX_DELAY_MS = 8_000;
export const MAX_ENTRIES = 10_000;

interface Entry {
  count: number;
  firstAt: number;
}

export class LoginThrottle {
  private byIp = new Map<string, Entry>();
  private byEmail = new Map<string, Entry>();

  constructor(private now: () => number = Date.now) {}

  private live(map: Map<string, Entry>, key: string): Entry | undefined {
    const e = map.get(key);
    if (!e) return undefined;
    if (this.now() - e.firstAt > LOGIN_WINDOW_MS) {
      map.delete(key);
      return undefined;
    }
    return e;
  }

  private bump(map: Map<string, Entry>, key: string): void {
    const e = this.live(map, key);
    if (e) {
      e.count++;
      return;
    }
    if (map.size >= MAX_ENTRIES) {
      this.prune();
      // Ainda cheio: descarta a entrada mais antiga (ordem de inserção do Map)
      if (map.size >= MAX_ENTRIES) {
        const oldest = map.keys().next().value;
        if (oldest !== undefined) map.delete(oldest);
      }
    }
    map.set(key, { count: 1, firstAt: this.now() });
  }

  /** IP com falhas demais na janela: recusar antes de olhar a senha. */
  isIpBlocked(ip: string): boolean {
    return (this.live(this.byIp, ip)?.count ?? 0) >= IP_MAX_FAILURES;
  }

  /** Atraso (ms) a aplicar antes de conferir a senha deste e-mail. */
  emailDelayMs(email: string): number {
    const n = this.live(this.byEmail, email)?.count ?? 0;
    if (n < EMAIL_FREE_FAILURES) return 0;
    return Math.min(EMAIL_BASE_DELAY_MS * 2 ** (n - EMAIL_FREE_FAILURES), EMAIL_MAX_DELAY_MS);
  }

  /**
   * Reserva atômica (síncrona, sem await no meio) de uma tentativa: confere o
   * bloqueio do IP e já conta a tentativa no IP e no e-mail. O atraso devolvido
   * usa as falhas do e-mail ANTERIORES a esta tentativa.
   */
  reserve(ip: string, email: string): { allowed: boolean; delayMs: number } {
    if (this.isIpBlocked(ip)) return { allowed: false, delayMs: 0 };
    const delayMs = this.emailDelayMs(email);
    this.bump(this.byIp, ip);
    this.bump(this.byEmail, email);
    return { allowed: true, delayMs };
  }

  registerFailure(ip: string, email: string): void {
    this.bump(this.byIp, ip);
    this.bump(this.byEmail, email);
  }

  /**
   * Login certo zera o contador do e-mail. Com `ip`, desfaz a reserva feita por
   * reserve() (as falhas anteriores do IP continuam e expiram pela janela).
   */
  registerSuccess(email: string, ip?: string): void {
    this.byEmail.delete(email);
    if (ip !== undefined) {
      const e = this.live(this.byIp, ip);
      if (e && e.count > 0) e.count--;
    }
  }

  /** Remove entradas vencidas. Devolve quantas removeu. */
  prune(): number {
    const now = this.now();
    let removed = 0;
    for (const map of [this.byIp, this.byEmail]) {
      for (const [k, e] of map) {
        if (now - e.firstAt > LOGIN_WINDOW_MS) {
          map.delete(k);
          removed++;
        }
      }
    }
    return removed;
  }

  size(): { ip: number; email: number } {
    return { ip: this.byIp.size, email: this.byEmail.size };
  }
}

/**
 * Chave de IP para o limite: IPv4 (inclusive IPv4 mapeado em IPv6) fica como
 * está; IPv6 vira o prefixo /64.
 */
export function ipKey(ip: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1];
  if (isIP(ip) !== 6) return ip;
  let addr = ip.split("%")[0].toLowerCase();
  // Sufixo IPv4 embutido (ex.: 64:ff9b::1.2.3.4): converte para dois hextetos
  const v4 = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(addr);
  if (v4) {
    const [a, b, c, d] = v4.slice(1).map(Number);
    addr = addr.slice(0, v4.index) + ((a << 8) | b).toString(16) + ":" + ((c << 8) | d).toString(16);
  }
  const [head, tail] = addr.includes("::") ? addr.split("::") : [addr, undefined];
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const groups = tail === undefined ? h : [...h, ...Array(8 - h.length - t.length).fill("0"), ...t];
  return groups.slice(0, 4).map((g) => parseInt(g || "0", 16).toString(16)).join(":") + "::/64";
}

/**
 * Semáforo com fila limitada para o bcrypt do login: no máximo `max` em
 * execução; até `maxQueue` esperam; acima disso tryAcquire devolve null (429).
 */
export class Semaphore {
  private active = 0;
  private queue: Array<() => void> = [];

  constructor(private max: number, private maxQueue: number) {}

  /** Promise da liberação (chame release() no fim) ou null se a fila estourou. */
  tryAcquire(): Promise<() => void> | null {
    const release = () => {
      const next = this.queue.shift();
      if (next) next();
      else this.active--;
    };
    let released = false;
    const once = () => {
      if (released) return;
      released = true;
      release();
    };
    if (this.active < this.max) {
      this.active++;
      return Promise.resolve(once);
    }
    if (this.queue.length >= this.maxQueue) return null;
    return new Promise((resolve) => this.queue.push(() => resolve(once)));
  }

  stats(): { active: number; queued: number } {
    return { active: this.active, queued: this.queue.length };
  }
}
