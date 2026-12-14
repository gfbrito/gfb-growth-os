# Ensaio de migração (P4a, P4b)

Sobe uma cópia do banco de produção, com segredos zerados e tudo desligado, aplica as migrações de um commit e mede o tempo. Serve de portão antes de migração em produção (o ensaio vale num dump de até 24 h).

## Scripts

- `scripts/stage-up.sh <ref> [--dump <arquivo>] [--volta <sha-anterior>]`
  1. Pega o `growthos-*.dump` mais novo de `$BACKUP_DIR` (ou o `--dump`).
  2. Sobe um Postgres descartável (modo `docker`) ou cria `stage_<AAAAMMDDHHMMSS>_test` (modo `local`).
  3. Restaura com `pg_restore --no-owner --no-privileges`, com `nice` e `ionice`. O dump só é lido: o sha256 é conferido antes e depois.
  4. Roda `scripts/stage/zerar-segredos.sql` numa transação.
  5. Aplica as migrações do `<ref>` com `scripts/migrate.sh` (modo `docker`: `MIGRATE_RUNNER=docker` na rede do ensaio; modo `local`: `MIGRATE_RUNNER=local`) e mede o tempo.
  6. Sobe o app do `<ref>` com todas as `FLAGS` de `backend/src/config/flags.ts` em `1`, sem URL nem token de provedor, e espera `/health` 200.
  7. Com `--volta`: sobe o app do sha anterior no banco já migrado (porta `STAGE_VOLTA_PORT`), espera `/health` 200 e, em cada tabela tocada pelas migrações novas (`CREATE TABLE`, `ALTER TABLE` e `CREATE INDEX ... ON` dos `migration.sql`), roda dentro de `BEGIN ... ROLLBACK` um `UPDATE <t> SET <primeira coluna> = <primeira coluna>` numa linha. Tabela de `STAGE_SO_INSERCAO` fica fora e vai anotada. Depois para o app da volta.
  8. Grava o log e imprime o caminho dele no stdout.
  Recusa com código 2, sem criar nada: sem `<ref>`, ref que não existe, dump ausente ou ilegível, dump mais velho que `STAGE_DUMP_MAX_H`, ensaio já de pé, outro ensaio rodando, `STAGE_PG_URL` fora de `127.0.0.1`/`localhost`, `--volta` com ref que não existe ou sem `STAGE_APP_IMAGE_VOLTA` (docker) / `STAGE_APP_CMD_VOLTA` (local). Se falhar no meio, grava `resultado: FALHOU: <passo>`, chama o `stage-down.sh` e sai 1.
- `scripts/stage-down.sh`: para o app local, apaga os contêineres e redes com rótulo `growthos-stage=1` (docker) ou todo banco `stage_<carimbo>_test` (local) e apaga `STAGE_DIR`. Pode rodar de novo sem nada de pé. Sai 1 se sobrou algo.

## Variáveis

| Variável | Padrão | Para quê |
|---|---|---|
| `STAGE_MODE` | `docker` | `docker` (coordenador) ou `local` (agentes e teste) |
| `BACKUP_DIR` | `/root/backups` | onde procurar o dump |
| `STAGE_DUMP_MAX_H` | `24` | idade máxima do dump, em horas |
| `STAGE_DIR` | `/tmp/growthos-stage` | estado do ensaio (`estado`, `app.env`, `app.pid`, `app.log`) |
| `STAGE_LOCK` | `/tmp/growthos-stage.lock` | trava: um ensaio por vez |
| `STAGE_LOG_DIR` | `/root/backups/ensaios` | logs de ensaio |
| `STAGE_PG_URL` | (sem) | modo `local`: conexão de administração, só `127.0.0.1` ou `localhost` |
| `STAGE_PG_PORT` | `55440` | modo `docker`: porta do Postgres em `127.0.0.1` |
| `STAGE_APP_IMAGE` | (sem) | modo `docker`: imagem do backend; sem ela, `app: nao_testado` |
| `STAGE_APP_CMD` | (sem) | modo `local`: comando do app (roda em `backend/`); sem ele, `app: nao_testado` |
| `STAGE_APP_PORT` | `3901` | porta do app em `127.0.0.1` |
| `STAGE_APP_IMAGE_VOLTA` | (sem) | modo `docker` com `--volta`: imagem do backend do sha anterior |
| `STAGE_APP_CMD_VOLTA` | (sem) | modo `local` com `--volta`: comando do app do sha anterior (roda em `backend/`) |
| `STAGE_VOLTA_PORT` | `STAGE_APP_PORT + 1` | porta do app da volta em `127.0.0.1` |
| `STAGE_SO_INSERCAO` | `governance_events` | tabelas só de inserção (vírgula), fora da gravação da volta |
| `STAGE_HEALTH_S` | `120` | espera máxima do `/health` |
| `STAGE_PRISMA` | `backend/node_modules/.bin/prisma` | modo `local`: prisma passado ao `migrate.sh` |
| `STAGE_STAMP` | hora UTC | carimbo `AAAAMMDDHHMMSS` do banco e dos contêineres |
| `STAGE_PRINT_ENV=1` | | só imprime o env do app e sai 0 |
| `STAGE_ENV_EXTRA` | (sem) | arquivo com linhas `CHAVE=valor` da lista fechada abaixo, postas no fim do `app.env` e do `volta.env` |

### `STAGE_ENV_EXTRA`: lista fechada

Só estas chaves entram, cada uma com o formato de valor da tabela. Linha vazia e linha com `#` no começo são ignoradas.

| Chave | Valor aceito |
|---|---|
| `PUBLIC_INGEST_ENABLED` | grupos em minúsculas separados por vírgula (ex.: `meta_webhooks`) |
| `META_APP_SECRET_INSTAGRAM` | segredo de teste, 8 a 256 caracteres visíveis, sem espaço |
| `META_APP_SECRET_LEADGEN` | segredo de teste, 8 a 256 caracteres visíveis, sem espaço |
| `NODE_OPTIONS` | só `--max-old-space-size=<n>` e `--max-semi-space-size=<n>` |
| `DB_CONNECTION_LIMIT` | número de 1 a 4 dígitos |
| `DB_POOL_TIMEOUT` | número de 1 a 4 dígitos |

`DB_CONNECTION_LIMIT` e `DB_POOL_TIMEOUT` só valem se a imagem do app já tiver a 0.18-a (o `prisma.ts` lê as duas e põe no pool). Imagem mais antiga ignora as duas e o pool fica no padrão do Prisma.

Recusa com código 2, antes de criar qualquer coisa (vale também com `STAGE_PRINT_ENV=1`): chave fora da lista (inclusive flag `*_DISABLED`, `DATABASE_URL`, `APP_ENCRYPTION_KEY`, `*_URL`, `*_TOKEN`, `*_KEY`), linha sem `=`, valor fora do formato, chave repetida, arquivo ilegível. As flags continuam em `1` e o banco continua o do ensaio. O valor não vai para o log nem para a mensagem de recusa (a chave só aparece se tiver forma de nome de variável, `A-Z`, `0-9` e `_`; senão a recusa mostra só o número da linha); o log grava só os nomes em `env_extra`. Sem `STAGE_ENV_EXTRA`, o `app.env` e o `volta.env` saem iguais aos de antes.

No modo `docker`, os contêineres saem com `--cpus 1 --memory 512m`, porta só em `127.0.0.1` e rótulo `growthos-stage=1`. Os comandos docker ficam juntos no `stage-up.sh` (bloco "docker").

## Log

`$STAGE_LOG_DIR/ensaio-<sha completo>.log`, um por commit (o ensaio seguinte do mesmo commit sobrescreve), linhas `chave: valor` nesta ordem:

```
sha: <sha completo>
ref: <ref como foi passada>
modo: docker|local
dump: <caminho>
dump_sha256: <hex>
dump_em: <mtime do dump, ISO UTC>
restaurado_s: <segundos>
segredos: zerados
migracoes: <pastas separadas por vírgula>|nenhuma
migracao_s: <segundos>
app: 200|<código>|nao_testado
volta: OK <sha anterior>|FALHOU <motivo>|nao_feita
volta_tabelas: <tabela>=ok|so_insercao,...|nenhuma
env_extra: <chaves do STAGE_ENV_EXTRA separadas por vírgula>|nenhuma
resultado: OK|FALHOU: <passo>
```

Campo não alcançado por causa de falha fica `-`. O `scripts/deploy.sh` lê este log em `ENSAIO_LOG_DIR` (padrão `/root/backups/ensaios`, o mesmo do `STAGE_LOG_DIR`) quando o backend traz migração nova: exige `resultado: OK`, `volta: OK <sha no ar>` e `dump_em` de até `ENSAIO_MAX_H` horas (padrão 24). Migração nova com `volta: nao_feita` não vai para produção. Motivos de `FALHOU`: `subir`, `health <código>`, `gravacao <tabela>`.

## `scripts/migrate.sh <ref>`

Aplica as migrações de um `<ref>` fora do app e confere o banco. Usado pelo ensaio, pelo `deploy.sh migrate <ref>` e pelo deploy com `DEPLOY_MIGRATE_ANTES=1` (sempre com `MIGRATE_RUNNER=docker`; passe `MIGRATE_DATABASE_URL_FILE` e `MIGRATE_NETWORK`).

1. Tira `backend/prisma` e `backend/package-lock.json` do `<ref>` (`git archive`) para um diretório temporário. A versão do `prisma` vem do lock (`packages["node_modules/prisma"].version`).
2. Roda `prisma migrate deploy`:
   - `MIGRATE_RUNNER=docker` (padrão, coordenador): `docker run --rm --memory 512m --cpus 1` com `node:22-alpine`, rede `MIGRATE_NETWORK`, `nice -n 10 timeout <MIGRATE_TIMEOUT_S> npx -y prisma@<versão> migrate deploy`. Baixa o prisma do npm dentro do contêiner.
   - `MIGRATE_RUNNER=local` (agentes e teste): o prisma de `backend/node_modules` (ou `MIGRATE_PRISMA`), com o mesmo `timeout`. Só aceita banco em `127.0.0.1`/`localhost`.
3. Falha se sobrou linha em `_prisma_migrations` com `finished_at IS NULL AND rolled_back_at IS NULL`, se tem índice com `indisvalid = false` ou se o `psql` não conseguiu ler o banco (antes de migrar: sai sem chamar o prisma).
4. Imprime sempre `aplicadas: <pastas>|nenhuma|desconhecido`, `segundos: <n>` e `resultado: OK|FALHOU`.

Código: 0 ok, 1 falhou, 2 uso errado. A URL do banco nunca sai no log nem na linha de comando (vai por env). Aceita a URL no formato do prisma (`?schema=public`): o `psql` da conferência recebe a URL sem a senha (vai em `PGPASSWORD`) e sem os parâmetros só do prisma; o `schema=` vira `search_path` (`PGOPTIONS`).

| Variável | Padrão | Para quê |
|---|---|---|
| `MIGRATE_DATABASE_URL` | (sem) | banco de destino |
| `MIGRATE_DATABASE_URL_FILE` | (sem) | arquivo com a URL (tem precedência) |
| `MIGRATE_RUNNER` | `docker` | `docker` ou `local` |
| `MIGRATE_NETWORK` | (sem) | modo `docker`: rede onde o banco responde |
| `MIGRATE_TIMEOUT_S` | `1200` | tempo máximo do `migrate deploy` (20 min) |
| `MIGRATE_PRISMA` | `backend/node_modules/.bin/prisma` | modo `local`: prisma usado |
| `MIGRATE_REPO` | raiz do repositório | repositório git de onde sai o `<ref>` |
| `MIGRATE_IMAGE` / `MIGRATE_PSQL_IMAGE` | `node:22-alpine` / `postgres:16-alpine` | modo `docker`: imagens do migrate e da conferência |

## `MIGRATE_ON_START` (start do backend)

O contêiner do backend sobe por `backend/scripts/start.sh` (`CMD ["sh", "scripts/start.sh"]`; `npm run start:prod` chama o mesmo).

| Valor | O que faz |
|---|---|
| sem valor ou `1` (padrão) | o mesmo de antes: `npx prisma migrate deploy`, `node scripts/bootstrap.mjs`, `exec node dist/server.js` |
| `0` | pula o `migrate deploy`; o `bootstrap.mjs` compara `prisma/migrations` com `_prisma_migrations` e sai 1 com a lista se faltar alguma pasta |

A chave fica fora de `backend/src`, então não aparece no `flags.test.ts`. Só vai para `0` no serviço `growthos-backend` depois da P4c no `main` e do primeiro `scripts/deploy.sh migrate <ref>` de verdade (ordem em `docs/MIGRACOES.md`).

## Senha do ensaio

Todo usuário fica com a senha `ensaio-gfb` (hash bcrypt fixo abaixo, o mesmo do `zerar-segredos.sql`). Ninguém entra no ensaio com a senha de produção.

```
$2b$10$an.hz2azupmz8Z/VZef6BOZrC9TkQkXxHdKcWQ7xvIJjoSNaF0ite
```

Zerados também: as colunas de `SECRET_COLUMNS` e as propriedades de `SECRET_JSON_PROPS` (`backend/src/services/prisma.secrets.ts`) e a tabela `push_subscriptions`. Coluna cifrada nova sem linha no SQL deixa `scripts/stage.test.mjs` vermelho.

## Modo docker (coordenador, de madrugada)

1. Gere a imagem do backend do commit uma vez por trem, por `heavy.sh` (ex.: `heavy.sh docker build -t growthos-backend:ensaio-<sha7> <pasta backend do commit>`).
2. Gere o dump do dia: `scripts/deploy.sh dump`.
3. Rode e meça:
   ```
   time STAGE_APP_IMAGE=growthos-backend:ensaio-<sha7> STAGE_APP_IMAGE_VOLTA=growthos-backend:ensaio-<sha7 anterior> \
     scripts/stage-up.sh <ref> --volta <sha anterior>
   time scripts/stage-down.sh
   ```
   Meta: subir e descer em menos de 10 min somados.
4. Confira que não sobrou nada: `docker ps -a --filter label=growthos-stage=1` e `docker network ls --filter label=growthos-stage=1` vazios.
5. Para abrir o app enquanto está de pé, do seu computador: `ssh -N -L 3901:127.0.0.1:3901 root@<vps>` e abra `http://localhost:3901` (a API; login com a senha do ensaio).
