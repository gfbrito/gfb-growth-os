/**
 * GT.17: gov_policies, gov_holidays e gov_absences (05 §4.2.6 e §4.2.7). Só-inserção, versão vigente por chave e
 * organização, chave fora da lista recusada, CHECKs do calendário e isolamento entre organizações.
 * As linhas ficam no banco de teste (política não se apaga e as FKs são RESTRICT): organizações novas por teste.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "./dbGuard.js";
import { novaFabrica } from "./factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";

after(async () => {
  if (!enabled) return;
  const { prisma } = await import("../services/db.js");
  await prisma.$disconnect();
});

async function mods() {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma } = await import("../services/db.js");
  const pol = await import("../modules/governance/policies.js");
  const cal = await import("../modules/governance/calendar.repo.js");
  return { p: prisma, pol, cal };
}

async function cenario() {
  const f = novaFabrica();
  const org = await f.organizacao();
  const u = await f.usuario({ role: "GESTOR", clientIds: [], organizationId: org.id });
  return { org: org.id, user: u.id };
}

const jan = (d: number) => new Date(Date.UTC(2031, 0, d));

test("política: versão vigente por chave, organização e data", { skip }, async () => {
  const { pol } = await mods();
  const a = await cenario();
  const b = await cenario();
  const nova = (c: typeof a, key: "frescor.limiares" | "escalada.cadeia", v: number, validFrom: Date, expectedVersion: number) =>
    pol.publicarPolitica({ organizationId: c.org, key, value: { v }, validFrom, motivo: "teste", createdBy: c.user, expectedVersion });

  assert.equal(await pol.politicaVigente(a.org, "frescor.limiares", jan(30)), null);
  await nova(a, "frescor.limiares", 1, jan(1), 0);
  await nova(a, "frescor.limiares", 2, jan(10), 1);
  await nova(a, "escalada.cadeia", 9, jan(1), 0);
  await nova(b, "frescor.limiares", 7, jan(1), 0);

  const vigente = async (org: string, em: Date) => (await pol.politicaVigente(org, "frescor.limiares", em))?.value;
  assert.equal(await vigente(a.org, new Date(Date.UTC(2030, 11, 31))), undefined);
  assert.deepEqual(await vigente(a.org, jan(9)), { v: 1 });
  assert.deepEqual(await vigente(a.org, jan(10)), { v: 2 }); // no instante exato já vale
  assert.deepEqual(await vigente(b.org, jan(30)), { v: 7 });
  assert.equal(await pol.politicaVigente(b.org, "escalada.cadeia", jan(30)), null);
  assert.deepEqual((await pol.historicoPolitica(a.org, "frescor.limiares")).map((x) => x.version), [2, 1]);
  assert.deepEqual((await pol.historicoPolitica(b.org, "frescor.limiares")).map((x) => x.version), [1]);

  // versão maior com vigência anterior prevalece a partir da própria data (regra do ADR-06)
  await nova(a, "frescor.limiares", 3, jan(5), 2);
  assert.deepEqual(await vigente(a.org, jan(30)), { v: 3 });
  assert.deepEqual(await vigente(a.org, jan(4)), { v: 1 });
});

test("política: versão lida desatualizada e publicação concorrente são recusadas", { skip }, async () => {
  const { pol } = await mods();
  const c = await cenario();
  const nova = (expectedVersion: number) =>
    pol.publicarPolitica({
      organizationId: c.org, key: "alertas.prazos", value: {}, validFrom: jan(1), motivo: "teste", createdBy: c.user, expectedVersion,
    });
  const par = await Promise.allSettled([nova(0), nova(0)]);
  assert.equal(par.filter((r) => r.status === "fulfilled").length, 1);
  const falha = par.find((r) => r.status === "rejected") as PromiseRejectedResult;
  assert.ok(falha.reason instanceof pol.VersaoDesatualizada, String(falha.reason));
  await assert.rejects(nova(0), pol.VersaoDesatualizada);
  await assert.rejects(nova(5), pol.VersaoDesatualizada); // não deixa buraco na numeração
});

test("política: CHECKs, chave fora da lista e lista do código igual à do banco", { skip }, async () => {
  const { p, pol } = await mods();
  const c = await cenario();
  const inserir = (key: string, version = 1, motivo = "teste", org = c.org) =>
    p.$executeRaw`INSERT INTO gov_policies (organization_id, key, version, value, valid_from, motivo, created_by)
      VALUES (${org}, ${key}, ${version}, '{}'::jsonb, now(), ${motivo}, ${c.user})`;
  for (const key of pol.CHAVES_POLITICA) await inserir(key);
  assert.ok(pol.CHAVES_POLITICA.includes("escalada.cadeia"));
  await assert.rejects(inserir("gov.pilot"), /gov_policies_key_chk/);
  await assert.rejects(inserir("Escalada.cadeia"), /gov_policies_key_chk/);
  await assert.rejects(inserir("alertas.prazos", 0), /gov_policies_version_chk/);
  await assert.rejects(inserir("alertas.prazos", 2, "  "), /gov_policies_motivo_chk/);
  await assert.rejects(inserir("alertas.prazos", 1), /23505/);
  await assert.rejects(inserir("alertas.prazos", 3, "x", "org-que-nao-existe"), /gov_policies_organization_id_fkey/);
  const [{ def }] = await p.$queryRaw<Array<{ def: string }>>`
    SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'gov_policies_key_chk'`;
  assert.deepEqual([...def.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort(), [...pol.CHAVES_POLITICA].sort());
});

test("política: UPDATE, DELETE e TRUNCATE recusados", { skip }, async () => {
  const { p, pol } = await mods();
  const c = await cenario();
  const { id } = await pol.publicarPolitica({
    organizationId: c.org, key: "substituto.regras", value: { a: 1 }, validFrom: jan(1), motivo: "teste", createdBy: c.user, expectedVersion: 0,
  });
  await assert.rejects(p.govPolicy.update({ where: { id }, data: { value: { a: 2 } } }), /só de inserção/);
  await assert.rejects(p.govPolicy.delete({ where: { id } }), /só de inserção/);
  await assert.rejects(p.$executeRawUnsafe(`TRUNCATE gov_policies`), /só de inserção/);
  assert.deepEqual((await p.govPolicy.findUniqueOrThrow({ where: { id } })).value, { a: 1 });
});

test("feriado: um ativo por organização e dia, cancelamento completo e isolamento", { skip }, async () => {
  const { p, cal } = await mods();
  const a = await cenario();
  const b = await cenario();
  const novo = (c: typeof a, nome = "Feriado de teste") =>
    cal.registrarFeriado({ organizationId: c.org, day: "2031-04-21", nome, createdBy: c.user });
  const f = await novo(a);
  await novo(b);
  await assert.rejects(novo(a), /Unique constraint/);
  await assert.rejects(novo(a, "  "), /gov_holidays_nome_chk/);
  await assert.rejects(p.govHoliday.update({ where: { id: f.id }, data: { canceledAt: new Date() } }), /gov_holidays_cancel_chk/);
  await assert.rejects(cal.cancelarFeriado({ organizationId: a.org, id: f.id, canceledBy: a.user, cancelMotivo: " " }), /gov_holidays_cancel_chk/);

  const cancelar = (c: typeof a) => cal.cancelarFeriado({ organizationId: c.org, id: f.id, canceledBy: c.user, cancelMotivo: "erro" });
  assert.equal(await cancelar(b), false); // outra organização não alcança
  assert.equal(await cancelar(a), true);
  assert.equal(await cancelar(a), false);
  assert.deepEqual(await cal.listarFeriados(a.org, "2031-04-01", "2031-04-30"), []);
  await novo(a); // cancelado libera o dia
  const lista = await cal.listarFeriados(a.org, "2031-04-21", "2031-04-21");
  assert.deepEqual(lista.map((x) => [x.organizationId, x.day.toISOString().slice(0, 10)]), [[a.org, "2031-04-21"]]);
});

test("ausência: fim antes do início e tipo fora de AUSENCIA recusados; isolamento entre organizações", { skip }, async () => {
  const { p, cal } = await mods();
  const a = await cenario();
  const b = await cenario();
  const nova = (startsOn: string, endsOn: string, userId = a.user) =>
    cal.registrarAusencia({ organizationId: a.org, userId, startsOn, endsOn, createdBy: a.user });

  await assert.rejects(nova("2031-03-10", "2031-03-09"), /gov_absences_intervalo_chk/);
  await assert.rejects(nova("2031-02-30", "2031-03-09"), RangeError);
  await assert.rejects(nova("2031-03-10", "2031-03-10", b.user), /não é membro/);
  const x = await nova("2031-03-10", "2031-03-12");
  await nova("2031-03-20", "2031-03-20"); // um dia só vale
  await assert.rejects(p.govAbsence.update({ where: { id: x.id }, data: { tipo: "ATESTADO" } }), /gov_absences_tipo_chk/);

  const ids = async (org: string, de: string, ate: string, userId?: string) =>
    (await cal.listarAusencias(org, { de, ate, userId })).map((r) => r.id);
  assert.deepEqual(await ids(a.org, "2031-03-12", "2031-03-15", a.user), [x.id]); // toca a borda
  assert.deepEqual(await ids(a.org, "2031-03-13", "2031-03-19"), []);
  assert.deepEqual(await ids(b.org, "2031-03-01", "2031-03-31"), []);
  assert.deepEqual(await ids(b.org, "2031-03-01", "2031-03-31", a.user), []);

  const cancelar = (org: string) => cal.cancelarAusencia({ organizationId: org, id: x.id, canceledBy: a.user, cancelMotivo: "remarcada" });
  assert.equal(await cancelar(b.org), false);
  assert.equal(await cancelar(a.org), true);
  assert.deepEqual(await ids(a.org, "2031-03-10", "2031-03-12"), []);
});

test("exclusão do usuário: o RESTRICT segura até apagar as ausências; depois o DELETE passa", { skip }, async () => {
  const { p, cal } = await mods();
  const f = novaFabrica();
  const org = await f.organizacao();
  const outra = await f.organizacao();
  const novoUsuario = async (organizationId: string) =>
    (await f.usuario({ role: "GESTOR", clientIds: [], organizationId })).id;
  const sai = await novoUsuario(org.id);
  const fica = await novoUsuario(org.id);
  const fora = await novoUsuario(outra.id);
  const ausencia = (organizationId: string, userId: string, createdBy: string, dia: string) =>
    cal.registrarAusencia({ organizationId, userId, startsOn: dia, endsOn: dia, createdBy });

  const dele = await ausencia(org.id, sai, sai, "2031-05-02");
  await cal.cancelarAusencia({ organizationId: org.id, id: dele.id, canceledBy: sai, cancelMotivo: "remarcada" });
  await ausencia(org.id, sai, fica, "2031-05-03");
  const alheia = await ausencia(org.id, fica, sai, "2031-05-04"); // lançada por quem sai
  const cancelada = await ausencia(org.id, fica, fica, "2031-05-05");
  await cal.cancelarAusencia({ organizationId: org.id, id: cancelada.id, canceledBy: sai, cancelMotivo: "erro" });
  const feriado = await cal.registrarFeriado({ organizationId: org.id, day: "2031-05-06", nome: "Teste", createdBy: sai });
  await cal.cancelarFeriado({ organizationId: org.id, id: feriado.id, canceledBy: sai, cancelMotivo: "erro" });
  const deFora = await ausencia(outra.id, fora, fora, "2031-05-02");

  const apagarUsuario = () => p.user.delete({ where: { id: sai } });
  await assert.rejects(apagarUsuario(), /foreign key|Foreign key|violates/);

  // outra organização não alcança
  assert.deepEqual(await p.$transaction((tx) => cal.apagarAusenciasDoUsuario(tx, outra.id, sai)), { apagadas: 0, autorias: 0 });
  const r = await p.$transaction((tx) => cal.apagarAusenciasDoUsuario(tx, org.id, sai));
  assert.deepEqual(r, { apagadas: 2, autorias: 4 });
  await apagarUsuario();

  assert.equal(await p.govAbsence.count({ where: { userId: sai } }), 0);
  assert.equal((await p.govAbsence.findUniqueOrThrow({ where: { id: alheia.id } })).createdBy, null);
  const c = await p.govAbsence.findUniqueOrThrow({ where: { id: cancelada.id } });
  assert.deepEqual([c.createdBy, c.canceledBy, c.cancelMotivo, c.canceledAt !== null], [fica, null, "erro", true]);
  const h = await p.govHoliday.findUniqueOrThrow({ where: { id: feriado.id } });
  assert.deepEqual([h.createdBy, h.canceledBy, h.canceledAt !== null], [null, null, true]);
  assert.equal((await p.govAbsence.findUniqueOrThrow({ where: { id: deFora.id } })).userId, fora);
});
