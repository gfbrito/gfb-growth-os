import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOSTS_PERMITIDOS = ['localhost', '127.0.0.1', 'postgres'];
const E2E_JSON_PREFIX = 'E2E_JSON:';

// Credenciais de provedores externos, webhooks, alertas e segredos locais que
// o seed e o backend de teste nunca podem herdar do shell nem de backend/.env.
export const FORBIDDEN_E2E_ENV_KEYS = new Set([
  'EVOLUTION_API_URL',
  'EVOLUTION_API_KEY',
  'WHATSAPP_EVOLUTION_WEBHOOK_SECRET',
  'WEBHOOK_PATH_KEY',
  'WEBHOOK_PATH_KEY_PREV',
  'META_APP_SECRET_WHATSAPP',
  'META_APP_SECRET_WHATSAPP_PREV',
  'META_WEBHOOK_VERIFY_TOKEN_WHATSAPP',
  'META_APP_SECRET_INSTAGRAM',
  'META_APP_SECRET_INSTAGRAM_PREV',
  'META_WEBHOOK_VERIFY_TOKEN_INSTAGRAM',
  'META_APP_SECRET_LEADGEN',
  'META_WEBHOOK_VERIFY_TOKEN_LEADGEN',
  'TELEGRAM_BOT_TOKEN',
  'TELEGRAM_CHAT_ID',
  'OPS_ALERT_EMAIL',
  'ALERT_EMAIL_TO',
  'OPS_ALERT_WHATSAPP',
  'OPS_ALERT_ORG_ID',
  'HEALTH_TOKEN',
  'PUBLIC_INGEST_ENABLED',
  'PUBLIC_BASE_URL',
  'MEDIA_TRANSCRIBE_PROVIDER',
  'APP_ENCRYPTION_KEY',
  'APP_ENCRYPTION_KEY_ID',
  'APP_ENCRYPTION_KEY_PREVIOUS',
  'APP_ENCRYPTION_KEY_PREVIOUS_ID',
  'TRACKING_HASH_KEY',
  'DOTENV_KEY',
  'DOTENV_CONFIG_PATH',
  'DOTENV_CONFIG_OVERRIDE',
]);

export const FORBIDDEN_E2E_ENV_PREFIXES = [
  'EVOLUTION_',
  'EVOGO_',
  'META_',
  'TELEGRAM_',
  'SMTP_',
  'MAIL_',
  'SENDGRID_',
  'RESEND_',
  'TWILIO_',
  'OPENAI_',
  'ANTHROPIC_',
  'GEMINI_',
  'GOOGLE_',
  'AWS_',
  'S3_',
  'STRIPE_',
  'KIWIFY_',
  'HOTMART_',
  'EDUZZ_',
  'VAPID_',
  'WHATSAPP_CLOUD_',
  'WHATSAPP_EVOLUTION_',
  'WHATSAPP_EVOGO_',
];

// Preload ESM (carregado antes de tsx/env.ts) que neutraliza dotenv.config() no
// processo do backend/seed de teste, impedindo recarga de backend/.env ou .env.vault.
const DISABLE_DOTENV_PRELOAD_SOURCE = [
  'import { createRequire } from "node:module";',
  'import path from "node:path";',
  'const req = createRequire(path.join(process.cwd(), "package.json"));',
  'try {',
  '  const dotenv = req("dotenv");',
  '  const noop = () => ({ parsed: {} });',
  '  dotenv.config = noop;',
  '  dotenv.configDotenv = noop;',
  '  if (typeof dotenv._configVault === "function") dotenv._configVault = noop;',
  '  if (dotenv.default && typeof dotenv.default === "object") {',
  '    dotenv.default.config = noop;',
  '    dotenv.default.configDotenv = noop;',
  '  }',
  '} catch (err) {',
  '  if (!err || err.code !== "MODULE_NOT_FOUND") throw err;',
  '}',
].join('\n');

export const DISABLE_DOTENV_IMPORT = `data:text/javascript;base64,${Buffer.from(
  DISABLE_DOTENV_PRELOAD_SOURCE,
  'utf8',
).toString('base64')}`;

export class SeedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SeedError';
    // Sem stack enorme: mantém a falha curta e direta no terminal e no Playwright.
    this.stack = `${this.name}: ${message}`;
  }
}

export function createSeedError(message) {
  return new SeedError(message);
}

/**
 * Remove credenciais de provedores e variáveis sensíveis herdadas do shell local.
 * @param {Record<string, string | undefined>} [sourceEnv]
 * @returns {Record<string, string>}
 */
export function sanitizeE2eEnv(sourceEnv = process.env) {
  /** @type {Record<string, string>} */
  const clean = {};
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (FORBIDDEN_E2E_ENV_KEYS.has(upper)) continue;
    if (FORBIDDEN_E2E_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix))) continue;
    clean[key] = value;
  }
  delete clean.EVOLUTION_API_URL;
  delete clean.EVOLUTION_API_KEY;
  return clean;
}

const SENSITIVE_ENV_KEY_RE = /(SECRET|TOKEN|PASSWORD|PASS|KEY|AUTH|DATABASE_URL)/i;

function collectSecretValues(env = process.env) {
  const secrets = new Set([E2E_WHATSAPP_GATEWAY.token]);
  for (const [key, value] of Object.entries(env || {})) {
    if (typeof value !== 'string') continue;
    if (!SENSITIVE_ENV_KEY_RE.test(key)) continue;
    const trimmed = value.trim();
    if (trimmed.length >= 4) secrets.add(trimmed);
  }
  return [...secrets].sort((a, b) => b.length - a.length);
}

export function redactSecrets(text, env = process.env) {
  let out = String(text || '');
  for (const secret of collectSecretValues(env)) {
    out = out.split(secret).join('[redigido]');
  }
  out = out
    .replace(/([a-z][a-z0-9+.-]*:\/\/)([^/\s@:]+):([^/\s@]+)@/gi, '$1***:***@')
    .replace(/(Bearer\s+)[^\s'",;]+/gi, '$1[redigido]')
    .replace(/((?:password|passwd|pwd|token|secret|apikey|api_key)\s*[=:]\s*)[^\s'",;]+/gi, '$1[redigido]');
  return out;
}

function summarizeSubprocessOutput(rawText, env) {
  const sanitized = redactSecrets(rawText, env);
  const lines = sanitized
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(
      (l) =>
        l &&
        !l.startsWith('at ') &&
        !/^Node\.js v\d+/i.test(l) &&
        !/^Command failed:/i.test(l) &&
        !/^file:\/\//.test(l) &&
        l !== '^',
    );
  if (lines.length === 0) return '';
  const picked = lines.find((l) => /error|falh|p\d{4}|ausent|obrigat|migra|exist|recus|connect/i.test(l)) || lines[0];
  return picked.length > 220 ? `${picked.slice(0, 217)}...` : picked;
}

function classifySeedSubprocessError(step, err, env) {
  const stderr = typeof err?.stderr === 'string' ? err.stderr : Buffer.isBuffer(err?.stderr) ? err.stderr.toString('utf8') : '';
  const stdout = typeof err?.stdout === 'string' ? err.stdout : Buffer.isBuffer(err?.stdout) ? err.stdout.toString('utf8') : '';
  const combined = `${stderr}\n${stdout}`;

  if (/\bP1003\b/i.test(combined) || /database\s+"?[^"\n]+"?\s+does not exist/i.test(combined)) {
    return createSeedError(
      `Banco _test não existe no PostgreSQL (etapa: ${step}). Crie o banco terminando em _test e rode "npx prisma migrate deploy" em backend/.`,
    );
  }
  if (
    /\bP1001\b|\bP1002\b/i.test(combined) ||
    /Can't reach database server|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|Connection refused/i.test(combined)
  ) {
    return createSeedError(
      `Não foi possível conectar ao banco _test (etapa: ${step}). Verifique se o PostgreSQL está ativo e se a variável DATABASE_URL aponta para o banco _test local.`,
    );
  }
  if (/\bP1000\b/i.test(combined) || /Authentication failed|password authentication failed/i.test(combined)) {
    return createSeedError(
      `Falha de autenticação no banco _test (etapa: ${step}). Confira usuário e senha na variável DATABASE_URL.`,
    );
  }
  if (
    /\bP2021\b|\bP2022\b|\b42P01\b|\b42703\b/i.test(combined) ||
    /Migração pendente|relation\s+"[^"]+"\s+does not exist|table\s+[`"]?[^`"\n]+[`"]?\s+does not exist|column\s+[`"]?[^`"\n]+[`"]?\s+does not exist/i.test(
      combined,
    )
  ) {
    return createSeedError(
      `Faltou aplicar as migrações no banco _test (etapa: ${step}). Rode "npx prisma migrate deploy" em backend/ apontando para o banco _test.`,
    );
  }
  if (
    /@prisma\/client did not initialize|Cannot find package '@prisma\/client'|Cannot find module '@prisma\/client'|ERR_MODULE_NOT_FOUND/i.test(
      combined,
    )
  ) {
    return createSeedError(
      `Dependências ou Prisma Client ausentes em backend/ (etapa: ${step}). Rode "npm ci && npx prisma generate" em backend/.`,
    );
  }
  if (/Variáveis obrigatórias|não definidos|são obrigatórios/i.test(combined)) {
    const resumo = summarizeSubprocessOutput(combined, env);
    return createSeedError(
      `Variável obrigatória ausente no seed E2E (etapa: ${step})${resumo ? `: ${resumo}` : '.'}`,
    );
  }

  const resumo = summarizeSubprocessOutput(combined, env);
  return createSeedError(
    `Falha no seed E2E (etapa: ${step})${resumo ? `: ${resumo}` : ''}. Confira a variável DATABASE_URL (banco _test), as migrações (npx prisma migrate deploy em backend/) e as variáveis E2E.`,
  );
}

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
  if (!url || !String(url).trim()) {
    throw createSeedError(
      'Variável DATABASE_URL ausente: defina DATABASE_URL apontando para um banco local cujo nome termine em _test.',
    );
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw createSeedError(
      'Variável DATABASE_URL inválida: não foi possível ler o endereço do banco (esperado PostgreSQL local terminando em _test).',
    );
  }
  const banco = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!banco.endsWith('_test')) {
    throw createSeedError(
      `Banco "${banco || '(vazio)'}" em DATABASE_URL não termina em _test. O seed E2E não roda fora de banco _test.`,
    );
  }
  if (!HOSTS_PERMITIDOS.includes(parsed.hostname)) {
    throw createSeedError(
      `Host "${parsed.hostname}" em DATABASE_URL não é local nem de CI (${HOSTS_PERMITIDOS.join(', ')}). O seed E2E foi abortado.`,
    );
  }
}

export function getE2eCredentials(env = process.env) {
  const email = (env.E2E_USER_EMAIL || E2E_DEFAULTS.email).toLowerCase().trim();
  const password = env.E2E_USER_PASSWORD || E2E_DEFAULTS.password;
  const name = (env.E2E_USER_NAME || E2E_DEFAULTS.name).trim();
  if (!email || !email.includes('@')) {
    throw createSeedError('Variável E2E_USER_EMAIL inválida: informe um e-mail de teste.');
  }
  if (password.length < 10) {
    throw createSeedError('Variável E2E_USER_PASSWORD precisa ter pelo menos 10 caracteres.');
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

function runBackendNode(step, args, extraEnv = {}, env = process.env) {
  assertTestDatabase(env.DATABASE_URL);
  const childEnv = {
    ...sanitizeE2eEnv(env),
    NODE_ENV: 'test',
    ...extraEnv,
  };
  try {
    return execFileSync(process.execPath, ['--import', DISABLE_DOTENV_IMPORT, ...args], {
      cwd: getBackendDir(),
      env: childEnv,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    throw classifySeedSubprocessError(step, err, childEnv);
  }
}

function runBackendPrismaScript(step, script, extraEnv = {}, env = process.env) {
  const out = runBackendNode(step, ['--input-type=module', '-e', script], extraEnv, env);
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
const chipPhone = process.env.E2E_CHIP_PHONE?.trim();
const conversationId = process.env.E2E_CONV_ID?.trim();
const contactName = process.env.E2E_CONTACT_NAME?.trim();
const contactPhone = process.env.E2E_CONTACT_PHONE?.trim();
const initialMessageId = process.env.E2E_INITIAL_MSG_ID?.trim();
const initialMessageText = process.env.E2E_INITIAL_MSG_TEXT?.trim();

if (
  !orgSlug || !orgName || !gwProvider || !gwUrl || !gwToken ||
  !clientId || !clientSlug || !clientName || !chipId || !chipKey || !chipName || !chipPhone ||
  !conversationId || !contactName || !contactPhone || !initialMessageId || !initialMessageText
) {
  throw new Error('Variáveis obrigatórias para semear o cenário de chat E2E ausentes.');
}

if (chipPhone === contactPhone) {
  throw new Error('O número do chip de teste não pode ser igual ao número do contato de teste.');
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
      phone: chipPhone,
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
      phone: chipPhone,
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
    chipPhone,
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

function hashSuffix4(safeSuffix) {
  let hash = 0;
  for (let i = 0; i < safeSuffix.length; i++) {
    hash = (hash * 31 + safeSuffix.charCodeAt(i)) % 10000;
  }
  return String(hash).padStart(4, '0');
}

/**
 * Gera um par de números obviamente fictícios (DDD 00 inexistente no Brasil) e
 * sempre diferentes entre si: 90001xxxx para o chip e 90002xxxx para o contato.
 * @param {string} safeSuffix
 * @returns {{ chipPhone: string, contactPhone: string }}
 */
export function buildE2ePhonePair(safeSuffix) {
  const tail = hashSuffix4(safeSuffix);
  const chipPhone = `+550090001${tail}`;
  const contactPhone = `+550090002${tail}`;
  if (chipPhone === contactPhone) {
    throw createSeedError('O número do chip de teste não pode ser igual ao número do contato de teste.');
  }
  return { chipPhone, contactPhone };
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

  const seedEnv = {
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

  runBackendNode('bootstrap', ['scripts/bootstrap.mjs'], seedEnv, env);
  runBackendPrismaScript('org-e-gateway', UPSERT_E2E_ORG_AND_GATEWAY_SCRIPT, seedEnv, env);
  runBackendNode(
    'usuario-owner',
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
    seedEnv,
    env,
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
    throw createSeedError('Informe um suffix válido para semear o cenário de chat E2E.');
  }

  const { orgName, orgSlug } = getOrgConfig(env);
  const { chipPhone, contactPhone } = buildE2ePhonePair(safeSuffix);

  return runBackendPrismaScript(
    'cenario-chat',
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
      E2E_CHIP_PHONE: chipPhone,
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
  if (!String(clientId || '').trim() || !String(messageId || '').trim()) {
    throw createSeedError('clientId e messageId são obrigatórios para inspecionar a fila E2E.');
  }
  return runBackendPrismaScript(
    'inspecao-fila',
    INSPECT_E2E_CHAT_OUTBOX_SCRIPT,
    {
      E2E_CLIENT_ID: String(clientId).trim(),
      E2E_MESSAGE_ID: String(messageId).trim(),
    },
    env,
  );
}

const isDirectRun =
  typeof process.argv[1] === 'string' && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  try {
    const creds = seedE2eUser();
    console.log(`[e2e/seed] Seed E2E pronto (usuário OWNER: ${creds.email}).`);
  } catch (err) {
    const msg =
      err instanceof SeedError
        ? err.message
        : redactSecrets(err instanceof Error ? err.message : String(err), process.env);
    console.error(`[e2e/seed] ${msg}`);
    process.exit(1);
  }
}
