import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';
import { assertTestDatabase, DISABLE_DOTENV_IMPORT, sanitizeE2eEnv } from './seed.mjs';

const e2eDir = path.dirname(fileURLToPath(import.meta.url));
const backendDir = path.resolve(e2eDir, '../../backend');

const ALLOWED_LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

const baseURL = process.env.E2E_BASE_URL || 'http://127.0.0.1:3001';
const useExternalServer = Boolean(process.env.E2E_BASE_URL);

function assertLocalBaseUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`E2E_BASE_URL inválida: "${url}". Informe uma URL local (localhost ou 127.0.0.1).`);
  }
  if (!ALLOWED_LOCAL_HOSTS.has(parsed.hostname)) {
    throw new Error(
      `E2E_BASE_URL aponta para "${parsed.hostname}", que não é localhost nem 127.0.0.1. Os testes E2E nunca rodam contra ambiente externo ou produção.`,
    );
  }
}

if (useExternalServer) {
  assertLocalBaseUrl(baseURL);
} else {
  // O webServer sobe antes do globalSetup: valida o banco *_test aqui antes de iniciar o backend.
  assertTestDatabase(process.env.DATABASE_URL);
}

// Todas as 19 flags de backend/src/config/flags.ts desligadas no E2E:
// nenhum agendador sobe e nenhum envio externo (Meta, EvoGo, SMTP ou push) sai.
const DISABLED_FLAGS: Record<string, string> = {
  CAPI_OUTBOX_DISABLED: '1',
  CHIP_STATUS_JOB_DISABLED: '1',
  DATA_RETENTION_DISABLED: '1',
  INBOUND_MEDIA_QUEUE_DISABLED: '1',
  LEADS_META_SENDER_DISABLED: '1',
  LEAD_NOTIFY_DISABLED: '1',
  MEDIA_CLEANUP_DISABLED: '1',
  OPS_MONITOR_DISABLED: '1',
  ORGANIC_SYNC_DISABLED: '1',
  PUSH_CAMPAIGNS_DISABLED: '1',
  PUSH_DISABLED: '1',
  PUSH_METRIC_DIGEST_DISABLED: '1',
  PUSH_RULES_DISABLED: '1',
  REPORTS_SEND_DISABLED: '1',
  TRACKING_RETENTION_DISABLED: '1',
  TRAFFIC_DIGEST_DISABLED: '1',
  TRAFFIC_SYNC_DISABLED: '1',
  WHATSAPP_CLOUD_WEBHOOK_DISABLED: '1',
  WHATSAPP_EXECUTOR_DISABLED: '1',
  WHATSAPP_SENDS_DISABLED: '1',
};

function buildBackendEnv(): Record<string, string> {
  // Limpa explicitamente EVOLUTION_API_URL, EVOLUTION_API_KEY e outras credenciais de provedor
  // herdadas do shell; o preload DISABLE_DOTENV_IMPORT impede dotenv.config() de recarregar backend/.env.
  const env: Record<string, string> = sanitizeE2eEnv(process.env);
  delete env.EVOLUTION_API_URL;
  delete env.EVOLUTION_API_KEY;
  return {
    ...env,
    NODE_ENV: 'test',
    PORT: '3001',
    API_BASE_URL: baseURL,
    FRONTEND_URL: baseURL,
    AUTOMATIONS_UI_ENABLED: '1',
    AUTOMATIONS_SIMULATOR_ENABLED: '1',
    VITE_IG_AUTOMATIONS_UI_ENABLED: '1',
    // Segredos fictícios apenas para o backend de teste quando ausentes no ambiente
    // (como o dotenv está desligado no E2E, o processo não lê segredos de backend/.env).
    JWT_ACCESS_SECRET: env.JWT_ACCESS_SECRET || 'e2e-access-secret-0000000000000000000000',
    JWT_REFRESH_SECRET: env.JWT_REFRESH_SECRET || 'e2e-refresh-secret-000000000000000000000',
    COOKIE_SECRET: env.COOKIE_SECRET || 'e2e-cookie-secret-0000',
    ...DISABLED_FLAGS,
  };
}

export default defineConfig({
  testDir: e2eDir,
  testMatch: '**/*.spec.ts',
  // Opção conservadora (DECISAO PROVISÓRIA D52): 1 worker e só Chromium.
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  timeout: 30_000,
  expect: {
    timeout: 10_000,
  },
  reporter: process.env.CI
    ? [['list'], ['html', { open: 'never', outputFolder: path.resolve(e2eDir, '../playwright-report') }]]
    : [['list']],
  outputDir: path.resolve(e2eDir, '../test-results'),
  globalSetup: path.resolve(e2eDir, 'global-setup.ts'),
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    // Evita cache do service worker interferir entre execuções no navegador de teste.
    serviceWorkers: 'block',
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo',
  },
  projects: [
    {
      name: 'chromium-desktop',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 720 },
      },
    },
    {
      name: 'chromium-mobile',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        hasTouch: true,
        isMobile: true,
      },
    },
  ],
  webServer: useExternalServer
    ? undefined
    : {
        // A chave do Vite é incorporada ao build, não lida pelo servidor em runtime.
        command: `npm --prefix ../frontend run build && node --import "${DISABLE_DOTENV_IMPORT}" --import tsx src/server.ts`,
        cwd: backendDir,
        url: `${baseURL}/health`,
        reuseExistingServer: false,
        timeout: 180_000,
        env: buildBackendEnv(),
      },
});
