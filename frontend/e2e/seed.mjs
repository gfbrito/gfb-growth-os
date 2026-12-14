import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOSTS_PERMITIDOS = ['localhost', '127.0.0.1', 'postgres'];

export const E2E_DEFAULTS = {
  email: 'e2e-owner@teste.local',
  // Valor fixo e sem segredo, usado apenas contra banco *_test local ou do CI.
  password: 'teste-e2e-0000',
  name: 'Usuario E2E',
  orgName: 'Organizacao E2E',
  orgSlug: 'e2e-org',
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

const UPSERT_E2E_ORG_SCRIPT = `
import { PrismaClient } from '@prisma/client';

const slug = process.env.ORG_SLUG?.trim();
const name = process.env.ORG_NAME?.trim();
if (!slug || !name) {
  throw new Error('ORG_SLUG e ORG_NAME são obrigatórios para criar a organização E2E.');
}

const prisma = new PrismaClient();
try {
  await prisma.organization.upsert({
    where: { slug },
    update: { isActive: true },
    create: { name, slug },
  });
} finally {
  await prisma.$disconnect();
}
`;

/**
 * Garante organização própria do E2E e usuário OWNER de teste no Postgres do CI/local.
 * Idempotente: bootstrap.mjs cria as rotinas padrão (e a org/usuário em banco vazio),
 * o upsert garante a organização própria do E2E mesmo em banco _test reutilizado e
 * create-user.mjs vincula o usuário OWNER explicitamente a essa organização (--org).
 */
export function seedE2eUser(env = process.env) {
  assertTestDatabase(env.DATABASE_URL);
  const creds = getE2eCredentials(env);
  const orgName = (env.E2E_ORG_NAME || '').trim() || E2E_DEFAULTS.orgName;
  const orgSlug = (env.E2E_ORG_SLUG || '').trim() || E2E_DEFAULTS.orgSlug;
  const e2eDir = path.dirname(fileURLToPath(import.meta.url));
  const backendDir = path.resolve(e2eDir, '../../backend');

  const childEnv = {
    ...env,
    NODE_ENV: 'test',
    ADMIN_EMAIL: creds.email,
    ADMIN_PASSWORD: creds.password,
    ADMIN_NAME: creds.name,
    ORG_NAME: orgName,
    ORG_SLUG: orgSlug,
    USER_PASSWORD: creds.password,
  };

  execFileSync(process.execPath, ['scripts/bootstrap.mjs'], {
    cwd: backendDir,
    env: childEnv,
    stdio: 'inherit',
  });

  execFileSync(process.execPath, ['--input-type=module', '-e', UPSERT_E2E_ORG_SCRIPT], {
    cwd: backendDir,
    env: childEnv,
    stdio: 'inherit',
  });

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

const isDirectRun =
  typeof process.argv[1] === 'string' && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  seedE2eUser();
}
