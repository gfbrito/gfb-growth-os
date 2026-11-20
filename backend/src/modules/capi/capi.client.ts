/**
 * Cliente HTTP da API de Conversões para eventos de site, venda e WhatsApp.
 * Mesmo comportamento de `traffic.leadsMeta.postMetaEvents` (timeout, token só no cabeçalho
 * Authorization, erro classificado, nunca lança). A diferença é o corpo: aqui os eventos são
 * objetos prontos (sem o `lead_id` numérico do CRM da Meta). A classificação de erro
 * (permanente x temporário) e as mensagens são as do tráfego, reaproveitadas.
 */
import { ADS_GRAPH_VERSION, redactToken } from "../traffic/traffic.graph.js";
import type { MetaCallError, PostEventsResult } from "../traffic/traffic.leadsMeta.js";

const GRAPH_ORIGIN = "https://graph.facebook.com";
const CALL_TIMEOUT_MS = 30_000;

export async function postCapiEvents(datasetId: string, token: string, events: object[], testEventCode?: string | null): Promise<PostEventsResult> {
  if (!/^\d{5,25}$/.test(datasetId)) return { ok: false, traceId: null, error: { status: 400, code: 100, subcode: null, message: "Conjunto de dados inválido" } };
  const body: Record<string, unknown> = { data: events };
  if (testEventCode) body.test_event_code = testEventCode;
  let res: Response;
  try {
    res = await fetch(`${GRAPH_ORIGIN}/${ADS_GRAPH_VERSION}/${datasetId}/events`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
  } catch (err) {
    const e = err as Error;
    const message = e?.name === "TimeoutError" ? "Tempo esgotado ao chamar a Meta" : `Falha de rede: ${redactToken(String(e?.message || err))}`;
    return { ok: false, traceId: null, error: { status: 599, code: 2, subcode: null, message } };
  }
  const text = await res.text().catch(() => "");
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  const traceId = typeof json?.fbtrace_id === "string" ? json.fbtrace_id : typeof json?.error?.fbtrace_id === "string" ? json.error.fbtrace_id : null;
  if (!res.ok || !json || typeof json !== "object" || json.error) {
    const e = json?.error || {};
    const error: MetaCallError = {
      status: res.status,
      code: typeof e.code === "number" ? e.code : null,
      subcode: typeof e.error_subcode === "number" ? e.error_subcode : null,
      message: redactToken(String(e.error_user_msg || e.message || `HTTP ${res.status}`)),
    };
    return { ok: false, traceId, error };
  }
  const n = Number(json.events_received);
  return { ok: true, eventsReceived: Number.isFinite(n) ? n : null, traceId };
}
