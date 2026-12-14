/**
 * Descadastro do WhatsApp do contato do cliente (1.10a), atrás de WHATSAPP_SUPPRESSIONS_ENABLED.
 * A mensagem inteira tem que ser só a palavra de saída (D27 provisória: SAIR, PARAR, CANCELAR).
 * Sem mensagem de confirmação: não há texto aprovado (L657).
 */
import { normalizar, pediuSaida } from "../automations/match.js";
import { contactKey } from "../../utils/phone.js";
import { recordSuppression, suppressedKeys } from "../channels/suppressions.js";

export const PALAVRAS_SAIDA_WHATSAPP = ["sair", "parar", "cancelar"];

type Db = {
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<number>;
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<T>;
};

export function suppressionsEnabled(): boolean {
  return process.env.WHATSAPP_SUPPRESSIONS_ENABLED === "1";
}

export function pediuSaidaWhatsapp(texto: unknown): boolean {
  if (typeof texto !== "string" || !pediuSaida(texto)) return false;
  // pediuSaida garante uma palavra só; aqui ela tem que estar na lista do WhatsApp.
  return PALAVRAS_SAIDA_WHATSAPP.includes(normalizar(texto).replace(/[^a-z]/g, ""));
}

async function organizacaoDoCliente(db: Pick<Db, "$queryRaw">, clientId: string): Promise<string | null> {
  const [r] = await db.$queryRaw<Array<{ organization_id: string }>>`SELECT organization_id FROM clients WHERE id = ${clientId}`;
  return r?.organization_id ?? null;
}

/** Grava a supressão quando o contato manda só a palavra de saída. Repetir não cria outra linha. */
export async function registrarSaidaWhatsapp(
  db: Db,
  m: { clientId: string; phone: string; texto: unknown }
): Promise<{ gravada: boolean }> {
  if (!suppressionsEnabled() || !pediuSaidaWhatsapp(m.texto)) return { gravada: false };
  const key = contactKey(m.phone);
  if (!key) return { gravada: false };
  const organizationId = await organizacaoDoCliente(db, m.clientId);
  if (!organizationId) return { gravada: false };
  const { criada } = await recordSuppression(db, {
    channel: "whatsapp",
    scope: "client",
    clientId: m.clientId,
    organizationId,
    contactKey: key,
    origin: "mensagem",
    sourceItemId: null,
  });
  return { gravada: criada };
}

/** contactKeys suprimidas no WhatsApp para o cliente ou a organização dele. Chave desligada: vazio, sem consulta. */
export async function chavesSuprimidasWhatsapp(db: Pick<Db, "$queryRaw">, clientId: string, keys: string[]): Promise<Set<string>> {
  if (!suppressionsEnabled() || !keys.length) return new Set();
  const organizationId = await organizacaoDoCliente(db, clientId);
  if (!organizationId) return new Set();
  return suppressedKeys(db, { channel: "whatsapp", clientId, organizationId, contactKeys: keys });
}
