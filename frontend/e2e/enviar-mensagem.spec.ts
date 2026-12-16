import crypto from 'node:crypto';
import { expect, test } from '@playwright/test';
import {
  E2E_WHATSAPP_GATEWAY,
  getE2eCredentials,
  inspectE2eChatOutbox,
  seedE2eChatClient,
} from './seed.mjs';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

test.describe('Jornada principal: login, caixa de entrada e envio na fila', () => {
  test('entra, abre o chat de cliente semeado, envia mensagem e confirma que fica na fila sem sair para fora', async ({
    page,
  }, testInfo) => {
    test.fixme(
      testInfo.project.name === 'chromium-mobile',
      'ChatTab.tsx ainda usa grade fixa de 3 colunas com overflow: hidden; o fluxo em 360 px entra na tarefa 3.1b.',
    );

    const { email, password } = getE2eCredentials();
    const sufixo = `dsk-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const cenario = seedE2eChatClient({ suffix: sufixo });
    expect(cenario.chipPhone).toBeTruthy();
    expect(cenario.contactPhone).toBeTruthy();
    expect(cenario.chipPhone).not.toBe(cenario.contactPhone);
    const textoMensagem = `Mensagem E2E na fila ${sufixo}`;

    const pageErrors: Error[] = [];
    page.on('pageerror', (err) => pageErrors.push(err));

    const externalApiRequests: string[] = [];
    page.on('request', (req) => {
      const tipo = req.resourceType();
      if (tipo !== 'fetch' && tipo !== 'xhr') return;
      try {
        const { hostname } = new URL(req.url());
        if (!LOCAL_HOSTS.has(hostname)) {
          externalApiRequests.push(req.url());
        }
      } catch {
        // Ignora URLs relativas ou especiais que não sejam HTTP(S).
      }
    });

    await page.goto('/');

    // 1. Login com o usuário OWNER semeado
    const campoEmail = page.getByLabel('E-mail');
    const campoSenha = page.getByLabel('Senha');
    const botaoEntrar = page.getByRole('button', { name: 'Entrar', exact: true });

    await expect(campoEmail).toBeVisible();
    await campoEmail.fill(email);
    await campoSenha.fill(password);
    await botaoEntrar.click();

    await expect(page.getByRole('navigation', { name: 'Seções da agência' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Clientes', exact: true })).toBeVisible();

    // 2. Localizar o cliente semeado e abrir o portal
    const campoBusca = page.getByPlaceholder('Buscar por nome, documento ou e-mail...');
    await expect(campoBusca).toBeVisible();
    await campoBusca.fill(cenario.clientName);

    await expect(page.getByText(cenario.clientName, { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Abrir', exact: true }).click();

    // 3. Abrir a caixa de entrada (WhatsApp -> Chat WhatsApp (Inbox))
    const menuCliente = page.getByRole('complementary', { name: 'Menu do cliente' });
    await expect(menuCliente).toBeVisible();
    await menuCliente.getByRole('button', { name: /^WHATSAPP/i }).click();

    const submenuWhatsapp = menuCliente.getByRole('region', { name: 'Submenu do WhatsApp' });
    await expect(submenuWhatsapp).toBeVisible();
    await submenuWhatsapp.getByRole('button', { name: 'Chat WhatsApp (Inbox)', exact: true }).click();

    await expect(
      page.getByRole('heading', { name: 'Inbox WhatsApp & Atendimento em Tempo Real', exact: true }),
    ).toBeVisible();

    // Confirma na tela que o freio global (WHATSAPP_SENDS_DISABLED=1) está ativo
    const bannerFreio = page.getByRole('status').filter({
      hasText: 'Envios de WhatsApp desligados para todos os clientes (freio global).',
    });
    await expect(bannerFreio).toBeVisible();

    // 4. Selecionar a conversa semeada e conferir a mensagem recebida inicial
    const itemConversa = page.getByRole('button', { name: new RegExp(cenario.contactName) });
    await expect(itemConversa).toBeVisible();
    await itemConversa.click();

    const campoMensagem = page.getByPlaceholder('Digite uma mensagem com SendGate Anti-Ban...');
    await expect(campoMensagem).toBeVisible();

    const colunaChat = page
      .getByRole('main')
      .locator('div')
      .filter({ has: page.getByRole('button', { name: /Sugestão de Resposta/i }) })
      .filter({ has: campoMensagem })
      .last();

    await expect(colunaChat.getByText(cenario.initialMessageText, { exact: true })).toBeVisible();

    // 5. Enviar a mensagem e aguardar a resposta da API de fila (HTTP 202)
    await campoMensagem.fill(textoMensagem);
    const respostaEnvioPromise = page.waitForResponse(
      (res) => new URL(res.url()).pathname === '/api/whatsapp/chats/send' && res.request().method() === 'POST',
    );
    await campoMensagem.press('Enter');
    const respostaEnvio = await respostaEnvioPromise;

    expect(respostaEnvio.status(), 'Esperava HTTP 202 ao enfileirar a mensagem').toBe(202);
    const payloadEnvio = (await respostaEnvio.json()) as {
      success?: boolean;
      message?: {
        id?: string;
        sender?: string;
        text?: string;
        status?: string;
        statusReason?: string | null;
      };
    };

    const messageId = payloadEnvio.message?.id;
    expect(payloadEnvio.success).toBe(true);
    expect(messageId).toBeTruthy();
    if (!messageId) throw new Error('Resposta de /api/whatsapp/chats/send sem message.id');
    expect(payloadEnvio.message?.sender).toBe('AGENT');
    expect(payloadEnvio.message?.text).toBe(textoMensagem);
    expect(payloadEnvio.message?.status).toBe('QUEUED');
    expect(payloadEnvio.message?.statusReason).toBe('envios de WhatsApp desligados no momento');

    // 6. Conferir na conversa que a mensagem aparece com status de fila e nunca como "Enviada"
    await expect(campoMensagem).toHaveValue('');
    await expect(colunaChat.getByText(textoMensagem, { exact: true })).toBeVisible();
    await expect(colunaChat.getByText('· Na fila de envio', { exact: true })).toBeVisible();
    await expect(colunaChat.getByText('envios de WhatsApp desligados no momento', { exact: true })).toBeVisible();
    await expect(colunaChat.getByLabel('Enviada')).toHaveCount(0);
    await expect(itemConversa).toContainText(textoMensagem);

    // 7. Conferir na API e no banco _test que o freio segurou a mensagem e nada foi enviado para fora
    const statusRes = await page.request.get(`/api/whatsapp/status?clientId=${encodeURIComponent(cenario.clientId)}`);
    expect(statusRes.ok(), `Falha ao consultar /api/whatsapp/status (HTTP ${statusRes.status()})`).toBeTruthy();
    const statusBody = (await statusRes.json()) as {
      gatewayConfigured?: boolean;
      globalDisabled?: boolean;
      clientPaused?: boolean;
    };
    expect(statusBody.gatewayConfigured).toBe(true);
    expect(statusBody.globalDisabled).toBe(true);
    expect(statusBody.clientPaused).toBe(false);

    const historicoRes = await page.request.get(
      `/api/whatsapp/chats/${encodeURIComponent(cenario.conversationId)}/messages`,
    );
    expect(historicoRes.ok(), `Falha ao consultar histórico da conversa (HTTP ${historicoRes.status()})`).toBeTruthy();
    const historicoBody = (await historicoRes.json()) as {
      messages?: Array<{ id?: string; text?: string; status?: string; statusReason?: string | null }>;
    };
    const mensagemSalva = (historicoBody.messages ?? []).find((m) => m.id === messageId);
    expect(mensagemSalva).toBeDefined();
    expect(mensagemSalva?.text).toBe(textoMensagem);
    expect(mensagemSalva?.status).toBe('QUEUED');
    expect(mensagemSalva?.statusReason).toBe('envios de WhatsApp desligados no momento');

    const estadoBanco = inspectE2eChatOutbox({
      clientId: cenario.clientId,
      messageId,
    });
    expect(estadoBanco.gateway?.provider).toBe(E2E_WHATSAPP_GATEWAY.provider);
    expect(estadoBanco.gateway?.url).toBe(E2E_WHATSAPP_GATEWAY.url);
    expect(estadoBanco.chatMessage?.status).toBe('QUEUED');
    expect(estadoBanco.chatMessage?.statusReason).toBe('envios de WhatsApp desligados no momento');
    expect(estadoBanco.chatMessage?.outboxId).toBeTruthy();
    expect(estadoBanco.outbox?.id).toBe(estadoBanco.chatMessage?.outboxId);
    expect(estadoBanco.outbox?.status).toBe('PENDING');
    expect(estadoBanco.outbox?.sourceType).toBe('CHAT');
    expect(estadoBanco.outbox?.instanceKey).toBe(cenario.chipKey);
    expect(estadoBanco.outbox?.recipient).toBe(cenario.contactPhone.replace(/\D/g, ''));
    expect(estadoBanco.outbox?.recipient).not.toBe(cenario.chipPhone.replace(/\D/g, ''));
    expect(estadoBanco.outbox?.text).toBe(textoMensagem);
    expect(estadoBanco.outbox?.attempts).toBe(0);
    expect(estadoBanco.outbox?.sentAt).toBeNull();
    expect(estadoBanco.outbox?.providerMessageId).toBeNull();
    expect(estadoBanco.sentCountForClient).toBe(0);

    expect(externalApiRequests).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
