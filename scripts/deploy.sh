#!/usr/bin/env bash
# ==============================================================================
# GFB Growth OS: deploy pelo Easypanel (projeto "grupos"), sem registry.
#
# Uso (na raiz do repositório, no VPS):
#   scripts/deploy.sh backend            # dump do banco + backend
#   scripts/deploy.sh frontend           # só o frontend (sem dump)
#   scripts/deploy.sh all                # dump + backend + frontend
#
# Passos:
#   1. aborta se a árvore git não estiver limpa (o que sobe é o HEAD commitado);
#   2. backend: pg_dump -Fc do growthos-db em /root/backups/growthos-AAAAMMDD-HHMM-pre-<sha>.dump
#      (aborta se o dump falhar ou sair vazio);
#   3. git archive HEAD:<pasta> → /etc/easypanel/projects/grupos/.uploads/<serviço>.tar.gz;
#   4. tRPC services.app.uploadCodeArchive → services.app.deployService {forceRebuild:true}
#      (a chamada do deploy pode dar timeout; o build continua no Easypanel);
#   5. espera um container novo de cada serviço e o /health responder 200 (até HEALTH_WAIT_S s).
# Os testes puros rodam no build da imagem (RUN npm test no backend/Dockerfile):
# teste quebrado = build quebrado = a versão anterior continua no ar.
#
# Variáveis (opcionais):
#   EASYPANEL_URL      default http://127.0.0.1:3000
#   EASYPANEL_TOKEN_FILE default /root/.easypanel-token
#   HEALTH_URL         default https://cliente.gfbdigital.com.br/health
#   HEALTH_WAIT_S      default 600
#   DB_SERVICE         default grupos_growthos-db   (prefixo do container do Postgres)
#   DB_USER / DB_NAME  default growthos / growthos
#   BACKUP_DIR         default /root/backups
#   SKIP_DUMP=1        pula o dump (só para deploy de frontend; não use com migration)
# ==============================================================================
set -euo pipefail

TARGET="${1:-}"
case "$TARGET" in
  backend|frontend|all) ;;
  *) echo "uso: $0 backend|frontend|all" >&2; exit 2 ;;
esac

PROJECT="grupos"
EASYPANEL_URL="${EASYPANEL_URL:-http://127.0.0.1:3000}"
EASYPANEL_TOKEN_FILE="${EASYPANEL_TOKEN_FILE:-/root/.easypanel-token}"
UPLOADS_DIR="/etc/easypanel/projects/${PROJECT}/.uploads"
HEALTH_URL="${HEALTH_URL:-https://cliente.gfbdigital.com.br/health}"
HEALTH_WAIT_S="${HEALTH_WAIT_S:-600}"
DB_SERVICE="${DB_SERVICE:-grupos_growthos-db}"
DB_USER="${DB_USER:-growthos}"
DB_NAME="${DB_NAME:-growthos}"
BACKUP_DIR="${BACKUP_DIR:-/root/backups}"

log() { printf '[deploy %s] %s\n' "$(date +%H:%M:%S)" "$*"; }
die() { printf '[deploy] ERRO: %s\n' "$*" >&2; exit 1; }

REPO_ROOT="$(git rev-parse --show-toplevel)" || die "rode dentro do repositório"
cd "$REPO_ROOT"

# 1. Árvore limpa
if [ -n "$(git status --porcelain)" ]; then
  git status --short >&2
  die "árvore git suja: faça commit ou stash antes do deploy"
fi
SHA="$(git rev-parse --short HEAD)"
BRANCH="$(git rev-parse --abbrev-ref HEAD)"
log "commit ${SHA} (branch ${BRANCH})"

[ -r "$EASYPANEL_TOKEN_FILE" ] || die "token do Easypanel não encontrado em ${EASYPANEL_TOKEN_FILE}"
EASYPANEL_TOKEN="$(tr -d '[:space:]' < "$EASYPANEL_TOKEN_FILE")"
[ -n "$EASYPANEL_TOKEN" ] || die "token do Easypanel vazio"
command -v curl >/dev/null || die "curl não instalado"

# Chamada tRPC (mutation) ao Easypanel. $1 = procedimento, $2 = JSON do input. Timeout opcional em $3.
trpc() {
  local proc="$1" input="$2" max="${3:-120}"
  curl -sS --fail-with-body --max-time "$max" \
    -X POST "${EASYPANEL_URL}/api/trpc/${proc}" \
    -H "Authorization: Bearer ${EASYPANEL_TOKEN}" \
    -H "Content-Type: application/json" \
    --data "{\"json\":${input}}"
}

# 2. Dump do banco antes de qualquer deploy de backend (migrations rodam no start do container)
dump_db() {
  if [ "${SKIP_DUMP:-0}" = "1" ]; then
    log "SKIP_DUMP=1: dump pulado"
    return
  fi
  local cid out
  cid="$(docker ps --filter "name=${DB_SERVICE}" --format '{{.ID}}' | head -n1)"
  [ -n "$cid" ] || die "container do Postgres (${DB_SERVICE}) não encontrado"
  mkdir -p "$BACKUP_DIR"
  out="${BACKUP_DIR}/growthos-$(date +%Y%m%d-%H%M)-pre-${SHA}.dump"
  log "pg_dump → ${out}"
  if ! docker exec "$cid" pg_dump -U "$DB_USER" -d "$DB_NAME" -Fc > "$out"; then
    rm -f "$out"
    die "pg_dump falhou: deploy abortado"
  fi
  [ -s "$out" ] || { rm -f "$out"; die "dump vazio: deploy abortado"; }
  chmod 600 "$out"
  log "dump ok ($(du -h "$out" | cut -f1))"
}

# 3 e 4. Pacote do código + upload + rebuild
deploy_service() {
  local dir="$1" svc="$2" archive
  archive="${UPLOADS_DIR}/${svc}.tar.gz"
  mkdir -p "$UPLOADS_DIR"
  log "git archive HEAD:${dir} → ${archive}"
  git archive --format=tar.gz -o "$archive" "HEAD:${dir}"
  log "uploadCodeArchive ${svc}"
  trpc "services.app.uploadCodeArchive" \
    "{\"projectName\":\"${PROJECT}\",\"serviceName\":\"${svc}\",\"archivePath\":\"${archive}\"}" >/dev/null \
    || die "uploadCodeArchive falhou para ${svc}"
  log "deployService ${svc} (forceRebuild)"
  # O build é longo: o Easypanel pode não responder a tempo, mas o deploy segue.
  if ! trpc "services.app.deployService" \
    "{\"projectName\":\"${PROJECT}\",\"serviceName\":\"${svc}\",\"forceRebuild\":true}" 60 >/dev/null; then
    log "deployService sem resposta a tempo (normal em build longo); acompanhando pelo /health"
  fi
}

# 5. Espera um container NOVO do serviço (criado depois do início do deploy) e o /health 200.
#    Só o /health não basta: durante o build o container antigo continua respondendo 200.
new_container_up() {
  local svc="$1" id created
  for id in $(docker ps --filter "name=${PROJECT}_${svc}" --format '{{.ID}}'); do
    created="$(date -d "$(docker inspect -f '{{.Created}}' "$id")" +%s 2>/dev/null || echo 0)"
    [ "$created" -ge "$DEPLOY_STARTED" ] && return 0
  done
  return 1
}

wait_health() {
  local svc="$1" deadline=$(( $(date +%s) + HEALTH_WAIT_S )) code=""
  log "aguardando container novo de ${svc} e ${HEALTH_URL} (até ${HEALTH_WAIT_S}s)"
  while [ "$(date +%s)" -lt "$deadline" ]; do
    if new_container_up "$svc"; then
      code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$HEALTH_URL" || true)"
      if [ "$code" = "200" ]; then
        log "${svc} novo no ar e /health 200: deploy de ${SHA} concluído"
        return 0
      fi
    fi
    sleep 10
  done
  die "${svc}: sem container novo com /health 200 em ${HEALTH_WAIT_S}s (último código: ${code:-n/d}). Ver logs no Easypanel; dump em ${BACKUP_DIR}."
}

DEPLOY_STARTED="$(date +%s)"
if [ "$TARGET" = "backend" ] || [ "$TARGET" = "all" ]; then
  dump_db
  deploy_service backend growthos-backend
fi
if [ "$TARGET" = "frontend" ] || [ "$TARGET" = "all" ]; then
  deploy_service frontend growthos-frontend
fi
if [ "$TARGET" = "backend" ] || [ "$TARGET" = "all" ]; then
  wait_health growthos-backend
fi
if [ "$TARGET" = "frontend" ] || [ "$TARGET" = "all" ]; then
  wait_health growthos-frontend
fi
