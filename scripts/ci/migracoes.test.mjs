// Testes da checagem de pastas de migração (rodar: node --test scripts/ci/migracoes.test.mjs)
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { conferirPastas, filtrarDiff, idf, lerManual, lerPastas, pastasNaBase } from './migracoes.mjs';

const SCRIPT = fileURLToPath(new URL('./migracoes.mjs', import.meta.url));
const RAIZ = path.join(path.dirname(SCRIPT), '..', '..');
const MIGRACOES = path.join(RAIZ, 'backend/prisma/migrations');
const MANUAL = path.join(RAIZ, 'docs/SQL_MANUAL.md');

const BASE = ['20261111175626_init', '20261122180000_web_push', 'migration_lock.toml'];
const texto = (r) => r.erros.join('\n');

// Diretório falso com uma subpasta por nome (e o migration_lock.toml como arquivo).
function montar(nomes) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-'));
  for (const n of nomes) {
    if (n === 'migration_lock.toml') fs.writeFileSync(path.join(dir, n), 'provider = "postgresql"\n');
    else fs.mkdirSync(path.join(dir, n));
  }
  return dir;
}

test('idf: minúsculas, / . e - viram _', () => {
  assert.equal(idf('IG.2'), 'ig_2');
  assert.equal(idf('0.6/b'), '0_6_b');
  assert.equal(idf('1.5-meta'), '1_5_meta');
  assert.equal(idf('P3'), 'p3');
});

test('as pastas de verdade do worktree passam', () => {
  const nomes = lerPastas(MIGRACOES);
  assert.ok(nomes.length >= 37, `esperava 36 pastas e o lock, achei ${nomes.length}`);
  assert.deepEqual(conferirPastas(nomes).erros, []);
});

test('duas pastas com a mesma data reprovam', () => {
  const r = conferirPastas(lerPastas(montar([...BASE, '20261201000000_a', '20261201000000_b'])));
  assert.match(texto(r), /mesma data 20261201000000: 20261201000000_a, 20261201000000_b/);
});

test('nome fora do padrão reprova', () => {
  for (const ruim of ['20261201000000_Com_Maiuscula', '2026120100000_curta', '20261201000000-hifen', '20261201000000_', 'leia-me.md']) {
    const r = conferirPastas([...BASE, ruim]);
    assert.match(texto(r), new RegExp(`fora do padrão.*: ${ruim.replace('.', '\\.')}$`, 'm'), ruim);
  }
});

test('pasta nova com data menor ou igual à última da base reprova', () => {
  const menor = conferirPastas([...BASE, '20261120000000_p3_x'], { base: BASE });
  assert.match(texto(menor), /20261120000000_p3_x: data menor ou igual à última da base \(20261122180000\)/);
  const igual = conferirPastas([...BASE, '20261122180000_p3_x'], { base: BASE });
  assert.match(texto(igual), /data menor ou igual/);
  assert.deepEqual(conferirPastas([...BASE, '20261201000000_p3_x'], { base: BASE }).erros, []);
});

test('pasta nova sem o idf do id reprova; pasta antiga sem idf não', () => {
  const sem = conferirPastas([...BASE, '20261201000000_channel_accounts'], { base: BASE, id: 'IG.2' });
  assert.match(texto(sem), /20261201000000_channel_accounts: falta o id no nome \(esperado 20261201000000_ig_2_<descrição>\)/);
  const com = conferirPastas([...BASE, '20261201000000_ig_2_channel_accounts'], { base: BASE, id: 'IG.2' });
  assert.deepEqual(com.erros, []);
  // ig_20 não é ig_2
  assert.match(texto(conferirPastas([...BASE, '20261201000000_ig_20_x'], { base: BASE, id: 'IG.2' })), /falta o id/);
});

test('CLI: pastas de verdade passam, diretório ruim sai com código 1', () => {
  const ok = spawnSync(process.execPath, [SCRIPT, MIGRACOES], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /MIGRACOES OK/);
  const ruim = spawnSync(process.execPath, [SCRIPT, montar(['20261201000000_a', '20261201000000_b'])], { encoding: 'utf8' });
  assert.equal(ruim.status, 1);
  assert.match(ruim.stdout, /^REPROVA: .*mesma data/m);
});

test('pastasNaBase lê a pasta de um commit pelo git', () => {
  const nomes = pastasNaBase('HEAD', 'backend/prisma/migrations', RAIZ);
  assert.ok(nomes.includes('20261122180000_web_push'));
  assert.ok(nomes.includes('migration_lock.toml'));
});

test('SQL_MANUAL.md: versão 16 e os objetos das migrações atuais', () => {
  const m = lerManual(fs.readFileSync(MANUAL, 'utf8'));
  assert.equal(m.versao, 16);
  const nomes = m.objetos.map((o) => o.nome);
  for (const n of ['tasks_one_open_per_series_uq', 'tasks_one_open_system_per_ref_uq', 'tasks_status_chk',
    'tasks_due_date_fmt_chk', 'tasks_checklists_array_chk', 'tasks_attachments_array_chk',
    'client_routine_subscriptions_schedule_overrides_obj_chk']) {
    assert.ok(nomes.includes(n), `falta ${n} no SQL_MANUAL.md`);
  }
  for (const o of m.objetos) {
    assert.ok(fs.existsSync(path.join(MIGRACOES, o.migracao)), `${o.nome}: pasta ${o.migracao} não existe`);
    assert.match(o.tipo, /^(índice único parcial|índice parcial|CHECK|gatilho)$/, o.nome);
  }
});

test('filtrarDiff desconta comentários e linhas que citam objeto do manual', () => {
  const objetos = [{ nome: 'tasks_one_open_per_series_uq' }];
  assert.deepEqual(filtrarDiff('-- This is an empty migration.\n', objetos), []);
  const sql = '-- DropIndex\nDROP INDEX "tasks_one_open_per_series_uq";\n\n-- AlterTable\nALTER TABLE "x" ADD COLUMN "y" TEXT;\n';
  assert.deepEqual(filtrarDiff(sql, objetos), ['ALTER TABLE "x" ADD COLUMN "y" TEXT;']);
  // nome que só começa igual não é desconto
  assert.deepEqual(filtrarDiff('DROP INDEX "tasks_one_open_per_series_uq_v2";', objetos), ['DROP INDEX "tasks_one_open_per_series_uq_v2";']);
});

test('CLI filtrar-diff: sobra sai com código 1', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diff-'));
  const limpo = path.join(dir, 'limpo.sql');
  const sujo = path.join(dir, 'sujo.sql');
  fs.writeFileSync(limpo, '-- DropIndex\nDROP INDEX "tasks_one_open_system_per_ref_uq";\n');
  fs.writeFileSync(sujo, 'ALTER TABLE "x" DROP COLUMN "y";\n');
  const ok = spawnSync(process.execPath, [SCRIPT, 'filtrar-diff', limpo, MANUAL], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  const ruim = spawnSync(process.execPath, [SCRIPT, 'filtrar-diff', sujo, MANUAL], { encoding: 'utf8' });
  assert.equal(ruim.status, 1);
  assert.match(ruim.stdout, /ALTER TABLE "x" DROP COLUMN "y";/);
});
