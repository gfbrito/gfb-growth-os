# Ensaio de migração (P4a)

Sobe uma cópia do banco de produção, com segredos zerados e tudo desligado, aplica as migrações de um commit e mede o tempo. Serve de portão antes de migração em produção (o ensaio vale num dump de até 24 h).

## Scripts

- `scripts/stage-up.sh <ref> [--dump <arquivo>]`
  1. Pega o `growthos-*.dump` mais novo de `$BACKUP_DIR` (ou o `--dump`).
  2. Sobe um Postgres descartável (modo `docker`) ou cria `stage_<AAAAMMDDHHMMSS>_test` (modo `local`).
  3. Restaura com `pg_restore --no-owner --no-privileges`, com `nice` e `ionice`. O dump só é lido: o sha256 é conferido antes e depois.
  4. Roda `scripts/stage/zerar-segredos.sql` numa transação.
  5. Aplica `prisma migrate deploy` com a pasta `backend/prisma` do `<ref>` e mede o tempo.
  6. Sobe o app do `<ref>` com todas as `FLAGS` de `backend/src/config/flags.ts` em `1`, sem URL nem token de provedor, e espera `/health` 200.
  7. Grava o log e imprime o caminho dele no stdout.
  Recusa com código 2, sem criar nada: sem `<ref>`, ref que não existe, dump ausente ou ilegível, dump mais velho que `STAGE_DUMP_MAX_H`, ensaio já de pé, outro ensaio rodando, `STAGE_PG_URL` fora de `127.0.0.1`/`localhost`. Se falhar no meio, grava `resultado: FALHOU: <passo>`, chama o `stage-down.sh` e sai 1.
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
| `STAGE_HEALTH_S` | `120` | espera máxima do `/health` |
| `STAGE_PRISMA` | `backend/node_modules/.bin/prisma` | prisma usado no `migrate deploy` |
| `STAGE_STAMP` | hora UTC | carimbo `AAAAMMDDHHMMSS` do banco e dos contêineres |
| `STAGE_PRINT_ENV=1` | | só imprime o env do app e sai 0 |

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
resultado: OK|FALHOU: <passo>
```

Campo não alcançado por causa de falha fica `-`. A P4c lê `resultado` e `dump_em`; a P4b acrescenta `volta`.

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
   time STAGE_APP_IMAGE=growthos-backend:ensaio-<sha7> scripts/stage-up.sh <ref>
   time scripts/stage-down.sh
   ```
   Meta: subir e descer em menos de 10 min somados.
4. Confira que não sobrou nada: `docker ps -a --filter label=growthos-stage=1` e `docker network ls --filter label=growthos-stage=1` vazios.
5. Para abrir o app enquanto está de pé, do seu computador: `ssh -N -L 3901:127.0.0.1:3901 root@<vps>` e abra `http://localhost:3901` (a API; login com a senha do ensaio).
