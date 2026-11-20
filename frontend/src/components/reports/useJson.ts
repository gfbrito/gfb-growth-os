import { useEffect, useState } from 'react';

export interface JsonState<T> {
  data: T | null;
  error: { status: number; message: string } | null;
  loading: boolean;
}

/** GET JSON com cancelamento. url=null deixa o hook ocioso. */
export function useJson<T>(url: string | null): JsonState<T> {
  const [state, setState] = useState<JsonState<T> & { forUrl: string | null }>({ data: null, error: null, loading: url !== null, forUrl: null });

  useEffect(() => {
    if (url === null) {
      setState({ data: null, error: null, loading: false, forUrl: null });
      return;
    }
    const ctrl = new AbortController();
    setState((s) => ({ ...s, loading: true, error: null }));
    fetch(url, { credentials: 'same-origin', headers: { Accept: 'application/json' }, signal: ctrl.signal })
      .then(async (r) => {
        if (!r.ok) {
          const body = await r.json().catch(() => ({}));
          const raw = body?.error;
          const message = typeof raw === 'string' ? raw : raw?.message || body?.message || `Erro ${r.status}.`;
          setState({ data: null, error: { status: r.status, message }, loading: false, forUrl: url });
          return;
        }
        const data = (await r.json()) as T;
        setState({ data, error: null, loading: false, forUrl: url });
      })
      .catch((e) => {
        if (e?.name === 'AbortError') return;
        setState({ data: null, error: { status: 0, message: 'Sem conexão com o servidor.' }, loading: false, forUrl: url });
      });
    return () => ctrl.abort();
  }, [url]);

  // Dado de outra URL (mês anterior) nunca aparece como se fosse o atual.
  if (url !== null && state.forUrl !== url) return { data: null, error: null, loading: true };
  return { data: state.data, error: state.error, loading: state.loading };
}
