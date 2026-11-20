/**
 * Página pública do redirecionador /l/:slug. Funções puras (testadas em
 * launch.publicPage.test.ts): o HTML é montado aqui, com todo valor vindo do
 * banco escapado para o contexto em que entra (HTML, atributo ou JS).
 */
import { randomBytes } from "node:crypto";

/** Escapa texto para HTML (conteúdo e atributo entre aspas). */
export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Literal JS seguro dentro de <script>: JSON + escape de <, >, & e separadores de linha. */
export function jsString(value: string): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

// ---------- validação na escrita ----------
const PIXEL_ID = /^\d{5,20}$/;
const WHATSAPP_INVITE_PREFIX = "https://chat.whatsapp.com/";

export function isValidMetaPixelId(v: unknown): v is string {
  return typeof v === "string" && PIXEL_ID.test(v);
}

/** URL absoluta https sem credenciais, até 2048 caracteres. */
export function isSafeHttpsUrl(v: unknown): v is string {
  if (typeof v !== "string" || v.length > 2048) return false;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && !u.username && !u.password && !!u.hostname;
  } catch {
    return false;
  }
}

export function isWhatsAppInviteUrl(v: unknown): v is string {
  return isSafeHttpsUrl(v) && v.startsWith(WHATSAPP_INVITE_PREFIX);
}

/**
 * Normaliza um campo opcional do corpo: undefined = não mexe; null ou "" = limpa;
 * qualquer outro valor precisa passar no validador.
 */
export function optionalField(
  raw: unknown,
  valid: (v: unknown) => boolean,
): { ok: true; value: string | null | undefined } | { ok: false } {
  if (raw === undefined) return { ok: true, value: undefined };
  if (raw === null) return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false };
  const t = raw.trim();
  if (!t) return { ok: true, value: null };
  return valid(t) ? { ok: true, value: t } : { ok: false };
}

// ---------- páginas ----------
export function newNonce(): string {
  return randomBytes(16).toString("base64");
}

/** CSP só destas respostas: nada carrega além do pixel do Meta e do script com nonce. */
export function publicPageCsp(nonce: string): string {
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}' https://connect.facebook.net`,
    "img-src https: data:",
    "style-src 'unsafe-inline'",
    "connect-src https://www.facebook.com https://connect.facebook.net",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

const BASE_STYLE =
  "body{background:#090d16;color:#fff;font-family:system-ui;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;text-align:center;}";

export function renderNotFoundPage(): string {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="UTF-8"><title>Link não encontrado</title><style>${BASE_STYLE}</style></head>
<body><div><h1>404 — Link não encontrado</h1><p>O link solicitado não existe ou foi removido.</p></div></body></html>`;
}

export function renderPausedPage(launch: { name?: string | null; logoUrl?: string | null } | null | undefined): string {
  const name = escapeHtml(launch?.name || "Lançamento");
  const logo = launch?.logoUrl && isSafeHttpsUrl(launch.logoUrl)
    ? `<img src="${escapeHtml(launch.logoUrl)}" alt="" style="width:72px;height:72px;border-radius:12px;margin-bottom:16px;" />`
    : "";
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <title>${name} — Inscrições Pausadas</title>
  <style>
    ${BASE_STYLE}
    .card { background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.1); border-radius: 16px; padding: 40px; max-width: 450px; }
    h1 { font-size: 1.4rem; margin-bottom: 12px; }
    p { color: #94a3b8; font-size: 0.95rem; line-height: 1.5; }
  </style>
</head>
<body>
  <div class="card">
    ${logo}
    <h1>${name}</h1>
    <p>As inscrições estão pausadas no momento.</p>
  </div>
</body>
</html>`;
}

export function renderRedirectPage(opts: {
  nonce: string;
  metaPixelId?: string | null;
  groupName?: string | null;
  targetUrl?: string | null;
}): string {
  const { nonce } = opts;
  // Valores antigos do banco que não passam na validação são descartados, não interpolados
  const pixelId = isValidMetaPixelId(opts.metaPixelId) ? opts.metaPixelId : null;
  const target = isSafeHttpsUrl(opts.targetUrl) ? opts.targetUrl : null;
  const pixelSnippet = pixelId
    ? `!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window, document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init', ${jsString(pixelId)});fbq('track', 'PageView');fbq('track', 'Lead');`
    : "";
  const groupName = escapeHtml(opts.groupName || "Grupo VIP");
  const body = target
    ? `<div class="spinner"></div>
  <h2>Conectando ao grupo exclusivo...</h2>
  <p>Você está sendo direcionado para o <strong>${groupName}</strong>.</p>
  <script nonce="${nonce}">
    setTimeout(function() {
      window.location.href = ${jsString(target)};
    }, 350);
  </script>`
    : `<h2>Link indisponível</h2>
  <p>O convite deste grupo não está disponível no momento.</p>`;
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <title>Entrando no Grupo VIP...</title>
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  ${pixelSnippet ? `<script nonce="${nonce}">${pixelSnippet}</script>` : ""}
  <style>
    body { background: #090d16; color: #fff; font-family: system-ui; display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100vh; margin: 0; text-align: center; }
    .spinner { width: 44px; height: 44px; border: 4px solid rgba(255,255,255,0.1); border-top-color: #25D366; border-radius: 50%; animation: spin 0.7s linear infinite; margin-bottom: 20px; }
    @keyframes spin { to { transform: rotate(360deg); } }
  </style>
</head>
<body>
  ${body}
</body>
</html>`;
}
