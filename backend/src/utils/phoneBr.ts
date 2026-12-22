/**
 * HUB.11a: normalizadores PUROS de telefone brasileiro (sem banco, sem rede, sem estado).
 *
 * Contrato do plano (v04-destinos 2.3 / PLANO_HUB 4.2.1): uma função só, `contactKey(raw, ctx)`, devolve
 * `{ key, type, e164, flags }` para WhatsApp, `tel:`, `business_phone_number`, telefone de página etc.
 *
 * Relação com `utils/phone.ts` (NÃO alterado, usos atuais intactos): lá `normalizePhoneDigits` é leniente de
 * propósito (casa o hash `ph` da Meta, nunca valida DDD, nunca insere o 9, aceita qualquer DDI). Aqui a regra é
 * estrita (DDD oficial, 9º dígito, fixo × celular, números não pessoais) e devolve tipo. O `contactKey` legado de
 * `phone.ts` devolve só `string|null` e funde celular com fixo no mesmo prefixo; este é o substituto tipado
 * previsto no plano (o legado continua para os chamadores atuais até a migração H0-02).
 *
 * Tipos de chave:
 *  - M celular BR   `M55DD` + 8 últimos dígitos (o 9º dígito não entra: `wa_id` antigo e novo dão a mesma chave)
 *  - F fixo BR      `F55DD` + 8 dígitos
 *  - N não geográfico 0800/0300/0500/0900 (`N558001234567`) e 0303 (`N0303…`): não é contato pessoal
 *  - U número único 3003/4002/4003/4004/4020/4062 + 4 dígitos, SEM DDD (`U40041234`): não é contato pessoal
 *  - X estrangeiro  `X` + E.164 inteiro (nunca ganha +55)
 */

export type PhoneType = "M" | "F" | "N" | "U" | "X";

export type PhoneRejectReason =
  | "vazio"
  | "lixo" // letras, símbolos fora do padrão, "+" no meio
  | "repetido" // todos os dígitos iguais (00000000000, 11111111111)
  | "ddd_invalido"
  | "sem_ddd" // 8/9 dígitos sem DDD (e que não é número único)
  | "celular_invalido" // 9 dígitos que não começam com 9
  | "fixo_invalido" // 8 dígitos começando por 0 ou 1
  | "tamanho_invalido"
  | "internacional_invalido"
  | "wa_sem_ddi"; // link wa.me/api.whatsapp com número BR sem o 55 (link é sempre E.164)

export interface PhoneFlags {
  /** Veio sem DDI (55 foi completado). */
  semDDI?: boolean;
  /** Celular de 8 dígitos (anterior ao 9º dígito): o 9 foi inserido no E.164. */
  semNonoDigito?: boolean;
  /** Ramal (`;ext=21`, `,21`, "ramal 21"): fora da chave. */
  extension?: string;
  /** Prefixo de operadora (0 + 2 dígitos) removido. */
  operadora?: string;
  /** DDD diferente da UF informada em `ctx.uf` (sinal, não regra). */
  dddForaPraca?: boolean;
  /** Link com número no caminho E em `?phone=` e os dois diferem: vale o do caminho. */
  conflito_link?: boolean;
  /** Parte local com todos os dígitos iguais (99999-9999): aceito, mas suspeito. */
  suspeito?: boolean;
}

export interface ContactKeyResult {
  ok: boolean;
  /** Chave estável para dedupe (`M557199990000`); null se não ok. */
  key: string | null;
  type: PhoneType | null;
  /** E.164 canônico para exibir (`+5571999990000`); null se não ok ou sem DDD (U sem DDD). */
  e164: string | null;
  /** DDD (2 dígitos) quando BR geográfico. */
  ddd: string | null;
  /** UF do DDD, quando BR geográfico. */
  uf: string | null;
  /** true para números do Brasil (M, F, N, U); false para X; null se rejeitado. */
  isBR: boolean | null;
  /** Contato pessoal/de loja (M, F, X). N e U (0800, 4004...) são central: false. */
  personal: boolean;
  flags: PhoneFlags;
  reason?: PhoneRejectReason;
}

/** DDD oficial (Anatel) → UF. 67 DDDs. */
export const DDD_UF: Readonly<Record<string, string>> = Object.freeze({
  "11": "SP", "12": "SP", "13": "SP", "14": "SP", "15": "SP", "16": "SP", "17": "SP", "18": "SP", "19": "SP",
  "21": "RJ", "22": "RJ", "24": "RJ",
  "27": "ES", "28": "ES",
  "31": "MG", "32": "MG", "33": "MG", "34": "MG", "35": "MG", "37": "MG", "38": "MG",
  "41": "PR", "42": "PR", "43": "PR", "44": "PR", "45": "PR", "46": "PR",
  "47": "SC", "48": "SC", "49": "SC",
  "51": "RS", "53": "RS", "54": "RS", "55": "RS",
  "61": "DF", "62": "GO", "64": "GO", "63": "TO",
  "65": "MT", "66": "MT", "67": "MS",
  "68": "AC", "69": "RO",
  "71": "BA", "73": "BA", "74": "BA", "75": "BA", "77": "BA", "79": "SE",
  "81": "PE", "87": "PE", "82": "AL", "83": "PB", "84": "RN",
  "85": "CE", "88": "CE", "86": "PI", "89": "PI",
  "91": "PA", "93": "PA", "94": "PA",
  "92": "AM", "97": "AM", "95": "RR", "96": "AP",
  "98": "MA", "99": "MA",
});

export function isValidDdd(ddd: string): boolean {
  return Object.prototype.hasOwnProperty.call(DDD_UF, ddd);
}

/** Lista versionada de prefixos de número único (sem DDD). Confirmar com a Anatel (plano 2.3). */
export const NUMERO_UNICO_VERSION = "2026-12-v1";
const NUMERO_UNICO_PREFIXES: ReadonlySet<string> = new Set(["3003", "4002", "4003", "4004", "4020", "4062"]);

export interface ContactKeyCtx {
  /** UF da unidade (ex.: "BA"): liga `flags.dddForaPraca` se o DDD for de outra UF. */
  uf?: string | null;
}

function reject(reason: PhoneRejectReason, flags: PhoneFlags = {}): ContactKeyResult {
  return { ok: false, key: null, type: null, e164: null, ddd: null, uf: null, isBR: null, personal: false, flags, reason };
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

const NUM_CHARS = /^\s*\+?[\d\s().+-]+$/;
const WA_API_HOSTS: ReadonlySet<string> = new Set(["api.whatsapp.com", "web.whatsapp.com"]);

/**
 * ÚNICO parse de link de WhatsApp (contactKey, extractWaMeLinks e extractWaMeContacts). Usa `new URL()` (WHATWG):
 * só `hostname`, `pathname` e `searchParams.get("phone")` contam; o fragmento (`#...`), userinfo e porta são
 * ignorados por definição. Hosts aceitos (após minúsculas e `www.`): wa.me, api.whatsapp.com, web.whatsapp.com
 * (caminho `/send`) e `whatsapp://send`. Host falso (wa.me.evil.com, evilwa.me) => null. Sem esquema, assume https.
 *
 * Retorna null se `s` não é link WhatsApp. `kind` message = wa.me/message|qr/<código> (sem número), só pelo
 * caminho. `number` = texto do número (E.164 sem "+", ainda não validado) ou null.
 * Regras: em wa.me/<n> o caminho vence; `?phone=` só vale em /send ou em wa.me sem caminho; caminho e consulta com
 * números diferentes => `conflict` (vale o caminho); `phone` repetido => vale o primeiro.
 */
export function parseWaLink(input: string): { kind: "phone" | "message"; number: string | null; conflict: boolean; text: string | null } | null {
  const s = input.trim();
  if (!s) return null;
  let u: URL;
  let isSchemeApp = false;
  try {
    if (/^whatsapp:\/\//i.test(s)) {
      // esquema próprio: NÃO reescrever. Só `whatsapp://send` (host "send", caminho vazio ou "/") vale.
      u = new URL(s);
      if (u.protocol !== "whatsapp:" || u.hostname.toLowerCase() !== "send" || (u.pathname !== "" && u.pathname !== "/")) return null;
      isSchemeApp = true;
    } else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
      if (!/^https?:\/\//i.test(s)) return null;
      u = new URL(s);
    } else {
      u = new URL(`https://${s}`);
    }
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const path = isSchemeApp ? "send" : safeDecode(u.pathname).replace(/^\/+|\/+$/g, "").trim();
  const isWaMe = !isSchemeApp && host === "wa.me";
  const isSend = isSchemeApp || (WA_API_HOSTS.has(host) && /^send\/?$/i.test(path));
  if (!isWaMe && !isSend) return null;
  const text = u.searchParams.get("text");
  const phoneParam = u.searchParams.get("phone")?.trim() || null;
  const queryNum = phoneParam && NUM_CHARS.test(phoneParam) ? phoneParam : null;
  if (isSend) return { kind: "phone", number: queryNum, conflict: false, text };
  if (/^(?:message|qr)(?:\/|$)/i.test(path)) return { kind: "message", number: null, conflict: false, text };
  if (path) {
    const pathNum = NUM_CHARS.test(path) ? path : null;
    const conflict = !!(pathNum && queryNum && pathNum.replace(/\D/g, "") !== queryNum.replace(/\D/g, ""));
    return { kind: "phone", number: pathNum, conflict, text };
  }
  return { kind: "phone", number: queryNum, conflict: false, text };
}

/** Tira esquema/URL e ramal; devolve o corpo do número e o ramal. */
function prepare(rawIn: string): { body: string; extension?: string; fromLink: boolean; conflict: boolean } {
  let s = rawIn.normalize("NFKC").replace(/[\u00a0\u2000-\u200b\u202f\u3000]/g, " ").replace(/[\u2010-\u2015\u2212]/g, "-").trim();
  const link = parseWaLink(s);
  if (link) {
    s = link.number ?? "";
  } else {
    s = s.replace(/^(?:tel|callto|sms|whatsapp|phone)\s*:\s*(?:\/\/)?/i, "");
    s = s.replace(/\?.*$/, "");
  }
  let extension: string | undefined;
  const ext = /(?:;\s*ext(?:ension)?\s*=\s*|;\s*|,\s*|\s+(?:ramal|ram\.?|ext\.?|r\.?|x)\s*)(\d{1,6})\s*$/i.exec(s);
  if (ext) {
    extension = ext[1];
    s = s.slice(0, ext.index);
  }
  return { body: s.trim(), extension, fromLink: !!link, conflict: !!link?.conflict };
}

/**
 * Normaliza um telefone qualquer (BR ou estrangeiro) para `ContactKeyResult`.
 * Estrangeiro (com "+" ou "00" e DDI ≠ 55) é devolvido como `X`, sem forçar +55.
 *
 * Regra de ORIGEM: número lido de link (`wa.me/<n>`, `?phone=<n>`) é sempre E.164 sem "+": com 55 é BR, senão é
 * estrangeiro (X) sem inferir DDD (`wa.me/6591234567` = Singapura, nunca (65) 9 1234-5678). Link com 11 dígitos de
 * cara de celular BR sem 55 (`wa.me/11999998888`) é rejeitado como `wa_sem_ddi` (não forçamos +55: seria chutar o
 * destino; limitação: fixo europeu de 11 dígitos como +34 91... também cai aí, falha segura). Link com 10 dígitos
 * é tratado como internacional. Texto livre (não link) sem "+" segue a regra nacional: 10-11 dígitos = BR com DDD;
 * estrangeiro só com "+" ou "00" (um número estrangeiro sem "+" em texto livre não é reconhecido como tal).
 */
export function contactKey(raw: string | null | undefined, ctx: ContactKeyCtx = {}): ContactKeyResult {
  if (typeof raw !== "string" || !raw.trim()) return reject("vazio");
  if (raw.length > 200) return reject("lixo");
  const { body, extension, fromLink, conflict } = prepare(raw);
  const flags: PhoneFlags = {};
  if (conflict) flags.conflito_link = true;
  if (extension) flags.extension = extension;
  const compact = body.replace(/[\s().-]/g, "");
  if (!compact) return reject("vazio", flags);
  if (!/^\+?\d+$/.test(compact)) return reject("lixo", flags);
  let digits = compact.replace(/\D/g, "");
  if (/^(\d)\1*$/.test(digits)) return reject("repetido", flags);

  if (fromLink) {
    // wa.me/<n>, ?phone=<n>: o número do link é SEMPRE E.164 sem "+". Nada de inferir DDD ou forçar +55.
    const e = compact.startsWith("+") ? digits : digits.replace(/^00/, "");
    if (e.startsWith("55")) return parseNational(e.slice(2), true, flags, ctx);
    // 11 dígitos com cara de celular BR (DDD válido + 9...) mas sem o 55: erro de quem montou o link, não é estrangeiro.
    if (e.length === 11 && isValidDdd(e.slice(0, 2)) && e[2] === "9") return reject("wa_sem_ddi", flags);
    if (e.length < 8 || e.length > 15 || e.startsWith("0")) return reject("internacional_invalido", flags);
    return { ok: true, key: `X${e}`, type: "X", e164: `+${e}`, ddd: null, uf: null, isBR: false, personal: true, flags };
  }

  let intl = compact.startsWith("+");
  if (!intl && digits.startsWith("00")) {
    intl = true;
    digits = digits.slice(2);
  }

  if (intl) {
    if (digits.startsWith("55")) return parseNational(digits.slice(2), true, flags, ctx);
    if (digits.length < 8 || digits.length > 15 || digits.startsWith("0")) return reject("internacional_invalido", flags);
    return { ok: true, key: `X${digits}`, type: "X", e164: `+${digits}`, ddd: null, uf: null, isBR: false, personal: true, flags };
  }

  // sem + e sem 00
  if (digits.startsWith("0")) {
    // não geográficos com zero: 0800/0300/0500/0900 + 7 e 0303 + número
    const special = parseSpecial(digits, flags);
    if (special) return special;
    let d = digits.slice(1);
    if (d.startsWith("0")) return reject("tamanho_invalido", flags);
    if ((d.length === 12 || d.length === 13) && d.startsWith("55")) {
      return parseNational(d.slice(2), true, flags, ctx);
    }
    if (d.length === 12 || d.length === 13) {
      // 0 + CSP (2 dígitos) + DDD + número
      flags.operadora = d.slice(0, 2);
      d = d.slice(2);
    }
    return parseNational(d, false, flags, ctx);
  }
  const special = parseSpecial(digits, flags);
  if (special) return special;
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith("55")) {
    return parseNational(digits.slice(2), true, flags, ctx);
  }
  return parseNational(digits, false, flags, ctx);
}

/** 0800/0300/0500/0900 (+7) com ou sem zero, e 0303. Retorna null se não for. */
function parseSpecial(digits: string, flags: PhoneFlags): ContactKeyResult | null {
  const mk = (national: string): ContactKeyResult => ({
    ok: true, key: `N55${national}`, type: "N", e164: `+55${national}`, ddd: null, uf: null, isBR: true, personal: false, flags,
  });
  let m = /^0(800|300|500|900)(\d{7})$/.exec(digits);
  if (m) return mk(`${m[1]}${m[2]}`);
  m = /^(800|300|500|900)(\d{7})$/.exec(digits); // 10 dígitos: 80/30/50/90 não são DDD, sem ambiguidade
  if (m) return mk(`${m[1]}${m[2]}`);
  m = /^0303(\d{8,11})$/.exec(digits);
  if (m) return { ok: true, key: `N0303${m[1]}`, type: "N", e164: null, ddd: null, uf: null, isBR: true, personal: false, flags };
  return null;
}

/** `d` = o que vem depois do 55 (ou número nacional sem DDI). */
function parseNational(dIn: string, ddiPresent: boolean, flags: PhoneFlags, ctx: ContactKeyCtx): ContactKeyResult {
  let d = dIn;
  if (ddiPresent && d.startsWith("0") && (d.length === 11 || d.length === 12)) d = d.slice(1); // +55 (0)71...
  if (ddiPresent) {
    const special = parseSpecial(d, flags) ?? parseSpecial(`0${d}`, flags);
    if (special) return special;
  }
  if (!/^\d+$/.test(d)) return reject("lixo", flags);
  // número único sem DDD (8 dígitos)
  if (d.length === 8 && NUMERO_UNICO_PREFIXES.has(d.slice(0, 4))) {
    return { ok: true, key: `U${d}`, type: "U", e164: null, ddd: null, uf: null, isBR: true, personal: false, flags };
  }
  if (d.length === 8 || d.length === 9) return reject("sem_ddd", flags);
  if (d.length !== 10 && d.length !== 11) return reject("tamanho_invalido", flags);
  const ddd = d.slice(0, 2);
  if (!isValidDdd(ddd)) return reject("ddd_invalido", flags);
  const local = d.slice(2);
  if (!ddiPresent) flags.semDDI = true;
  const uf = DDD_UF[ddd];
  if (ctx.uf && ctx.uf.toUpperCase() !== uf) flags.dddForaPraca = true;
  if (/^(\d)\1*$/.test(local)) flags.suspeito = true;

  if (local.length === 8 && NUMERO_UNICO_PREFIXES.has(local.slice(0, 4))) {
    return { ok: true, key: `U${local}`, type: "U", e164: `+55${ddd}${local}`, ddd, uf, isBR: true, personal: false, flags };
  }
  if (local.length === 9) {
    if (local[0] !== "9") return reject("celular_invalido", flags);
    return { ok: true, key: `M55${ddd}${local.slice(1)}`, type: "M", e164: `+55${ddd}${local}`, ddd, uf, isBR: true, personal: true, flags };
  }
  const first = local[0];
  if (first >= "6" && first <= "9") {
    flags.semNonoDigito = true;
    return { ok: true, key: `M55${ddd}${local}`, type: "M", e164: `+55${ddd}9${local}`, ddd, uf, isBR: true, personal: true, flags };
  }
  if (first >= "2" && first <= "5") {
    return { ok: true, key: `F55${ddd}${local}`, type: "F", e164: `+55${ddd}${local}`, ddd, uf, isBR: true, personal: true, flags };
  }
  return reject("fixo_invalido", flags);
}

/** Só a chave de dedupe (`M557199990000`) ou null. */
export function contactKeyString(raw: string | null | undefined, ctx?: ContactKeyCtx): string | null {
  return contactKey(raw, ctx).key;
}

/** E.164 canônico (`+5571999990000`) ou null. Não-BR devolve o E.164 do país informado, sem forçar +55. */
export function normalizeE164Br(raw: string | null | undefined, ctx?: ContactKeyCtx): string | null {
  return contactKey(raw, ctx).e164;
}

/** true se os dois textos são o mesmo número (mesma `contactKey`), escritos de qualquer jeito. */
export function sameContact(a: string | null | undefined, b: string | null | undefined): boolean {
  const ka = contactKey(a).key;
  return ka !== null && ka === contactKey(b).key;
}

/** Contato pessoal/de loja: M, F ou X válidos. 0800/0300/0303/4004 e inválidos: false. */
export function isPersonalContact(raw: string | null | undefined): boolean {
  return contactKey(raw).personal;
}

/** Tipo do número, ou null se inválido. */
export function phoneType(raw: string | null | undefined): PhoneType | null {
  return contactKey(raw).type;
}

// ---------------------------------------------------------------- wa.me

export interface WaMeLink {
  /** Trecho encontrado no texto (sem pontuação final). */
  url: string;
  /** `phone`: wa.me/<número> ou ?phone=; `message`: wa.me/message/<código> e wa.me/qr/<código> (sem número). */
  kind: "phone" | "message";
  /** Texto pré-preenchido (`?text=`), decodificado. */
  text: string | null;
  contact: ContactKeyResult | null;
}

/**
 * Candidatos em texto livre: QUALQUER token de URL (com esquema http(s)/whatsapp, ou sem esquema contendo
 * `wa.me/` ou `whatsapp.com/`). Não filtra pela grafia do host: quem decide é `parseWaLink`, pelo `hostname`
 * normalizado do `new URL()` (cobre `%77a.me`, largura total etc.).
 */
const WA_CANDIDATE_RE = /https?:\/\/[^\s"'<>]+|whatsapp:\/\/[^\s"'<>]+|[^\s"'<>]*(?:wa\.me|whatsapp\.com)\/[^\s"'<>]*/gi;

/** Extrai links de WhatsApp de um texto (descrição, bio, link de anúncio). Ordem do texto, sem duplicar o mesmo trecho. */
export function extractWaMeLinks(text: string | null | undefined): WaMeLink[] {
  if (typeof text !== "string" || !text) return [];
  const out: WaMeLink[] = [];
  for (const m of text.normalize("NFKC").matchAll(WA_CANDIDATE_RE)) {
    const url = m[0].replace(/^[([{]+/, "").replace(/[.,;:!)\]}]+$/, "");
    const link = parseWaLink(url);
    if (!link) continue; // host falso ou não é WhatsApp
    if (link.kind === "message") {
      out.push({ url, kind: "message", text: link.text, contact: null });
      continue;
    }
    const contact = contactKey(url); // mesmo parse de link do contactKey
    out.push({ url, kind: "phone", text: link.text, contact });
  }
  return out;
}

/** Só os números (contactKey ok) achados em links de WhatsApp de um texto, sem repetir a mesma chave. */
export function extractWaMeContacts(text: string | null | undefined): ContactKeyResult[] {
  const seen = new Set<string>();
  const res: ContactKeyResult[] = [];
  for (const l of extractWaMeLinks(text)) {
    const c = l.contact;
    if (!c || !c.ok || !c.key || seen.has(c.key)) continue;
    seen.add(c.key);
    res.push(c);
  }
  return res;
}

/**
 * Gera `https://wa.me/<E.164 sem +>[?text=...]`. Retorna null se o número é inválido ou não é contato pessoal
 * (0800/4004 não têm WhatsApp pessoal). Celular de 8 dígitos ganha o 9 (o WhatsApp resolve os dois).
 */
export function buildWaMeLink(raw: string | null | undefined, opts: { text?: string | null } = {}): string | null {
  const c = contactKey(raw);
  if (!c.ok || !c.personal || !c.e164) return null;
  const base = `https://wa.me/${c.e164.slice(1)}`;
  const text = opts.text?.trim();
  return text ? `${base}?text=${encodeURIComponent(text)}` : base;
}
