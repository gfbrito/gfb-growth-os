-- Roteiro do coordenador (1B.2). Este arquivo NÃO roda sozinho no deploy: o nome não é de pasta de migração.
-- (a) Rodar no banco real, só leitura: BEGIN READ ONLY; <esta consulta> ROLLBACK;
-- (b) Com zero linha, criar a migração <data>_1b_2_validar com SET lock_timeout = '3s'; e um
--     ALTER TABLE ... VALIDATE CONSTRAINT por constraint listada abaixo.
-- (c) No mesmo PR: git mv scripts/precheck/1b_2_validar.sql scripts/precheck/<data>_1b_2_validar.sql,
--     para o deploy.sh repetir a checagem antes do deploy.
-- (d) Com linha, não validar: corrigir o dado por script em lotes (V3.2-b) e repetir.
-- Saída: (constraint, tabela, id). Só ids, nunca nome, número ou texto.
SELECT 'whatsapp_instances_provider_chk' AS constraint_name, 'whatsapp_instances' AS tabela, id
FROM whatsapp_instances
WHERE NOT ("provider" IS NULL OR "provider" IN ('evogo', 'evolution'))
UNION ALL
SELECT 'whatsapp_instances_scope_chk', 'whatsapp_instances', id
FROM whatsapp_instances
WHERE NOT ("scope" IS NULL OR "scope" IN ('CLIENT', 'AGENCY_SHARED'))
UNION ALL
SELECT 'whatsapp_instances_cliente_chk', 'whatsapp_instances', id
FROM whatsapp_instances
WHERE NOT ("scope" IS NULL OR ("scope" = 'CLIENT') = ("client_id" IS NOT NULL))
UNION ALL
SELECT 'whatsapp_instances_organization_id_fkey', 'whatsapp_instances', i.id
FROM whatsapp_instances i
WHERE i."organization_id" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM organizations o WHERE o.id = i."organization_id")
UNION ALL
SELECT 'whatsapp_instances_channel_account_id_fkey', 'whatsapp_instances', i.id
FROM whatsapp_instances i
WHERE i."channel_account_id" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM channel_accounts c WHERE c.id = i."channel_account_id")
UNION ALL
SELECT 'whatsapp_outbox_channel_account_id_fkey', 'whatsapp_outbox', b.id
FROM whatsapp_outbox b
WHERE b."channel_account_id" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM channel_accounts c WHERE c.id = b."channel_account_id")
UNION ALL
SELECT 'whatsapp_outbox_priority_chk', 'whatsapp_outbox', id
FROM whatsapp_outbox
WHERE NOT ("priority" IS NULL OR "priority" IN (0, 1, 2))
UNION ALL
SELECT 'channel_accounts_mestre_sem_cliente_chk', 'channel_accounts', id
FROM channel_accounts
WHERE NOT ("scope" <> 'MASTER' OR "client_id" IS NULL);
