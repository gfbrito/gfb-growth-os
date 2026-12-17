import crypto from 'node:crypto';
import { expect, request as playwrightRequest, test } from '@playwright/test';
import { getE2eCredentials } from './seed.mjs';

test('cria, simula, liga e desliga uma automação', async ({ page, baseURL }, testInfo) => {
  const { email, password } = getE2eCredentials();
  const sufixo = `${testInfo.project.name}-${crypto.randomBytes(4).toString('hex')}`;
  const cliente = `Cliente automação ${sufixo}`;
  const nome = `Fluxo ${sufixo}`;
  const palavra = 'quero';
  const resposta = 'Olá! Aqui está sua resposta.';

  const api = await playwrightRequest.newContext({ baseURL });
  try {
    const login = await api.post('/api/auth/login', { data: { email, password } });
    expect(login.ok(), `Login de preparação: HTTP ${login.status()}`).toBeTruthy();
    const criacao = await api.post('/api/clients', {
      data: { name: cliente, status: 'ATIVO', segment: 'Teste E2E' },
    });
    expect(criacao.status(), 'Criação do cliente de teste').toBe(201);
  } finally {
    await api.dispose();
  }

  const erros: Error[] = [];
  page.on('pageerror', (erro) => erros.push(erro));
  await page.goto('/');
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Senha').fill(password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Clientes', exact: true })).toBeVisible();
  await page.getByPlaceholder('Buscar por nome, documento ou e-mail...').fill(cliente);
  await expect(page.getByText(cliente, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Abrir', exact: true }).click();

  if (testInfo.project.name === 'chromium-mobile') {
    await page.getByRole('button', { name: 'Abrir menu do cliente' }).click();
  }
  await page.getByRole('button', { name: /^AUTOMAÇÕES/ }).click();
  await expect(page.getByRole('heading', { name: 'Automações', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Nova automação' }).click();
  const formulario = page.getByRole('form', { name: 'Nova automação' });
  await formulario.getByLabel('Nome', { exact: true }).fill(nome);
  await formulario.getByLabel('Palavra que a pessoa comenta').fill(palavra);
  await formulario.getByLabel('Resposta no Direct').fill(resposta);
  await formulario.getByRole('button', { name: 'Salvar', exact: true }).click();

  const fluxo = page.getByRole('listitem').filter({ hasText: nome });
  await expect(fluxo.getByText('Desligado', { exact: true })).toBeVisible();
  await expect(fluxo.getByText(`Resposta: ${resposta}`, { exact: true })).toBeVisible();
  await expect(fluxo.getByRole('button', { name: 'Ligar', exact: true })).toBeDisabled();
  await fluxo.getByRole('button', { name: 'Simular', exact: true }).click();
  await expect(fluxo.getByRole('status')).toContainText('Simulação feita. Nada foi enviado ao Instagram.');
  await expect(fluxo.getByRole('status')).toContainText(resposta);
  await fluxo.getByRole('button', { name: 'Ligar', exact: true }).click();
  await expect(fluxo.getByText('Ligado', { exact: true })).toBeVisible();
  await fluxo.getByRole('button', { name: 'Desligar', exact: true }).click();
  const confirmacao = page.getByRole('dialog', { name: 'Desligar automação?' });
  await confirmacao.getByRole('button', { name: 'Desligar', exact: true }).click();
  await expect(fluxo.getByText('Desligado', { exact: true })).toBeVisible();
  expect(erros).toEqual([]);
});
