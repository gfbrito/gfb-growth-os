/**
 * V3.14a: parâmetros do modelo, leitura da lista na Graph (fixture PROVISÓRIA, sem rede) e conferência
 * no sendTemplate atrás de WHATSAPP_TEMPLATES_ENABLED.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { deriveParameterSpec, validateTemplateParams, checkTemplateForSend, templatesEnabled } = await import("./templateParams.js");
const { fetchTemplatesFromGraph, syncWhatsAppTemplates, templateHash, parseMetaTemplate } = await import("./whatsappTemplates.js");
const { sendTemplate } = await import("./cloudApiGateway.js");
const { metaFixtures } = await import("../../test-fixtures/meta/fixtures.js");

const TOKEN = "EAAtestetokensecreto1234567890";
const WABA = "102290129340398";
const [aviso, relatorio] = metaFixtures.templatesList.page1.body.data;

function fakeFetch(pages: Array<{ status: number; body: unknown }>) {
  const calls: Array<{ url: string; auth: string | undefined }> = [];
  let i = 0;
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, auth: (init.headers as Record<string, string>)?.authorization });
    const p = pages[i++];
    if (!p) throw new Error("chamada a mais");
    return new Response(JSON.stringify(p.body), { status: p.status });
  }) as unknown as typeof fetch;
  return { f, calls };
}

function captura() {
  const linhas: string[] = [];
  return { linhas, log: { info: (o: object, m: string) => linhas.push(JSON.stringify(o) + m), warn: (o: object, m: string) => linhas.push(JSON.stringify(o) + m) } };
}

test("deriveParameterSpec: cabeçalho texto, corpo, botão URL; quick reply opcional", () => {
  const spec = deriveParameterSpec(aviso.components, aviso.parameter_format);
  assert.deepEqual(
    spec.map((s) => [s.component, s.index ?? null, s.subType ?? null, s.params.length]),
    [
      ["header", null, null, 1],
      ["body", null, null, 2],
      ["button", "0", "url", 1],
      ["button", "1", "quick_reply", 1],
    ],
  );
  assert.deepEqual(spec[1].params[0].accept, ["text", "currency", "date_time"]);
  assert.equal(spec[3].optional, true);
});

test("deriveParameterSpec: cabeçalho documento e corpo com nomes (NAMED)", () => {
  const spec = deriveParameterSpec(relatorio.components, relatorio.parameter_format);
  assert.deepEqual(spec[0], { component: "header", params: [{ accept: ["document"] }] });
  assert.deepEqual(spec[1].params.map((p) => p.name), ["nome", "mes"]);
  assert.deepEqual(deriveParameterSpec([{ type: "BODY", text: "Sem variável" }]), []);
  assert.deepEqual(deriveParameterSpec([{ type: "BODY", text: "{{1}} e {{1}} de novo, {{2}}" }])[0].params.length, 2);
});

test("validateTemplateParams: aceita o envio certo e recusa falta, sobra, tipo e vazio", () => {
  const spec = deriveParameterSpec(aviso.components, aviso.parameter_format);
  const certo = [
    { type: "header" as const, parameters: [{ type: "text" as const, text: "Campanha" }] },
    { type: "body" as const, parameters: [{ type: "text" as const, text: "Maria" }, { type: "text" as const, text: "Campanha" }] },
    { type: "button" as const, sub_type: "url" as const, index: "0", parameters: [{ type: "text" as const, text: "abc" }] },
  ];
  assert.deepEqual(validateTemplateParams(spec, certo), { ok: true });

  const falta = validateTemplateParams(spec, [certo[0], { type: "body", parameters: [{ type: "text", text: "Maria" }] }, certo[2]]);
  assert.equal(falta.ok, false);
  assert.match((falta as { erros: string[] }).erros.join(), /body: esperado 2 parâmetro\(s\), veio 1/);

  const semBotao = validateTemplateParams(spec, certo.slice(0, 2));
  assert.match((semBotao as { erros: string[] }).erros.join(), /botão 0: esperado 1/);

  const tipo = validateTemplateParams(spec, [{ type: "header", parameters: [{ type: "image", image: { link: "https://x" } }] }, certo[1], certo[2]]);
  assert.match((tipo as { erros: string[] }).erros.join(), /header parâmetro 1: tipo image, esperado text/);

  const vazio = validateTemplateParams(spec, [{ type: "header", parameters: [{ type: "text", text: "  " }] }, certo[1], certo[2]]);
  assert.match((vazio as { erros: string[] }).erros.join(), /valor vazio/);

  const sobra = validateTemplateParams([], [{ type: "body", parameters: [{ type: "text", text: "x" }] }]);
  assert.match((sobra as { erros: string[] }).erros.join(), /o modelo não tem variável aqui/);
  assert.deepEqual(validateTemplateParams([], undefined), { ok: true });

  const named = deriveParameterSpec(relatorio.components, relatorio.parameter_format);
  const nomeErrado = validateTemplateParams(named, [
    { type: "header", parameters: [{ type: "document", document: { id: "123" } }] },
    { type: "body", parameters: [{ type: "text", text: "Maria", parameter_name: "nome" }, { type: "text", text: "nov", parameter_name: "ano" }] },
  ]);
  assert.match((nomeErrado as { erros: string[] }).erros.join(), /falta o parâmetro mes/);
});

test("checkTemplateForSend: não sincronizado, sumido, não aprovado e parâmetros", async () => {
  const spec = deriveParameterSpec(relatorio.components, relatorio.parameter_format);
  const db = (row: unknown) => ({
    whatsAppTemplate: {
      findUnique: async (args: { where: { whatsappCloudAccountId_name_language: { whatsappCloudAccountId: string } } }) => {
        assert.equal(args.where.whatsappCloudAccountId_name_language.whatsappCloudAccountId, "wa1");
        return row as never;
      },
    },
  });
  const input = { templateName: "relatorio_mensal", languageCode: "pt_BR" };
  assert.match((await checkTemplateForSend("wa1", input, db(null)) as { erros: string[] }).erros[0], /não sincronizado/);
  assert.match((await checkTemplateForSend("wa1", input, db({ status: "APPROVED", missingSince: new Date(), parameterSpec: spec })) as { erros: string[] }).erros[0], /sumiu/);
  assert.match((await checkTemplateForSend("wa1", input, db({ status: "PENDING", missingSince: null, parameterSpec: spec })) as { erros: string[] }).erros[0], /não aprovado na Meta \(PENDING\)/);
  assert.equal((await checkTemplateForSend("wa1", input, db({ status: "APPROVED", missingSince: null, parameterSpec: spec }))).ok, false);
  assert.deepEqual(await checkTemplateForSend("wa1", input, db({ status: "APPROVED", missingSince: null, parameterSpec: [] })), { ok: true });
});

test("fetchTemplatesFromGraph: duas páginas pelo paging.next, token só no cabeçalho", async () => {
  const { f, calls } = fakeFetch([metaFixtures.templatesList.page1, metaFixtures.templatesList.page2]);
  const r = await fetchTemplatesFromGraph(WABA, TOKEN, { fetch: f });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.deepEqual(r.templates.map((t) => `${t.name}/${t.status}`), ["aviso_novo_lead/APPROVED", "relatorio_mensal/PENDING", "promo_rejeitada/REJECTED"]);
  assert.equal(r.templates[2].statusReason, "INVALID_FORMAT");
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, new RegExp(`^https://graph\\.facebook\\.com/v\\d+\\.\\d+/${WABA}/message_templates\\?fields=`));
  assert.equal(calls[1].url, metaFixtures.templatesList.page2Url);
  for (const c of calls) {
    assert.equal(c.auth, `Bearer ${TOKEN}`);
    assert.ok(!c.url.includes(TOKEN));
  }
});

test("fetchTemplatesFromGraph: erro da Meta, next fora da Graph e waba inválido não vazam token", async () => {
  const erro = fakeFetch([{ status: 401, body: { error: { code: 190, message: `Invalid OAuth access token ${TOKEN}` } } }]);
  const r = await fetchTemplatesFromGraph(WABA, TOKEN, { fetch: erro.f });
  assert.equal(r.ok, false);
  assert.match((r as { motivo: string }).motivo, /código 190/);
  assert.ok(!(r as { motivo: string }).motivo.includes(TOKEN));

  const fora = fakeFetch([{ status: 200, body: { data: [], paging: { next: "https://evil.example.com/x" } } }]);
  assert.match((await fetchTemplatesFromGraph(WABA, TOKEN, { fetch: fora.f }) as { motivo: string }).motivo, /fora da Graph/);
  assert.equal(fora.calls.length, 1);

  const rede = (async () => { throw new Error(`conexão caiu token=${TOKEN} access_token=${TOKEN}`); }) as unknown as typeof fetch;
  const rr = await fetchTemplatesFromGraph(WABA, TOKEN, { fetch: rede });
  assert.ok(!(rr as { motivo: string }).motivo.includes(TOKEN));

  const ninguem = fakeFetch([]);
  assert.match((await fetchTemplatesFromGraph("../x", TOKEN, { fetch: ninguem.f }) as { motivo: string }).motivo, /waba_id inválido/);
  assert.equal(ninguem.calls.length, 0);
});

test("templateHash muda com situação ou componente e não com a ordem das chaves", () => {
  const a = parseMetaTemplate(aviso)!;
  const b = parseMetaTemplate({ ...aviso, status: "PAUSED" })!;
  const reordenado = parseMetaTemplate(Object.fromEntries(Object.entries(aviso).reverse()))!;
  assert.notEqual(templateHash(a), templateHash(b));
  assert.equal(templateHash(a), templateHash(reordenado));
  assert.equal(parseMetaTemplate({ name: "x" }), null);
});

test("syncWhatsAppTemplates desligada: não chama a Meta nem o banco", async () => {
  assert.equal(templatesEnabled(), false);
  const { f, calls } = fakeFetch([]);
  const r = await syncWhatsAppTemplates("qualquer", { fetch: f });
  assert.equal(r.ok, false);
  assert.match((r as { motivo: string }).motivo, /desligada/);
  assert.equal(calls.length, 0);
});

const ACCOUNT = { id: "wa1", channelAccountId: "ca1", phoneNumberId: "123456789012", accessToken: TOKEN, status: "CONNECTED" };
const INPUT = { to: "5511999990001", templateName: "aviso_novo_lead", languageCode: "pt_BR", components: [{ type: "body" as const, parameters: [{ type: "text" as const, text: "Maria" }] }] };
const ok = metaFixtures.sendTemplateOkResponse;

test("sendTemplate com a chave ligada: modelo com parâmetro faltando não chama a Meta", async () => {
  const { f, calls } = fakeFetch([ok]);
  const { linhas, log } = captura();
  let conferiu = 0;
  const r = await sendTemplate(ACCOUNT, INPUT, {
    fetch: f,
    log,
    sendAllowed: async () => ({ ok: true }),
    templatesEnabled: () => true,
    checkTemplate: async (id, input) => {
      conferiu++;
      assert.equal(id, "wa1");
      assert.equal(input.templateName, "aviso_novo_lead");
      return { ok: false, erros: ["body: esperado 2 parâmetro(s), veio 1"] };
    },
  });
  assert.equal(conferiu, 1);
  assert.equal(calls.length, 0);
  assert.equal(r.ok, false);
  assert.equal((r as { type: string }).type, "TEMPLATE_INVALID");
  assert.equal((r as { ambiguo: boolean }).ambiguo, false);
  assert.ok(!linhas.join().includes(TOKEN));
  assert.ok(!linhas.join().includes("5511999990001"));
});

test("sendTemplate com a chave ligada e modelo certo envia; desligada nem confere", async () => {
  const on = fakeFetch([ok]);
  const r = await sendTemplate(ACCOUNT, INPUT, { fetch: on.f, log: captura().log, sendAllowed: async () => ({ ok: true }), templatesEnabled: () => true, checkTemplate: async () => ({ ok: true }) });
  assert.equal(r.ok, true);
  assert.equal(on.calls.length, 1);

  const off = fakeFetch([ok]);
  let conferiu = 0;
  const r2 = await sendTemplate(ACCOUNT, INPUT, {
    fetch: off.f,
    log: captura().log,
    sendAllowed: async () => ({ ok: true }),
    checkTemplate: async () => { conferiu++; return { ok: false, erros: ["x"] }; },
  });
  assert.equal(r2.ok, true);
  assert.equal(conferiu, 0);
});

const P = (o: unknown) => o as never;

test("revisão: NAMED casa por parameter_name, em qualquer ordem; falta, sobra e repetido recusam", () => {
  const spec = deriveParameterSpec(relatorio.components, relatorio.parameter_format);
  const header = { type: "header" as const, parameters: [P({ type: "document", document: { id: "123" } })] };
  const body = (ps: unknown[]) => ({ type: "body" as const, parameters: ps.map(P) });
  const nome = { type: "text", text: "Maria", parameter_name: "nome" };
  const mes = { type: "text", text: "nov", parameter_name: "mes" };
  assert.deepEqual(validateTemplateParams(spec, [header, body([nome, mes])]), { ok: true });
  assert.deepEqual(validateTemplateParams(spec, [header, body([mes, nome])]), { ok: true });
  const erros = (ps: unknown[]) => ((validateTemplateParams(spec, [header, body(ps)]) as { erros?: string[] }).erros ?? []).join();
  assert.match(erros([nome, { ...nome, text: "x" }]), /nome repetido/);
  assert.match(erros([nome, { type: "text", text: "x", parameter_name: "ano" }]), /ano não existe no modelo/);
  assert.match(erros([nome, { type: "text", text: "x", parameter_name: "ano" }]), /falta o parâmetro mes/);
  assert.match(erros([nome, { type: "text", text: "x" }]), /sem parameter_name/);
  // cabeçalho texto NAMED
  const hs = deriveParameterSpec([{ type: "HEADER", format: "TEXT", text: "Oi {{cliente}}" }], "NAMED");
  assert.deepEqual(hs, [{ component: "header", params: [{ accept: ["text"], name: "cliente" }] }]);
  assert.deepEqual(validateTemplateParams(hs, [{ type: "header", parameters: [{ type: "text", text: "A", parameter_name: "cliente" }] }]), { ok: true });
});

test("revisão: paramFilled recusa location sem longitude, NaN, vazios e mídia só com espaço", () => {
  const loc = deriveParameterSpec([{ type: "HEADER", format: "LOCATION" }]);
  const v = (spec: ReturnType<typeof deriveParameterSpec>, comp: string, p: unknown) =>
    validateTemplateParams(spec, [{ type: comp as "header", parameters: [P(p)] }]).ok;
  assert.equal(v(loc, "header", { type: "location", location: { latitude: -23.5, longitude: -46.6 } }), true);
  assert.equal(v(loc, "header", { type: "location", location: { latitude: -23.5 } }), false);
  assert.equal(v(loc, "header", { type: "location", location: { latitude: "", longitude: 1 } }), false);
  assert.equal(v(loc, "header", { type: "location", location: { latitude: Number.NaN, longitude: 1 } }), false);
  assert.equal(v(loc, "header", { type: "location", location: { latitude: 91, longitude: 1 } }), false);

  const body = deriveParameterSpec([{ type: "BODY", text: "Total {{1}}" }]);
  assert.equal(v(body, "body", { type: "currency", currency: { fallback_value: "R$ 10", code: "BRL", amount_1000: 10000 } }), true);
  assert.equal(v(body, "body", { type: "currency", currency: { fallback_value: "", code: "BRL", amount_1000: 10000 } }), false);
  assert.equal(v(body, "body", { type: "currency", currency: { fallback_value: "R$ 10", code: "", amount_1000: 10000 } }), false);
  assert.equal(v(body, "body", { type: "currency", currency: { fallback_value: "R$ 10", code: "BRL", amount_1000: Number.NaN } }), false);
  assert.equal(v(body, "body", { type: "date_time", date_time: { fallback_value: "1 de dez" } }), true);
  assert.equal(v(body, "body", { type: "date_time", date_time: { fallback_value: "   " } }), false);

  for (const kind of ["image", "video", "document"]) {
    const spec = deriveParameterSpec([{ type: "HEADER", format: kind.toUpperCase() }]);
    assert.equal(v(spec, "header", { type: kind, [kind]: { link: "https://x/y" } }), true, kind);
    assert.equal(v(spec, "header", { type: kind, [kind]: { link: "   " } }), false, kind);
    assert.equal(v(spec, "header", { type: kind, [kind]: { id: " " } }), false, kind);
    assert.equal(v(spec, "header", { type: "text", text: "x" }), false, kind);
  }
});

test("revisão: botões COPY_CODE, URL estático, índice > 0, sub_type errado, quick reply e componente a mais", () => {
  const spec = deriveParameterSpec([
    { type: "BODY", text: "Sem variável" },
    { type: "BUTTONS", buttons: [
      { type: "URL", text: "Site", url: "https://x.example.com/fixo" },
      { type: "COPY_CODE", example: "CUPOM10" },
      { type: "URL", text: "Pedido", url: "https://x.example.com/p/{{1}}" },
      { type: "QUICK_REPLY", text: "Parar" },
    ] },
  ]);
  assert.deepEqual(spec.map((s) => [s.index, s.subType, s.optional ?? false]), [["1", "copy_code", false], ["2", "url", false], ["3", "quick_reply", true]]);
  const cupom = { type: "button" as const, sub_type: "copy_code" as const, index: "1", parameters: [P({ type: "coupon_code", coupon_code: "CUPOM10" })] };
  const url2 = { type: "button" as const, sub_type: "url" as const, index: "2", parameters: [P({ type: "text", text: "123" })] };
  assert.deepEqual(validateTemplateParams(spec, [cupom, url2]), { ok: true });
  // resposta rápida com payload e sem parâmetro passam
  assert.deepEqual(validateTemplateParams(spec, [cupom, url2, { type: "button", sub_type: "quick_reply", index: "3", parameters: [P({ type: "payload", payload: "PARAR" })] }]), { ok: true });
  assert.deepEqual(validateTemplateParams(spec, [cupom, url2, { type: "button", sub_type: "quick_reply", index: "3", parameters: [] }]), { ok: true });
  const err = (comps: unknown[]) => ((validateTemplateParams(spec, comps as never) as { erros?: string[] }).erros ?? []).join();
  assert.match(err([{ ...cupom, sub_type: "url" }, url2]), /botão 1: sub_type esperado copy_code/);
  assert.match(err([cupom, { ...url2, index: "0" }]), /botão 0: o modelo não tem variável aqui/);
  assert.match(err([cupom, url2, { type: "button", sub_type: "url", index: "9", parameters: [] }]), /botão 9: o modelo não tem variável aqui/);
  assert.match(err([cupom, url2, { type: "header", parameters: [] }]), /header: o modelo não tem variável aqui/);
  assert.match(err([cupom, url2, url2]), /componente repetido: botão 2/);
  assert.match(err([{ ...cupom, parameters: [P({ type: "coupon_code", coupon_code: " " })] }, url2]), /valor vazio ou inválido/);
});

test("revisão: paging.next só https, host exato, sem usuário e na própria WABA; fetch sem seguir redirecionamento", async () => {
  const { isOwnTemplatesUrl } = await import("./whatsappTemplates.js");
  assert.equal(isOwnTemplatesUrl(metaFixtures.templatesList.page2Url, WABA), true);
  for (const bad of [
    "https://evil.example.com/x",
    `http://graph.facebook.com/v22.0/${WABA}/message_templates?after=x`,
    `https://graph.facebook.com.evil.com/v22.0/${WABA}/message_templates`,
    `https://graph.facebook.com@evil.com/v22.0/${WABA}/message_templates`,
    `https://user@graph.facebook.com/v22.0/${WABA}/message_templates`,
    `https://graph.facebook.com:8443/v22.0/${WABA}/message_templates`,
    `https://graph.facebook.com/v22.0/999999999/message_templates`,
    `https://graph.facebook.com/v22.0/${WABA}/phone_numbers`,
    `https://graph.facebook.com/v22.0/${WABA}/message_templates/../../me`,
    "não é url",
  ]) {
    assert.equal(isOwnTemplatesUrl(bad, WABA), false, bad);
    const pg = { status: 200, body: { data: [metaFixtures.templatesList.page1.body.data[0]], paging: { next: bad } } };
    const { f, calls } = fakeFetch([pg, pg]);
    const r = await fetchTemplatesFromGraph(WABA, TOKEN, { fetch: f });
    assert.equal(r.ok, false, bad);
    assert.equal(calls.length, 1, bad);
  }
  const inits: RequestInit[] = [];
  const spy = (async (_u: string, init: RequestInit) => { inits.push(init); return new Response(JSON.stringify(metaFixtures.templatesList.page2.body), { status: 200 }); }) as unknown as typeof fetch;
  assert.equal((await fetchTemplatesFromGraph(WABA, TOKEN, { fetch: spy })).ok, true);
  assert.equal(inits[0].redirect, "error");
});

test("revisão: resposta só com entradas ilegíveis não vale como lista (nada some)", async () => {
  const { f } = fakeFetch([{ status: 200, body: { data: [{ name: "x" }, {}] } }]);
  const r = await fetchTemplatesFromGraph(WABA, TOKEN, { fetch: f });
  assert.equal(r.ok, false);
  assert.match((r as { motivo: string }).motivo, /nenhum modelo legível/);
  const vazio = fakeFetch([{ status: 200, body: { data: [] } }]);
  assert.deepEqual(await fetchTemplatesFromGraph(WABA, TOKEN, { fetch: vazio.f }), { ok: true, templates: [], ignorados: 0 });
});
