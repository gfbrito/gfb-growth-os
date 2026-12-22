/**
 * 6.8/3 (B2 das revisões): o telefone de verdade do número oficial (Cloud API) por onde a resposta da IA sairia.
 *
 * A conta oficial sai sem chip e o banco não guarda o telefone dela (channel_accounts.external_id é o Phone Number ID).
 * A única fonte confiável é a própria Meta: GET /{phone-number-id}?fields=display_phone_number com o token da conta. O
 * resultado fica em cache só em memória (VALIDADE_MS); falha fica pouco tempo (VALIDADE_FALHA_MS).
 *
 * Falha fechada: sem verificação válida em cache (Graph fora do ar, erro, id que não bate, formato inválido), o número
 * é "não verificado" e o modelo não sai. Protegido (3763, 8640 ou WHATSAPP_NUMEROS_PROTEGIDOS) pelo telefone
 * verificado: recusa. A rede só é chamada fora das travas (`verificarEmissor`); sob as travas, só o cache
 * (`emissorEmCache`).
 */
import { CLOUD_API_GRAPH_ORIGIN, CLOUD_API_GRAPH_VERSION, CLOUD_API_TIMEOUT_MS, redactCloudApiText } from "../channels/cloudApiGateway.js";

export const VALIDADE_MS = 6 * 3600_000;
export const VALIDADE_FALHA_MS = 5 * 60_000;
export const MOTIVO_EMISSOR_NAO_VERIFICADO = "precisa de modelo / número não verificado";

type Entrada = { phoneNumberId: string; telefone: string | null; motivo: string | null; ate: number };
const cache = new Map<string, Entrada>();

/** Só teste: esquece as verificações. */
export function esquecerEmissores(): void {
  cache.clear();
}

/**
 * display_phone_number da Meta ("+55 11 95555-0000"): só dígitos, espaço, +, -, ponto e parênteses; 10 a 15 dígitos
 * (E.164). Qualquer outra coisa (texto, ramal, vazio, longo demais): null.
 */
export function telefoneDaGraph(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const t = raw.trim();
  if (!/^\+?[\d\s().-]+$/.test(t)) return null;
  const d = t.replace(/\D/g, "");
  return d.length >= 10 && d.length <= 15 && !/^0+$/.test(d) ? d : null;
}

export type Busca = { ok: true; telefone: string } | { ok: false; motivo: string };
export type DepsEmissor = { fetch?: typeof fetch; graphVersion?: string; timeoutMs?: number; agora?: () => number };

/** GET na Graph. Não lança. O id devolvido tem de ser o pedido. */
export async function buscarTelefoneGraph(phoneNumberId: string, token: string, deps: DepsEmissor = {}): Promise<Busca> {
  if (!/^\d{5,30}$/.test(phoneNumberId)) return { ok: false, motivo: "Phone Number ID inválido" };
  const version = deps.graphVersion ?? CLOUD_API_GRAPH_VERSION;
  if (!/^v\d+\.\d+$/.test(version)) return { ok: false, motivo: "versão da Graph API inválida" };
  if (!token) return { ok: false, motivo: "conta oficial sem token" };
  const url = `${CLOUD_API_GRAPH_ORIGIN}/${version}/${phoneNumberId}?fields=display_phone_number`;
  let res: Response;
  let text: string;
  try {
    res = await (deps.fetch ?? globalThis.fetch)(url, {
      method: "GET", headers: { authorization: `Bearer ${token}` }, redirect: "error", signal: AbortSignal.timeout(deps.timeoutMs ?? CLOUD_API_TIMEOUT_MS),
    });
    text = await res.text();
  } catch (err) {
    return { ok: false, motivo: `falha ao consultar a Meta: ${redactCloudApiText(String((err as Error)?.message ?? err), [token])}` };
  }
  let body: Record<string, unknown> | null = null;
  try {
    const j = text ? JSON.parse(text) : null;
    body = j && typeof j === "object" && !Array.isArray(j) ? (j as Record<string, unknown>) : null;
  } catch {
    body = null;
  }
  if (!res.ok || !body || body.error) return { ok: false, motivo: `Meta recusou a consulta do número (HTTP ${res.status})` };
  if (body.id !== phoneNumberId) return { ok: false, motivo: "a Meta devolveu outro número" };
  const telefone = telefoneDaGraph(body.display_phone_number);
  if (!telefone) return { ok: false, motivo: "telefone do número em formato inválido" };
  return { ok: true, telefone };
}

type DbConta = {
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<T>;
  whatsAppCloudAccount: { findUnique(a: { where: { channelAccountId: string }; select: { id: true; accessToken: true } }): Promise<{ id: string; accessToken: string | null } | null> };
};

/**
 * Verifica (rede, fora das travas) o telefone da conta oficial `channelAccountId` e guarda em cache. Devolve o telefone
 * verificado ou null. Cache válido: não chama a Meta.
 */
export async function verificarEmissor(db: DbConta, channelAccountId: string, deps: DepsEmissor = {}): Promise<string | null> {
  const agora = (deps.agora ?? Date.now)();
  const [ca] = await db.$queryRaw<Array<{ external_id: string }>>`
    SELECT external_id FROM channel_accounts WHERE id = ${channelAccountId} AND channel = 'whatsapp'`;
  if (!ca) return null;
  const e = cache.get(channelAccountId);
  if (e && e.phoneNumberId === ca.external_id && e.ate > agora) return e.telefone;
  const conta = await db.whatsAppCloudAccount.findUnique({ where: { channelAccountId }, select: { id: true, accessToken: true } });
  const token = typeof conta?.accessToken === "string" ? conta.accessToken.trim() : "";
  // Token ainda cifrado (enc:) = não decifrado: não serve.
  const r = !conta || !token || token.startsWith("enc:")
    ? { ok: false as const, motivo: "conta oficial sem token de acesso válido" }
    : await buscarTelefoneGraph(ca.external_id, token, deps);
  cache.set(channelAccountId, {
    phoneNumberId: ca.external_id,
    telefone: r.ok ? r.telefone : null,
    motivo: r.ok ? null : r.motivo,
    ate: agora + (r.ok ? VALIDADE_MS : VALIDADE_FALHA_MS),
  });
  return r.ok ? r.telefone : null;
}

/** Sob as travas: só o cache. Telefone verificado e ainda válido para esse Phone Number ID, ou null. */
export function emissorEmCache(channelAccountId: string, phoneNumberId: string, agora: number = Date.now()): string | null {
  const e = cache.get(channelAccountId);
  return e && e.phoneNumberId === phoneNumberId && e.ate > agora ? e.telefone : null;
}
