#!/bin/bash
# Restaura dumps num banco descartável, conta tabelas, mede o tempo e apaga o banco.
# Uso: scripts/restore-test.sh <dump> [<dump> ...]
# Só roda contra Postgres local (RESTORE_PG_URL com host 127.0.0.1 ou localhost).
# Pode ser carregado com `source`: restore_dump fica disponível para outro script.

RESTORE_PG_URL="${RESTORE_PG_URL:-}"
RESTORE_LOCK="${RESTORE_LOCK:-/tmp/gfb-restore-test.lock}"
RESTORE_LOG_DIR="${RESTORE_LOG_DIR:-/root/backups/restore-tests}"
TABLES="chat_messages chat_conversations leads clients"

# Mensagens vão para stderr: o stdout leva só o caminho do log.
rlog() { printf '[restore-test] %s\n' "$*" >&2; }
# rdie só vale no fluxo principal (main); funções reusáveis usam rlog e return.
rdie() { printf '[restore-test] ERRO: %s\n' "$*" >&2; exit 2; }

CREATED_DB=""
LAST_STAMP=""

# Host da URL, lido da mesma parte que o libpq usa: entre "//" e o primeiro "/" ou "?",
# depois do último "@" dessa parte, até ":".
url_host() {
  local rest="${1#*://}"
  rest="${rest%%[/?]*}"
  rest="${rest##*@}"
  printf '%s' "${rest%%:*}"
}

# URL do mesmo servidor apontando para o banco $2 (check_target já barrou query string).
url_with_db() {
  local authority="${1#*://}"
  authority="${authority%%/*}"
  printf '%s//%s/%s' "${1%%//*}" "$authority" "$2"
}

# Devolve 2 se a URL não for de Postgres local. Query string é recusada porque
# host=, hostaddr= e service= mudam o destino; vírgula no host também (vários hosts).
check_target() {
  [ -n "$RESTORE_PG_URL" ] || { rlog "ERRO: defina RESTORE_PG_URL (conexão de administração do Postgres descartável)"; return 2; }
  # O libpq completa a conexão com estas variáveis: não deixa o ambiente mudar o destino.
  unset PGHOSTADDR PGSERVICE PGSERVICEFILE PGHOST PGPORT PGDATABASE
  local url="$RESTORE_PG_URL" host
  case "$url" in postgres://* | postgresql://*) ;; *) rlog "ERRO: RESTORE_PG_URL deve ser uma URL postgresql://"; return 2 ;; esac
  case "$url" in *\?*) rlog "ERRO: RESTORE_PG_URL não pode ter parâmetros depois do ?"; return 2 ;; esac
  case "${url#*://}" in *,*) rlog "ERRO: RESTORE_PG_URL não pode ter mais de um host"; return 2 ;; esac
  host="$(url_host "$url")"
  case "$host" in
    127.0.0.1 | localhost) ;;
    *) rlog "ERRO: RESTORE_PG_URL deve apontar para 127.0.0.1 ou localhost"; return 2 ;;
  esac
}

drop_created_db() {
  [ -n "$CREATED_DB" ] || return 0
  psql "$RESTORE_PG_URL" -qAt -c "DROP DATABASE IF EXISTS \"${CREATED_DB}\" WITH (FORCE)" >/dev/null 2>&1 \
    || rlog "não consegui apagar o banco ${CREATED_DB}"
  CREATED_DB=""
}

# Conta linhas de uma tabela; "ausente" se ela não existe.
count_table() {
  local url="$1" t="$2" ok
  ok="$(psql "$url" -qAt -c "SELECT to_regclass('public.${t}') IS NOT NULL")" || return 1
  if [ "$ok" = "t" ]; then
    psql "$url" -qAt -c "SELECT count(*) FROM public.\"${t}\""
  else
    printf 'ausente'
  fi
}

# Restaura o conteúdo do dump $1 no banco $2 (URL $3).
load_dump() {
  local dump="$1" url="$3"
  local pre=()
  command -v nice >/dev/null && pre+=(nice -n 10)
  command -v ionice >/dev/null && pre+=(ionice -c3)
  if [[ "$dump" == *.sql.gz ]]; then
    gzip -t "$dump" || return 1
    # Dump com \connect, \! ou CREATE/DROP DATABASE sairia do banco descartável.
    if ! gzip -dc "$dump" | awk '/^COPY .* FROM stdin;$/{c=1} c&&/^\\\.$/{c=0;next} !c&&(/^\\(connect|c|!)( |$)/||/^(CREATE|DROP) DATABASE /){f=1} END{exit f}'; then
      rlog "dump recusado: tem \\connect, \\! ou CREATE/DROP DATABASE"; return 1
    fi
    # Sem dono e sem permissões, como no formato custom.
    # O filtro não toca nas linhas de dados dos blocos COPY.
    # pipefail em subshell: falha do gzip no meio do pipeline derruba a restauração.
    (
      set -o pipefail
      gzip -dc "$dump" | awk '/^COPY .* FROM stdin;$/{c=1} c&&/^\\\.$/{c=0;print;next} !c&&(/^ALTER .* OWNER TO /||/^(GRANT|REVOKE) /){next} {print}' \
        | "${pre[@]}" psql "$url" -q -v ON_ERROR_STOP=1 -o /dev/null
    )
  else
    pg_restore -l "$dump" >/dev/null || return 1
    "${pre[@]}" pg_restore --no-owner --no-privileges -d "$url" "$dump"
  fi
}

# Restaura um dump, anota o resultado e apaga o banco. $1 = dump, $2 = arquivo de log.
# Devolve 0 se restaurou, 1 se falhou, 2 se o banco já existe. Falta de condição de uso sai com 2 (check_target).
restore_dump() {
  local dump="$1" logfile="$2" n stamp name url sha_before sha_after start end secs version counts t status="OK" detail=""
  check_target || return 2
  [ -r "$dump" ] && [ -f "$dump" ] || { rlog "dump ilegível: ${dump}"; return 2; }

  # Dois bancos no mesmo segundo teriam o mesmo nome: espera o carimbo mudar.
  stamp="$(date +%Y%m%d%H%M%S)"
  while [ "$stamp" = "$LAST_STAMP" ]; do sleep 1; stamp="$(date +%Y%m%d%H%M%S)"; done
  LAST_STAMP="$stamp"
  name="restore_${stamp}_test"
  url="$(url_with_db "$RESTORE_PG_URL" "$name")"

  sha_before="$(sha256sum "$dump" | cut -d' ' -f1)"
  start="$(date +%s.%N)"
  local existe rcx=0 pular=0 rc=0
  existe="$(psql "$RESTORE_PG_URL" -qAt -c "SELECT count(*) FROM pg_database WHERE datname='${name}'")" || rcx=$?
  if [ "$rcx" -ne 0 ] || ! [[ "$existe" =~ ^[0-9]+$ ]]; then
    status="FALHOU"; detail="não consegui conectar"; pular=1
  elif [ "$existe" -gt 0 ]; then
    status="FALHOU"; detail="o banco já existe"; pular=1; rc=2
  fi

  if [ "$pular" -eq 1 ]; then :
  else
  rlog "restaurando ${dump} em ${name}"
  if psql "$RESTORE_PG_URL" -qAt -c "CREATE DATABASE \"${name}\"" >/dev/null; then
    CREATED_DB="$name"
    # Chamada dentro de `||` desliga o errexit: cada passo confere o próprio código.
    if ! load_dump "$dump" "$name" "$url"; then
      status="FALHOU"; detail="restauração falhou"
    elif ! version="$(psql "$url" -qAt -c 'SHOW server_version')" || [ -z "$version" ]; then
      status="FALHOU"; detail="não li a versão do servidor"
    else
      counts=""
      for t in $TABLES; do
        if ! n="$(count_table "$url" "$t")" || [ -z "$n" ]; then
          status="FALHOU"; detail="não consegui contar ${t}"; break
        fi
        counts+=" ${t}=${n}"
      done
      [ "$status" = "OK" ] && detail="server_version=${version}${counts}"
    fi
  else
    status="FALHOU"; detail="não consegui criar o banco"
  fi
  fi

  end="$(date +%s.%N)"
  secs="$(awk -v a="$start" -v b="$end" 'BEGIN{printf "%.1f", b-a}')"
  drop_created_db

  sha_after="$(sha256sum "$dump" | cut -d' ' -f1)"
  if [ "$sha_before" != "$sha_after" ]; then
    status="FALHOU"
    detail="o dump mudou durante a restauração"
  fi

  mkdir -p "$(dirname "$logfile")"
  printf '%s\t%s\t%s\t%s\t%s\ttempo=%ss\tsha256=%s\n' \
    "$(date +%Y-%m-%dT%H:%M:%S%z)" "$status" "$(basename "$dump")" "$name" "$detail" "$secs" "$sha_before" >> "$logfile"
  rlog "${status}: $(basename "$dump") em ${secs}s"
  [ "$rc" -ne 0 ] && return "$rc"
  [ "$status" = "OK" ]
}

main() {
  set -euo pipefail
  trap drop_created_db EXIT
  [ "$#" -ge 1 ] || rdie "uso: restore-test.sh <dump> [<dump> ...]"
  local f
  for f in "$@"; do
    [ -f "$f" ] && [ -r "$f" ] || rdie "dump ilegível: ${f}"
  done
  check_target || exit 2

  mkdir -p "$(dirname "$RESTORE_LOCK")"
  exec 7>>"$RESTORE_LOCK"
  flock 7

  local logfile="${RESTORE_LOG_DIR}/restore-test-$(date +%Y%m%d-%H%M).log" rc=0 r
  mkdir -p "$RESTORE_LOG_DIR"
  for f in "$@"; do
    r=0
    restore_dump "$f" "$logfile" || r=$?
    if [ "$r" -eq 2 ]; then rc=2; elif [ "$r" -ne 0 ] && [ "$rc" -eq 0 ]; then rc=1; fi
  done
  printf '%s\n' "$logfile"
  return "$rc"
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  main "$@"
fi
