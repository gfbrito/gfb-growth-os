# Migrações do banco

Regras para quem escreve migração em `backend/prisma/migrations`. Fonte: plano mestre, P3 (L159, L362, L416, L232).

## Quem escreve

- Só a pista E (schema) escreve migração e mexe em `backend/prisma/schema.prisma`. As outras pistas pedem a tabela por escrito (colunas, índices, `client_id`) e a E traduz.
- Agente não roda `prisma migrate dev`. Ele precisa de banco e propõe DROP dos objetos que só existem em SQL (ver `docs/SQL_MANUAL.md`).
- Uma migração por branch, aberta no máximo 2 dias.

## Como gerar o SQL (sem banco)

```
cd backend
git show origin/main:backend/prisma/schema.prisma > /tmp/schema-base.prisma
npx prisma migrate diff \
  --from-schema-datamodel /tmp/schema-base.prisma \
  --to-schema-datamodel prisma/schema.prisma \
  --script > prisma/migrations/<AAAAMMDDHHMMSS>_<idf>_<descrição>/migration.sql
```

- Nome da pasta: `<AAAAMMDDHHMMSS>_<idf>_<descrição>`, só minúsculas, dígitos e `_`. `idf` = id da tarefa em minúsculas com `/` e `.` virando `_` (`IG.2` vira `ig_2`: `20261215120000_ig_2_channel_accounts`). Como a pasta não aceita `-`, o hífen do id também vira `_` (`1.5-meta` vira `1_5_meta`).
- A data é maior que a da última pasta em `origin/main`. Duas pastas com a mesma data não entram.
- `migration_lock.toml` não muda.
- Revisar o SQL gerado: se aparecer DROP de algo listado no `SQL_MANUAL.md`, apagar essa linha.

O CI confere nome e data (`scripts/ci/migracoes.mjs`, job `migracoes`) e, no job `backend-db`, compara as migrações com o `schema.prisma` descontando o `SQL_MANUAL.md`.

## Índice e trava

- Começar o arquivo com `SET lock_timeout = '3s';`. Se a tabela estiver ocupada, a migração falha em vez de travar o app.
- O Prisma roda cada arquivo numa transação, e `CREATE INDEX CONCURRENTLY` não roda dentro de transação. Por isso: um `CREATE INDEX CONCURRENTLY` por arquivo de migração, sozinho.
- Depois do deploy, conferir que o índice ficou válido:
  `SELECT indexrelid::regclass, indisvalid FROM pg_index WHERE indexrelid = '"<nome>"'::regclass;`
  Se `indisvalid` for falso: `DROP INDEX CONCURRENTLY "<nome>";` e criar de novo.
- Toda migração tem o script de volta escrito junto, no PR (o SQL que desfaz, em ordem inversa).

## Migração fora do start

Vale só para migração "acrescentar e depois limpar" (compatível com N-1, seção abaixo). Ordem:

1. Ensaio com volta: `scripts/stage-up.sh <ref> --volta <sha de produção>` e log com `resultado: OK` e `volta: OK` (`docs/ENSAIO.md`).
2. `scripts/deploy.sh migrate <ref>`: roda `scripts/migrate.sh` contra o banco de produção, com o app antigo no ar. Se falhar, o app antigo continua de pé e o deploy não acontece.
3. O deploy do app.

Com `MIGRATE_ON_START=0` no serviço, o app novo não migra no start e recusa subir se faltar migração.

## Dado existente

Preencher ou corrigir linhas que já existem é `scripts/backfill-<id>.mjs`, nunca dentro da migração. O script roda em lotes, pode rodar de novo sem estragar nada (idempotente) e imprime quantas linhas mudou.

## Compatível com a versão anterior (N-1)

- Toda migração funciona com o código do tag de produção anterior: acrescentar coluna, tabela ou índice; nada de renomear ou apagar no mesmo passo.
- Constraint nova (CHECK, NOT NULL, único, FK) só é validada depois de o código que grava a coluna estar no ar há pelo menos 7 dias. Até lá entra `NOT VALID` quando o Postgres aceita.
- Tabela nova com `client_id` tem `REFERENCES clients(id) ON DELETE RESTRICT`.

## Objeto só de SQL

Índice parcial, CHECK, gatilho, função ou extensão que o `schema.prisma` não descreve entra na tabela do `docs/SQL_MANUAL.md` no mesmo PR da migração. O teste `backend/src/test/sqlManual.db.test.ts` confere no banco do CI que cada linha da tabela existe.

## Ordem da pista E

Texto vigente (plano, rodada 5, L232):

1. V2b, 0.12c e `governance_events` (com o gatilho que recusa UPDATE e DELETE), aditivas, num mesmo PR. Primeiro trem com migração.
2. IG.2/e.
3. IG.3a.
4. IG.4a.
5. Depois: V3.2, V0, 0.29, IG.4b, V3.4 e o resto, salvo se a D88 puser a V3 antes.

Um trem de schema por semana junta as migrações aditivas prontas. A migração só abre com o portão de migração do plano (seção 2: P2, P4 e o ok do dono).
