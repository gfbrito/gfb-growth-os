// Testes do job falha-antes (rodar: node --test scripts/ci/falha-antes.test.mjs)
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classificarSaida, testesDoPr, veredito } from './falha-antes.mjs';

const SCRIPT = fileURLToPath(new URL('./falha-antes.mjs', import.meta.url));

// Trechos reais da saída do node --test.
const ASSERCAO = "not ok 1 - soma\n  error: |-\n    Expected values to be strictly equal:\n  code: 'ERR_ASSERTION'\n  name: 'AssertionError'\n";
const IMPORT = "Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/r/scripts/soma.mjs' imported from /r/scripts/soma.test.mjs\n  code: 'ERR_MODULE_NOT_FOUND'\n";
const OUTRO = "TypeError: soma is not a function\n";

test('testes do PR: backend e frontend *.test.ts em src, scripts *.test.mjs', () => {
  assert.deepEqual(testesDoPr([
    'backend/src/a/x.test.ts', 'backend/src/a/x.ts', 'frontend/src/b.test.ts', 'scripts/ci/c.test.mjs',
    'scripts/d.mjs', 'backend/test/e.test.ts', 'docs/f.md',
  ]), ['backend/src/a/x.test.ts', 'frontend/src/b.test.ts', 'scripts/ci/c.test.mjs']);
});

test('classifica a saída de um teste', () => {
  assert.equal(classificarSaida(0, 'ok 1 - soma\n'), 'verde');
  assert.equal(classificarSaida(1, ASSERCAO), 'assercao');
  assert.equal(classificarSaida(1, IMPORT), 'import');
  assert.equal(classificarSaida(1, OUTRO), 'outro');
});

test('veredito: um vermelho por asserção basta', () => {
  assert.equal(veredito([{ arquivo: 'a', tipo: 'verde' }, { arquivo: 'b', tipo: 'assercao' }]).estado, 'OK');
  assert.equal(veredito([{ arquivo: 'a', tipo: 'import' }, { arquivo: 'b', tipo: 'assercao' }]).estado, 'OK');
});

test('veredito: tudo verde reprova; só import dá INCONCLUSIVO; nenhum teste reprova', () => {
  const verde = veredito([{ arquivo: 'a', tipo: 'verde' }]);
  assert.equal(verde.estado, 'REPROVA');
  assert.match(verde.mensagem, /o teste novo não falha sem a mudança/);
  assert.equal(veredito([{ arquivo: 'a', tipo: 'import' }, { arquivo: 'b', tipo: 'verde' }]).estado, 'INCONCLUSIVO');
  assert.equal(veredito([{ arquivo: 'a', tipo: 'outro' }]).estado, 'INCONCLUSIVO');
  assert.equal(veredito([]).estado, 'REPROVA');
});

// Repositório temporário: base com soma errada; o PR conserta e traz o teste.
const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };

function montar(arquivosDoPr, corpo = 'Tarefa: 0.7\n') {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'falha-antes-'));
  const git = (...a) => {
    const r = spawnSync('git', ['-C', repo, ...a], { encoding: 'utf8', env: ENV });
    assert.equal(r.status, 0, r.stderr);
  };
  const escrever = (arqs) => {
    for (const [f, t] of Object.entries(arqs)) {
      fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
      fs.writeFileSync(path.join(repo, f), t);
    }
    git('add', '-A');
  };
  git('init', '-q', '-b', 'main');
  escrever({ 'scripts/soma.mjs': 'export const soma = (a, b) => a - b;\n' });
  git('commit', '-q', '-m', 'base');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('checkout', '-q', '-b', 'feat/0.7--x');
  escrever(arquivosDoPr);
  git('commit', '-q', '-m', 'pr');
  const ev = `${repo}-ev.json`;
  fs.writeFileSync(ev, JSON.stringify({ pull_request: { title: '[0.7] x', body: corpo, head: { ref: 'feat/0.7--x' }, base: { ref: 'main' }, user: { login: 'gfb' } } }));
  return spawnSync(process.execPath, [SCRIPT], { cwd: repo, encoding: 'utf8', env: { ...ENV, GITHUB_EVENT_PATH: ev } });
}

const CONSERTO = 'export const soma = (a, b) => a + b;\n';
const TESTE = (corpo) => `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { soma } from './soma.mjs';\ntest('soma', () => { ${corpo} });\n`;

test('ponta a ponta: teste novo que falha sem a mudança dá OK', () => {
  const r = montar({ 'scripts/soma.mjs': CONSERTO, 'scripts/soma.test.mjs': TESTE('assert.equal(soma(1, 2), 3);') });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /FALHA-ANTES OK/);
});

test('ponta a ponta: teste que passa nos dois lados reprova', () => {
  const r = montar({ 'scripts/soma.mjs': CONSERTO, 'scripts/soma.test.mjs': TESTE("assert.equal(typeof soma, 'function');") });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /o teste novo não falha sem a mudança/);
});

test('ponta a ponta: módulo novo apagado na volta dá INCONCLUSIVO e reprova', () => {
  const r = montar({ 'scripts/novo.mjs': CONSERTO, 'scripts/novo.test.mjs': TESTE('assert.equal(soma(1, 2), 3);').replace('./soma.mjs', './novo.mjs') });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /INCONCLUSIVO/);
});

test('ponta a ponta: sem teste novo reprova; com Falha-antes: isento passa sem rodar', () => {
  const sem = montar({ 'scripts/soma.mjs': CONSERTO });
  assert.equal(sem.status, 1, sem.stdout + sem.stderr);
  assert.match(sem.stdout, /sem teste novo/);
  const isento = montar({ 'scripts/soma.mjs': CONSERTO }, 'Tarefa: 0.7\nFalha-antes: isento só refatoração\n');
  assert.equal(isento.status, 0, isento.stdout + isento.stderr);
  assert.match(isento.stdout, /isento/);
});
