// @ts-nocheck — teste node:test (rodar: node --test src/config/tabs.test.ts)
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_ENABLED_TABS, parseEnabledTabs } from './tabs.ts';
import { ROTAS, abasVisiveis, abaDaUrl, urlDaAba } from '../routes.ts';

const OITO = ['dashboard', 'organic', 'traffic', 'tasks', 'reports', 'crm', 'whatsapp', 'media'];
const comTela = { ...ROTAS, automacoes: { tela: 'AutomationsPanel', historico: true } };

test('automacoes fica entre crm e whatsapp no default e na ordem', () => {
  assert.deepEqual(DEFAULT_ENABLED_TABS, ['dashboard', 'organic', 'traffic', 'tasks', 'reports', 'crm', 'automacoes', 'whatsapp', 'media']);
  assert.deepEqual(parseEnabledTabs('media,automacoes,crm'), ['crm', 'automacoes', 'media']);
});

test('sem tela, automacoes não aparece para ninguém', () => {
  assert.ok(!abasVisiveis(DEFAULT_ENABLED_TABS, null, ROTAS).includes('automacoes'));
  assert.ok(!abasVisiveis(DEFAULT_ENABLED_TABS, ['automacoes', ...OITO], ROTAS).includes('automacoes'));
  assert.equal(abaDaUrl('?aba=automacoes', abasVisiveis(DEFAULT_ENABLED_TABS, null, ROTAS), ROTAS), null);
});

test('com tela, aparece só com o módulo e não abre por URL sem ele', () => {
  assert.ok(abasVisiveis(DEFAULT_ENABLED_TABS, null, comTela).includes('automacoes'));
  const com = abasVisiveis(DEFAULT_ENABLED_TABS, ['crm', 'automacoes'], comTela);
  assert.deepEqual(com, ['crm', 'automacoes']);
  const sem = abasVisiveis(DEFAULT_ENABLED_TABS, ['crm'], comTela);
  assert.ok(!sem.includes('automacoes'));
  assert.equal(abaDaUrl('?aba=automacoes', com, comTela), 'automacoes');
  assert.equal(abaDaUrl('?aba=automacoes', sem, comTela), null);
});

test('só a aba de histórico grava ?aba= (Voltar volta à anterior)', () => {
  assert.equal(urlDaAba('automacoes', comTela), '?aba=automacoes');
  for (const aba of OITO) assert.equal(urlDaAba(aba, comTela), null);
  assert.equal(abaDaUrl('?aba=crm', OITO, comTela), null);
});

test('as 8 abas de hoje dão o mesmo resultado de antes', () => {
  assert.deepEqual(abasVisiveis(OITO, null, ROTAS), OITO);
  assert.deepEqual(abasVisiveis(OITO, ['tasks', 'crm', 'x'], ROTAS), ['tasks', 'crm']);
  assert.deepEqual(abasVisiveis(OITO, [], ROTAS), []);
});
