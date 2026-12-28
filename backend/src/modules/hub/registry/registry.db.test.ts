/**
 * HUB.10: cadastro do hub no Postgres: grava e volta, isolamento entre clientes e organizações,
 * unicidade, FKs, CHECKs e desligamento (LGPD).
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../../test/dbGuard.js";
import { novaFabrica } from "../../../test/factory.js";
import * as reg from "./registry.store.js";
import { eraseHubRegistryClient } from "./registry.erase.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const FONE = "(71) 99999-0001";
const CHAVE = "M557199990001";

async function db() {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../../services/db.js")).prisma;
}

const criados: string[] = [];

after(async () => {
  if (!enabled) return;
  const p = await db();
  await p.$transaction(async (tx) => {
    for (const id of criados) await eraseHubRegistryClient(tx, id);
  });
  for (const f of fabricas) await f.limpar();
  await p.$disconnect();
});

const fabricas: Array<ReturnType<typeof novaFabrica>> = [];

/** Org com dois clientes (A e B) e outra org com um (C). */
async function cenario() {
  const f = novaFabrica();
  fabricas.push(f);
  const org = await f.organizacao();
  const outra = await f.organizacao();
  const [ca, cb, cc] = [await f.cliente(org), await f.cliente(org), await f.cliente(outra)];
  criados.push(ca.id, cb.id, cc.id);
  return {
    p: await db(),
    a: { organizationId: org.id, clientId: ca.id },
    b: { organizationId: org.id, clientId: cb.id },
    c: { organizationId: outra.id, clientId: cc.id },
  };
}

const fk = (e: unknown) => (e as { code?: string }).code === "P2003";
const unico = (e: unknown) => (e as { code?: string }).code === "P2002";

async function completo(p: Awaited<ReturnType<typeof db>>, s: reg.HubScope) {
  const unit = await reg.createUnit(p, s, { name: "Centro", alcance: "LOCAL", cnpj: "11.222.333/0001-81", uf: "BA", hours: { tz: "America/Bahia" } });
  const claim = await reg.addClaim(p, s, { unitId: unit.id, field: "identity.WHATSAPP", value: FONE, source: "MIGRADO_CLIENT", sourceDetail: "client.whatsapp", trust: 20 });
  const identity = await reg.upsertIdentity(p, s, { unitId: unit.id, kind: "WHATSAPP", value: FONE, trust: 20, bestSource: "MIGRADO_CLIENT" });
  const meta = await reg.setBudgetTarget(p, s, { unitId: unit.id, platform: "META", month: "2027-01", budgetCents: 450_000n, trust: 20, source: "MIGRADO_CLIENT", claimId: claim.id });
  return { unit, claim, identity, meta };
}

test("grava e volta; mesmo número em dois clientes e duas organizações não se mistura", { skip }, async () => {
  const { p, a, b, c } = await cenario();
  const da = await completo(p, a);
  await completo(p, b);
  await completo(p, c);
  assert.equal(da.unit.cnpj, "11222333000181");
  assert.equal(da.claim.valueNorm, CHAVE);
  assert.equal(da.identity.displayValue, "+5571999990001");
  assert.equal(da.meta.budgetCents, 450_000n);
  assert.equal(da.meta.budgetBasis, "GROSS");
  assert.equal(da.meta.cpaBasis, "MEDIA_NET");

  for (const s of [a, b, c]) {
    for (const linhas of [await reg.listUnits(p, s), await reg.listClaims(p, s), await reg.listIdentities(p, s), await reg.listBudgetTargets(p, s)]) {
      assert.equal(linhas.length, 1);
      assert.equal(linhas[0].clientId, s.clientId);
      assert.equal(linhas[0].organizationId, s.organizationId);
    }
  }
});

test("escopo errado não lê nem altera; escopo vazio é recusado", { skip }, async () => {
  const { p, a, b, c } = await cenario();
  const da = await completo(p, a);
  // cliente vizinho, outra organização e o par trocado (cliente A com a organização de C)
  for (const s of [b, c, { organizationId: c.organizationId, clientId: a.clientId }]) {
    assert.equal(await reg.getUnit(p, s, da.unit.id), null);
    assert.deepEqual(await reg.listClaims(p, s, { unitId: da.unit.id }), []);
    assert.deepEqual(await reg.listIdentities(p, s), []);
    assert.deepEqual(await reg.listBudgetTargets(p, s), []);
    assert.equal(await reg.updateUnit(p, s, da.unit.id, 1, { name: "invadido" }), false);
    assert.equal(await reg.setClaimStatus(p, s, da.claim.id, "REVOGADA"), false);
  }
  await assert.rejects(reg.listUnits(p, { organizationId: a.organizationId, clientId: undefined as unknown as string }), /escopo/);
  await assert.rejects(reg.listUnits(p, { organizationId: "", clientId: a.clientId }), /escopo/);

  assert.equal(await reg.updateUnit(p, a, da.unit.id, 1, { name: "Norte" }), true);
  assert.equal(await reg.updateUnit(p, a, da.unit.id, 1, { name: "versão velha" }), false);
  assert.equal((await reg.getUnit(p, a, da.unit.id))?.name, "Norte");
  assert.equal(await reg.setClaimStatus(p, a, da.claim.id, "SUPERADA"), true);
});

test("FKs: par cliente e organização trocado, e unidade ou afirmação de outro cliente, são recusados", { skip }, async () => {
  const { p, a, b, c } = await cenario();
  const da = await completo(p, a);
  const db2 = await completo(p, b);
  await assert.rejects(reg.createUnit(p, { organizationId: c.organizationId, clientId: a.clientId }, { name: "X" }), fk);
  await assert.rejects(reg.addClaim(p, b, { unitId: da.unit.id, field: "unit.uf", value: "BA", source: "CONFIRMADO_GESTOR", sourceDetail: "t", trust: 40 }), fk);
  await assert.rejects(reg.upsertIdentity(p, b, { unitId: da.unit.id, kind: "PAGE", value: "123", trust: 20, bestSource: "MIGRADO_CLIENT" }), fk);
  const base = { platform: "GOOGLE" as const, month: "2027-01", trust: 20, source: "MIGRADO_CLIENT" as const };
  await assert.rejects(reg.setBudgetTarget(p, b, { ...base, unitId: da.unit.id, claimId: db2.claim.id }), fk);
  await assert.rejects(reg.setBudgetTarget(p, b, { ...base, claimId: da.claim.id }), fk);
  // unidade com filhas não some (RESTRICT)
  await assert.rejects(p.hubStoreUnit.delete({ where: { id: da.unit.id } }), fk);
});

test("unicidade: identidade por cliente e meta por unidade (ou cliente todo), plataforma e mês", { skip }, async () => {
  const { p, a } = await cenario();
  const da = await completo(p, a);
  const de_novo = await reg.upsertIdentity(p, a, { kind: "WHATSAPP", value: "+55 71 9999-0001", trust: 40, bestSource: "CONFIRMADO_GESTOR" });
  assert.equal(de_novo.id, da.identity.id);
  assert.equal(de_novo.unitId, da.unit.id, "campo omitido fica como estava");
  assert.equal(de_novo.trust, 40);
  await assert.rejects(p.hubIdentity.create({ data: { ...a, kind: "WHATSAPP", valueNorm: CHAVE, trust: 20, bestSource: "MIGRADO_CLIENT" } }), unico);

  const base = { platform: "META" as const, month: "2027-01", trust: 20, source: "MIGRADO_CLIENT" as const, claimId: da.claim.id };
  const geral = await reg.setBudgetTarget(p, a, { ...base, budgetCents: 100n });
  assert.notEqual(geral.id, da.meta.id);
  const mesma = await reg.setBudgetTarget(p, a, { ...base, targetCpaCents: 2_000n });
  assert.equal(mesma.id, geral.id);
  assert.equal(mesma.budgetCents, 100n);
  const linha = { ...a, ...base };
  await assert.rejects(p.hubBudgetTarget.create({ data: linha }), unico);
  await assert.rejects(p.hubBudgetTarget.create({ data: { ...linha, unitId: da.unit.id } }), unico);
});

test("dono da linha: organizationId e clientId a mais nos dados não mudam, nem na criação nem na regravação", { skip }, async () => {
  const { p, a, c } = await cenario();
  const da = await completo(p, a);
  // Como viria de um corpo de requisição repassado com cast: par válido de outro dono, que a FK aceitaria.
  const intruso = { organizationId: c.organizationId, clientId: c.clientId };
  const identidade = { ...intruso, kind: "PAGE" as const, value: "9", trust: 20, bestSource: "MIGRADO_CLIENT" as const };
  const meta = { ...intruso, platform: "TOTAL" as const, month: "2027-03", trust: 20, source: "MIGRADO_CLIENT" as const, claimId: da.claim.id };
  for (const volta of ["criação", "regravação"]) {
    const i = await reg.upsertIdentity(p, a, identidade);
    const m = await reg.setBudgetTarget(p, a, meta);
    for (const linha of [i, m]) {
      assert.equal(linha.clientId, a.clientId, volta);
      assert.equal(linha.organizationId, a.organizationId, volta);
    }
  }
  assert.deepEqual(await reg.listIdentities(p, c), []);
  assert.deepEqual(await reg.listBudgetTargets(p, c), []);
});

test("CHECKs: telefone cru, mês, base, centavos e nível fora do domínio são recusados pelo banco", { skip }, async () => {
  const { p, a } = await cenario();
  const da = await completo(p, a);
  await assert.rejects(p.hubIdentity.create({ data: { ...a, kind: "PHONE", valueNorm: "+5571999990001", trust: 20, bestSource: "x" } }), /hub_identities_telefone_chk/);
  await assert.rejects(p.hubFieldClaim.create({ data: { ...a, field: "identity.WHATSAPP", valueNorm: FONE, valueHash: "h", source: "MIGRADO_CLIENT", sourceDetail: "t", trust: 20 } }), /hub_field_claims_telefone_chk/);
  await assert.rejects(reg.addClaim(p, a, { field: "unit.uf", value: "BA", source: "MIGRADO_CLIENT", sourceDetail: "t", trust: 91 }), /hub_field_claims_trust_chk/);
  const base = { platform: "TOTAL" as const, month: "2027-02", trust: 20, source: "MIGRADO_CLIENT" as const, claimId: da.claim.id };
  await assert.rejects(reg.setBudgetTarget(p, a, { ...base, month: "2027-13" }), /hub_budget_targets_month_chk/);
  await assert.rejects(reg.setBudgetTarget(p, a, { ...base, budgetCents: -1n }), /hub_budget_targets_valores_chk/);
  await assert.rejects(reg.setBudgetTarget(p, a, { ...base, budgetBasis: "OUTRA" as reg.BudgetBasis }), /hub_budget_targets_basis_chk/);
  await assert.rejects(reg.createUnit(p, a, { name: "Sem lng", lat: -12.9 }), /hub_store_units_geo_chk/);
});

test("grupo econômico: só a organização do escopo, um grupo por cliente", { skip }, async () => {
  const { p, a, b, c } = await cenario();
  const g = await reg.createEconomicGroup(p, a.organizationId, { name: "Rede", clientIds: [a.clientId, b.clientId] });
  assert.ok(g.members.every((m) => m.organizationId === a.organizationId));
  assert.equal((await reg.getEconomicGroup(p, b))?.id, g.id);
  assert.equal(await reg.getEconomicGroup(p, c), null);
  assert.equal(await reg.getEconomicGroup(p, { organizationId: c.organizationId, clientId: a.clientId }), null);
  await assert.rejects(reg.createEconomicGroup(p, a.organizationId, { name: "Outra", clientIds: [a.clientId] }), unico);
  await assert.rejects(reg.createEconomicGroup(p, a.organizationId, { name: "Invasão", clientIds: [c.clientId] }));
  await assert.rejects(p.hubEconomicGroupMember.create({ data: { clientId: c.clientId, organizationId: c.organizationId, groupId: g.id } }), fk);
  await assert.rejects(reg.upsertIdentity(p, c, { kind: "PAGE", value: "1", economicGroupId: g.id, trust: 20, bestSource: "MIGRADO_CLIENT" }), fk);
});

test("desligamento: apaga o cadastro do cliente, tira o id dele dos outros e mantém os vizinhos", { skip }, async () => {
  const { p, a, b } = await cenario();
  await completo(p, a);
  await completo(p, b);
  const g = await reg.createEconomicGroup(p, a.organizationId, { name: "Rede", clientIds: [a.clientId, b.clientId] });
  await reg.upsertIdentity(p, a, { kind: "PAGE", value: "1", economicGroupId: g.id, trust: 20, bestSource: "MIGRADO_CLIENT" });
  await reg.upsertIdentity(p, b, { kind: "PAGE", value: "1", economicGroupId: g.id, negatedByClientIds: [a.clientId], trust: 20, bestSource: "MIGRADO_CLIENT" });

  const contagem = await p.$transaction((tx) => eraseHubRegistryClient(tx, a.clientId));
  assert.deepEqual(contagem, { hubLojas: 1, hubIdentidades: 2, hubAfirmacoes: 1, hubMetas: 1, hubGrupoMembros: 1 });
  for (const linhas of [await reg.listUnits(p, a), await reg.listClaims(p, a), await reg.listIdentities(p, a), await reg.listBudgetTargets(p, a)]) {
    assert.deepEqual(linhas, []);
  }
  assert.equal(await reg.getEconomicGroup(p, a), null);
  assert.equal((await reg.getEconomicGroup(p, b))?.id, g.id, "grupo com cliente fica");
  const [pagina] = await reg.listIdentities(p, b, { kind: "PAGE" });
  assert.deepEqual(pagina.negatedByClientIds, []);
  assert.equal((await reg.listUnits(p, b)).length, 1);

  await p.$transaction((tx) => eraseHubRegistryClient(tx, b.clientId));
  assert.equal(await p.hubEconomicGroup.count({ where: { id: g.id } }), 0, "grupo vazio sai");
});
