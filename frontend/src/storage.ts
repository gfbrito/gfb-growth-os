/** localStorage seguro: nunca lança (modo privado, storage bloqueado). */
export function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStored(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* sem storage: segue sem persistir */
  }
}

/** Lê um valor guardado e só o aceita se estiver entre os válidos. */
export function readStoredChoice<T extends string>(key: string, valid: readonly T[], fallback: T): T {
  const v = readStored(key);
  return v && (valid as readonly string[]).includes(v) ? (v as T) : fallback;
}
