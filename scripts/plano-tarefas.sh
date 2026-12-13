#!/usr/bin/env bash
# Grafo de tarefas: confere o CSV, lista PRONTA-PARA-ABRIR e o caminho crítico. Só lê.
# Uso: plano-tarefas.sh --csv TAREFAS.csv [--prontas id,id | --estado ESTADO.md]
#        [--estimativas arquivo] [--serie-por-pista]
# Com --prontas, cada id vale também como PRONTA-PROD (libera X(prod)).
# Código 0 sem erro, 1 com erro no CSV (uma linha por erro, em stderr), 2 uso errado.
set -euo pipefail
exec node "$(dirname "$0")/plano-tarefas.mjs" "$@"
