/**
 * Gatilhos do CRM (4.3): nomes, chaves e regras sem banco.
 *   cd backend && node --import tsx --test src/modules/automations/gatilhosCrm.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// O módulo abre o cliente do banco ao carregar; aqui nada conecta.
process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { GATILHOS_CRM, GATILHOS_CRM_DEPOIS, chaveEtapa, chaveEtiqueta, chaveLeadCriado, filtroDoGatilho, inicioJanela, recusaD31 } =
  await import("./gatilhosCrm.js");

const MIGRACAO = fileURLToPath(
  new URL("../../../prisma/migrations/20261221110000_4_3_e_gatilhos_crm/migration.sql", import.meta.url),
);
const nomesNoCheck = (() => {
  const sql = readFileSync(MIGRACAO, "utf8");
  const m = sql.match(/automation_triggers_kind_v2_chk"\s+CHECK \("kind" IN \(([^)]*)\)\)/);
  assert.ok(m, "CHECK da 4.3-e não achado");
  return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
})();

const H = 3600_000;
const AGORA = new Date("2026-12-15T12:00:00Z");

test("lista: 3 gatilhos ligados e 3 registrados para depois, sem repetir", () => {
  assert.deepEqual([...GATILHOS_CRM], ["lead_criado", "etapa_mudou", "etiqueta_aplicada"]);
  assert.deepEqual([...GATILHOS_CRM_DEPOIS], ["mensagem_recebida", "sem_resposta", "aniversario"]);
  assert.equal(new Set([...GATILHOS_CRM, ...GATILHOS_CRM_DEPOIS]).size, 6);
});

for (const nome of [...GATILHOS_CRM, ...GATILHOS_CRM_DEPOIS]) {
  test(`gatilho ${nome}: aceito pelo CHECK da 4.3-e`, () => {
    assert.ok(nomesNoCheck.includes(nome), nome);
  });
}

test("chaves do evento", () => {
  assert.equal(chaveLeadCriado("123"), "lead-criado:123");
  assert.equal(chaveEtapa("ev1"), "etapa:ev1");
  assert.equal(chaveEtiqueta("run:n1:1"), "etiqueta:run:n1:1");
});

test("janela: o mais novo entre a publicação e 24 h atrás", () => {
  assert.equal(inicioJanela(new Date(AGORA.getTime() - 2 * H), AGORA).getTime(), AGORA.getTime() - 2 * H);
  assert.equal(inicioJanela(new Date(AGORA.getTime() - 30 * H), AGORA).getTime(), AGORA.getTime() - 24 * H);
});

test("filtro: lista vazia não dispara; etapa em maiúscula; etiqueta como está", () => {
  assert.deepEqual(filtroDoGatilho("etapa_mudou", []), []);
  assert.deepEqual(filtroDoGatilho("etiqueta_aplicada", [" ", ""]), []);
  assert.deepEqual(filtroDoGatilho("etapa_mudou", [" qualificado ", "VENDA"]), ["QUALIFICADO", "VENDA"]);
  assert.deepEqual(filtroDoGatilho("etiqueta_aplicada", [" Quente "]), ["Quente"]);
  assert.equal(filtroDoGatilho("lead_criado", []), null);
});

test("D31 provisória: chip não oficial", () => {
  const chip = { canal: "whatsapp", oficial: false, agora: AGORA } as const;
  const oficial = { canal: "whatsapp", oficial: true, agora: AGORA } as const;
  assert.equal(recusaD31("lead_criado", chip), true);
  assert.equal(recusaD31("etapa_mudou", chip), true);
  assert.equal(recusaD31("lead_criado", oficial), false);
  assert.equal(recusaD31("etapa_mudou", oficial), false);
  assert.equal(recusaD31("etiqueta_aplicada", { ...chip, ultimaEntrada: new Date(AGORA.getTime() - 2 * H) }), false);
  assert.equal(recusaD31("etiqueta_aplicada", { ...chip, ultimaEntrada: new Date(AGORA.getTime() - 30 * H) }), true);
  assert.equal(recusaD31("etiqueta_aplicada", { ...chip, ultimaEntrada: null }), true);
  assert.equal(recusaD31("etiqueta_aplicada", { ...oficial, ultimaEntrada: null }), false);
});

test("Instagram não recebe lead criado nem etapa (sem telefone); etiqueta passa", () => {
  const ig = { canal: "instagram", oficial: false, agora: AGORA } as const;
  assert.equal(recusaD31("lead_criado", ig), true);
  assert.equal(recusaD31("etapa_mudou", ig), true);
  assert.equal(recusaD31("etiqueta_aplicada", { ...ig, ultimaEntrada: null }), false);
});
