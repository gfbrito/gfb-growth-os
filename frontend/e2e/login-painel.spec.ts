import { expect, request as playwrightRequest, test } from '@playwright/test';
import { getE2eCredentials } from './seed.mjs';

test.describe('Jornada principal: login, painel e lista de clientes', () => {
  test('entra com usuário do seed, abre o painel e vê o cliente na lista principal', async ({
    page,
    baseURL,
  }, testInfo) => {
    const { email, password } = getE2eCredentials();
    const sufixo = `${testInfo.project.name}-${Date.now().toString(36)}`;
    const nomeCliente = `Cliente E2E ${sufixo}`;

    // Preparação por API num contexto isolado para manter a página do teste deslogada.
    const api = await playwrightRequest.newContext({ baseURL });
    try {
      const loginRes = await api.post('/api/auth/login', {
        data: { email, password },
      });
      expect(loginRes.ok(), `Falha no login de preparação via API (HTTP ${loginRes.status()})`).toBeTruthy();

      const createRes = await api.post('/api/clients', {
        data: {
          name: nomeCliente,
          status: 'ATIVO',
          segment: 'Teste E2E',
        },
      });
      expect(createRes.status(), 'Esperava 201 ao criar cliente de teste via API').toBe(201);
    } finally {
      await api.dispose();
    }

    const pageErrors: Error[] = [];
    page.on('pageerror', (err) => pageErrors.push(err));

    await page.goto('/');

    const campoEmail = page.getByLabel('E-mail');
    const campoSenha = page.getByLabel('Senha');
    const botaoEntrar = page.getByRole('button', { name: 'Entrar', exact: true });

    await expect(campoEmail).toBeVisible();
    await campoEmail.fill(email);
    await campoSenha.fill(password);
    await botaoEntrar.click();

    await expect(page.getByRole('navigation', { name: 'Seções da agência' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sair', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Clientes', exact: true })).toBeVisible();

    const campoBusca = page.getByPlaceholder('Buscar por nome, documento ou e-mail...');
    await expect(campoBusca).toBeVisible();
    await campoBusca.fill(nomeCliente);

    await expect(page.getByText(nomeCliente, { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Abrir', exact: true })).toBeVisible();
    expect(pageErrors).toEqual([]);
  });
});
