/**
 * Limite de tentativas de login (em memória; suficiente para 1 réplica).
 *
 * - Por IP real (req.ip, depende de TRUST_PROXY): bloqueio duro depois de
 *   IP_MAX_FAILURES falhas na janela. Para força bruta de uma origem.
 * - Por e-mail: atraso progressivo, nunca bloqueio. Quem sabe o e-mail do dono
 *   não consegue mais travá-lo; só deixa o login dele alguns segundos mais lento.
 * - Poda periódica e teto de entradas: e-mails arbitrários no corpo não fazem o
 *   Map crescer sem limite.
 */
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

  registerFailure(ip: string, email: string): void {
    this.bump(this.byIp, ip);
    this.bump(this.byEmail, email);
  }

  /** Login certo zera o contador do e-mail (o do IP expira pela janela). */
  registerSuccess(email: string): void {
    this.byEmail.delete(email);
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
