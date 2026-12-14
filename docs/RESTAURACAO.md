# Teste de restauração

`scripts/restore-test.sh` prova que um dump abre. Restaura num banco novo, conta as tabelas principais, mede o tempo, grava o resultado e apaga o banco.

## O que faz

1. Recebe um ou mais dumps: `scripts/restore-test.sh <dump> [<dump> ...]`. Aceita `pg_dump -Fc` (o do `deploy.sh`) e SQL puro em `.sql.gz`.
2. Cria `restore_<AAAAMMDDHHMMSS>_test` no Postgres de `RESTORE_PG_URL`, restaura com `--no-owner --no-privileges` (`nice -n 10` e `ionice -c3` quando existem) e um dump por vez (`flock`).
3. Lê `SHOW server_version` e conta `chat_messages`, `chat_conversations`, `leads` e `clients`. Tabela que não existe aparece como `ausente`.
4. Confere o sha256 do dump antes e depois. O script nunca escreve no dump.
5. Apaga o banco no fim, mesmo se a restauração falhar.

Só roda contra `127.0.0.1` ou `localhost`. Sai com código 2 se faltar argumento, `RESTORE_PG_URL` ou dump legível, se o host for outro, se a URL tiver parâmetros depois do `?` (como `host=` ou `service=`, que mudam o destino) ou se o banco já existir. Sai com 1 se alguma restauração falhar (inclusive se não conseguir conectar ao servidor: a linha `FALHOU` traz `não consegui conectar`). Se o banco já existe, grava `FALHOU` e sai com 2. O destino vem só de `RESTORE_PG_URL`: o script ignora `PGHOST`, `PGHOSTADDR`, `PGPORT`, `PGDATABASE`, `PGSERVICE` e `PGSERVICEFILE`. Dump `.sql.gz` com `\connect`, `\!` ou `CREATE/DROP DATABASE` (como `pg_dump -C` e `pg_dumpall`) é recusado com 1, para não sair do banco descartável.

## Variáveis

| Variável | Para que serve | Padrão |
|---|---|---|
| `RESTORE_PG_URL` | conexão de administração do Postgres descartável | obrigatória |
| `RESTORE_LOG_DIR` | pasta do log | `/root/backups/restore-tests` |
| `RESTORE_LOCK` | arquivo de trava | `/tmp/gfb-restore-test.lock` |

## Como ler o log

O stdout traz o caminho `restore-test-AAAAMMDD-HHMM.log`. Cada dump gera uma linha separada por tabulação:

`data  OK|FALHOU  dump  banco  server_version=... chat_messages=N ... tempo=Ns  sha256=...`

Linha `FALHOU` quer dizer que o dump não abriu ou mudou durante o teste. Contagem `ausente` é normal em dump sem aquela tabela.

## Outro script pode reusar

`source scripts/restore-test.sh` carrega `restore_dump <dump> <arquivo-de-log>` sem rodar nada. O arquivo não liga `set -e` nem troca o `trap` de quem carrega. `restore_dump` devolve 2 (sem encerrar o processo) quando a URL é recusada, o dump está ilegível ou não existe, ou o banco já existe. Dump que não abre devolve 1. Quem usa `source` precisa de um `trap` próprio que chame `drop_created_db`, senão o banco fica para trás se o processo morrer no meio.

## Agendamento (o coordenador agenda)

Proposta: uma vez por semana, de madrugada, sobre o último dump do `deploy.sh` e a cópia diária, com teto de CPU e memória (por exemplo `systemd-run --scope -p CPUQuota=50% -p MemoryMax=1G`). Nada foi agendado nesta tarefa.
