/**
 * 0.35-a: regras do teto diário do chip (puras).
 *   cd backend && node --import tsx --test src/modules/whatsapp/chipCap.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { capRulesOn, decidirMudancaTeto, decidirTetoCadastro, tetoInicial, TETO_MAX, TETO_PADRAO } from "./chipCap.js";

test("constantes", () => {
  assert.equal(TETO_MAX, 1000);
  assert.equal(TETO_PADRAO, 50);
});

test("capRulesOn: só \"1\" liga", () => {
  assert.equal(capRulesOn({}), false);
  assert.equal(capRulesOn({ WHATSAPP_CHIP_CAP_RULES_ENABLED: "1" }), true);
  for (const v of ["0", "true", "on", " 1", ""]) assert.equal(capRulesOn({ WHATSAPP_CHIP_CAP_RULES_ENABLED: v }), false, v);
});

test("cadastro: sem pedido ou pedido inválido usa o teto inicial", () => {
  for (const pedido of [undefined, null, "", "abc", 0, -5, 2.5]) {
    assert.deepEqual(decidirTetoCadastro({ pedido, irrestrito: false, tetoInicial: 40 }), { teto: 40 }, String(pedido));
    assert.deepEqual(decidirTetoCadastro({ pedido, irrestrito: true, tetoInicial: 40 }), { teto: 40 }, String(pedido));
  }
});

test("cadastro: restrito acima do teto inicial recebe 403", () => {
  const r = decidirTetoCadastro({ pedido: 1000, irrestrito: false, tetoInicial: 50 });
  assert.ok("erro" in r);
  assert.equal(r.erro, 403);
  assert.equal(r.code, "CAP_SO_AGENCIA");
  assert.equal(r.mensagem, "Só a agência pode subir o limite por dia deste número.");
});

test("cadastro: restrito no teto inicial ou abaixo fica com o pedido", () => {
  assert.deepEqual(decidirTetoCadastro({ pedido: 30, irrestrito: false, tetoInicial: 50 }), { teto: 30 });
  assert.deepEqual(decidirTetoCadastro({ pedido: "50", irrestrito: false, tetoInicial: 50 }), { teto: 50 });
});

test("cadastro: irrestrito fica com o pedido até 1000", () => {
  assert.deepEqual(decidirTetoCadastro({ pedido: 5000, irrestrito: true, tetoInicial: 50 }), { teto: 1000 });
  assert.deepEqual(decidirTetoCadastro({ pedido: 300, irrestrito: true, tetoInicial: 50 }), { teto: 300 });
});

test("mudança: valor fora de 1 a 1000 ou não inteiro é 400", () => {
  for (const novo of [0, 1001, 2.5, "abc", "", null, undefined, true, -1]) {
    const r = decidirMudancaTeto({ atual: 50, novo, irrestrito: true, motivo: "motivo válido" });
    assert.ok("erro" in r, String(novo));
    assert.equal(r.erro, 400);
    assert.equal(r.code, "CAP_INVALIDO");
  }
});

test("mudança: igual não muda nada", () => {
  assert.deepEqual(decidirMudancaTeto({ atual: 50, novo: 50, irrestrito: false, motivo: "" }), { semMudanca: true });
});

test("mudança: restrito não sobe, mesmo com motivo", () => {
  const r = decidirMudancaTeto({ atual: 50, novo: 1000, irrestrito: false, motivo: "quero mais envios" });
  assert.ok("erro" in r);
  assert.equal(r.erro, 403);
  assert.equal(r.code, "CAP_SO_AGENCIA");
});

test("mudança: agência sobe só com motivo de 5 a 300 letras", () => {
  for (const motivo of [undefined, "", "abc", "   abcd  ", "x".repeat(301), 123]) {
    const r = decidirMudancaTeto({ atual: 50, novo: 200, irrestrito: true, motivo });
    assert.ok("erro" in r, String(motivo));
    assert.equal(r.erro, 400);
    assert.equal(r.code, "CAP_MOTIVO");
  }
  assert.deepEqual(decidirMudancaTeto({ atual: 50, novo: 200, irrestrito: true, motivo: "  chip aquecido  " }), { teto: 200, subiu: true, motivo: "chip aquecido" });
});

test("mudança: baixar vale para todos e o motivo é opcional", () => {
  assert.deepEqual(decidirMudancaTeto({ atual: 50, novo: 20, irrestrito: false, motivo: undefined }), { teto: 20, subiu: false, motivo: "baixado sem motivo" });
  assert.deepEqual(decidirMudancaTeto({ atual: 50, novo: "20", irrestrito: true, motivo: "menos risco" }), { teto: 20, subiu: false, motivo: "menos risco" });
});

test("tetoInicial: menor teto do mesmo cliente; nenhum chip = 50", async () => {
  const chamadas: unknown[] = [];
  const db = (min: number | null) => ({
    whatsAppInstance: {
      aggregate: async (args: any) => { chamadas.push(args.where); return { _min: { dailySendCap: min } }; },
    },
  });
  assert.equal(await tetoInicial(db(40), { organizationId: "org1", clientId: "cli1" }), 40);
  assert.equal(await tetoInicial(db(null), { organizationId: "org1", clientId: null }), 50);
  assert.deepEqual(chamadas, [{ organizationId: "org1", clientId: "cli1" }, { organizationId: "org1", clientId: null }]);
});
