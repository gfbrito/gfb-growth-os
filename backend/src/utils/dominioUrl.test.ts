/**
 * HUB.11b: URL -> dominioKey (tabela adversarial).
 *   cd backend && node --import tsx --test src/utils/dominioUrl.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { MARKETPLACES_VERSAO, PLATAFORMAS_VERSAO, analisarCandidato, analisarSite, analisarSites, dominioKey, recortarCandidatos } from "./dominioUrl.js";

// [entrada, dominioKey, tipo, handle]
const OK: Array<[string, string | null, string, string | null]> = [
  // básicos
  ["loja.com.br", "loja.com.br", "proprio", null],
  ["https://loja.com.br", "loja.com.br", "proprio", null],
  ["http://www.loja.com.br/", "loja.com.br", "proprio", null],
  ["WWW.LOJA.COM.BR", "loja.com.br", "proprio", null],
  ["HTTPS://Loja.Com.BR/Produtos?Id=1", "loja.com.br", "proprio", null],
  ["//www.loja.com.br/x", "loja.com.br", "proprio", null],
  ["loja.com.br/", "loja.com.br", "proprio", null],
  ["loja.com.br////", "loja.com.br", "proprio", null],
  ["loja.com.br.", "loja.com.br", "proprio", null],            // ponto final
  ["https://loja.com.br#contato", "loja.com.br", "proprio", null], // fragmento
  ["https://loja.com.br/#/a?b=c", "loja.com.br", "proprio", null],
  ["https://loja.com.br?utm_source=ig", "loja.com.br", "proprio", null],
  ["https://loja.com.br:8443/x", "loja.com.br", "proprio", null], // porta
  ["https://@loja.com.br", "loja.com.br", "proprio", null],       // userinfo vazio: o WHATWG o descarta, host é o mesmo
  ["loja.com.br:8080", "loja.com.br", "proprio", null],           // porta sem esquema
  ["http://loja.com.br:80", "loja.com.br", "proprio", null],
  ["https://blog.loja.com.br/post", "loja.com.br", "proprio", null], // subdomínio colapsa no registrável
  ["https://a.b.loja.com.br", "loja.com.br", "proprio", null],
  ["https://loja.com.br\\@x.com", "loja.com.br", "proprio", null],   // barra invertida = "/" no WHATWG: host é loja.com.br
  ["https://loja.com.br/%2e%2e/x", "loja.com.br", "proprio", null],  // percent-encoding no caminho
  ["https://loja.com.br/caf%C3%A9", "loja.com.br", "proprio", null],
  ["https://%6coja.com.br/", "loja.com.br", "proprio", null],        // percent-encoding no host
  ["https://ｌｏｊａ.com.br/", "loja.com.br", "proprio", null],      // largura total no host
  ["https://café.com.br", "xn--caf-dma.com.br", "proprio", null],    // IDN -> punycode
  ["https://CAFÉ.com.br/menu", "xn--caf-dma.com.br", "proprio", null],
  // sufixos
  ["https://loja.net.br", "loja.net.br", "proprio", null],
  ["https://www.ong.org.br", "ong.org.br", "proprio", null],
  ["https://prefeitura.gov.br", "prefeitura.gov.br", "proprio", null],
  ["https://x.sp.gov.br", "sp.gov.br", "proprio", null],            // sem PSL completa: sp.gov.br é o registrável aproximado
  ["https://uni.edu.br", "uni.edu.br", "proprio", null],
  ["https://shop.example.co.uk/a", "example.co.uk", "proprio", null],
  ["https://loja.com", "loja.com", "proprio", null],
  ["https://www.loja.shop", "loja.shop", "proprio", null],
  ["https://minhaloja.myshopify.com", "minhaloja.myshopify.com", "proprio", null], // plataforma: sub é a loja
  ["https://a.vercel.app", "a.vercel.app", "proprio", null],
  // redes sociais e encurtadores: nunca domínio próprio
  ["https://instagram.com/Loja_X", null, "social", "loja_x"],
  ["https://www.instagram.com/loja.x/?hl=pt", null, "social", "loja.x"],
  ["instagram.com/loja_x/", null, "social", "loja_x"],
  ["https://www.instagram.com/p/ABC123/", null, "social", null],     // post, não perfil
  ["https://instagram.com/", null, "social", null],
  ["https://INSTAGRAM.COM/Loja_X#top", null, "social", "loja_x"],
  ["https://instagram.com:443/loja_x", null, "social", "loja_x"],
  ["https://%69nstagram.com/loja_x", null, "social", "loja_x"],      // host codificado: o WHATWG decodifica
  ["https://ｉｎｓｔａｇｒａｍ.com/loja_x", null, "social", "loja_x"], // largura total
  ["https://instagram.com/loja%5Fx", null, "social", "loja_x"],
  ["https://x.com/LojaX", null, "social", "lojax"],
  ["https://twitter.com/intent/tweet", null, "social", null],
  ["https://facebook.com/lojax", null, "social", "lojax"],
  ["https://m.facebook.com/profile.php?id=1", null, "social", null],
  ["https://tiktok.com/@loja.x", null, "social", "loja.x"],
  ["https://www.tiktok.com/@loja.x/video/1", null, "social", "loja.x"],
  ["https://www.youtube.com/@LojaX", null, "social", "lojax"],
  ["https://youtu.be/abc", null, "social", null],
  ["https://br.linkedin.com/company/loja-x", null, "social", "loja-x"],
  ["https://t.me/lojax_bot", null, "social", "lojax_bot"],
  ["https://linktr.ee/lojax", null, "encurtador", "lojax"],
  ["https://linktr.ee/lojax?utm=1#x", null, "encurtador", "lojax"],
  ["https://bit.ly/3abcDEF", null, "encurtador", null],
  ["https://wa.me/5571999990000", null, "encurtador", null],         // número é assunto do phoneBr
  ["https://api.whatsapp.com/send?phone=5571999990000", null, "encurtador", null],
];

test("tabela de entradas aceitas", () => {
  for (const [entrada, key, tipo, handle] of OK) {
    const r = analisarSite(entrada);
    assert.equal(r.ok, true, entrada);
    if (!r.ok) continue;
    assert.equal(r.dominioKey, key, entrada);
    assert.equal(r.tipo, tipo, entrada);
    assert.equal(r.handle, handle, entrada);
    assert.equal(dominioKey(entrada), key, entrada);
  }
});

const REJEITADOS: Array<[string, string]> = [
  ["", "vazio"],
  ["   ", "vazio"],
  ["http://127.0.0.1", "ip"],
  ["http://127.0.0.1:3000/x", "ip"],
  ["http://2130706433/", "ip"],                  // decimal: WHATWG normaliza para 127.0.0.1
  ["http://0x7f.1/", "ip"],
  ["https://192.168.0.10/loja", "ip"],
  ["https://[::1]/", "ip"],
  ["https://[2001:db8::1]:8080/", "ip"],
  ["8.8.8.8", "ip"],
  ["http://localhost:3000", "host_local"],
  ["https://LOCALHOST", "host_local"],
  ["https://app.localhost", "host_local"],
  ["https://servidor.local", "host_local"],
  ["https://intranet.internal", "host_local"],
  ["https://loja", "host_sem_ponto"],
  ["ftp://loja.com.br", "esquema_nao_suportado"],
  ["javascript:alert(1)", "esquema_nao_suportado"],
  ["mailto:contato@loja.com.br", "esquema_nao_suportado"],
  ["tel:+5571999990000", "esquema_nao_suportado"],
  ["file:///etc/passwd", "esquema_nao_suportado"],
  ["data:text/html,<b>x</b>", "esquema_nao_suportado"],
  ["http:loja.com.br", "esquema_nao_suportado"],
  ["ｈｔｔｐｓ://loja.com.br", "host_sem_ponto"], // esquema em largura total não é http(s): falha fechada
  ["https://instagram.com@evil.com", "userinfo"],       // userinfo enganoso
  ["https://instagram.com:x@evil.com/", "userinfo"],
  ["https://user:pass@loja.com.br", "userinfo"],
  ["contato@loja.com.br", "userinfo"],                  // e-mail não é site
  ["https://loja.com.br:99999", "url_invalida"],
  ["https://loja .com.br", "url_invalida"],
  ["https://lo ja.com.br/", "url_invalida"],
  ["https://loja.com.br\u0000", "url_invalida"],
  ["https://.com.br", "rotulo_invalido"],
  ["https://loja..com.br", "rotulo_invalido"],
  ["https://-loja.com.br", "rotulo_invalido"],
  ["https://lo_ja.com.br", "rotulo_invalido"],
  ["https://loja.123", "url_invalida"], // WHATWG trata TLD numérico como IPv4 malformado
  ["https://loja.c0m1", "tld_invalido"],
  ["https://com.br", "sufixo_publico"],
  ["https://co.uk", "sufixo_publico"],
  ["https://www.com.br", "sufixo_publico"],
  ["https://" + "a".repeat(64) + ".com.br", "rotulo_invalido"],
  ["https://loja.com.br/" + "a".repeat(2100), "muito_longo"],
];

test("tabela de entradas rejeitadas", () => {
  for (const [entrada, motivo] of REJEITADOS) {
    const r = analisarCandidato(entrada);
    assert.equal(r.ok, false, entrada);
    if (!r.ok) assert.equal(r.motivo, motivo, entrada);
  }
  assert.equal(dominioKey(null), null);
  assert.equal(analisarSite(undefined).ok, false);
});

test("host falso: marca conhecida em outro registrável não é a rede social", () => {
  for (const e of [
    "https://instagram.com.evil.com/loja_x", "https://www.instagram.com.evil.com", "https://instagram.com-evil.com",
    "https://evilinstagram.com/x", "https://instagram.com.br/loja", "https://linktr.ee.evil.com/x", "https://wa.me.evil.com/1",
    "https://x.com.evil.com/", "https://instagram.com%2eevil.com/x",
  ]) {
    const r = analisarSite(e);
    assert.equal(r.ok, true, e);
    if (!r.ok) continue;
    assert.equal(r.tipo, "proprio", e);
    assert.notEqual(r.registravel, "instagram.com", e);
    assert.equal(r.handle, null, e);
  }
  const f = analisarSite("https://instagram.com.evil.com/loja_x");
  assert.ok(f.ok && f.dominioKey === "evil.com" && f.alertas.includes("marca_em_subdominio"));
  const g = analisarSite("https://wa.me.evil.com/1");
  assert.ok(g.ok && g.dominioKey === "evil.com");
  // "@" no caminho/consulta/fragmento não cria userinfo nem muda o host
  const h = analisarSite("https://evil.com/instagram.com@x");
  assert.ok(h.ok && h.dominioKey === "evil.com");
  const i = analisarSite("https://instagram.com/loja_x?next=https://evil.com@a.com");
  assert.ok(i.ok && i.tipo === "social" && i.handle === "loja_x");
  const j = analisarSite("https://evil.com#@instagram.com");
  assert.ok(j.ok && j.dominioKey === "evil.com");
  // homóglifo cirílico: host IDN distinto, punycode
  const k = analisarSite("https://lojа.com.br");
  assert.ok(k.ok && k.dominioKey?.startsWith("xn--") && k.dominioKey !== "loja.com.br");
  const l = analisarSite("https://іnstagram.com/loja_x"); // "і" ucraniano
  assert.ok(l.ok && l.tipo === "proprio" && l.dominioKey?.startsWith("xn--"));
});

test("não é domínio da loja: dominioKey null mas registravel preenchido", () => {
  const r = analisarSite("https://www.instagram.com/lojax");
  assert.ok(r.ok && r.dominioKey === null && r.registravel === "instagram.com" && r.plataforma === "instagram");
  const p = analisarSite("https://minhaloja.myshopify.com");
  assert.ok(p.ok && p.plataforma === "shopify" && p.subdominio === null && p.sufixo === "myshopify.com");
});

test("texto livre: recorta o candidato antes de qualquer new URL", () => {
  assert.deepEqual(recortarCandidatos("Site: https://loja.com.br/x, insta @lojax"), ["https://loja.com.br/x"]);
  assert.deepEqual(recortarCandidatos("veja (www.loja.com.br)."), ["www.loja.com.br"]);
  assert.deepEqual(recortarCandidatos("<https://a.com.br> e \"b.com.br/p?q=1\""), ["https://a.com.br", "b.com.br/p?q=1"]);
  assert.deepEqual(recortarCandidatos("sem link nenhum aqui"), []);
  assert.deepEqual(recortarCandidatos(42), []);
  // dois links colados por vírgula (lição da HUB.11a): cada um vira candidato
  assert.deepEqual(recortarCandidatos("https://a.com.br,https://b.com.br"), ["https://a.com.br", "https://b.com.br"]);
  const r = analisarSite("Nosso site é www.Loja.com.br. Siga instagram.com/lojax");
  assert.ok(r.ok && r.dominioKey === "loja.com.br");
  const so = analisarSite("só no insta: instagram.com/lojax");
  assert.ok(so.ok && so.tipo === "social" && so.handle === "lojax");
  assert.deepEqual(analisarSite("nada aqui"), { ok: false, motivo: "sem_candidato" });
  const varios = analisarSites("instagram.com/lojax http://127.0.0.1 loja.com.br");
  assert.deepEqual(varios.map((v) => v.resultado.ok), [true, false, true]);
  // primeiro aceito vence, mesmo depois de um rejeitado
  const dep = analisarSite("http://127.0.0.1 e loja.com.br");
  assert.ok(dep.ok && dep.dominioKey === "loja.com.br");
  // e-mail no texto não vira site
  assert.deepEqual(analisarSite("fale em contato@loja.com.br"), { ok: false, motivo: "userinfo" });
});

test("idempotência: a chave aceita como entrada devolve a mesma chave", () => {
  for (const [entrada, key] of OK) {
    if (!key) continue;
    assert.equal(dominioKey(key), key, entrada);
  }
});

test("plataformas de 3 rótulos: lojas diferentes => chaves diferentes", () => {
  const plats: Array<[string, string]> = [
    ["lojaintegrada.com.br", "loja-integrada"], ["mercadoshops.com.br", "mercado-shops"], ["nuvemshop.com.br", "nuvemshop"],
    ["tray.com.br", "tray"], ["vtexcommercestable.com.br", "vtex"], ["myshopify.com", "shopify"], ["vercel.app", "vercel"],
    ["netlify.app", "netlify"], ["github.io", "github-pages"], ["blogspot.com", "blogger"], ["wordpress.com", "wordpress"],
    ["wixsite.com", "wix"], ["webflow.io", "webflow"], ["carrd.co", "carrd"], ["herokuapp.com", "heroku"],
    ["pages.dev", "cloudflare-pages"], ["web.app", "firebase"], ["firebaseapp.com", "firebase"], ["yampi.io", "yampi"],
    ["mitiendanube.com", "nuvemshop"],
    ["lojavirtualnuvem.com.br", "nuvemshop"], ["awsli.com.br", "loja-integrada"], ["commercesuite.com.br", "tray"],
    ["yampi.com.br", "yampi"], ["bagy.com.br", "bagy"], ["loja2.com.br", "loja2"], ["myvtex.com", "vtex"],
    ["company.site", "ecwid"], ["wix.com", "wix"], ["webnode.page", "webnode"], ["webnode.com.br", "webnode"],
    ["squarespace.com", "squarespace"], ["weebly.com", "weebly"],
  ];
  for (const [suf, nome] of plats) {
    const porCaminho = suf === "wixsite.com" || suf === "github.io", ext = porCaminho ? "/x" : "";
    const a = analisarSite(`https://loja-a.${suf}/x`), b = analisarSite(`https://www.loja-b.${suf}/x`);
    assert.ok(a.ok && b.ok, suf);
    if (!a.ok || !b.ok) continue;
    assert.equal(a.dominioKey, `loja-a.${suf}${ext}`, suf);
    assert.equal(b.dominioKey, `loja-b.${suf}${ext}`, suf);
    assert.notEqual(a.dominioKey, b.dominioKey);
    assert.equal(a.plataforma, nome, suf);
  }
  const c = analisarSite("https://loja-a.lojaintegrada.com.br");
  assert.ok(c.ok && c.subdominio === null && c.sufixo === "lojaintegrada.com.br");
  assert.equal(analisarCandidato("https://lojaintegrada.com.br").ok, false); // só o sufixo
});

test("marketplaces: tipo marketplace, sem dominioKey, lojista quando dá", () => {
  const T: Array<[string, string, string | null]> = [
    ["https://shopee.com.br/lojista_x", "shopee", "lojista_x"],
    ["https://shopee.com.br/Camiseta-Legal-i.123456.7890", "shopee", "shop:123456"],
    ["https://shopee.com.br/search?keyword=a", "shopee", null],
    ["https://www.mercadolivre.com.br/loja/minha-loja", "mercadolivre", "minha-loja"],
    ["https://lista.mercadolivre.com.br/tenis", "mercadolivre", null],
    ["https://produto.mercadolivre.com.br/MLB-123-x", "mercadolivre", null],
    ["https://perfil.mercadolivre.com.br/VENDEDOR1", "mercadolivre", "vendedor1"],
    ["https://www.amazon.com.br/sp?seller=A1B2C3D4E5F6G", "amazon", "A1B2C3D4E5F6G"],
    ["https://www.amazon.com.br/dp/B000", "amazon", null],
    ["https://www.magazineluiza.com.br/loja/lojax/", "magalu", "lojax"],
    ["https://www.magalu.com/lojista/lojay", "magalu", "lojay"],
    ["https://www.americanas.com.br/produto/1", "americanas", null],
    ["https://pt.shein.com.br/x", "shein", null],
    ["https://pt.aliexpress.com/store/1234567", "aliexpress", "1234567"],
    ["https://www.aliexpress.com/item/1.html", "aliexpress", null],
    ["https://elo7.com.br/lojinha", "elo7", "lojinha"],
    ["https://lojinha.elo7.com.br", "elo7", "lojinha"],
    ["https://www.ifood.com.br/delivery/salvador-ba/pizzaria-x/abc", "ifood", "pizzaria-x"],
    ["https://www.enjoei.com.br/@fulana", "enjoei", "fulana"],
    ["https://shopee.com.br.evil.com/x", "", null], // host falso: não é marketplace
  ];
  for (const [e, plat, h] of T) {
    const r = analisarSite(e);
    assert.ok(r.ok, e);
    if (!r.ok) continue;
    if (!plat) { assert.equal(r.tipo, "proprio", e); assert.equal(r.dominioKey, "evil.com"); continue; }
    assert.equal(r.tipo, "marketplace", e);
    assert.equal(r.dominioKey, null, e);
    assert.equal(r.plataforma, plat, e);
    assert.equal(r.handle, h, e);
    assert.equal(dominioKey(e), null, e);
  }
  assert.equal(MARKETPLACES_VERSAO, "2026-12-22.2");
  assert.equal(PLATAFORMAS_VERSAO, "2026-12-22.3");
  for (const [e, p] of [["https://pay.hotmart.com/A123", "hotmart"], ["https://hotmart.com/pt-br/club/x", "hotmart"], ["https://pay.kiwify.com.br/abc", "kiwify"], ["https://sun.eduzz.com/123", "eduzz"]] as const) {
    const r = analisarSite(e);
    assert.ok(r.ok && r.tipo === "marketplace" && r.dominioKey === null && r.plataforma === p, e);
  }
  const nv = [analisarSite("https://a.lojavirtualnuvem.com.br"), analisarSite("https://b.lojavirtualnuvem.com.br")];
  assert.ok(nv[0]!.ok && nv[1]!.ok && nv[0]!.dominioKey !== nv[1]!.dominioKey);
});

test("encurtador de 3 rótulos (l.wl.co) casa por sufixo de host", () => {
  const r = analisarSite("https://l.wl.co/abc");
  assert.ok(r.ok && r.tipo === "encurtador" && r.dominioKey === null);
});

test("identificaPorCaminho (wixsite.com, github.io): o site é o 1º segmento", () => {
  const k = (e: string) => { const r = analisarSite(e); return r.ok ? { key: r.dominioKey, alertas: r.alertas } : null; };
  assert.equal(k("https://conta.wixsite.com/loja-a")?.key, "conta.wixsite.com/loja-a");
  assert.equal(k("https://conta.wixsite.com/loja-b")?.key, "conta.wixsite.com/loja-b");
  assert.equal(k("https://conta.wixsite.com/loja-a/produtos/x?y=1#z")?.key, "conta.wixsite.com/loja-a");
  assert.equal(k("https://www.conta.wixsite.com/Loja-A/")?.key, "conta.wixsite.com/loja-a");
  assert.equal(k("https://conta.wixsite.com/loja%2Da")?.key, "conta.wixsite.com/loja-a");
  assert.equal(k("https://user.github.io/projeto-1/x")?.key, "user.github.io/projeto-1");
  assert.equal(k("https://user.github.io/projeto-2")?.key, "user.github.io/projeto-2");
  assert.notEqual(k("https://user.github.io/projeto-1")?.key, k("https://user.github.io/projeto-2")?.key);
  for (const e of ["https://conta.wixsite.com", "https://conta.wixsite.com/", "https://conta.wixsite.com/?a=1", "https://user.github.io/#/x", "https://conta.wixsite.com/%2e%2e", "https://conta.wixsite.com/a%20b"]) {
    const r = k(e);
    assert.equal(r?.key, null, e);
    assert.ok(r?.alertas.includes("site_nao_identificado"), e);
  }
  // plataformas por subdomínio não mudam
  assert.equal(k("https://a.myshopify.com/loja-x")?.key, "a.myshopify.com");
});
