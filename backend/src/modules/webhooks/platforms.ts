/**
 * Leitura dos payloads de venda da Kiwify, Hotmart e Eduzz para um formato único (`SaleEvent`).
 * Funções puras (testadas em platforms.test.ts).
 *
 * Regras (item 3 do bloco CRM e vendas: BUG-5, PAY-4, PAY-11, KPI-5, DRIFT-1, PAY-12):
 * - Nunca inventa valor, id nem campanha: o que não vem fica null e `validateSaleEvent` decide 400/422.
 * - Bruto em `grossCents`, líquido do produtor em `netCents`, moeda em `currency`.
 * - Kiwify manda centavos (Commissions.charge_amount); Hotmart e Eduzz mandam reais.
 * - Status desconhecido vira `status: null` (ignorado com log), nunca CANCELED.
 * - Os nomes de campo seguem a documentação pública de cada plataforma; não há payload real no repositório.
 */
import { centsToBigInt, normalizeCurrency, reaisToCents } from "../../utils/money.js";
import type { OrderStatus } from "../crm/orderStatus.js";
import type { SalesPlatform } from "./webhookAuth.js";

export interface SaleCustomer {
  name: string | null;
  email: string | null;
  phone: string | null;
  cpf: string | null;
}

export interface SaleEvent {
  platform: SalesPlatform;
  /** ORDER = pedido (aprovado, pendente, reembolso...); ABANDONED = carrinho abandonado (sem pedido) */
  kind: "ORDER" | "ABANDONED";
  externalOrderId: string | null;
  /** null = status que não sabemos tratar (ignorado com log) */
  status: OrderStatus | null;
  rawStatus: string;
  grossCents: bigint | null;
  netCents: bigint | null;
  currency: string;
  customer: SaleCustomer;
  productName: string | null;
  paymentMethod: string | null;
  /** Data da aprovação do pagamento (ISO UTC), quando a plataforma manda */
  approvedAt: string | null;
  utms: Record<string, string>;
  capiIdx: string | null;
  checkoutUrl: string | null;
}

const str = (v: unknown, max = 300): string | null => {
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
};

/** Data da plataforma (ISO, "YYYY-MM-DD HH:mm:ss" em BRT, ou epoch em ms) → ISO UTC. */
export function parsePlatformDate(v: unknown): string | null {
  if (typeof v === "number" && Number.isFinite(v) && v > 1e11) return new Date(v).toISOString();
  if (typeof v !== "string" || !v.trim()) return null;
  const t = v.trim();
  if (/^\d{13}$/.test(t)) return new Date(Number(t)).toISOString();
  // "2026-11-20 14:30:00" sem fuso: as plataformas brasileiras mandam no horário de Brasília
  const m = t.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)$/);
  const d = m ? new Date(`${m[1]}T${m[2].length === 5 ? `${m[2]}:00` : m[2]}-03:00`) : new Date(t);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function pickUtms(src: Record<string, unknown> | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!src || typeof src !== "object") return out;
  for (const k of ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"]) {
    const v = str(src[k], 200);
    if (v) out[k] = v;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Kiwify
// ---------------------------------------------------------------------------
const KIWIFY_STATUS: Record<string, OrderStatus | "ABANDONED"> = {
  paid: "CONFIRMED",
  approved: "CONFIRMED",
  order_approved: "CONFIRMED",
  waiting_payment: "PENDING",
  pending: "PENDING",
  billet_created: "PENDING",
  pix_created: "PENDING",
  refused: "CANCELED",
  order_rejected: "CANCELED",
  canceled: "CANCELED",
  cancelled: "CANCELED",
  refunded: "REFUNDED",
  order_refunded: "REFUNDED",
  chargedback: "CHARGEBACK",
  chargeback: "CHARGEBACK",
  abandoned: "ABANDONED",
  cart_abandoned: "ABANDONED",
  abandoned_cart: "ABANDONED",
};

export function parseKiwify(p: any): SaleEvent {
  const body = p && typeof p === "object" ? p : {};
  const rawStatus = String(body.order_status ?? body.webhook_event_type ?? body.status ?? body.event ?? "").trim().toLowerCase();
  const mapped = KIWIFY_STATUS[rawStatus] ?? null;
  const customer = body.Customer || body.customer || {};
  const product = body.Product || body.product || {};
  const tracking = body.TrackingParameters || body.tracking_parameters || {};
  const comm = body.Commissions || body.commissions || {};
  if (mapped === "ABANDONED") {
    return {
      platform: "KIWIFY",
      kind: "ABANDONED",
      externalOrderId: str(body.id) || str(body.order_id),
      status: null,
      rawStatus,
      grossCents: centsToBigInt(comm.charge_amount) ?? reaisToCents(body.product_price ?? body.price),
      netCents: null,
      currency: normalizeCurrency(comm.currency),
      customer: { name: str(body.name) || str(customer.full_name), email: str(body.email) || str(customer.email), phone: str(body.phone) || str(customer.mobile), cpf: str(body.cnpj ?? body.cpf) || str(customer.CPF) },
      productName: str(body.product_name) || str(product.product_name),
      paymentMethod: null,
      approvedAt: null,
      utms: pickUtms(tracking),
      capiIdx: str(tracking.s2) || str(tracking.src) || str(tracking.capi_idx),
      checkoutUrl: str(body.checkout_link, 1000),
    };
  }
  return {
    platform: "KIWIFY",
    kind: "ORDER",
    externalOrderId: str(body.order_id) || str(body.order_ref),
    status: mapped,
    rawStatus,
    // charge_amount = valor cobrado do comprador, em centavos; my_commission = líquido do produtor
    grossCents: centsToBigInt(comm.charge_amount),
    netCents: centsToBigInt(comm.my_commission),
    currency: normalizeCurrency(comm.currency ?? comm.product_base_price_currency),
    customer: { name: str(customer.full_name) || str(customer.name), email: str(customer.email), phone: str(customer.mobile) || str(customer.phone), cpf: str(customer.CPF) || str(customer.cpf) },
    productName: str(product.product_name) || str(body.product_name),
    paymentMethod: str(body.payment_method, 50),
    approvedAt: parsePlatformDate(body.approved_date),
    utms: pickUtms(tracking),
    capiIdx: str(tracking.s2) || str(tracking.src) || str(tracking.capi_idx),
    checkoutUrl: null,
  };
}

// ---------------------------------------------------------------------------
// Hotmart (webhook 2.0)
// ---------------------------------------------------------------------------
const HOTMART_EVENT: Record<string, OrderStatus | "ABANDONED"> = {
  PURCHASE_APPROVED: "CONFIRMED",
  PURCHASE_COMPLETE: "CONFIRMED",
  PURCHASE_BILLET_PRINTED: "PENDING",
  PURCHASE_DELAYED: "PENDING",
  PURCHASE_REFUNDED: "REFUNDED",
  PURCHASE_CHARGEBACK: "CHARGEBACK",
  PURCHASE_PROTEST: "CHARGEBACK",
  PURCHASE_CANCELED: "CANCELED",
  PURCHASE_EXPIRED: "CANCELED",
  PURCHASE_OUT_OF_SHOPPING_CART: "ABANDONED",
};

export function parseHotmart(p: any): SaleEvent {
  const body = p && typeof p === "object" ? p : {};
  const rawStatus = String(body.event ?? "").trim().toUpperCase();
  const mapped = HOTMART_EVENT[rawStatus] ?? null;
  const data = body.data || {};
  const buyer = data.buyer || {};
  const product = data.product || {};
  const purchase = data.purchase || {};
  const price = purchase.price || {};
  const origin = purchase.origin || {};
  const producerComm = Array.isArray(data.commissions) ? data.commissions.find((c: any) => c?.source === "PRODUCER") : null;
  const utms = pickUtms(origin);
  // Hotmart não manda utm_*: o src/sck do link vira a origem
  if (!utms.utm_source && str(origin.src)) utms.utm_source = str(origin.src, 200)!;
  if (!utms.utm_campaign && str(origin.sck)) utms.utm_campaign = str(origin.sck, 200)!;
  return {
    platform: "HOTMART",
    kind: mapped === "ABANDONED" ? "ABANDONED" : "ORDER",
    externalOrderId: str(purchase.transaction),
    status: mapped === "ABANDONED" ? null : mapped,
    rawStatus,
    grossCents: reaisToCents(price.value),
    netCents: producerComm ? reaisToCents(producerComm.value) : null,
    currency: normalizeCurrency(price.currency_value ?? price.currency_code),
    customer: { name: str(buyer.name), email: str(buyer.email), phone: str(buyer.checkout_phone) || str(buyer.phone), cpf: str(buyer.document) },
    productName: str(product.name),
    paymentMethod: str(purchase.payment?.type, 50),
    approvedAt: parsePlatformDate(purchase.approved_date),
    utms,
    capiIdx: str(origin.xcod),
    checkoutUrl: null,
  };
}

// ---------------------------------------------------------------------------
// Eduzz (postback legado)
// ---------------------------------------------------------------------------
/** trans_status: 1 aberta, 3 paga, 4 cancelada, 7 reembolsada, 10 expirada, 11 em recuperação, 15 aguardando pagamento. */
const EDUZZ_STATUS: Record<string, OrderStatus> = {
  "1": "PENDING",
  "3": "CONFIRMED",
  "4": "CANCELED",
  "7": "REFUNDED",
  "10": "CANCELED",
  "11": "PENDING",
  "15": "PENDING",
};

export function parseEduzz(p: any): SaleEvent {
  const body = p && typeof p === "object" ? p : {};
  const rawStatus = String(body.trans_status ?? "").trim();
  return {
    platform: "EDUZZ",
    kind: "ORDER",
    externalOrderId: str(body.trans_cod) || str(body.trans_id),
    status: EDUZZ_STATUS[rawStatus] ?? null,
    rawStatus,
    // trans_value = valor total pago pelo comprador (bruto); val_liquid = líquido do produtor
    grossCents: reaisToCents(body.trans_value ?? body.trans_paid),
    netCents: reaisToCents(body.val_liquid),
    currency: normalizeCurrency(body.trans_currency),
    customer: { name: str(body.cus_name), email: str(body.cus_email), phone: str(body.cus_cel) || str(body.cus_tel), cpf: str(body.cus_taxnumber) },
    productName: str(body.pro_name),
    paymentMethod: str(body.trans_paymentmethod, 50),
    approvedAt: parsePlatformDate(body.trans_paiddate),
    utms: pickUtms(body),
    capiIdx: null,
    checkoutUrl: null,
  };
}

export type SaleValidation = { ok: true } | { ok: false; status: 400 | 422; error: string };

/**
 * O que é obrigatório para gravar (sem inventar nada):
 * - Pedido sem id da plataforma → 400 (sem id não há idempotência).
 * - Pedido aprovado ou pendente sem valor válido → 422.
 * - Reembolso/chargeback/cancelamento usam o valor já gravado: valor opcional.
 * - Carrinho abandonado precisa de e-mail ou telefone.
 */
export function validateSaleEvent(ev: SaleEvent): SaleValidation {
  if (ev.kind === "ABANDONED") {
    if (!ev.customer.email && !ev.customer.phone) return { ok: false, status: 422, error: "Carrinho abandonado sem e-mail nem telefone." };
    return { ok: true };
  }
  if (!ev.externalOrderId) return { ok: false, status: 400, error: "Pedido sem identificador da plataforma." };
  if (ev.status === "CONFIRMED" || ev.status === "PENDING") {
    if (ev.grossCents === null || ev.grossCents <= 0n) return { ok: false, status: 422, error: "Pedido sem valor válido." };
  }
  return { ok: true };
}
