// Testes do job check-lane (rodar: node --test scripts/ci/check-lane.test.mjs)
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { blocoEscopo, conferirLane, globCasa } from './check-lane.mjs';

const SCRIPT = fileURLToPath(new URL('./check-lane.mjs', import.meta.url));
const F = '```';
const ESCOPO = `${F}escopo\nbackend/src/modules/x/*\ndocs/ARQUITETURA.md\n.github/workflows/ci.yml\n${F}\n`;
const PID = 'a'.repeat(40);

function lane(arquivos, corpo, { autor = 'gfb', head = 'feat/0.7--x', patchId = null } = {}) {
  return conferirLane({ pr: { titulo: '[0.7] x', corpo, head, base: 'main', autor }, arquivos, patchId });
}
const texto = (r) => r.erros.join('\n');

test('glob como o [[ == ]] do bash: * pega /, ? um caractere', () => {
  assert.equal(globCasa('backend/src/modules/x/*', 'backend/src/modules/x/a/b.ts'), true);
  assert.equal(globCasa('backend/src/modules/x/*', 'backend/src/modules/y/a.ts'), false);
  assert.equal(globCasa('docs/A?.md', 'docs/AB.md'), true);
  assert.equal(globCasa('docs/a.md', 'docs/a_md'), false);
  assert.equal(globCasa('scripts/ci/*.test.mjs', 'scripts/ci/rastreio.test.mjs'), true);
});

test('bloco escopo: um glob por linha; sem bloco dá null', () => {
  assert.deepEqual(blocoEscopo(`antes\n${ESCOPO}depois`), ['backend/src/modules/x/*', 'docs/ARQUITETURA.md', '.github/workflows/ci.yml']);
  assert.equal(blocoEscopo('sem bloco'), null);
});

test('tudo no escopo passa', () => {
  assert.deepEqual(lane(['backend/src/modules/x/a.ts', 'docs/ARQUITETURA.md'], ESCOPO).erros, []);
});

test('arquivo fora do escopo: FORA DA PISTA', () => {
  assert.match(texto(lane(['backend/src/modules/y/a.ts'], ESCOPO)), /^FORA DA PISTA: backend\/src\/modules\/y\/a\.ts$/m);
});

test('PR sem bloco escopo reprova pedindo o da ficha', () => {
  assert.match(texto(lane(['docs/ARQUITETURA.md'], 'Tarefa: 0.7')), /cole o bloco .*escopo da ficha/);
});

test('.claude reprova sempre, mesmo no escopo', () => {
  assert.match(texto(lane(['.claude/settings.json'], `${F}escopo\n*\n${F}`)), /REPROVA \(\.claude\)/);
});

test('protegido sem APROVADO reprova; com o patch-id certo passa; com outro patch-id ou id reprova', () => {
  const arq = ['.github/workflows/ci.yml', 'backend/prisma/schema.prisma'];
  const esc = `${F}escopo\n.github/*\nbackend/prisma/schema.prisma\n${F}\n`;
  assert.match(texto(lane(arq, esc, { patchId: PID })), /PROTEGIDO.*APROVADO 0\.7 a{40}/);
  assert.deepEqual(lane(arq, `${esc}APROVADO 0.7 ${PID}\n`, { patchId: PID }).erros, []);
  assert.ok(lane(arq, `${esc}APROVADO 0.7 ${'b'.repeat(40)}\n`, { patchId: PID }).erros.length > 0);
  assert.ok(lane(arq, `${esc}APROVADO 0.8 ${PID}\n`, { patchId: PID }).erros.length > 0);
  assert.ok(lane(arq, `${esc}<!-- APROVADO 0.7 ${PID} -->\n`, { patchId: PID }).erros.length > 0);
});

test('todos os protegidos da lista', () => {
  for (const f of ['scripts/deploy.sh', 'CLAUDE.md', 'backend/prisma/migrations/2026_x/migration.sql']) {
    assert.match(texto(lane([f], `${F}escopo\n*\n${F}`, { patchId: PID })), /PROTEGIDO/, f);
  }
});

test('Dependabot: só package.json e package-lock.json, sem bloco escopo', () => {
  const bot = { autor: 'dependabot[bot]', head: 'dependabot/npm_and_yarn/backend/x-2' };
  assert.deepEqual(lane(['backend/package.json', 'backend/package-lock.json'], '', bot).erros, []);
  assert.match(texto(lane(['backend/src/a.ts'], '', bot)), /backend\/src\/a\.ts/);
});

test('CLI em repositório temporário: calcula o patch-id do diff dos protegidos e confere o APROVADO', () => {
  const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'check-lane-'));
  const git = (...a) => {
    const r = spawnSync('git', ['-C', repo, ...a], { encoding: 'utf8', env: ENV });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  const escrever = (f, t) => { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), t); };
  git('init', '-q', '-b', 'main');
  escrever('.github/workflows/ci.yml', 'name: CI\n');
  git('add', '-A'); git('commit', '-q', '-m', 'base');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('checkout', '-q', '-b', 'feat/0.7--x');
  escrever('.github/workflows/ci.yml', 'name: CI novo\n');
  escrever('docs/a.md', 'a\n');
  git('add', '-A'); git('commit', '-q', '-m', 'mudanca');
  const pid = spawnSync('bash', ['-c', 'git diff origin/main...HEAD -- .github | git patch-id --stable'], { cwd: repo, encoding: 'utf8', env: ENV }).stdout.split(' ')[0];
  assert.match(pid, /^[0-9a-f]{40}$/);
  const rodar = (corpo) => {
    const ev = path.join(repo, '..', `${path.basename(repo)}-ev.json`);
    fs.writeFileSync(ev, JSON.stringify({ pull_request: { title: '[0.7] x', body: corpo, head: { ref: 'feat/0.7--x' }, base: { ref: 'main' }, user: { login: 'gfb' } } }));
    return spawnSync(process.execPath, [SCRIPT], { cwd: repo, encoding: 'utf8', env: { ...ENV, GITHUB_EVENT_PATH: ev } });
  };
  const esc = `${F}escopo\n.github/*\ndocs/*\n${F}\n`;
  const sem = rodar(esc);
  assert.equal(sem.status, 1, sem.stdout + sem.stderr);
  assert.ok(sem.stdout.includes(`APROVADO 0.7 ${pid}`), sem.stdout);
  const com = rodar(`${esc}APROVADO 0.7 ${pid}\n`);
  assert.equal(com.status, 0, com.stdout + com.stderr);
  assert.match(com.stdout, /LANE OK/);
});
