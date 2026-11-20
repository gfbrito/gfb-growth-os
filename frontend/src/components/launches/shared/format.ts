/** Percentual em pt-BR; null (sem base) vira "—" em vez de 0%. */
export function fmtPct(v: number | null | undefined): string {
  return v == null ? '—' : `${v.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;
}

/** Link público do lançamento: o domínio configurado no servidor, senão o domínio deste painel. */
export function launchPublicUrl(slug: string, fromServer?: string | null): string {
  return fromServer || `${window.location.origin}/l/${encodeURIComponent(slug)}`;
}
