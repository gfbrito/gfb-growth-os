#!/usr/bin/env bash
# ==============================================================================
# GFB Growth OS: aplica as migrações de um <ref> fora do app e confere o banco (P4b).
#
# Uso: scripts/migrate.sh <ref>
#
# Pega backend/prisma e backend/package-lock.json do <ref> (git archive) num
# diretório temporário e roda `prisma migrate deploy` com a versão do lock.
#   MIGRATE_RUNNER=docker (padrão): node:22-alpine descartável, --memory 512m --cpus 1;
#   MIGRATE_RUNNER=local: prisma de backend/node_modules, só 127.0.0.1/localhost.
# Depois confere _prisma_migrations (nada pela metade) e pg_index (nada inválido).
# Código: 0 ok, 1 falhou, 2 uso errado. A URL do banco nunca é impressa.
# O psql recebe a URL sem senha e sem os parâmetros só do prisma (?schema=...).
# Variáveis: docs/ENSAIO.md.
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

log() { printf '[migrate %s] %s\n' "$(date +%H:%M:%S)" "$*" >&2; }
recusa() { printf '[migrate] RECUSA: %s\n' "$*" >&2; exit 2; }

REF="${1:-}"
[ -n "$REF" ] && [ $# -eq 1 ] || { echo "uso: $0 <ref>" >&2; exit 2; }

MIGRATE_REPO="${MIGRATE_REPO:-$ROOT}"
MIGRATE_RUNNER="${MIGRATE_RUNNER:-docker}"
MIGRATE_TIMEOUT_S="${MIGRATE_TIMEOUT_S:-1200}"
MIGRATE_IMAGE="${MIGRATE_IMAGE:-node:22-alpine}"
MIGRATE_PSQL_IMAGE="${MIGRATE_PSQL_IMAGE:-postgres:16-alpine}"
MIGRATE_PRISMA="${MIGRATE_PRISMA:-$ROOT/backend/node_modules/.bin/prisma}"

[[ "$MIGRATE_TIMEOUT_S" =~ ^[1-9][0-9]*$ ]] || recusa "MIGRATE_TIMEOUT_S inválido: ${MIGRATE_TIMEOUT_S}"

# ---- destino ----
if [ -n "${MIGRATE_DATABASE_URL_FILE:-}" ]; then
  [ -r "$MIGRATE_DATABASE_URL_FILE" ] || recusa "MIGRATE_DATABASE_URL_FILE ilegível"
  MIGRATE_DATABASE_URL="$(tr -d '\r\n' < "$MIGRATE_DATABASE_URL_FILE")"
fi
[ -n "${MIGRATE_DATABASE_URL:-}" ] || recusa "sem MIGRATE_DATABASE_URL (ou MIGRATE_DATABASE_URL_FILE)"
case "$MIGRATE_DATABASE_URL" in postgres://*|postgresql://*) ;; *) recusa "MIGRATE_DATABASE_URL não é postgresql://" ;; esac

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

# URL do prisma -> URL do psql (sem senha e sem parâmetro que o libpq recusa),
# PGPASSWORD (decodificada) e PGOPTIONS com o search_path do ?schema=.
psql_env() {
  local u="$1" scheme rest auth path q userinfo hostpart user pass p k out="" schema=public
  scheme="${u%%://*}"; rest="${u#*://}"
  auth="${rest%%[/?]*}"; path="${rest#"$auth"}"
  q=""
  if [[ "$path" == *\?* ]]; then q="${path#*\?}"; path="${path%%\?*}"; fi
  if [[ "$auth" == *@* ]]; then userinfo="${auth%@*}"; hostpart="${auth##*@}"; else userinfo=""; hostpart="$auth"; fi
  user="${userinfo%%:*}"
  if [[ "$userinfo" == *:* ]]; then
    pass="${userinfo#*:}"; pass="${pass//\\/\\\\}"; pass="${pass//%/\\x}"
    printf -v PGPASSWORD '%b' "$pass"; export PGPASSWORD
  fi
  if [ -n "$q" ]; then
    local ps
    IFS='&' read -ra ps <<< "$q"
    for p in "${ps[@]}"; do
      k="${p%%=*}"
      case "$k" in
        schema) schema="${p#*=}" ;;
        connection_limit|pool_timeout|pgbouncer|statement_cache_size|socket_timeout|sslaccept|sslidentity|max_connection_lifetime|max_idle_connection_lifetime) ;;
        *) out="${out:+$out&}$p" ;;
      esac
    done
  fi
  [[ "$schema" =~ ^[A-Za-z0-9_]+$ ]] || return 1
  export PGOPTIONS="-c search_path=${schema}"
  export PSQL_URL="${scheme}://${user:+$user@}${hostpart}${path}${out:+?$out}"
}
psql_env "$MIGRATE_DATABASE_URL" || recusa "?schema= inválido na MIGRATE_DATABASE_URL"

case "$MIGRATE_RUNNER" in
  docker) ;;
  local) pg_host_local "$MIGRATE_DATABASE_URL" || recusa "modo local só aceita banco em 127.0.0.1/localhost" ;;
  *) recusa "MIGRATE_RUNNER inválido: ${MIGRATE_RUNNER} (docker ou local)" ;;
esac

# ---- ref e versão do prisma ----
case "$REF" in -*) recusa "ref inválida: ${REF}" ;; esac
SHA="$(git -C "$MIGRATE_REPO" rev-parse --verify -q "${REF}^{commit}" 2>/dev/null)" || recusa "ref não existe: ${REF}"
LOCK="$(git -C "$MIGRATE_REPO" show "${SHA}:backend/package-lock.json" 2>/dev/null)" || recusa "a ref ${REF} não tem backend/package-lock.json"
PRISMA_VERSION="$(awk '
  /"node_modules\/prisma": *\{/ { f = 1; next }
  f && /"version":/ { gsub(/.*"version": *"|".*/, ""); print; exit }
  f && /^ *\}/ { exit }' <<< "$LOCK")"
[[ "$PRISMA_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || recusa "versão do prisma não achada no package-lock.json da ref ${REF}"

TMP="$(mktemp -d)"
CNAME="growthos-migrate-$$"
RODANDO=0
# Interrompido no meio: o contêiner não morre junto com o cliente docker.
cleanup() {
  rm -rf "$TMP"
  if [ "$RODANDO" = 1 ]; then docker rm -f "$CNAME" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT
trap 'exit 1' INT TERM
mkdir -p "$TMP/prisma"
git -C "$MIGRATE_REPO" archive "${SHA}:backend/prisma" | tar -x -C "$TMP/prisma" \
  || recusa "a ref ${REF} não tem backend/prisma"
printf '%s\n' "$LOCK" > "$TMP/package-lock.json"
[ -f "$TMP/prisma/schema.prisma" ] || recusa "a ref ${REF} não tem backend/prisma/schema.prisma"
chmod -R a+rX "$TMP"

export DATABASE_URL="$MIGRATE_DATABASE_URL"
NET_ARGS=()
[ -n "${MIGRATE_NETWORK:-}" ] && NET_ARGS=(--network "$MIGRATE_NETWORK")

# psql no destino; no docker, por um contêiner na mesma rede. Senha só por env.
sql() {
  if [ "$MIGRATE_RUNNER" = docker ]; then
    docker run --rm -i "${NET_ARGS[@]}" --memory 128m -e PSQL_URL -e PGPASSWORD -e PGOPTIONS "$MIGRATE_PSQL_IMAGE" \
      sh -c 'exec psql "$PSQL_URL" -v ON_ERROR_STOP=1 -qAtX -c "$1"' sh "$1"
  else
    psql "$PSQL_URL" -v ON_ERROR_STOP=1 -qAtX -c "$1"
  fi
}

# Erro do psql vira código 1, nunca "tabela não existe".
TEM_TABELA="SELECT to_regclass('_prisma_migrations') IS NOT NULL"
aplicadas() {
  local tem
  tem="$(sql "$TEM_TABELA")" || return 1
  [ "$tem" = t ] || return 0
  sql "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY 1"
}

fim() {
  printf 'aplicadas: %s\n' "$1"
  printf 'segundos: %s\n' "$2"
  printf 'resultado: %s\n' "$3"
}

before="$(aplicadas)" || { log "não consegui ler _prisma_migrations, nada foi aplicado"; fim nenhuma 0 FALHOU; exit 1; }

log "prisma@${PRISMA_VERSION} migrate deploy (${SHA:0:7}, ${MIGRATE_RUNNER}, até ${MIGRATE_TIMEOUT_S} s)"
t0=$SECONDS
rc=0
if [ "$MIGRATE_RUNNER" = docker ]; then
  # openssl: o engine do prisma precisa dele no alpine (igual ao backend/Dockerfile).
  RODANDO=1
  timeout $(( MIGRATE_TIMEOUT_S + 60 )) docker run --rm --memory 512m --cpus 1 --name "$CNAME" "${NET_ARGS[@]}" \
    -e DATABASE_URL -e CHECKPOINT_DISABLE=1 -v "$TMP:/work:ro" -w /work/prisma "$MIGRATE_IMAGE" \
    sh -c "apk add --no-cache openssl >/dev/null && exec nice -n 10 timeout ${MIGRATE_TIMEOUT_S} npx -y prisma@${PRISMA_VERSION} migrate deploy --schema /work/prisma/schema.prisma" \
    >&2 || rc=$?
  if [ "$rc" -eq 124 ]; then docker rm -f "$CNAME" >/dev/null 2>&1 || true; fi
  RODANDO=0
else
  (cd "$TMP/prisma" && CHECKPOINT_DISABLE=1 timeout "$MIGRATE_TIMEOUT_S" nice -n 10 \
    "$MIGRATE_PRISMA" migrate deploy --schema "$TMP/prisma/schema.prisma") >&2 || rc=$?
fi
SEGUNDOS=$(( SECONDS - t0 ))

falhou=0
if [ "$rc" -ne 0 ]; then
  falhou=1
  if [ "$rc" -eq 124 ] || [ "$SEGUNDOS" -ge "$MIGRATE_TIMEOUT_S" ]; then log "passou de ${MIGRATE_TIMEOUT_S} s"; else log "migrate deploy saiu com ${rc}"; fi
fi

if tem="$(sql "$TEM_TABELA")"; then
  if [ "$tem" = t ]; then
    if pela_metade="$(sql "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL ORDER BY 1")"; then
      if [ -n "$pela_metade" ]; then
        log "migração com falha: ${pela_metade//$'\n'/, }"
        falhou=1
      fi
    else
      log "não consegui ler _prisma_migrations"; falhou=1
    fi
  fi
else
  log "não consegui ler _prisma_migrations"; falhou=1
fi
if invalidos="$(sql "SELECT indexrelid::regclass FROM pg_index WHERE NOT indisvalid ORDER BY 1")"; then
  if [ -n "$invalidos" ]; then
    log "índice inválido: ${invalidos//$'\n'/, } (DROP INDEX CONCURRENTLY e criar de novo, docs/MIGRACOES.md)"
    falhou=1
  fi
else
  log "não consegui ler pg_index"; falhou=1
fi

if after="$(aplicadas)"; then
  novas="$(comm -13 <(printf '%s\n' "$before" | sed '/^$/d' | sort) <(printf '%s\n' "$after" | sed '/^$/d' | sort) | paste -sd, -)"
  novas="${novas:-nenhuma}"
else
  log "não consegui ler _prisma_migrations"; falhou=1; novas=desconhecido
fi

if [ "$falhou" = 1 ]; then
  fim "$novas" "$SEGUNDOS" FALHOU
  exit 1
fi
fim "$novas" "$SEGUNDOS" OK
