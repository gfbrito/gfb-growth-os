// @ts-nocheck — teste node:test (rodar: node --test src/tsconfigStrict.test.ts)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Lê JSON com comentários /* */ e //, sem mexer em texto dentro de aspas.
function lerJsonc(caminho) {
  const txt = readFileSync(new URL(caminho, import.meta.url), 'utf8');
  const limpo = txt.replace(/"(?:[^"\\]|\\.)*"|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (m) => (m[0] === '"' ? m : ''));
  return JSON.parse(limpo);
}

const AVISO = 'não desligue o strict; a D73 vale para components/inbox e components/connect';
const app = lerJsonc('../tsconfig.app.json').compilerOptions;
const include = lerJsonc('../tsconfig.app.json').include;

test('tsconfig.app.json tem strict: true escrito', () => {
  assert.equal(app.strict, true, `tsconfig.app.json: strict deve ser true. ${AVISO}`);
});

test('include cobre src (components/inbox entra junto)', () => {
  assert.ok(include.includes('src'), `tsconfig.app.json: include deve ter "src". ${AVISO}`);
});

test('nenhuma opção do strict está desligada', () => {
  for (const op of ['strict', 'noImplicitAny', 'strictNullChecks', 'strictFunctionTypes', 'strictBindCallApply',
    'strictPropertyInitialization', 'noImplicitThis', 'alwaysStrict', 'useUnknownInCatchVariables']) {
    assert.notEqual(app[op], false, `tsconfig.app.json: ${op} está false. ${AVISO}`);
  }
});

// Pasta nova de verdade (ex.: components/automations) entra no files na tarefa que a cria (plano L674).
test('oxlint: pastas novas sem any (override com as duas regras em error)', () => {
  const msg = 'pasta nova sem any: não tire a regra; a D73 vale para components/inbox e components/connect';
  const ov = lerJsonc('../.oxlintrc.json').overrides;
  assert.ok(Array.isArray(ov) && ov.length > 0, `.oxlintrc.json sem overrides. ${msg}`);
  const alvo = ov.find((o) => o.files?.includes('src/components/inbox/**') && o.files?.includes('src/components/connect/**'));
  assert.ok(alvo, `.oxlintrc.json: falta inbox ou connect em files. ${msg}`);
  for (const r of ['typescript/no-explicit-any', 'typescript/ban-ts-comment']) {
    assert.equal(alvo.rules?.[r], 'error', `.oxlintrc.json: ${r} deve ser error. ${msg}`);
  }
});
