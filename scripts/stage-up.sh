#!/usr/bin/env bash
# ==============================================================================
# GFB Growth OS: ensaio de migração num banco restaurado, com tudo desligado (P4a).
#
# Uso: scripts/stage-up.sh <ref> [--dump <arquivo>]
#
# Passos:
#   1. pega o growthos-*.dump mais novo de $BACKUP_DIR (ou o --dump) e recusa se tiver
#      mais de STAGE_DUMP_MAX_H horas;
#   2. sobe um Postgres descartável (docker) ou cria stage_<carimbo>_test (local);
#   3. pg_restore --no-owner --no-privileges, com nice/ionice; o dump só é lido (sha256
#      antes e depois);
#   4. roda scripts/stage/zerar-segredos.sql;
#   5. git archive <ref>:backend/prisma e prisma migrate deploy, medindo o tempo;
#   6. sobe o app do <ref> com todas as FLAGS de backend/src/config/flags.ts em 1 e
#      espera /health 200;
#   7. grava $STAGE_LOG_DIR/ensaio-<sha>.log e imprime o caminho no stdout.
# Falha no meio: grava "resultado: FALHOU: <passo>" e chama scripts/stage-down.sh.
# Recusas (código 2) não criam nada. Formato do log e variáveis: docs/ENSAIO.md.
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

log() { printf '[ensaio %s] %s\n' "$(date +%H:%M:%S)" "$*" >&2; }
recusa() { printf '[ensaio] RECUSA: %s\n' "$*" >&2; exit 2; }
usage() { echo "uso: $0 <ref> [--dump <arquivo>]" >&2; exit 2; }

REF="${1:-}"
[ -n "$REF" ] || usage
shift
DUMP=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dump) DUMP="${2:-}"; [ -n "$DUMP" ] || usage; shift 2 ;;
    *) usage ;;
  esac
done

STAGE_MODE="${STAGE_MODE:-docker}"
BACKUP_DIR="${BACKUP_DIR:-/root/backups}"
STAGE_DIR="${STAGE_DIR:-/tmp/growthos-stage}"
STAGE_LOCK="${STAGE_LOCK:-/tmp/growthos-stage.lock}"
STAGE_LOG_DIR="${STAGE_LOG_DIR:-/root/backups/ensaios}"
STAGE_DUMP_MAX_H="${STAGE_DUMP_MAX_H:-24}"
STAGE_HEALTH_S="${STAGE_HEALTH_S:-120}"
STAGE_APP_PORT="${STAGE_APP_PORT:-3901}"
STAGE_PG_PORT="${STAGE_PG_PORT:-55440}"
STAGE_PRISMA="${STAGE_PRISMA:-$ROOT/backend/node_modules/.bin/prisma}"
STAGE_STAMP="${STAGE_STAMP:-$(date -u +%Y%m%d%H%M%S)}"
SQL_ZERAR="$SCRIPT_DIR/stage/zerar-segredos.sql"

[[ "$STAGE_DUMP_MAX_H" =~ ^[0-9]+$ ]] || recusa "STAGE_DUMP_MAX_H inválido: ${STAGE_DUMP_MAX_H}"
[[ "$STAGE_HEALTH_S" =~ ^[0-9]+$ ]] || recusa "STAGE_HEALTH_S inválido: ${STAGE_HEALTH_S}"
[[ "$STAGE_STAMP" =~ ^[0-9]{14}$ ]] || recusa "STAGE_STAMP inválido: ${STAGE_STAMP} (esperado AAAAMMDDHHMMSS)"
DB="stage_${STAGE_STAMP}_test"

# ---- ref ----
case "$REF" in -*) recusa "ref inválida: ${REF}" ;; esac
SHA="$(git -C "$ROOT" rev-parse --verify -q "${REF}^{commit}" 2>/dev/null)" || recusa "ref não existe: ${REF}"
FLAGS_TS="$(git -C "$ROOT" show "${SHA}:backend/src/config/flags.ts" 2>/dev/null)" || recusa "a ref ${REF} não tem backend/src/config/flags.ts"
FLAG_NAMES="$(printf '%s\n' "$FLAGS_TS" | awk '/export const FLAGS/{f=1; next} f && /^}/{exit} f' \
  | sed -nE 's/^[[:space:]]+([A-Z][A-Z0-9_]*):.*/\1/p')"
[ -n "$FLAG_NAMES" ] || recusa "lista FLAGS vazia em backend/src/config/flags.ts da ref ${REF}"

# ---- modo e conexão ----
# 0 se a URL aponta para 127.0.0.1 ou localhost. Host = parte entre // e o primeiro /,
# depois do último @; ?host= ou ?hostaddr= trocariam o host, então recusa.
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

# URL de administração com o banco trocado por $2.
pg_url_db() {
  local scheme="${1%%://*}" rest="${1#*://}" auth q=""
  auth="${rest%%/*}"
  [[ "$rest" == *\?* ]] && q="?${rest#*\?}"
  printf '%s://%s/%s%s' "$scheme" "$auth" "$2" "$q"
}

case "$STAGE_MODE" in
  docker)
    HOST_DB_URL="postgresql://stage:stage@127.0.0.1:${STAGE_PG_PORT}/${DB}"
    APP_DB_URL="postgresql://stage:stage@growthos-stage-db-${STAGE_STAMP}:5432/${DB}"
    APP_PORT_ENV=3001
    ;;
  local)
    [ -n "${STAGE_PG_URL:-}" ] || recusa "modo local sem STAGE_PG_URL"
    pg_host_local "$STAGE_PG_URL" || recusa "STAGE_PG_URL fora de 127.0.0.1/localhost"
    HOST_DB_URL="$(pg_url_db "$STAGE_PG_URL" "$DB")"
    APP_DB_URL="$HOST_DB_URL"
    APP_PORT_ENV="$STAGE_APP_PORT"
    ;;
  *) recusa "STAGE_MODE inválido: ${STAGE_MODE} (docker ou local)" ;;
esac

# Env do app: só flags de desligamento, banco do ensaio e segredos falsos.
app_env() {
  local f
  for f in $FLAG_NAMES; do printf '%s=1\n' "$f"; done
  printf 'NODE_ENV=production\n'
  printf 'DATABASE_URL=%s\n' "$APP_DB_URL"
  printf 'JWT_ACCESS_SECRET=ensaio-jwt-access-nao-usar-em-producao\n'
  printf 'JWT_REFRESH_SECRET=ensaio-jwt-refresh-nao-usar-em-producao\n'
  printf 'COOKIE_SECRET=ensaio-cookie-nao-usar\n'
  printf 'PORT=%s\n' "$APP_PORT_ENV"
}

if [ "${STAGE_PRINT_ENV:-}" = 1 ]; then
  app_env
  exit 0
fi

# ---- dump ----
if [ -z "$DUMP" ]; then
  DUMP="$(find "$BACKUP_DIR" -maxdepth 1 -type f -name 'growthos-*.dump' -printf '%T@ %p\n' 2>/dev/null \
    | sort -n | tail -n1 | cut -d' ' -f2-)" || true
  [ -n "$DUMP" ] || recusa "nenhum growthos-*.dump em ${BACKUP_DIR}"
fi
[ -f "$DUMP" ] || recusa "dump não existe: ${DUMP}"
[ -r "$DUMP" ] && [ -s "$DUMP" ] || recusa "dump ilegível ou vazio: ${DUMP}"
DUMP_MTIME="$(stat -c %Y "$DUMP")"
AGE_S=$(( $(date +%s) - DUMP_MTIME ))
[ "$AGE_S" -le $(( STAGE_DUMP_MAX_H * 3600 )) ] \
  || recusa "dump com mais de ${STAGE_DUMP_MAX_H} h: ${DUMP} (gere outro com scripts/deploy.sh dump)"
DUMP_EM="$(date -u -d "@${DUMP_MTIME}" +%Y-%m-%dT%H:%M:%SZ)"

# ---- um ensaio por vez ----
mkdir -p "$(dirname "$STAGE_LOCK")"
exec 9>>"$STAGE_LOCK"
flock -n 9 || recusa "outro ensaio rodando (trava ${STAGE_LOCK})"
[ ! -e "$STAGE_DIR/estado" ] || recusa "ensaio já de pé (${STAGE_DIR}/estado); rode scripts/stage-down.sh antes"

LOWPRIO=()
command -v nice >/dev/null 2>&1 && LOWPRIO+=(nice -n 10)
command -v ionice >/dev/null 2>&1 && LOWPRIO+=(ionice -c3)

# ---- docker: todos os comandos docker ficam aqui (a P4b troca) ----
DB_CID=""
DOCKER_NET="growthos-stage-${STAGE_STAMP}"
docker_db_up() {
  docker network create --label growthos-stage=1 "$DOCKER_NET" >/dev/null
  DB_CID="$(docker run -d --name "growthos-stage-db-${STAGE_STAMP}" --label growthos-stage=1 \
    --network "$DOCKER_NET" --cpus 1 --memory 512m -p "127.0.0.1:${STAGE_PG_PORT}:5432" \
    -e POSTGRES_USER=stage -e POSTGRES_PASSWORD=stage -e POSTGRES_DB="$DB" postgres:16-alpine)"
  local i
  # -h 127.0.0.1: o servidor temporário do initdb só ouve no socket.
  for i in $(seq 1 60); do
    docker exec "$DB_CID" pg_isready -h 127.0.0.1 -U stage -d "$DB" >/dev/null 2>&1 && return 0
    sleep 1
  done
  return 1
}
docker_restore() {
  "${LOWPRIO[@]}" docker exec -i "$DB_CID" pg_restore --no-owner --no-privileges --exit-on-error \
    -U stage -d "$DB" < "$DUMP"
}
docker_sql() { docker exec -i "$DB_CID" psql -U stage -d "$DB" -v ON_ERROR_STOP=1 -qAtX "$@"; }
docker_app_up() {
  docker run -d --name "growthos-stage-app-${STAGE_STAMP}" --label growthos-stage=1 \
    --network "$DOCKER_NET" --cpus 1 --memory 512m -p "127.0.0.1:${STAGE_APP_PORT}:3001" \
    --env-file "$STAGE_DIR/app.env" "$STAGE_APP_IMAGE" >/dev/null
}

# ---- local ----
local_db_up() { psql "$STAGE_PG_URL" -v ON_ERROR_STOP=1 -qAtX -c "CREATE DATABASE \"${DB}\"" >/dev/null; }
local_restore() {
  "${LOWPRIO[@]}" pg_restore --no-owner --no-privileges --exit-on-error -d "$HOST_DB_URL" "$DUMP"
}
local_sql() { psql "$HOST_DB_URL" -v ON_ERROR_STOP=1 -qAtX "$@"; }
local_app_up() {
  # Sessão própria (setsid) para o stage-down matar o grupo todo; sem a trava (9>&-).
  (
    while IFS= read -r line; do export "${line?}"; done < "$STAGE_DIR/app.env"
    cd "$ROOT/backend"
    exec setsid bash -c "$STAGE_APP_CMD"
  ) </dev/null >"$STAGE_DIR/app.log" 2>&1 9>&- &
  echo $! > "$STAGE_DIR/app.pid"
}

sql() { if [ "$STAGE_MODE" = docker ]; then docker_sql "$@"; else local_sql "$@"; fi; }

applied_migrations() {
  local has
  has="$(sql -c "SELECT to_regclass('public._prisma_migrations') IS NOT NULL")"
  [ "$has" = t ] || return 0
  sql -c "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY 1"
}

# ---- log ----
PASSO="inicio" RESTAURADO_S="-" SEGREDOS="-" MIGRACOES="-" MIGRACAO_S="-" APP="-" DUMP_SHA="-"
LOG_FILE="${STAGE_LOG_DIR}/ensaio-${SHA}.log"
write_log() {
  mkdir -p "$STAGE_LOG_DIR"
  {
    printf 'sha: %s\n' "$SHA"
    printf 'ref: %s\n' "$REF"
    printf 'modo: %s\n' "$STAGE_MODE"
    printf 'dump: %s\n' "$DUMP"
    printf 'dump_sha256: %s\n' "$DUMP_SHA"
    printf 'dump_em: %s\n' "$DUMP_EM"
    printf 'restaurado_s: %s\n' "$RESTAURADO_S"
    printf 'segredos: %s\n' "$SEGREDOS"
    printf 'migracoes: %s\n' "$MIGRACOES"
    printf 'migracao_s: %s\n' "$MIGRACAO_S"
    printf 'app: %s\n' "$APP"
    printf 'resultado: %s\n' "$1"
  } > "$LOG_FILE"
}

TMP_PRISMA=""
on_exit() {
  local rc=$?
  [ -n "$TMP_PRISMA" ] && rm -rf "$TMP_PRISMA"
  [ "$rc" -eq 0 ] && return 0
  write_log "FALHOU: ${PASSO}"
  log "falhou em: ${PASSO}; descendo o ensaio"
  exec 9>&-
  STAGE_MODE="$STAGE_MODE" STAGE_DIR="$STAGE_DIR" bash "$SCRIPT_DIR/stage-down.sh" >&2 || true
  printf '%s\n' "$LOG_FILE"
  exit 1
}
trap on_exit EXIT
falha() { PASSO="$1"; exit 1; }

mkdir -p "$STAGE_DIR"
printf 'modo=%s\nsha=%s\nbanco=%s\ninicio=%s\n' "$STAGE_MODE" "$SHA" "$DB" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$STAGE_DIR/estado"

# ---- 1. dump ----
PASSO="dump"
DUMP_SHA="$(sha256sum "$DUMP" | cut -d' ' -f1)"
log "dump ${DUMP} (${DUMP_EM}, sha256 ${DUMP_SHA:0:12})"

# ---- 2 e 3. banco e restauração ----
PASSO="banco"
if [ "$STAGE_MODE" = docker ]; then docker_db_up || falha banco; else local_db_up || falha banco; fi
PASSO="restaurar"
log "restaurando em ${DB}"
t0=$SECONDS
if [ "$STAGE_MODE" = docker ]; then docker_restore >&2 || falha restaurar; else local_restore >&2 || falha restaurar; fi
RESTAURADO_S=$(( SECONDS - t0 ))
[ "$(sha256sum "$DUMP" | cut -d' ' -f1)" = "$DUMP_SHA" ] || falha "dump alterado"

# ---- 4. segredos ----
PASSO="segredos"
sql -1 -f - < "$SQL_ZERAR" >/dev/null || falha segredos
SEGREDOS="zerados"

# ---- 5. migrações ----
PASSO="migracoes"
before="$(applied_migrations)" || falha migracoes
TMP_PRISMA="$(mktemp -d)"
git -C "$ROOT" archive "${SHA}:backend/prisma" | tar -x -C "$TMP_PRISMA" || falha migracoes
log "prisma migrate deploy (${SHA:0:7})"
t0=$SECONDS
(cd "$TMP_PRISMA" && env CHECKPOINT_DISABLE=1 DATABASE_URL="$HOST_DB_URL" \
  "$STAGE_PRISMA" migrate deploy --schema "$TMP_PRISMA/schema.prisma") >&2 || falha migracoes
MIGRACAO_S=$(( SECONDS - t0 ))
after="$(applied_migrations)" || falha migracoes
novas="$(comm -13 <(printf '%s\n' "$before" | sed '/^$/d' | sort) <(printf '%s\n' "$after" | sed '/^$/d' | sort) | paste -sd, -)"
MIGRACOES="${novas:-nenhuma}"

# ---- 6. app ----
PASSO="app"
app_env > "$STAGE_DIR/app.env"
chmod 600 "$STAGE_DIR/app.env"
HAS_APP=0
if [ "$STAGE_MODE" = docker ] && [ -n "${STAGE_APP_IMAGE:-}" ]; then
  docker_app_up || falha app
  HAS_APP=1
elif [ "$STAGE_MODE" = local ] && [ -n "${STAGE_APP_CMD:-}" ]; then
  local_app_up
  HAS_APP=1
fi
if [ "$HAS_APP" = 1 ]; then
  log "esperando /health em 127.0.0.1:${STAGE_APP_PORT} (até ${STAGE_HEALTH_S} s)"
  code="000"
  deadline=$(( SECONDS + STAGE_HEALTH_S ))
  while :; do
    code="$(curl -s -o /dev/null -m 5 -w '%{http_code}' "http://127.0.0.1:${STAGE_APP_PORT}/health" 2>/dev/null)" || true
    code="${code:-000}"
    [ "$code" = 200 ] && break
    [ "$SECONDS" -ge "$deadline" ] && break
    sleep 1
  done
  APP="$code"
  [ "$APP" = 200 ] || falha "app ${APP}"
else
  APP="nao_testado"
fi

PASSO="fim"
write_log "OK"
log "ensaio de pé; desça com scripts/stage-down.sh"
printf '%s\n' "$LOG_FILE"
