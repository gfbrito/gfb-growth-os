/**
 * 3.2d: presença em memória, sem banco e sem env (não carrega services/db.js nem config/env.ts).
 *   cd backend && node --import tsx --test src/modules/inbox/presence.test.ts
 */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  anotarPresenca, passouDoLimite, presencaEnabled, presencasAtivas, resetPresencaParaTeste, tipoValido, totalPresencas,
  PRESENCA_MAX_ENTRADAS, PRESENCA_MAX_POR_MIN, PRESENCA_REPUBLICA_MS, PRESENCA_TTL_MS, TIPOS_PERMITIDOS,
} from "./presence.js";
import { subscribe, type InboxEvent } from "./bus.js";

const base = { organizationId: "o1", clientId: "c1", conversationId: "cv1", userId: "u1", tipo: "vendo" as const };

function ouvir() {
  const eventos: InboxEvent[] = [];
  const parar = subscribe((e) => eventos.push(e));
  return { eventos, parar };
}

beforeEach(() => resetPresencaParaTeste());

test("chave: só \"1\" liga, e só com o canal SSE ligado", () => {
  const antes = { p: process.env.INBOX_PRESENCE_ENABLED, s: process.env.INBOX_SSE_ENABLED };
  try {
    process.env.INBOX_SSE_ENABLED = "1";
    delete process.env.INBOX_PRESENCE_ENABLED;
    assert.equal(presencaEnabled(), false);
    process.env.INBOX_PRESENCE_ENABLED = "true";
    assert.equal(presencaEnabled(), false);
    process.env.INBOX_PRESENCE_ENABLED = "1";
    assert.equal(presencaEnabled(), true);
    delete process.env.INBOX_SSE_ENABLED;
    assert.equal(presencaEnabled(), false);
    process.env.INBOX_SSE_ENABLED = "true";
    assert.equal(presencaEnabled(), false);
  } finally {
    for (const [k, v] of [["INBOX_PRESENCE_ENABLED", antes.p], ["INBOX_SSE_ENABLED", antes.s]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("D39 provisória: só \"vendo\"; \"digitando\" e lixo recusados", () => {
  assert.deepEqual([...TIPOS_PERMITIDOS], ["vendo"]);
  assert.equal(tipoValido("vendo"), true);
  assert.equal(tipoValido("digitando"), false);
  assert.equal(tipoValido(""), false);
  assert.equal(tipoValido(1), false);
});

test("evento: só ids e tipo, organização e cliente do servidor, sem id SSE", () => {
  const { eventos, parar } = ouvir();
  try {
    assert.equal(anotarPresenca(base, 1_000), true);
    assert.equal(eventos.length, 1);
    assert.deepEqual(eventos[0], {
      id: "",
      type: "presence",
      organizationId: "o1",
      clientId: "c1",
      data: { conversationId: "cv1", userId: "u1", tipo: "vendo", ttlMs: PRESENCA_TTL_MS },
    });
  } finally {
    parar();
  }
});

test("batida repetida não republica antes de 10 s; depois republica", () => {
  const { eventos, parar } = ouvir();
  try {
    anotarPresenca(base, 1_000);
    assert.equal(anotarPresenca(base, 1_000 + PRESENCA_REPUBLICA_MS - 1), false);
    assert.equal(eventos.length, 1);
    assert.equal(anotarPresenca(base, 1_000 + PRESENCA_REPUBLICA_MS), true);
    assert.equal(eventos.length, 2);
  } finally {
    parar();
  }
});

test("expiração: some 30 s depois da última batida", () => {
  anotarPresenca(base, 1_000);
  anotarPresenca({ ...base, userId: "u2" }, 20_000);
  assert.deepEqual(presencasAtivas("c1", "cv1", 1_000 + PRESENCA_TTL_MS - 1).map((p) => p.userId).sort(), ["u1", "u2"]);
  assert.deepEqual(presencasAtivas("c1", "cv1", 1_000 + PRESENCA_TTL_MS).map((p) => p.userId), ["u2"]);
  assert.deepEqual(presencasAtivas("c1", "cv1", 20_000 + PRESENCA_TTL_MS), []);
  assert.equal(totalPresencas(), 0);
  // batida depois de expirar publica de novo, mesmo dentro dos 10 s da última publicação contada do zero
  const { eventos, parar } = ouvir();
  try {
    assert.equal(anotarPresenca(base, 100_000), true);
    assert.equal(eventos.length, 1);
  } finally {
    parar();
  }
});

test("presença de outra conversa ou cliente não se mistura", () => {
  anotarPresenca(base, 1_000);
  anotarPresenca({ ...base, organizationId: "o2", clientId: "c2" }, 1_000);
  assert.deepEqual(presencasAtivas("c1", "cv1", 2_000).map((p) => p.userId), ["u1"]);
  assert.deepEqual(presencasAtivas("c1", "cv9", 2_000), []);
});

test("limite de frequência por usuário: 20 por minuto, depois espera; outro usuário segue livre", () => {
  for (let i = 0; i < PRESENCA_MAX_POR_MIN; i++) assert.equal(passouDoLimite("u1", 1_000 + i), null);
  const espera = passouDoLimite("u1", 2_000);
  assert.ok(espera !== null && espera >= 1 && espera <= 60, String(espera));
  assert.equal(passouDoLimite("u2", 2_000), null);
  assert.equal(passouDoLimite("u1", 1_000 + 60_000), null);
});

test("teto de entradas: a 10.001ª é recusada, as existentes renovam e novas voltam depois de varrer", () => {
  const { eventos, parar } = ouvir();
  try {
    for (let i = 0; i < PRESENCA_MAX_ENTRADAS; i++) anotarPresenca({ ...base, userId: `u${i}` }, 1_000);
    assert.equal(totalPresencas(), PRESENCA_MAX_ENTRADAS);
    assert.equal(eventos.length, PRESENCA_MAX_ENTRADAS);
    // nova: recusada, sem evento e sem entrar
    assert.equal(anotarPresenca({ ...base, userId: "novo" }, 2_000), false);
    assert.equal(totalPresencas(), PRESENCA_MAX_ENTRADAS);
    assert.equal(eventos.length, PRESENCA_MAX_ENTRADAS);
    assert.ok(!presencasAtivas("c1", "cv1", 2_000).some((p) => p.userId === "novo"));
    // existente: renova a validade (e republica depois de 10 s)
    assert.equal(anotarPresenca({ ...base, userId: "u0" }, 1_000 + PRESENCA_REPUBLICA_MS), true);
    assert.equal(totalPresencas(), PRESENCA_MAX_ENTRADAS);
    // as outras vencem em 31 s; u0 renovada vale até 41 s
    const depois = 1_000 + PRESENCA_TTL_MS;
    assert.equal(anotarPresenca({ ...base, userId: "novo" }, depois), true);
    assert.deepEqual(presencasAtivas("c1", "cv1", depois).map((p) => p.userId).sort(), ["novo", "u0"]);
    assert.equal(totalPresencas(), 2);
  } finally {
    parar();
  }
});
