import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOSTS_PERMITIDOS = ['localhost', '127.0.0.1', 'postgres'];
const E2E_JSON_PREFIX = 'E2E_JSON:';

export const E2E_DEFAULTS = {
  email: 'e2e-owner@teste.local',
  // Valor fixo e sem segredo, usado apenas contra banco *_test local ou do CI.
  password: 'teste-e2e-0000',
  name: 'Usuario E2E',
  orgName: 'Organizacao E2E',
  orgSlug: 'e2e-org',
};

export const E2E_WHATSAPP_GATEWAY = {
  provider: 'evogo',
  // Loopback sem serviço (porta 1): mesmo sem freio, nunca alcança provedor externo.
  url: 'http://127.0.0.1:1',
  token: 'test-token-e2e-sem-envio',
};

/** Mesma guarda de backend/src/test/dbGuard.ts: só roda em banco *_test local ou do CI. */
export function assertTestDatabase(url) {
  if (!url) {
    throw new Error('DATABASE_URL vazia: o seed E2E exige um banco cujo nome termine em _test.');
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('DATABASE_URL inválida: não foi possível ler o endereço do banco.');
  }
  const banco = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!banco.endsWith('_test')) {
    throw new Error(`Banco "${banco}" não termina em _test. O seed E2E não roda fora de banco de teste.`);
  }
  if (!HOSTS_PERMITIDOS.includes(parsed.hostname)) {
    throw new Error(
      `Host "${parsed.hostname}" não é local nem de CI (${HOSTS_PERMITIDOS.join(', ')}). O seed E2E foi abortado.`,
    );
  }
}

export function getE2eCredentials(env = process.env) {
  const email = (env.E2E_USER_EMAIL || E2E_DEFAULTS.email).toLowerCase().trim();
  const password = env.E2E_USER_PASSWORD || E2E_DEFAULTS.password;
  const name = (env.E2E_USER_NAME || E2E_DEFAULTS.name).trim();
  if (password.length < 10) {
    throw new Error('E2E_USER_PASSWORD precisa ter pelo menos 10 caracteres.');
  }
  return { email, password, name };
}

function getBackendDir() {
  const e2eDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(e2eDir, '../../backend');
}

function getOrgConfig(env = process.env) {
  const orgName = (env.E2E_ORG_NAME || '').trim() || E2E_DEFAULTS.orgName;
  const orgSlug = (env.E2E_ORG_SLUG || '').trim() || E2E_DEFAULTS.orgSlug;
  return { orgName, orgSlug };
}

function runBackendPrismaScript(script, extraEnv = {}, env = process.env) {
  assertTestDatabase(env.DATABASE_URL);
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: getBackendDir(),
    env: {
      ...env,
      NODE_ENV: 'test',
      ...extraEnv,
    },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const line = out
    .split('\n')
    .map((l) => l.trim())
    .findLast((l) => l.startsWith(E2E_JSON_PREFIX));
  return line ? JSON.parse(line.slice(E2E_JSON_PREFIX.length)) : null;
}

const UPSERT_E2E_ORG_AND_GATEWAY_SCRIPT = `
import { PrismaClient } from '@prisma/client';

const slug = process.env.ORG_SLUG?.trim();
const name = process.env.ORG_NAME?.trim();
const gwProvider = process.env.E2E_GW_PROVIDER?.trim();
const gwUrl = process.env.E2E_GW_URL?.trim();
const gwToken = process.env.E2E_GW_TOKEN?.trim();
if (!slug || !name || !gwProvider || !gwUrl || !gwToken) {
  throw new Error('Variáveis obrigatórias da organização/gateway E2E ausentes.');
}

const prisma = new PrismaClient();
try {
  const org = await prisma.organization.upsert({
    where: { slug },
    update: { isActive: true },
    create: { name, slug },
  });
  await prisma.appSetting.upsert({
    where: { organizationId_key: { organizationId: org.id, key: 'whatsapp.gateway' } },
    update: { value: { provider: gwProvider, url: gwUrl, token: gwToken } },
    create: {
      organizationId: org.id,
      key: 'whatsapp.gateway',
      value: { provider: gwProvider, url: gwUrl, token: gwToken },
    },
  });
} finally {
  await prisma.$disconnect();
}
`;

const SEED_E2E_CHAT_CLIENT_SCRIPT = `
import { PrismaClient } from '@prisma/client';

const orgSlug = process.env.ORG_SLUG?.trim();
const orgName = process.env.ORG_NAME?.trim();
const gwProvider = process.env.E2E_GW_PROVIDER?.trim();
const gwUrl = process.env.E2E_GW_URL?.trim();
const gwToken = process.env.E2E_GW_TOKEN?.trim();
const clientId = process.env.E2E_CLIENT_ID?.trim();
const clientSlug = process.env.E2E_CLIENT_SLUG?.trim();
const clientName = process.env.E2E_CLIENT_NAME?.trim();
const chipId = process.env.E2E_CHIP_ID?.trim();
const chipKey = process.env.E2E_CHIP_KEY?.trim();
const chipName = process.env.E2E_CHIP_NAME?.trim();
const conversationId = process.env.E2E_CONV_ID?.trim();
const contactName = process.env.E2E_CONTACT_NAME?.trim();
const contactPhone = process.env.E2E_CONTACT_PHONE?.trim();
const initialMessageId = process.env.E2E_INITIAL_MSG_ID?.trim();
const initialMessageText = process.env.E2E_INITIAL_MSG_TEXT?.trim();

if (
  !orgSlug || !orgName || !gwProvider || !gwUrl || !gwToken ||
  !clientId || !clientSlug || !clientName || !chipId || !chipKey || !chipName ||
  !conversationId || !contactName || !contactPhone || !initialMessageId || !initialMessageText
) {
  throw new Error('Variáveis obrigatórias para semear o cenário de chat E2E ausentes.');
}

const prisma = new PrismaClient();
try {
  const now = new Date();
  const org = await prisma.organization.upsert({
    where: { slug: orgSlug },
    update: { isActive: true },
    create: { name: orgName, slug: orgSlug },
  });

  await prisma.appSetting.upsert({
    where: { organizationId_key: { organizationId: org.id, key: 'whatsapp.gateway' } },
    update: { value: { provider: gwProvider, url: gwUrl, token: gwToken } },
    create: {
      organizationId: org.id,
      key: 'whatsapp.gateway',
      value: { provider: gwProvider, url: gwUrl, token: gwToken },
    },
  });

  const client = await prisma.client.upsert({
    where: { organizationId_slug: { organizationId: org.id, slug: clientSlug } },
    update: {
      name: clientName,
      status: 'ATIVO',
      segment: 'Teste E2E',
      isActive: true,
      whatsappSendsPausedAt: null,
      updatedAt: now,
    },
    create: {
      id: clientId,
      organizationId: org.id,
      name: clientName,
      slug: clientSlug,
      status: 'ATIVO',
      segment: 'Teste E2E',
      isActive: true,
      createdAt: now,
      updatedAt: now,
    },
  });

  await prisma.whatsAppInstance.upsert({
    where: { instanceKey: chipKey },
    update: {
      clientId: client.id,
      organizationId: org.id,
      name: chipName,
      phone: contactPhone,
      status: 'CONNECTED',
      provider: gwProvider,
      scope: 'CLIENT',
    },
    create: {
      id: chipId,
      clientId: client.id,
      organizationId: org.id,
      name: chipName,
      instanceKey: chipKey,
      phone: contactPhone,
      status: 'CONNECTED',
      provider: gwProvider,
      scope: 'CLIENT',
    },
  });

  await prisma.chatConversation.upsert({
    where: { id: conversationId },
    update: {
      clientId: client.id,
      phone: contactPhone,
      contactName,
      contactPhone,
      chipKey,
      temperature: 'WARM',
      stage: 'Atendimento',
      unreadCount: 1,
      lastMessage: 'Conversa semeada E2E',
      lastMessageTime: '10:00',
      tags: ['E2E'],
    },
    create: {
      id: conversationId,
      clientId: client.id,
      phone: contactPhone,
      contactName,
      contactPhone,
      chipKey,
      temperature: 'WARM',
      stage: 'Atendimento',
      unreadCount: 1,
      lastMessage: 'Conversa semeada E2E',
      lastMessageTime: '10:00',
      tags: ['E2E'],
      notes: '',
      messages: [],
    },
  });

  await prisma.chatMessage.upsert({
    where: { id: initialMessageId },
    update: {
      conversationId,
      sender: 'CONTACT',
      text: initialMessageText,
      status: 'RECEIVED',
    },
    create: {
      id: initialMessageId,
      conversationId,
      sender: 'CONTACT',
      text: initialMessageText,
      status: 'RECEIVED',
    },
  });

  process.stdout.write('E2E_JSON:' + JSON.stringify({
    clientId: client.id,
    clientName: client.name,
    chipKey,
    conversationId,
    contactName,
    contactPhone,
    initialMessageText,
  }) + '\\n');
} finally {
  await prisma.$disconnect();
}
`;

const INSPECT_E2E_CHAT_OUTBOX_SCRIPT = `
import { PrismaClient } from '@prisma/client';

const clientId = process.env.E2E_CLIENT_ID?.trim();
const messageId = process.env.E2E_MESSAGE_ID?.trim();
if (!clientId || !messageId) {
  throw new Error('E2E_CLIENT_ID e E2E_MESSAGE_ID são obrigatórios para inspecionar a fila E2E.');
}

const prisma = new PrismaClient();
try {
  const [client, chatMessage, sentCountForClient] = await Promise.all([
    prisma.client.findUnique({ where: { id: clientId }, select: { id: true, organizationId: true } }),
    prisma.chatMessage.findUnique({
      where: { id: messageId },
      select: { id: true, conversationId: true, sender: true, text: true, status: true, statusReason: true, outboxId: true },
    }),
    prisma.whatsAppOutbox.count({
      where: {
        clientId,
        OR: [
          { status: { in: ['SENT', 'SENDING'] } },
          { sentAt: { not: null } },
          { providerMessageId: { not: null } },
          { attempts: { gt: 0 } },
        ],
      },
    }),
  ]);

  const outbox = chatMessage?.outboxId
    ? await prisma.whatsAppOutbox.findUnique({
        where: { id: chatMessage.outboxId },
        select: {
          id: true,
          clientId: true,
          instanceKey: true,
          sourceType: true,
          recipient: true,
          text: true,
          status: true,
          statusReason: true,
          attempts: true,
          sentAt: true,
          providerMessageId: true,
        },
      })
    : null;

  const gwRow = client
    ? await prisma.appSetting.findUnique({
        where: { organizationId_key: { organizationId: client.organizationId, key: 'whatsapp.gateway' } },
        select: { value: true },
      })
    : null;
  const gwVal = gwRow?.value && typeof gwRow.value === 'object' ? gwRow.value : null;
  const gateway = gwVal
    ? {
        provider: typeof gwVal.provider === 'string' ? gwVal.provider : null,
        url: typeof gwVal.url === 'string' ? gwVal.url : null,
      }
    : null;

  process.stdout.write('E2E_JSON:' + JSON.stringify({
    gateway,
    chatMessage,
    outbox,
    sentCountForClient,
  }) + '\\n');
} finally {
  await prisma.$disconnect();
}
`;

function syntheticPhoneForSuffix(safeSuffix) {
  let hash = 0;
  for (let i = 0; i < safeSuffix.length; i++) {
    hash = (hash * 31 + safeSuffix.charCodeAt(i)) % 100000;
  }
  return `+55119000${String(hash).padStart(5, '0')}`;
}

/**
 * Garante organização própria do E2E, gateway local sem saída e usuário OWNER de teste no Postgres do CI/local.
 * Idempotente: bootstrap.mjs cria as rotinas padrão (e a org/usuário em banco vazio),
 * o upsert garante a organização própria do E2E e o gateway loopback mesmo em banco _test reutilizado e
 * create-user.mjs vincula o usuário OWNER explicitamente a essa organização (--org).
 */
export function seedE2eUser(env = process.env) {
  assertTestDatabase(env.DATABASE_URL);
  const creds = getE2eCredentials(env);
  const { orgName, orgSlug } = getOrgConfig(env);
  const backendDir = getBackendDir();

  const childEnv = {
    ...env,
    NODE_ENV: 'test',
    ADMIN_EMAIL: creds.email,
    ADMIN_PASSWORD: creds.password,
    ADMIN_NAME: creds.name,
    ORG_NAME: orgName,
    ORG_SLUG: orgSlug,
    USER_PASSWORD: creds.password,
    E2E_GW_PROVIDER: E2E_WHATSAPP_GATEWAY.provider,
    E2E_GW_URL: E2E_WHATSAPP_GATEWAY.url,
    E2E_GW_TOKEN: E2E_WHATSAPP_GATEWAY.token,
  };

  execFileSync(process.execPath, ['scripts/bootstrap.mjs'], {
    cwd: backendDir,
    env: childEnv,
    stdio: 'inherit',
  });

  runBackendPrismaScript(UPSERT_E2E_ORG_AND_GATEWAY_SCRIPT, childEnv, env);

  execFileSync(
    process.execPath,
    [
      'scripts/create-user.mjs',
      '--email',
      creds.email,
      '--name',
      creds.name,
      '--role',
      'OWNER',
      '--org',
      orgSlug,
      '--reactivate',
    ],
    {
      cwd: backendDir,
      env: childEnv,
      stdio: 'inherit',
    },
  );

  return creds;
}

/**
 * Semeia cliente, chip exclusivo conectado e conversa com mensagem inicial para testes de inbox/envio.
 * Idempotente para o mesmo suffix; usa gateway loopback e chip preso ao cliente (nunca compartilhado).
 */
export function seedE2eChatClient({ suffix }, env = process.env) {
  assertTestDatabase(env.DATABASE_URL);
  const safeSuffix = String(suffix || '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 40);
  if (!safeSuffix) {
    throw new Error('Informe um suffix válido para semear o cenário de chat E2E.');
  }

  const { orgName, orgSlug } = getOrgConfig(env);
  const contactPhone = syntheticPhoneForSuffix(safeSuffix);

  return runBackendPrismaScript(
    SEED_E2E_CHAT_CLIENT_SCRIPT,
    {
      ORG_NAME: orgName,
      ORG_SLUG: orgSlug,
      E2E_GW_PROVIDER: E2E_WHATSAPP_GATEWAY.provider,
      E2E_GW_URL: E2E_WHATSAPP_GATEWAY.url,
      E2E_GW_TOKEN: E2E_WHATSAPP_GATEWAY.token,
      E2E_CLIENT_ID: `e2e_cli_${safeSuffix}`,
      E2E_CLIENT_SLUG: `e2e-chat-${safeSuffix}`,
      E2E_CLIENT_NAME: `Cliente Chat E2E ${safeSuffix}`,
      E2E_CHIP_ID: `e2e_inst_${safeSuffix}`,
      E2E_CHIP_KEY: `e2e_chip_${safeSuffix}`,
      E2E_CHIP_NAME: `Chip E2E ${safeSuffix}`,
      E2E_CONV_ID: `e2e_chat_${safeSuffix}`,
      E2E_CONTACT_NAME: `Contato E2E ${safeSuffix}`,
      E2E_CONTACT_PHONE: contactPhone,
      E2E_INITIAL_MSG_ID: `e2e_in_${safeSuffix}`,
      E2E_INITIAL_MSG_TEXT: `Olá, preciso de atendimento E2E ${safeSuffix}`,
    },
    env,
  );
}

/**
 * Lê no banco _test a mensagem de chat e a linha correspondente da fila (whatsapp_outbox)
 * para comprovar que a mensagem ficou pendente na fila e nada saiu para fora.
 */
export function inspectE2eChatOutbox({ clientId, messageId }, env = process.env) {
  assertTestDatabase(env.DATABASE_URL);
  return runBackendPrismaScript(
    INSPECT_E2E_CHAT_OUTBOX_SCRIPT,
    {
      E2E_CLIENT_ID: String(clientId || ''),
      E2E_MESSAGE_ID: String(messageId || ''),
    },
    env,
  );
}

const isDirectRun =
  typeof process.argv[1] === 'string' && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  seedE2eUser();
}
