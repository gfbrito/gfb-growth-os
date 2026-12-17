/**
 * Cliente de API comum: devolve JSON, lança ApiError em erro HTTP, tempo limite
 * ou falha de rede. O 401 continua no interceptador de auth.tsx (usa o fetch global).
 */
export const DEFAULT_TIMEOUT_MS = 20_000;

export class ApiError extends Error {
  /** Status HTTP; 0 quando não houve resposta (TIMEOUT, NETWORK). */
  status: number;
  /** Código do corpo, ou HTTP_<status>, TIMEOUT, NETWORK. */
  code: string;
  /** Corpo JSON do erro HTTP (ex.: `erros` da publicação do fluxo), quando houve. */
  data?: unknown;
  constructor(message: string, status: number, code: string, data?: unknown) {
    super(message);
    this.data = data;
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export interface ApiOptions extends Omit<RequestInit, 'body'> {
  /** Objeto vira JSON; string, FormData e afins passam como estão. */
  body?: unknown;
  timeoutMs?: number;
}

const MSG_TIMEOUT = 'A resposta demorou demais. Tente de novo.';
const MSG_NETWORK = 'Sem conexão com o servidor. Confira a internet e tente de novo.';
const MSG_SERVER = 'O servidor falhou. Tente de novo em instantes.';
const MSG_BAD = 'O servidor respondeu algo que o app não entendeu. Tente de novo.';
const MSG_REQUEST = 'Não foi possível concluir o pedido.';

function isPlainBody(b: unknown): boolean {
  return b !== null && typeof b === 'object' && !(b instanceof FormData) && !(b instanceof Blob)
    && !(b instanceof URLSearchParams) && !(b instanceof ArrayBuffer) && !ArrayBuffer.isView(b);
}

export async function apiFetch<T = any>(url: string, opts: ApiOptions = {}): Promise<T> {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, body, signal: outer, headers, ...rest } = opts;
  const ctl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctl.abort();
  }, timeoutMs);
  const onOuterAbort = () => ctl.abort();
  if (outer) {
    if (outer.aborted) ctl.abort();
    else outer.addEventListener('abort', onOuterAbort, { once: true });
  }

  const h = new Headers(headers);
  let payload: BodyInit | undefined;
  if (body !== undefined) {
    if (isPlainBody(body)) {
      payload = JSON.stringify(body);
      if (!h.has('content-type')) h.set('content-type', 'application/json');
    } else payload = body as BodyInit;
  }

  try {
    let res: Response;
    try {
      res = await fetch(url, { ...rest, headers: h, body: payload, signal: ctl.signal });
    } catch (e: any) {
      if (timedOut) throw new ApiError(MSG_TIMEOUT, 0, 'TIMEOUT');
      if (e?.name === 'AbortError') throw e; // cancelado por quem chamou
      throw new ApiError(MSG_NETWORK, 0, 'NETWORK');
    }
    let text: string;
    try {
      text = await res.text();
    } catch (e: any) {
      if (timedOut) throw new ApiError(MSG_TIMEOUT, 0, 'TIMEOUT');
      if (e?.name === 'AbortError') throw e; // cancelado por quem chamou
      throw new ApiError(MSG_NETWORK, 0, 'NETWORK');
    }
    let data: any;
    if (text.trim()) {
      try {
        data = JSON.parse(text);
      } catch {
        // Erro HTTP com corpo que não é JSON cai na mensagem genérica abaixo.
        if (res.ok) throw new ApiError(MSG_BAD, res.status, 'BAD_RESPONSE');
      }
    }
    if (!res.ok) {
      const msg = data && (data.error || data.message);
      const fallback = res.status >= 500 ? MSG_SERVER : MSG_REQUEST;
      throw new ApiError(typeof msg === 'string' && msg ? msg : fallback, res.status, (data && typeof data.code === 'string' && data.code) || `HTTP_${res.status}`, data ?? undefined);
    }
    return data as T;
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', onOuterAbort);
  }
}
