/**
 * Descadastro do WhatsApp do contato do cliente (1.10a), atrás de WHATSAPP_SUPPRESSIONS_ENABLED.
 * A mensagem inteira tem que ser só a palavra de saída (D27: SAIR, PARAR, CANCELAR).
 * registrarSaidaWhatsapp (entrada antiga, conversion.controller) grava direto, sem confirmação, só com a
 * chave da 1.10b-1 desligada; com ela ligada o controller usa optoutLegado.ts (pergunta e SIM, 1.10b-1b).
 * Com WHATSAPP_SUPPRESSION_REVOKE_ENABLED=1 a entrada nova (1.9) pede confirmação antes (1.10b-1,
 * D27/D70: SAIR pergunta, SIM em 24 h descadastra, ENTRAR reativa destinatário de aviso); ver
 * descadastroConfirmacao.ts.
 */
import { normalizar, pediuSaida } from "../automations/match.js";
import { contactKey } from "../../utils/phone.js";
import { recordSuppression, suppressedKeys } from "../channels/suppressions.js";
import { cancelarFilaDoContato } from "./descadastroFila.js";

export const PALAVRAS_SAIDA_WHATSAPP = ["sair", "parar", "cancelar"];

type Db = {
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<number>;
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<T>;
};

export function suppressionsEnabled(): boolean {
  return process.env.WHATSAPP_SUPPRESSIONS_ENABLED === "1";
}

/** 1.10b-1: só tem efeito junto com WHATSAPP_SUPPRESSIONS_ENABLED=1 (confirmação na entrada 1.9 e rota de revogação). */
export function suppressionRevokeEnabled(): boolean {
  return suppressionsEnabled() && process.env.WHATSAPP_SUPPRESSION_REVOKE_ENABLED === "1";
}

/**
 * 1.10b-2: descadastro direto (botão "Parar promoções" da Meta e erro 131050, cancelar a fila no descadastro,
 * SAIR velho e SAIR sem SIM em 24 h). Só tem efeito junto com WHATSAPP_SUPPRESSIONS_ENABLED=1; as partes do
 * SAIR exigem também suppressionRevokeEnabled() (sem ela o SAIR nem passa pela confirmação).
 */
export function optoutDiretoEnabled(): boolean {
  return suppressionsEnabled() && process.env.WHATSAPP_OPTOUT_DIRECT_ENABLED === "1";
}

/** Palavra de confirmação (SIM) e de volta (ENTRAR) da D27/D70. A mensagem inteira tem que ser só a palavra. */
export const PALAVRA_CONFIRMA_WHATSAPP = "sim";
export const PALAVRA_VOLTA_WHATSAPP = "entrar";

function palavraUnica(texto: unknown): string | null {
  if (typeof texto !== "string") return null;
  const t = normalizar(texto).split(" ").map((p) => p.replace(/[^a-z]/g, "")).filter(Boolean);
  return t.length === 1 ? t[0]! : null;
}

/** "SIM", "sim!", "Sim." sim; "sim, quero" ou "simm" não. */
export function respondeuSimWhatsapp(texto: unknown): boolean {
  return palavraUnica(texto) === PALAVRA_CONFIRMA_WHATSAPP;
}

/** "ENTRAR", "entrar." sim; "quero entrar" não. */
export function pediuVoltaWhatsapp(texto: unknown): boolean {
  return palavraUnica(texto) === PALAVRA_VOLTA_WHATSAPP;
}

/**
 * Tipo do item de entrada (inbound_items.kind) para SIM e ENTRAR, só com a chave da 1.10b-1 ligada.
 * A chave de deduplicação continua `message:<id>`: o item é uma mensagem comum que, sem pedido
 * pendente ou sem ser destinatário de aviso, entra na conversa como qualquer outra.
 */
export const KIND_SIM = "message_sim";
export const KIND_ENTRAR = "message_entrar";

/** Tipo gravado para mensagem de texto do contato: message, ou SIM/ENTRAR com a chave ligada. */
export function tipoDaMensagemWhatsapp(texto: unknown): "message" | typeof KIND_SIM | typeof KIND_ENTRAR {
  if (!suppressionRevokeEnabled()) return "message";
  if (respondeuSimWhatsapp(texto)) return KIND_SIM;
  if (pediuVoltaWhatsapp(texto)) return KIND_ENTRAR;
  return "message";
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
  // 1.10b-1b (D27): com as chaves da 1.10b-1 ligadas não se descadastra direto; ver optoutLegado.ts.
  if (suppressionRevokeEnabled()) return { gravada: false };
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
  // 1.10b-2: o descadastro cancela o envio em massa e a automação que ainda não saíram (idempotente).
  if (optoutDiretoEnabled()) await cancelarFilaDoContato(db, { escopo: "client", clientId: m.clientId, organizationId, telefone: m.phone, chave: key }, new Date());
  return { gravada: criada };
}

/** contactKeys suprimidas no WhatsApp para o cliente ou a organização dele. Chave desligada: vazio, sem consulta. */
export async function chavesSuprimidasWhatsapp(db: Pick<Db, "$queryRaw">, clientId: string, keys: string[]): Promise<Set<string>> {
  if (!suppressionsEnabled() || !keys.length) return new Set();
  const organizationId = await organizacaoDoCliente(db, clientId);
  if (!organizationId) return new Set();
  return suppressedKeys(db, { channel: "whatsapp", clientId, organizationId, contactKeys: keys });
}
