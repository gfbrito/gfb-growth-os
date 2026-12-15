SET lock_timeout = '3s';

-- 1B.2: conta MASTER não tem cliente. Só aditiva; o CHECK nasce NOT VALID e vale para linha nova.
-- O VALIDATE é migração separada, depois de scripts/precheck/1b_2_validar.sql dar zero linha no banco real.
-- Volta:
--   ALTER TABLE "channel_accounts" DROP CONSTRAINT "channel_accounts_mestre_sem_cliente_chk";

-- Só SQL
ALTER TABLE "channel_accounts" ADD CONSTRAINT "channel_accounts_mestre_sem_cliente_chk" CHECK ("scope" <> 'MASTER' OR "client_id" IS NULL) NOT VALID;
