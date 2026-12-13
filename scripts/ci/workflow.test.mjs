// Confere o ci.yml e o package.json do frontend lendo o texto (rodar: node --test scripts/ci/workflow.test.mjs)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ci = readFileSync(join(raiz, '.github/workflows/ci.yml'), 'utf8');
const pkg = JSON.parse(readFileSync(join(raiz, 'frontend/package.json'), 'utf8'));

// Texto do job: da linha "  nome:" até o próximo job (ou o fim).
function job(nome) {
  const m = ci.match(new RegExp(`^  ${nome}:\\n([\\s\\S]*?)(?=^  [a-z][\\w-]*:\\n|(?![\\s\\S]))`, 'm'));
  assert.ok(m, `ci.yml não tem o job "${nome}"`);
  return m[1];
}

test('push em qualquer branch e pull_request', () => {
  assert.match(ci, /^on:\n\s+push:\n\s+branches: \[\s*["']\*\*["']\s*\]/m, `o gatilho de push deve ser branches: ["**"]`);
  assert.match(ci, /^\s+pull_request:/m, 'falta o gatilho pull_request');
  assert.match(ci, /cancel-in-progress: true/, 'falta o concurrency com cancel-in-progress');
});

test('job backend roda com NODE_ENV: test', () => {
  assert.match(job('backend'), /^\s+NODE_ENV: test$/m, 'falta NODE_ENV: test no env do job backend');
});

test('job backend-db: Postgres 16, migrate deploy antes do test:db', () => {
  const j = job('backend-db');
  assert.match(j, /^\s+image: postgres:16$/m, 'o serviço postgres deve usar postgres:16');
  assert.match(j, /POSTGRES_DB: growthos_test/, 'o banco do serviço deve ser growthos_test');
  assert.match(j, /pg_isready/, 'falta o health check pg_isready');
  assert.match(j, /^\s+NODE_ENV: test$/m, 'falta NODE_ENV: test');
  assert.match(j, /DATABASE_URL: postgresql:\/\/ci:ci@localhost:5432\/growthos_test/, 'DATABASE_URL deve apontar para growthos_test');
  const mig = j.indexOf('npx prisma migrate deploy');
  const db = j.indexOf('npm run test:db');
  assert.ok(mig > -1, 'falta prisma migrate deploy');
  assert.ok(db > mig, 'npm run test:db deve vir depois do migrate deploy');
  assert.match(j, /SHOW server_version/, 'falta imprimir a versão do Postgres');
  assert.doesNotMatch(job('backend'), /test:db/, 'o job backend não roda test:db');
});

test('job frontend roda npm test sem travar e o build continua obrigatório', () => {
  const f = job('frontend');
  assert.match(f, /- run: npm run build\n/, 'falta npm run build no job frontend');
  assert.match(f, /- run: npm test\n\s+continue-on-error: true/, 'falta o passo npm test com continue-on-error no job frontend');
  assert.match(f, /- run: npm run lint\n\s+continue-on-error: true/, 'falta o passo npm run lint com continue-on-error no job frontend');
});

test('frontend/package.json tem o script test', () => {
  assert.ok(pkg.scripts?.test, 'falta o script "test" em frontend/package.json');
  assert.match(pkg.scripts.test, /node --test/, 'o script test deve usar node --test');
  assert.doesNotMatch(pkg.scripts.test, /tsx/, 'o script test não deve depender do tsx');
});

test('job scripts roda os testes dos scripts e o shellcheck', () => {
  const s = job('scripts');
  assert.match(s, /find scripts -name '\*\.test\.mjs'/, "falta o find scripts -name '*.test.mjs' no job scripts");
  assert.match(s, /shellcheck scripts\/\*\.sh\n\s+continue-on-error: true/, 'falta o shellcheck com continue-on-error no job scripts');
});

test('todos os jobs com Node 22', () => {
  const versoes = [...ci.matchAll(/node-version: (\S+)/g)].map((m) => m[1]);
  assert.ok(versoes.length >= 3, 'esperava node-version em backend, frontend e scripts');
  assert.ok(versoes.every((v) => v === '22'), `node-version deve ser 22 em todos, achei: ${versoes.join(', ')}`);
});

test('jobs de PR: rastreio, check-lane e falha-antes só em pull_request, com histórico inteiro', () => {
  for (const nome of ['rastreio', 'check-lane', 'falha-antes']) {
    const j = job(nome);
    assert.match(j, /^ {4}if: github\.event_name == 'pull_request'$/m, `falta o if de pull_request no job ${nome}`);
    assert.match(j, /fetch-depth: 0/, `falta fetch-depth: 0 no job ${nome}`);
    assert.match(j, new RegExp(`scripts/ci/${nome}\\.mjs`), `o job ${nome} deve rodar scripts/ci/${nome}.mjs`);
  }
  assert.match(ci, /^permissions:\n {2}contents: read$/m, 'permissions deve continuar contents: read');
});

test('falha-antes instala o backend e só instala o frontend se o PR tiver teste dele', () => {
  const j = job('falha-antes');
  assert.match(j, /npm ci --prefix backend/, 'falta o npm ci do backend no falha-antes');
  assert.match(j, /prisma generate/, 'falta o prisma generate no falha-antes');
  assert.match(j, /if: steps\.[\w-]+\.outputs\.frontend == '1'\n\s+run: npm ci --prefix frontend/, 'o npm ci do frontend deve depender de ter teste do frontend');
});
