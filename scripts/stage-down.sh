#!/usr/bin/env bash
# ==============================================================================
# GFB Growth OS: desce o ensaio do scripts/stage-up.sh, sem sobra (P4a).
#
# Uso: scripts/stage-down.sh
#   docker: docker rm -f de todo contêiner com rótulo growthos-stage=1 (e as redes);
#   local:  DROP DATABASE de todo stage_<carimbo>_test em STAGE_PG_URL (127.0.0.1/localhost);
#   os dois: para o app local (app.pid) e apaga STAGE_DIR.
# Roda de novo sem erro quando não há nada. Sai 1 se sobrou algo, 2 em configuração errada.
# ==============================================================================
set -uo pipefail

STAGE_MODE="${STAGE_MODE:-docker}"
STAGE_DIR="${STAGE_DIR:-/tmp/growthos-stage}"
DB_REGEX='^stage_[0-9]{14}_test$'

log() { printf '[ensaio-down %s] %s\n' "$(date +%H:%M:%S)" "$*" >&2; }
recusa() { printf '[ensaio-down] RECUSA: %s\n' "$*" >&2; exit 2; }

case "$STAGE_DIR" in ""|/|/root|/tmp|/home) recusa "STAGE_DIR perigoso: '${STAGE_DIR}'" ;; esac

# Mesmo teste de host do stage-up.sh.
pg_host_local() {
  local u="$1" auth q
  case "$u" in postgres://*|postgresql://*) ;; *) return 1 ;; esac
  u="${u#*://}"
  auth="${u%%/*}"
  auth="${auth##*@}"
  [[ "$auth" =~ ^(127\.0\.0\.1|localhost)(:[0-9]+)?$ ]] || return 1
  if [[ "$u" == *\?* ]]; then
    q="&${u#*\?}"
    [[ "$q" == *"&host="* || "$q" == *"&hostaddr="* ]] && return 1
  fi
  return 0
}

case "$STAGE_MODE" in
  docker) ;;
  local)
    [ -n "${STAGE_PG_URL:-}" ] || recusa "modo local sem STAGE_PG_URL"
    pg_host_local "$STAGE_PG_URL" || recusa "STAGE_PG_URL fora de 127.0.0.1/localhost"
    ;;
  *) recusa "STAGE_MODE inválido: ${STAGE_MODE} (docker ou local)" ;;
esac

# ---- app local ----
if [ -f "$STAGE_DIR/app.pid" ]; then
  pid="$(cat "$STAGE_DIR/app.pid")"
  if [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null; then
    log "parando o app (pid ${pid})"
    kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null
    for _ in $(seq 1 10); do kill -0 "$pid" 2>/dev/null || break; sleep 1; done
    kill -KILL -- "-$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null
  fi
fi

sobra=0
case "$STAGE_MODE" in
  docker)
    ids="$(docker ps -aq --filter label=growthos-stage=1)"
    # shellcheck disable=SC2086
    [ -n "$ids" ] && { log "removendo contêineres: $(echo $ids)"; docker rm -f $ids >/dev/null; }
    nets="$(docker network ls -q --filter label=growthos-stage=1)"
    # shellcheck disable=SC2086
    [ -n "$nets" ] && docker network rm $nets >/dev/null
    [ -z "$(docker ps -aq --filter label=growthos-stage=1)" ] || { log "sobrou contêiner growthos-stage=1"; sobra=1; }
    [ -z "$(docker network ls -q --filter label=growthos-stage=1)" ] || { log "sobrou rede growthos-stage=1"; sobra=1; }
    ;;
  local)
    q="SELECT datname FROM pg_database WHERE datname ~ '${DB_REGEX}' ORDER BY 1"
    dbs="$(psql "$STAGE_PG_URL" -qAtX -c "$q")" || { log "não consegui listar os bancos"; exit 1; }
    for db in $dbs; do
      [[ "$db" =~ $DB_REGEX ]] || continue
      log "apagando banco ${db}"
      psql "$STAGE_PG_URL" -qAtX -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS \"${db}\" WITH (FORCE)" >/dev/null
    done
    left="$(psql "$STAGE_PG_URL" -qAtX -c "$q")" || { log "não consegui conferir os bancos"; exit 1; }
    [ -z "$left" ] || { log "sobrou banco: ${left//$'\n'/, }"; sobra=1; }
    ;;
esac

rm -rf -- "$STAGE_DIR"
[ ! -e "$STAGE_DIR" ] || { log "sobrou ${STAGE_DIR}"; sobra=1; }

if [ "$sobra" = 1 ]; then
  log "ensaio desceu com sobra"
  exit 1
fi
log "ensaio desceu, sem sobra"
