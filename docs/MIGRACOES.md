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

O CI confere nome e data (`scripts/ci/migracoes.mjs`, job `migracoes`), reprova `DROP` e `SET NOT NULL` sem a marca de segunda versão (seção "Acrescentar e depois limpar") e, no job `backend-db`, compara as migrações com o `schema.prisma` descontando o `SQL_MANUAL.md`.

## Índice e trava

- Começar o arquivo com `SET lock_timeout = '3s';`. Se a tabela estiver ocupada, a migração falha em vez de travar o app.
- O Prisma roda cada arquivo numa transação, e `CREATE INDEX CONCURRENTLY` não roda dentro de transação. Por isso: um `CREATE INDEX CONCURRENTLY` por arquivo de migração, sozinho.
- O arquivo do `CREATE INDEX CONCURRENTLY` não pode ter o `SET` (dois comandos abririam transação). Os scripts de migração (`scripts/migrate.sh`, `backend/scripts/start.sh`) não mudam a URL. Se um índice falhar ou ficar com `indisvalid` falso, a retomada é à mão, pelo psql, numa sessão própria: `DROP INDEX CONCURRENTLY IF EXISTS "<nome>";`, depois `SET lock_timeout='3s';` e o mesmo `CREATE INDEX CONCURRENTLY` do arquivo (tabela ocupada: falha em 3 s em vez de travar o app; repetir depois), conferir `indisvalid` e, se a migração ficou marcada como falha, marcar com `npx prisma migrate resolve --applied <migração>`. Cada arquivo de índice traz esse passo a passo no comentário.
- Depois do deploy, conferir que o índice ficou válido:
  `SELECT indexrelid::regclass, indisvalid FROM pg_index WHERE indexrelid = '"<nome>"'::regclass;`
  Se `indisvalid` for falso: `DROP INDEX CONCURRENTLY "<nome>";` e criar de novo.
- Toda migração tem o script de volta escrito junto, no PR (o SQL que desfaz, em ordem inversa).

## Antes do deploy com migração

Vale quando o deploy do backend traz pasta nova em `backend/prisma/migrations` (comparada com o sha no ar do backend). Só para migração "acrescentar e depois limpar" (compatível com N-1, seção abaixo). Ordem:

1. Ensaio com volta, de madrugada: `scripts/stage-up.sh <SHA> --volta <sha no ar>` num dump de até 24 h. O log `ensaio-<SHA>.log` precisa ter `resultado: OK` e `volta: OK <sha no ar>` (`docs/ENSAIO.md`).
2. `scripts/deploy.sh migrate <SHA> --autorizou <nome>`: confere o ensaio, roda os prechecks no banco real, faz o dump de volta e roda `scripts/migrate.sh` com o app antigo no ar. Grava uma linha `MIGRATE` no `deploys.log`. Se falhar, o app antigo continua de pé.
3. O deploy do app (`scripts/deploy.sh backend <SHA> ...`), até 30 min depois do dump de volta.

O `deploy.sh` recusa, antes do dump e antes de chamar o Easypanel: `SKIP_DUMP=1`; falta do log de ensaio do mesmo commit; log sem `resultado: OK`, sem `volta: OK` para o sha no ar ou com `dump_em` de mais de `ENSAIO_MAX_H` horas (padrão 24); precheck que devolve linha ou dá erro.

Com `DEPLOY_MIGRATE_ANTES=1` (padrão desligado), o próprio deploy roda o `scripts/migrate.sh` depois do dump e antes do upload; se falhar, para ali. Desligada, a migração roda no start do contêiner. Com `MIGRATE_ON_START=0` no serviço, o app novo não migra no start e recusa subir se faltar migração.

## Índice único sobre dado existente

Índice único numa tabela que já tem linhas pode falhar no meio do deploy se houver duplicata. São 3 passos, em PRs separados:

1. Criar a tabela ou coluna, preencher o que não colide e gravar cada colisão em `migration_conflicts(migracao, tabela, chave, ids)`.
2. Escrever `scripts/precheck/<pasta da migração do índice>.sql`: uma consulta que devolve linha quando há colisão. O `deploy.sh` roda esse arquivo no banco real, dentro de `BEGIN READ ONLY; ... ROLLBACK;`, logo antes do deploy, e recusa se vier linha. Exemplo:
   ```sql
   SELECT numero, count(*)
   FROM channel_accounts
   GROUP BY numero
   HAVING count(*) > 1
   LIMIT 20;
   ```
3. Criar o índice em migração própria (`CREATE UNIQUE INDEX CONCURRENTLY`, sozinho no arquivo).

O precheck só lê e termina com `;`. Sem `INSERT`, `UPDATE`, `COMMIT`, `SET` fora de `SET LOCAL` nem comando do `psql` (linha com `\`, que o `deploy.sh` recusa).

## Dado existente

Preencher ou corrigir linhas que já existem é `scripts/backfill-<id>.mjs`, nunca dentro da migração. O script roda em lotes, pode rodar de novo sem estragar nada (idempotente) e imprime quantas linhas mudou.

## Compatível com a versão anterior (N-1)

- Toda migração funciona com o código do tag de produção anterior: acrescentar coluna, tabela ou índice; nada de renomear ou apagar no mesmo passo.
- Constraint nova (CHECK, NOT NULL, único, FK) só é validada depois de o código que grava a coluna estar no ar há pelo menos 7 dias. Até lá entra `NOT VALID` quando o Postgres aceita.
- Tabela nova com `client_id` tem `REFERENCES clients(id) ON DELETE RESTRICT`.

## Colunas de dinheiro

Coluna terminada em `Cents` é `Int` ou `BigInt`. Coluna nova diz a base: `Net` ou `Gross` no nome, ou um campo `*Basis` no mesmo model. Quem confere é `node scripts/ci/cents.mjs` (job `migracoes` do CI); as colunas antigas estão em `scripts/ci/cents-base.txt`, que não cresce.

## Acrescentar e depois limpar

Apagar ou apertar algo é sempre em dois PRs:

1. Primeiro PR: só acrescenta (coluna, tabela, índice, `NOT VALID`). Entra no `main` e fica no ar pelo menos 7 dias (seção N-1).
2. Segundo PR: apaga ou aperta. A migração leva, no `migration.sql`, uma linha com a pasta da primeira parte:
   `-- segunda-versao: 20261122180000_web_push`

O CI (`--base`, só em PR) reprova pasta nova com `DROP` (tabela, coluna, índice, constraint e o resto) ou `SET NOT NULL` sem essa linha. A pasta citada tem que estar no `main` e ser outra pasta; se ainda não estiver, reprova. Sem marca passam `DROP DEFAULT`, `DROP NOT NULL` e as palavras dentro de comentário. Blocos `DO $$` e `EXECUTE '...'` são lidos como SQL: um `DROP` ou `SET NOT NULL` ali também pede a marca (texto entre aspas com essas palavras dá falso positivo; aí a marca resolve). A marca só vale fora de `/* */`. O Prisma troca uma FK com `DROP CONSTRAINT` mais `ADD CONSTRAINT`: isso também pede a marca. Pasta que já está no `main` não é lida. A regra vale a partir do PR seguinte à junção, porque o CI usa o script da base.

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

O deploy de backend consulta `inbound_events.received_at` em modo somente leitura e avisa se houve evento nos últimos dois minutos. A consulta é informativa: falha ou ausência da tabela também gera aviso e não bloqueia. Essa tabela pode não registrar todos os provedores; ausência de aviso não comprova uma janela calma.
