/**
 * HUB.14: regras do índice de identidade e a chave, sem banco.
 *   cd backend && node --import tsx --test src/modules/hub/registry/identityIndex.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { classificar, listarConflitos, quemEhODono, type LinhaIndice } from "./identityIndex.js";
import { portaHubRegistry } from "./registry.porta.js";

const linha = (clientId: string, extra: Partial<LinhaIndice> = {}): LinhaIndice => ({
  clientId, unitId: null, kind: "WHATSAPP", role: null, trust: 40, bestSource: "CONFIRMADO_GESTOR", shared: false,
  quarantined: false, revokedAt: null, negatedByClientIds: [], lastSeenInAdAt: null, ...extra,
});

test("situação: sem dono, um dono, conflito, mesmo grupo e linha compartilhada", () => {
  assert.equal(classificar([]).situacao, "SEM_DONO");
  assert.equal(classificar([linha("a"), linha("a", { kind: "PHONE" })]).situacao, "UM_DONO");
  assert.equal(classificar([linha("a"), linha("b")]).situacao, "CONFLITO");
  assert.equal(classificar([linha("a"), linha("b")], new Map([["a", "g"], ["b", "g"]])).situacao, "MESMO_GRUPO");
  assert.equal(classificar([linha("a"), linha("b"), linha("c")], new Map([["a", "g"], ["b", "g"]])).situacao, "CONFLITO");
  assert.equal(classificar([linha("a", { shared: true }), linha("b", { shared: true })]).situacao, "COMPARTILHADO");
  assert.equal(classificar([linha("a", { shared: true }), linha("b")]).situacao, "CONFLITO");
});

test("nível abaixo de 20 não afirma posse; 20 afirma; quarentena aparece marcada", () => {
  assert.equal(classificar([linha("a", { trust: 19 })]).situacao, "SEM_DONO");
  assert.equal(classificar([linha("a", { trust: 20 })]).situacao, "UM_DONO");
  const r = classificar([linha("a"), linha("b", { quarantined: true })]);
  assert.equal(r.situacao, "CONFLITO");
  assert.deepEqual(r.donos.map((d) => [d.clientId, d.emQuarentena]), [["a", false], ["b", true]]);
});

test("revogado vira anterior; quem negou não é dono", () => {
  const quando = new Date("2026-11-01T12:00:00Z");
  const r = classificar([linha("a", { revokedAt: quando }), linha("b")]);
  assert.equal(r.situacao, "UM_DONO");
  assert.deepEqual(r.anteriores, [{ clientId: "a", unitId: null, revogadoEm: quando }]);
  // o "não é meu" de b vale mesmo que a marca esteja na linha de outro cliente
  const n = classificar([linha("a", { negatedByClientIds: ["b"] }), linha("b", { trust: 80 })]);
  assert.deepEqual([n.situacao, n.donos.map((d) => d.clientId), n.negadoPor], ["UM_DONO", ["a"], ["b"]]);
});

test("WhatsApp e voz do mesmo cliente e loja viram uma posse com o nível mais alto", () => {
  const r = classificar([
    linha("a", { unitId: "u", kind: "PHONE", trust: 20, bestSource: "MIGRADO_CLIENT" }),
    linha("a", { unitId: "u", trust: 70, bestSource: "CONFIRMADO_DONO_LOJA", role: "ATENDIMENTO" }),
  ]);
  assert.equal(r.donos.length, 1);
  assert.deepEqual([r.donos[0].canais, r.donos[0].nivel, r.donos[0].origem, r.donos[0].papel], [["WHATSAPP", "PHONE"], 70, "CONFIRMADO_DONO_LOJA", "ATENDIMENTO"]);
});

test("formatos variados procuram a mesma chave, sempre com a organização; texto que não é telefone não consulta", async () => {
  const filtros: any[] = [];
  const db = { hubIdentity: { findMany: async (a: any) => (filtros.push(a.where), []) } } as any;
  const escopo = { organizationId: "org" };
  for (const n of ["(71) 99999-0001", "+55 71 99999-0001", "5571999990001", "071 9999-0001", "tel:+5571999990001", "https://wa.me/5571999990001?text=oi"]) {
    assert.equal((await quemEhODono(db, escopo, n))?.situacao, "SEM_DONO", n);
  }
  assert.equal(filtros.length, 6);
  for (const w of filtros) assert.deepEqual(w, { organizationId: "org", kind: { in: ["WHATSAPP", "PHONE"] }, valueNorm: "M557199990001" });
  for (const n of ["", "abc", "99999-0001", "(00) 00000-0000"]) assert.equal(await quemEhODono(db, escopo, n), null, n);
  assert.equal(filtros.length, 6);
  await assert.rejects(() => quemEhODono(db, { organizationId: "" }, "(71) 99999-0001"), /sem organização/);
  await assert.rejects(() => listarConflitos(db, { organizationId: "" }), /sem organização/);
});

test("chave: desligada por padrão responde 404; só '1' liga; HUB_DISABLED vence", () => {
  const antes = [process.env.HUB_REGISTRY_ENABLED, process.env.HUB_DISABLED];
  const passa = () => {
    let status = 0;
    let corpo: unknown;
    let seguiu = false;
    const res = { status: (s: number) => ((status = s), res), json: (b: unknown) => ((corpo = b), res) } as any;
    portaHubRegistry({} as any, res, () => { seguiu = true; });
    if (!seguiu) assert.deepEqual([status, corpo], [404, { error: "Não encontrado", code: "NOT_FOUND" }]);
    return seguiu;
  };
  try {
    delete process.env.HUB_DISABLED;
    delete process.env.HUB_REGISTRY_ENABLED;
    assert.equal(passa(), false);
    for (const v of ["0", "true", ""]) { process.env.HUB_REGISTRY_ENABLED = v; assert.equal(passa(), false, v); }
    process.env.HUB_REGISTRY_ENABLED = "1";
    assert.equal(passa(), true);
    process.env.HUB_DISABLED = "1";
    assert.equal(passa(), false);
  } finally {
    for (const [k, v] of [["HUB_REGISTRY_ENABLED", antes[0]], ["HUB_DISABLED", antes[1]]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});
