/**
 * 1.10b-2, sem banco: chave, sinais da Meta no webhook da conta oficial, marcas e contador.
 *   cd backend && node --import tsx --test src/modules/whatsapp/descadastroDireto.test.ts
 */
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";

// Os módulos abaixo carregam config/env.ts (logger e banco): valores falsos, sem conexão, como nos outros testes sem banco.
process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const KEYS = ["WHATSAPP_SUPPRESSIONS_ENABLED", "WHATSAPP_OPTOUT_DIRECT_ENABLED"] as const;
const antes = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
afterEach(() => {
  for (const k of KEYS) if (antes[k] === undefined) delete process.env[k]; else process.env[k] = antes[k];
});

const optout = await import("./optout.js");
const direto = await import("./descadastroDireto.js");
const conf = await import("./descadastroConfirmacao.js");
const { montarDescadastros, montarContador } = await import("./entradaRetencao.js");
const { MOTIVO_IGNORADO_RE } = await import("../channels/inbound.cycle.js");
const { splitWhatsAppBody, botaoPararPromocoes, erroParouMarketing } = await import("../channels/whatsappCloud.webhook.js");

test("chave: desligada por padrão e só com WHATSAPP_SUPPRESSIONS_ENABLED=1", () => {
  delete process.env.WHATSAPP_SUPPRESSIONS_ENABLED;
  delete process.env.WHATSAPP_OPTOUT_DIRECT_ENABLED;
  assert.equal(optout.optoutDiretoEnabled(), false);
  process.env.WHATSAPP_OPTOUT_DIRECT_ENABLED = "1";
  assert.equal(optout.optoutDiretoEnabled(), false);
  process.env.WHATSAPP_SUPPRESSIONS_ENABLED = "1";
  assert.equal(optout.optoutDiretoEnabled(), true);
  process.env.WHATSAPP_OPTOUT_DIRECT_ENABLED = "true";
  assert.equal(optout.optoutDiretoEnabled(), false);
});

test("marcas cabem no formato do motivo do ciclo", () => {
  for (const m of [...direto.MARCAS_FINAIS, conf.MARCA_PEDIDO_ANTIGO, conf.MARCA_ATRASADO]) assert.match(m, MOTIVO_IGNORADO_RE, m);
  assert.ok(!(direto.MARCAS_FINAIS as readonly string[]).includes(conf.MARCA_PEDIDO_ANTIGO), "pedido_antigo volta para o varredor");
});

test("botão Parar promoções: só o botão de saída, em inglês ou português, sem ligar para caixa e acento", () => {
  for (const t of ["Stop promotions", "STOP PROMOTIONS", "Parar promoções", "parar  promocoes "]) {
    assert.equal(botaoPararPromocoes({ type: "button", button: { text: t } }), true, t);
    assert.equal(botaoPararPromocoes({ type: "button", button: { payload: t } }), true, t);
  }
  for (const e of [
    { type: "text", text: { body: "Parar promoções" } },
    { type: "button", button: { text: "Quero promoções" } },
    { type: "interactive", interactive: { button_reply: { title: "Stop promotions" } } },
    null,
  ]) assert.equal(botaoPararPromocoes(e), false, JSON.stringify(e));
  assert.equal(erroParouMarketing({ status: "failed", errors: [{ code: 131050 }] }), true);
  assert.equal(erroParouMarketing({ status: "failed", errors: [{ code: "131050" }] }), true);
  assert.equal(erroParouMarketing({ status: "failed", errors: [{ code: 131026 }] }), false);
  assert.equal(erroParouMarketing({ status: "delivered", errors: [{ code: 131050 }] }), false);
});

test("webhook: com a chave, item extra optout_meta; sem ela, igual ao main", () => {
  const b = { object: "whatsapp_business_account", entry: [{ id: "w1", changes: [{ field: "messages", value: {
    metadata: { phone_number_id: "pn1" },
    messages: [
      { id: "wamid.1", from: "5511900000001", timestamp: "1765000000", type: "button", button: { payload: "Stop promotions", text: "Stop promotions" } },
      { id: "wamid.2", from: "5511900000002", timestamp: "1765000000", type: "text", text: { body: "SAIR" } },
    ],
    statuses: [{ id: "wamid.3", recipient_id: "5511900000003", status: "failed", timestamp: "1765000000", errors: [{ code: 131050 }] }],
  } }] }] };
  const sem = splitWhatsAppBody(b).items;
  assert.deepEqual(sem.map((i) => i.kind), ["message", "message", "status"]);
  // FIX-cloud-sair: o SAIR digitado marca o próprio item com qualquer chave (como o chip); o resto, igual ao main
  assert.deepEqual(sem.map((i) => i.optout ?? false), [false, true, false]);
  const com = splitWhatsAppBody(b, { optoutMeta: true }).items;
  assert.deepEqual(com.map((i) => [i.kind, i.key, i.sender, i.optout ?? false]), [
    ["message", "message:wamid.1", "5511900000001", false],
    ["optout_meta", "optout_meta:botao:wamid.1", "5511900000001", true],
    ["message", "message:wamid.2", "5511900000002", true],
    ["status", sem[2].key, "5511900000003", false],
    ["optout_meta", "optout_meta:131050:wamid.3", "5511900000003", true],
  ]);
});

test("falhas do item pela marca", () => {
  assert.equal(direto.falhasDoItem(null), 0);
  assert.equal(direto.falhasDoItem("optout:falha_3"), 3);
  assert.equal(direto.falhasDoItem("optout:falha_final"), 0);
  assert.equal(direto.falhasDoItem("passou de 24 h"), 0);
});

test("contador: descadastros só com as marcas conhecidas", () => {
  const d = montarDescadastros([
    { last_error: "optout:pedido_antigo", n: 2n },
    { last_error: "optout:sem_resposta", n: 3n },
    { last_error: "optout:resolvido", n: 9n },
    { last_error: "optout:botao_meta", n: 1n },
    { last_error: "optout:mestre_direto", n: 5n },
    { last_error: null, n: 4n },
  ]);
  assert.deepEqual(d, { pedido_antigo: 2, atrasado: 0, sem_resposta: 3, botao_meta: 1, desistiu: 0, falha_final: 0, direto: 0, mestre_direto: 5 });
  const vazio = montarContador([], new Date(0), new Date(1), false);
  assert.deepEqual(vazio.descadastros, { pedido_antigo: 0, atrasado: 0, sem_resposta: 0, botao_meta: 0, desistiu: 0, falha_final: 0, direto: 0, mestre_direto: 0 });
});
