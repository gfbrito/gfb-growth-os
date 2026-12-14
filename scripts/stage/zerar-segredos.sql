-- Zera segredos no banco do ensaio (stage-up.sh). Roda numa transação só (psql -1).
-- Lista: SECRET_COLUMNS e SECRET_JSON_PROPS de backend/src/services/prisma.secrets.ts.
-- Coluna cifrada nova sem linha aqui deixa scripts/stage.test.mjs vermelho.

-- Client
UPDATE clients SET
  meta_token = NULL,
  sales_webhook_secret = NULL,
  kiwify_webhook_token = NULL,
  hotmart_hottok = NULL,
  eduzz_webhook_key = NULL;

-- ClientPixel (NOT NULL: vira texto vazio)
UPDATE client_pixels SET capi_token = '';

-- LaunchWebhook (NOT NULL: vira texto vazio)
UPDATE launch_webhooks SET secret = '';

-- AppSetting.value: token (EvoGo), pass (SMTP), privateKey (VAPID)
UPDATE app_settings SET value = value - 'token' - 'pass' - 'privateKey'
  WHERE jsonb_typeof(value) = 'object';

DELETE FROM push_subscriptions;

-- Senha fixa do ensaio (docs/ENSAIO.md): ensaio-gfb
UPDATE users SET password_hash = '$2b$10$an.hz2azupmz8Z/VZef6BOZrC9TkQkXxHdKcWQ7xvIJjoSNaF0ite';
