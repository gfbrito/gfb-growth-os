// Testes do job rastreio (rodar: node --test scripts/ci/rastreio.test.mjs)
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { conferirRastreio, lerRegex, slugDoId } from './rastreio.mjs';

const SCRIPT = fileURLToPath(new URL('./rastreio.mjs', import.meta.url));
const regex = lerRegex();

function pr(titulo, head, corpo, autor = 'gfb') {
  const id = titulo.match(/^\[([^\]]+)\]/)?.[1];
  return { titulo, head, base: 'main', autor, corpo: corpo ?? `Tarefa: ${id}\n` };
}
const erros = (p) => conferirRastreio(p, regex).erros;

test('slug-do-id: minúsculas e / vira _, o ponto fica', () => {
  assert.equal(slugDoId('0.6/b'), '0.6_b');
  assert.equal(slugDoId('IG.3a'), 'ig.3a');
});

test('casos que passam', () => {
  assert.deepEqual(erros(pr('[IG.3a] motor', 'feat/ig.3a--motor')), []);
  assert.deepEqual(erros(pr('[0.6/b] agendador', 'feat/0.6_b--agendador')), []);
  assert.deepEqual(erros(pr('[1.5-meta] parser', 'feat/1.5-meta--parser')), []);
  assert.deepEqual(erros(pr('[HF.1] conserta', 'hotfix/hf.1--x', 'Tarefa: HF.1\nOrigem: alerta 12\n')), []);
  assert.deepEqual(erros(pr('[REV.2] desfaz', 'revert/rev.2--x', 'Tarefa: REV.2\nOrigem: 0.7\n')), []);
  assert.deepEqual(erros(pr('[0.24-b] jobs de PR', 'feat/0.24-b--jobs-de-pr')), []);
});

test('id reservado sem Origem reprova (Origem comentada não conta)', () => {
  assert.match(erros(pr('[HF.1] conserta', 'hotfix/hf.1--x', 'Tarefa: HF.1\n'))[0], /Origem:/);
  assert.match(erros(pr('[HF.1] conserta', 'hotfix/hf.1--x', 'Tarefa: HF.1\n<!-- Origem: x -->\n'))[0], /Origem:/);
});

test('branch com id diferente do título reprova', () => {
  assert.match(erros(pr('[0.6/b] agendador', 'feat/0.6_a--x')).join('\n'), /não bate/);
});

test('branch com um hífen só reprova', () => {
  assert.match(erros(pr('[0.6/b] agendador', 'feat/0.6_b-agendador')).join('\n'), /branch fora do padrão/);
});

test('título sem colchete reprova', () => {
  assert.match(erros(pr('agendador', 'feat/0.6_b--agendador', 'Tarefa: 0.6/b\n')).join('\n'), /título fora do padrão/);
});

test('corpo sem Tarefa, ou com outro id, reprova', () => {
  assert.match(erros(pr('[0.7] x', 'feat/0.7--x', 'nada')).join('\n'), /Tarefa: 0\.7/);
  assert.match(erros(pr('[0.7] x', 'feat/0.7--x', 'Tarefa: 0.8')).join('\n'), /Tarefa: 0\.7/);
});

test('Dependabot em dependabot/** passa sem título nem corpo; outro autor no mesmo branch reprova', () => {
  const bot = { titulo: 'Bump x from 1 to 2', head: 'dependabot/npm_and_yarn/backend/x-2', base: 'main', autor: 'dependabot[bot]', corpo: '' };
  assert.deepEqual(erros(bot), []);
  assert.ok(erros({ ...bot, autor: 'alguem' }).length > 0);
});

test('CLI com evento falso desta tarefa: código 0; com branch errado: código 1', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rastreio-'));
  const rodar = (head) => {
    const ev = path.join(dir, `${head.replace(/\W/g, '_')}.json`);
    fs.writeFileSync(ev, JSON.stringify({ pull_request: {
      title: '[0.24-b] Jobs de PR rastreio, check-lane e falha-antes', body: 'Tarefa: 0.24-b\n',
      head: { ref: head }, base: { ref: 'main' }, user: { login: 'gfb' } } }));
    return spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8', env: { ...process.env, GITHUB_EVENT_PATH: ev } });
  };
  const ok = rodar('feat/0.24-b--jobs-de-pr');
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /RASTREIO OK/);
  const ruim = rodar('feat/0.24-a--jobs-de-pr');
  assert.equal(ruim.status, 1, ruim.stdout);
});
