/**
 * HUB.12 no Postgres de teste:
 * - carga idempotente da fixture oficial (rodar 2x produz exatamente as mesmas contagens);
 * - upsert atualiza campos sem duplicar registros;
 * - integração carregarIndiceIbgeDoBanco + resolverMunicipioComIndice (incluindo alias MANUAL);
 * - integridade das constraints CHECK e FK da migração 20261224170000_hub_12_ibge_lite.
 *
 * Sem ALLOW_DB_TESTS=1 pula; com ele, banco fora do padrão (_test, host local) falha.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../../test/dbGuard.js";
import { carregarFixtureIbge, resolverMunicipioComIndice } from "./ibge.js";
import { carregarIbgeNoBanco, carregarIndiceIbgeDoBanco } from "./ibge.store.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";

let prisma: any;

before(async () => {
  if (!enabled) return;
  assertTestDatabase(process.env.DATABASE_URL);
  ({ prisma } = await import("../../../services/db.js"));
});

after(async () => {
  if (!enabled || !prisma) return;
  await prisma.$disconnect();
});

test("carga IBGE lite no banco é idempotente: rodar 2x dá exatamente a mesma contagem", { skip }, async () => {
  const fixture = carregarFixtureIbge();

  // Limpa para medir contagem exata da carga neste banco de teste isolado
  await prisma.ibgeMunicipioAlias.deleteMany();
  await prisma.ibgeMunicipio.deleteMany();
  await prisma.ibgeUf.deleteMany();

  const r1 = await carregarIbgeNoBanco(prisma, fixture, { tamanhoLote: 500 });
  assert.equal(r1.ufsProcessadas, 27);
  assert.equal(r1.municipiosProcessados, 5571);
  assert.equal(r1.aliasesProcessados, fixture.aliases.length);
  assert.deepEqual(r1.totaisNoBanco, {
    ufs: 27,
    municipios: 5571,
    aliases: fixture.aliases.length,
  });

  // Segunda execução com os mesmos dados: exatamente as mesmas contagens
  const r2 = await carregarIbgeNoBanco(prisma, fixture, { tamanhoLote: 500 });
  assert.deepEqual(r2.totaisNoBanco, r1.totaisNoBanco);

  // Upsert com alteração pontual de alias e adição de alias MANUAL: não duplica, atualiza
  const manualAlias = {
    alias: "Sede Growth OS",
    aliasNormalizado: "SEDE GROWTH OS",
    municipioCodigo: "3550308",
    metodo: "MANUAL" as const,
  };
  const r3 = await carregarIbgeNoBanco(
    prisma,
    {
      ufs: fixture.ufs.slice(0, 1),
      municipios: [],
      aliases: [manualAlias],
    },
    { tamanhoLote: 100 }
  );
  assert.equal(r3.totaisNoBanco.ufs, 27);
  assert.equal(r3.totaisNoBanco.municipios, 5571);
  assert.equal(r3.totaisNoBanco.aliases, fixture.aliases.length + 1);

  // Recarrega o mesmo alias MANUAL -> mesma contagem
  const r4 = await carregarIbgeNoBanco(
    prisma,
    { ufs: [], municipios: [], aliases: [manualAlias] },
    { tamanhoLote: 100 }
  );
  assert.equal(r4.totaisNoBanco.aliases, fixture.aliases.length + 1);

  // Índice carregado do banco resolve EXATO, ALIAS, MANUAL e homônimo ambíguo
  const indiceBanco = await carregarIndiceIbgeDoBanco(prisma);
  assert.deepEqual(resolverMunicipioComIndice(indiceBanco, "S. Paulo", "SP"), {
    codigo: "3550308",
    nome: "São Paulo",
    uf: "SP",
    metodo: "EXATO",
  });
  assert.deepEqual(resolverMunicipioComIndice(indiceBanco, "BH"), {
    codigo: "3106200",
    nome: "Belo Horizonte",
    uf: "MG",
    metodo: "ALIAS",
  });
  assert.deepEqual(resolverMunicipioComIndice(indiceBanco, "Sede Growth OS"), {
    codigo: "3550308",
    nome: "São Paulo",
    uf: "SP",
    metodo: "MANUAL",
  });
  const ambiguo = resolverMunicipioComIndice(indiceBanco, "Bom Jesus");
  assert.equal(ambiguo.codigo, null);
  assert.equal(ambiguo.motivo, "ambiguo");
  assert.equal(ambiguo.candidatos?.length, 5);

  // Remove o alias extra de teste para deixar apenas a fixture limpa
  await prisma.ibgeMunicipioAlias.deleteMany({ where: { aliasNormalizado: "SEDE GROWTH OS" } });
});

test("constraints CHECK e FK das tabelas IBGE recusam dados inválidos", { skip }, async () => {
  // Sigla de UF inválida
  await assert.rejects(
    prisma.$executeRaw`INSERT INTO "ibge_ufs" ("sigla", "codigo", "nome", "nome_normalizado", "regiao") VALUES ('sp', '99', 'Teste', 'TESTE', 'Sul')`
  );
  // Código IBGE de município com menos de 7 dígitos
  await assert.rejects(
    prisma.$executeRaw`INSERT INTO "ibge_municipios" ("codigo", "nome", "nome_normalizado", "uf", "latitude", "longitude") VALUES ('123', 'Invalido', 'INVALIDO', 'SP', -23, -46)`
  );
  // Latitude fora de [-90, 90]
  await assert.rejects(
    prisma.$executeRaw`INSERT INTO "ibge_municipios" ("codigo", "nome", "nome_normalizado", "uf", "latitude", "longitude") VALUES ('9999999', 'Invalido', 'INVALIDO', 'SP', 95, -46)`
  );
  // Método de alias fora de ('ALIAS', 'MANUAL')
  await assert.rejects(
    prisma.$executeRaw`INSERT INTO "ibge_municipio_aliases" ("id", "alias", "alias_normalizado", "municipio_codigo", "metodo") VALUES ('id-invalido-hub12', 'X', 'X', '3550308', 'EXATO')`
  );
});
