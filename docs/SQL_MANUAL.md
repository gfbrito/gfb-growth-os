# Objetos só de SQL

O que existe no banco e não aparece no `backend/prisma/schema.prisma`. O `prisma migrate diff` não enxerga estes objetos (ou propõe apagá-los); por isso:

- o passo de `migrate diff` do CI (job `backend-db`) desconta as linhas que citam um nome desta tabela (`node scripts/ci/migracoes.mjs filtrar-diff`);
- `backend/src/test/sqlManual.db.test.ts` confere no banco do CI que cada linha existe (`pg_indexes`, `pg_constraint`, `pg_trigger`).

Regra: migração que cria objeto só de SQL acrescenta a linha aqui no mesmo PR (ver `docs/MIGRACOES.md`).

## Postgres

Versão principal do Postgres de produção: 16

Fonte: imagem `postgres:16` do serviço `growthos-db` e `docker-compose.yml:12` (`postgres:16-alpine`). O CI usa `postgres:16`. Pendente: conferir a versão exata (`SHOW server_version`) no dump restaurado do P2.

## Tabela

Tipos aceitos pelo teste: `índice único parcial`, `índice parcial`, `CHECK`, `gatilho`.

| tabela | nome | tipo | motivo | migração |
|---|---|---|---|---|
| tasks | tasks_one_open_per_series_uq | índice único parcial | no máximo uma ocorrência aberta por série de rotina | 20261119190340_tasks_integrity |
| tasks | tasks_one_open_system_per_ref_uq | índice único parcial | uma tarefa de sistema aberta por `source_ref` | 20261119190340_tasks_integrity |
| tasks | tasks_status_chk | CHECK | status só entre os valores do app | 20261119190340_tasks_integrity |
| tasks | tasks_due_date_fmt_chk | CHECK | `due_date` no formato AAAA-MM-DD | 20261119190340_tasks_integrity |
| tasks | tasks_checklists_array_chk | CHECK | `checklists` é sempre lista JSON | 20261119190340_tasks_integrity |
| tasks | tasks_attachments_array_chk | CHECK | `attachments` é sempre lista JSON | 20261119190340_tasks_integrity |
| client_routine_subscriptions | client_routine_subscriptions_schedule_overrides_obj_chk | CHECK | `schedule_overrides` é nulo ou objeto JSON | 20261122150000_routine_weekdays |

## Varredura

Feita nas 36 pastas (até `20261122180000_web_push`) com `grep -niE 'WHERE|CHECK|TRIGGER|FUNCTION|CONCURRENTLY|EXTENSION'`:

- `WHERE` fora de índice: só em `UPDATE`/`DELETE` de correção de dado (`tasks_integrity`, `sales_order_currency`, `sales_capi_outbox`, `launches_whatsapp_outbox`, `tracking_ingest`, `sales_conversion_config_audit`) e nos blocos `DO` das `tstz_*`. Nenhum objeto fica no banco.
- `TRIGGER`, `FUNCTION`, `CONCURRENTLY`, `EXTENSION`: nenhum (os acertos são nomes de coluna como `trigger_type`).
- Fora da tabela: as FKs `leads_client_id_fkey` e `orders_client_id_fkey` (`20261120173400_sales_crm_lgpd`) entraram `NOT VALID`. Elas estão no `schema.prisma`; o que só o SQL sabe é que ainda falta o `VALIDATE CONSTRAINT`.
