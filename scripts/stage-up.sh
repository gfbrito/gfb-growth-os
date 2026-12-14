#!/usr/bin/env bash
# ==============================================================================
# GFB Growth OS: ensaio de migração num banco restaurado, com tudo desligado (P4a).
#
# Uso: scripts/stage-up.sh <ref> [--dump <arquivo>] [--volta <sha-anterior>]
#
# Passos:
#   1. pega o growthos-*.dump mais novo de $BACKUP_DIR (ou o --dump) e recusa se tiver
#      mais de STAGE_DUMP_MAX_H horas;
#   2. sobe um Postgres descartável (docker) ou cria stage_<carimbo>_test (local);
#   3. pg_restore --no-owner --no-privileges, com nice/ionice; o dump só é lido (sha256
#      antes e depois);
#   4. roda scripts/stage/zerar-segredos.sql;
#   5. scripts/migrate.sh <ref> (docker: node:22-alpine; local: prisma do backend), medindo o tempo;
#   6. sobe o app do <ref> com todas as FLAGS de backend/src/config/flags.ts em 1 e
#      espera /health 200;
#   7. com --volta: sobe o app do sha anterior no banco migrado, espera /health 200 e faz
#      um UPDATE sem efeito (BEGIN ... ROLLBACK) em cada tabela tocada pelas migrações novas;
#   8. grava $STAGE_LOG_DIR/ensaio-<sha>.log e imprime o caminho no stdout.
# STAGE_ENV_EXTRA=<arquivo>: linhas CHAVE=valor de uma lista fechada, no fim do app.env e do volta.env.
# Falha no meio: grava "resultado: FALHOU: <passo>" e chama scripts/stage-down.sh.
# Recusas (código 2) não criam nada. Formato do log e variáveis: docs/ENSAIO.md.
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

log() { printf '[ensaio %s] %s\n' "$(date +%H:%M:%S)" "$*" >&2; }
recusa() { printf '[ensaio] RECUSA: %s\n' "$*" >&2; exit 2; }
usage() { echo "uso: $0 <ref> [--dump <arquivo>] [--volta <sha-anterior>]" >&2; exit 2; }

REF="${1:-}"
[ -n "$REF" ] || usage
shift
DUMP=""
VOLTA=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dump) DUMP="${2:-}"; [ -n "$DUMP" ] || usage; shift 2 ;;
    --volta) VOLTA="${2:-}"; [ -n "$VOLTA" ] || usage; shift 2 ;;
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
STAGE_VOLTA_PORT="${STAGE_VOLTA_PORT:-$(( STAGE_APP_PORT + 1 ))}"
STAGE_SO_INSERCAO="${STAGE_SO_INSERCAO:-governance_events}"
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
flag_names() {
  awk '/export const FLAGS/{f=1; next} f && /^}/{exit} f' | sed -nE 's/^[[:space:]]+([A-Z][A-Z0-9_]*):.*/\1/p'
}
FLAG_NAMES="$(printf '%s\n' "$FLAGS_TS" | flag_names)"
[ -n "$FLAG_NAMES" ] || recusa "lista FLAGS vazia em backend/src/config/flags.ts da ref ${REF}"

VOLTA_SHA="" VOLTA_FLAGS=""
if [ -n "$VOLTA" ]; then
  case "$VOLTA" in -*) recusa "ref da volta inválida: ${VOLTA}" ;; esac
  VOLTA_SHA="$(git -C "$ROOT" rev-parse --verify -q "${VOLTA}^{commit}" 2>/dev/null)" || recusa "ref da volta não existe: ${VOLTA}"
  VOLTA_FLAGS="$(git -C "$ROOT" show "${VOLTA_SHA}:backend/src/config/flags.ts" 2>/dev/null | flag_names)" || true
  [ -n "$VOLTA_FLAGS" ] || recusa "a ref da volta ${VOLTA} não tem lista FLAGS em backend/src/config/flags.ts"
fi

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
    VOLTA_PORT_ENV=3001
    [ -z "$VOLTA" ] || [ -n "${STAGE_APP_IMAGE_VOLTA:-}" ] || recusa "--volta no modo docker sem STAGE_APP_IMAGE_VOLTA"
    ;;
  local)
    [ -n "${STAGE_PG_URL:-}" ] || recusa "modo local sem STAGE_PG_URL"
    pg_host_local "$STAGE_PG_URL" || recusa "STAGE_PG_URL fora de 127.0.0.1/localhost"
    HOST_DB_URL="$(pg_url_db "$STAGE_PG_URL" "$DB")"
    APP_DB_URL="$HOST_DB_URL"
    APP_PORT_ENV="$STAGE_APP_PORT"
    VOLTA_PORT_ENV="$STAGE_VOLTA_PORT"
    [ -z "$VOLTA" ] || [ -n "${STAGE_APP_CMD_VOLTA:-}" ] || recusa "--volta no modo local sem STAGE_APP_CMD_VOLTA"
    ;;
  *) recusa "STAGE_MODE inválido: ${STAGE_MODE} (docker ou local)" ;;
esac

# ---- STAGE_ENV_EXTRA: CHAVE=valor só de lista fechada ----
# Nunca flag de desligamento, banco, URL ou token de provedor. Valor não vai para log nem recusa.
extra_ok() {
  local LC_ALL=C
  case "$1" in
    PUBLIC_INGEST_ENABLED) [[ "$2" =~ ^[a-z_]+(,[a-z_]+)*$ ]] ;;
    META_APP_SECRET_INSTAGRAM|META_APP_SECRET_LEADGEN) [[ "$2" =~ ^[!-~]{8,256}$ ]] ;;
    NODE_OPTIONS) [[ "$2" =~ ^--max-(old|semi)-space-size=[0-9]+(\ --max-(old|semi)-space-size=[0-9]+)?$ ]] ;;
    DB_CONNECTION_LIMIT|DB_POOL_TIMEOUT) [[ "$2" =~ ^[0-9]{1,4}$ ]] ;;
    *) return 2 ;;
  esac
}
EXTRA_LINES=()
ENV_EXTRA="nenhuma"
if [ -n "${STAGE_ENV_EXTRA:-}" ]; then
  [ -f "$STAGE_ENV_EXTRA" ] && [ -r "$STAGE_ENV_EXTRA" ] || recusa "STAGE_ENV_EXTRA ilegível: ${STAGE_ENV_EXTRA}"
  extra_keys=()
  n=0
  while IFS= read -r line || [ -n "$line" ]; do
    n=$(( n + 1 ))
    [[ "$line" =~ ^[[:space:]]*(#.*)?$ ]] && continue
    [[ "$line" == *=* ]] || recusa "STAGE_ENV_EXTRA linha ${n} sem '='"
    k="${line%%=*}" v="${line#*=}"
    rc=0; extra_ok "$k" "$v" || rc=$?
    if [ "$rc" -eq 2 ]; then
      # Só mostra a chave se tiver cara de nome de variável: nada do valor vaza.
      [[ "$k" =~ ^[A-Z][A-Z0-9_]*$ ]] || recusa "STAGE_ENV_EXTRA linha ${n}: chave fora da lista"
      recusa "STAGE_ENV_EXTRA linha ${n}: chave fora da lista: ${k}"
    fi
    [ "$rc" -eq 0 ] || recusa "STAGE_ENV_EXTRA linha ${n}: valor inválido para ${k}"
    [[ " ${extra_keys[*]} " != *" $k "* ]] || recusa "STAGE_ENV_EXTRA linha ${n}: chave repetida: ${k}"
    extra_keys+=("$k")
    EXTRA_LINES+=("${k}=${v}")
  done < "$STAGE_ENV_EXTRA"
  [ "${#extra_keys[@]}" -eq 0 ] || ENV_EXTRA="$(IFS=,; printf '%s' "${extra_keys[*]}")"
  unset line k v n rc extra_keys
fi

# Chave de cifra descartável, nova a cada ensaio: o boot em produção recusa subir sem
# APP_ENCRYPTION_KEY, e os segredos do dump já foram zerados (nada cifrado a ler).
STAGE_ENC_KEY="${STAGE_ENC_KEY:-$(openssl rand -base64 32)}"

# Env do app: só flags de desligamento, banco do ensaio e segredos falsos, mais o STAGE_ENV_EXTRA no fim.
# $1 = nomes das flags, $2 = porta (padrão: os do <ref>).
app_env() {
  local f
  for f in ${1:-$FLAG_NAMES}; do printf '%s=1\n' "$f"; done
  printf 'NODE_ENV=production\n'
  printf 'DATABASE_URL=%s\n' "$APP_DB_URL"
  printf 'JWT_ACCESS_SECRET=ensaio-jwt-access-nao-usar-em-producao\n'
  printf 'JWT_REFRESH_SECRET=ensaio-jwt-refresh-nao-usar-em-producao\n'
  printf 'COOKIE_SECRET=ensaio-cookie-nao-usar\n'
  printf 'APP_ENCRYPTION_KEY=%s\n' "$STAGE_ENC_KEY"
  printf 'PORT=%s\n' "${2:-$APP_PORT_ENV}"
  [ "${#EXTRA_LINES[@]}" -eq 0 ] || printf '%s\n' "${EXTRA_LINES[@]}"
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

# ---- docker: todos os comandos docker ficam aqui (e no scripts/migrate.sh) ----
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
docker_volta_up() {
  docker run -d --name "growthos-stage-volta-${STAGE_STAMP}" --label growthos-stage=1 \
    --network "$DOCKER_NET" --cpus 1 --memory 512m -p "127.0.0.1:${STAGE_VOLTA_PORT}:3001" \
    --env-file "$STAGE_DIR/volta.env" "$STAGE_APP_IMAGE_VOLTA" >/dev/null
}
docker_volta_down() { docker rm -f "growthos-stage-volta-${STAGE_STAMP}" >/dev/null 2>&1 || true; }

# ---- local ----
local_db_up() { psql "$STAGE_PG_URL" -v ON_ERROR_STOP=1 -qAtX -c "CREATE DATABASE \"${DB}\"" >/dev/null; }
local_restore() {
  "${LOWPRIO[@]}" pg_restore --no-owner --no-privileges --exit-on-error -d "$HOST_DB_URL" "$DUMP"
}
local_sql() { psql "$HOST_DB_URL" -v ON_ERROR_STOP=1 -qAtX "$@"; }
# $1 = nome (app ou volta), $2 = comando.
local_app_up() {
  # Sessão própria (setsid) para matar o grupo todo; sem a trava (9>&-).
  (
    while IFS= read -r line; do export "${line?}"; done < "$STAGE_DIR/$1.env"
    cd "$ROOT/backend"
    exec setsid bash -c "$2"
  ) </dev/null >"$STAGE_DIR/$1.log" 2>&1 9>&- &
  echo $! > "$STAGE_DIR/$1.pid"
}
local_volta_down() {
  local pid
  [ -f "$STAGE_DIR/volta.pid" ] || return 0
  pid="$(cat "$STAGE_DIR/volta.pid")"
  kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
  for _ in $(seq 1 10); do kill -0 "$pid" 2>/dev/null || break; sleep 1; done
  kill -KILL -- "-$pid" 2>/dev/null || true
  rm -f "$STAGE_DIR/volta.pid"
}
volta_down() { if [ "$STAGE_MODE" = docker ]; then docker_volta_down; else local_volta_down; fi; }

sql() { if [ "$STAGE_MODE" = docker ]; then docker_sql "$@"; else local_sql "$@"; fi; }

applied_migrations() {
  local has
  has="$(sql -c "SELECT to_regclass('public._prisma_migrations') IS NOT NULL")"
  [ "$has" = t ] || return 0
  sql -c "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY 1"
}

# Espera /health 200 em 127.0.0.1:$1 e imprime o último código.
wait_health() {
  local code="000" deadline=$(( SECONDS + STAGE_HEALTH_S ))
  while :; do
    code="$(curl -s -o /dev/null -m 5 -w '%{http_code}' "http://127.0.0.1:$1/health" 2>/dev/null)" || true
    code="${code:-000}"
    [ "$code" = 200 ] && break
    [ "$SECONDS" -ge "$deadline" ] && break
    sleep 1
  done
  printf '%s' "$code"
}

# Tabelas de CREATE TABLE, ALTER TABLE e CREATE INDEX ... ON nas pastas $@ do <ref>.
tabelas_tocadas() {
  local f
  for f in "$@"; do
    git -C "$ROOT" show "${SHA}:backend/prisma/migrations/${f}/migration.sql"
    printf '\n;\n'
  done | perl -0777 -ne '
    s/--[^\n]*//g;
    while (/\b(?:CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?|ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?|CREATE\s+(?:UNIQUE\s+)?INDEX\b[^;]*?\bON\s+(?:ONLY\s+)?)((?:"?\w+"?\.)?"?\w+"?)/gi) {
      my $t = (split /\./, $1)[-1];
      if ($t =~ /^"(.*)"$/) { $t = $1 } else { $t = lc $t }
      print "$t\n";
    }' | sort -u
}

# UPDATE sem efeito numa linha de cada tabela, dentro de BEGIN ... ROLLBACK.
gravar_tabelas() {
  local t col res=() tabs
  tabs="$(tabelas_tocadas "$@")" || return 1
  for t in $tabs; do
    if [[ ",${STAGE_SO_INSERCAO}," == *",${t},"* ]]; then
      res+=("${t}=so_insercao")
      continue
    fi
    col="$(sql -c "SELECT quote_ident(attname) FROM pg_attribute WHERE attrelid = to_regclass(quote_ident('${t}')) AND attnum > 0 AND NOT attisdropped ORDER BY attnum LIMIT 1")" || col=""
    if [ -z "$col" ]; then VOLTA_TABELAS="${t}=sem_tabela"; return 1; fi
    printf "SET lock_timeout = '5s';\nBEGIN;\nUPDATE \"%s\" SET %s = %s WHERE ctid = (SELECT ctid FROM \"%s\" LIMIT 1);\nROLLBACK;\n" \
      "$t" "$col" "$col" "$t" | sql -f - >/dev/null 2>&1 || { VOLTA_TABELAS="${t}=falhou"; return 1; }
    res+=("${t}=ok")
  done
  VOLTA_TABELAS="$(IFS=,; printf '%s' "${res[*]}")"
  VOLTA_TABELAS="${VOLTA_TABELAS:-nenhuma}"
}

# ---- log ----
PASSO="inicio" RESTAURADO_S="-" SEGREDOS="-" MIGRACOES="-" MIGRACAO_S="-" APP="-" DUMP_SHA="-"
VOLTA_RES="-" VOLTA_TABELAS="-"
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
    printf 'volta: %s\n' "$VOLTA_RES"
    printf 'volta_tabelas: %s\n' "$VOLTA_TABELAS"
    printf 'env_extra: %s\n' "$ENV_EXTRA"
    printf 'resultado: %s\n' "$1"
  } > "$LOG_FILE"
}

on_exit() {
  local rc=$?
  [ "$rc" -eq 0 ] && return 0
  [ -n "$VOLTA" ] && volta_down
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
log "scripts/migrate.sh (${SHA:0:7})"
t0=$SECONDS
if [ "$STAGE_MODE" = docker ]; then
  MIGRATE_RUNNER=docker MIGRATE_NETWORK="$DOCKER_NET" MIGRATE_DATABASE_URL="$APP_DB_URL" \
    bash "$SCRIPT_DIR/migrate.sh" "$SHA" >&2 9>&- || falha migracoes
else
  MIGRATE_RUNNER=local MIGRATE_PRISMA="$STAGE_PRISMA" MIGRATE_DATABASE_URL="$HOST_DB_URL" \
    bash "$SCRIPT_DIR/migrate.sh" "$SHA" >&2 9>&- || falha migracoes
fi
MIGRACAO_S=$(( SECONDS - t0 ))
after="$(applied_migrations)" || falha migracoes
novas="$(comm -13 <(printf '%s\n' "$before" | sed '/^$/d' | sort) <(printf '%s\n' "$after" | sed '/^$/d' | sort) | paste -sd, -)"
MIGRACOES="${novas:-nenhuma}"

# ---- 6. app ----
PASSO="app"
app_env > "$STAGE_DIR/app.env"
chmod 600 "$STAGE_DIR/app.env"
[ "$ENV_EXTRA" = nenhuma ] || log "env extra: ${ENV_EXTRA}"
HAS_APP=0
if [ "$STAGE_MODE" = docker ] && [ -n "${STAGE_APP_IMAGE:-}" ]; then
  docker_app_up || falha app
  HAS_APP=1
elif [ "$STAGE_MODE" = local ] && [ -n "${STAGE_APP_CMD:-}" ]; then
  local_app_up app "$STAGE_APP_CMD"
  HAS_APP=1
fi
if [ "$HAS_APP" = 1 ]; then
  log "esperando /health em 127.0.0.1:${STAGE_APP_PORT} (até ${STAGE_HEALTH_S} s)"
  APP="$(wait_health "$STAGE_APP_PORT")"
  [ "$APP" = 200 ] || falha "app ${APP}"
else
  APP="nao_testado"
fi

# ---- 7. volta ----
PASSO="volta"
if [ -n "$VOLTA" ]; then
  app_env "$VOLTA_FLAGS" "$VOLTA_PORT_ENV" > "$STAGE_DIR/volta.env"
  chmod 600 "$STAGE_DIR/volta.env"
  log "volta: app do ${VOLTA_SHA:0:7} em 127.0.0.1:${STAGE_VOLTA_PORT}"
  if [ "$STAGE_MODE" = docker ]; then
    docker_volta_up || { VOLTA_RES="FALHOU subir"; falha volta; }
  else
    local_app_up volta "$STAGE_APP_CMD_VOLTA"
  fi
  code="$(wait_health "$STAGE_VOLTA_PORT")"
  [ "$code" = 200 ] || { VOLTA_RES="FALHOU health ${code}"; falha volta; }
  IFS=, read -r -a novas_arr <<< "${novas:-}"
  gravar_tabelas "${novas_arr[@]}" || { VOLTA_RES="FALHOU gravacao ${VOLTA_TABELAS%%=*}"; falha volta; }
  volta_down
  VOLTA_RES="OK ${VOLTA_SHA}"
else
  VOLTA_RES="nao_feita"
fi

PASSO="fim"
write_log "OK"
log "ensaio de pé; desça com scripts/stage-down.sh"
printf '%s\n' "$LOG_FILE"
