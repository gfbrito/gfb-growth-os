import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { camposCents, conferirCents, lerBase } from './cents.mjs';

const model = (corpo) => `model X {\n${corpo}\n}\n`;

test('coluna *Cents sem base reprova', () => {
  assert.match(conferirCents(model('  budgetCents BigInt?'))[0], /X\.budgetCents: coluna \*Cents sem base/);
});

test('base no nome ou campo *Basis no model aprova; coluna antiga passa', () => {
  assert.deepEqual(conferirCents(model('  budgetNetCents BigInt\n  netAmountCents Int\n  grossCents Int?')), []);
  assert.deepEqual(conferirCents(model('  budgetCents BigInt?\n  budgetBasis String')), []);
  assert.deepEqual(conferirCents(model('  budgetCents BigInt?'), ['X.budgetCents']), []);
});

test('*Cents que não é inteiro reprova, mesmo antiga ou com base', () => {
  for (const tipo of ['Float', 'Decimal?', 'String', 'BigInt[]']) {
    const erros = conferirCents(model(`  valorNetCents ${tipo}`), ['X.valorNetCents']);
    assert.match(erros[0], /Int ou BigInt/, tipo);
  }
});

test('schema do repositório passa e a lista antiga não tem sobra', () => {
  const schema = readFileSync(new URL('../../backend/prisma/schema.prisma', import.meta.url), 'utf8');
  assert.deepEqual(conferirCents(schema, lerBase()), []);
  const existentes = new Set(camposCents(schema).map((c) => c.campo));
  assert.deepEqual(lerBase().filter((c) => !existentes.has(c)), []);
});
