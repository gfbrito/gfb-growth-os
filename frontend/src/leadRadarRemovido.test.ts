// @ts-nocheck — teste node:test (rodar: node --test src/leadRadarRemovido.test.ts)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = fileURLToPath(new URL('.', import.meta.url));
const SELF = 'src/leadRadarRemovido.test.ts';

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  );
}
const rel = (f) => 'src/' + relative(SRC, f).split(sep).join('/');

test('nenhum arquivo de src cita LeadRadar', () => {
  const achados = walk(SRC)
    .filter((f) => rel(f) !== SELF)
    .filter((f) => f.endsWith('.ts') || f.endsWith('.tsx') || f.endsWith('.css'))
    .filter((f) => /leadradar/i.test(f) || /leadradar/i.test(readFileSync(f, 'utf8')))
    .map(rel);
  assert.deepEqual(achados, []);
});

test("a sub-aba 'radar' não existe em App.tsx nem em types/crm.ts", () => {
  for (const f of ['App.tsx', 'types/crm.ts']) {
    assert.ok(!/'radar'/.test(readFileSync(join(SRC, f), 'utf8')), f);
  }
});
