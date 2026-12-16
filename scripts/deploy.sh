#!/usr/bin/env bash
# ==============================================================================
# GFB Growth OS: deploy pelo Easypanel (projeto "grupos"), sem registry.
#
# Uso (só no clone de deploy, /root/gfb-wt/deploy):
#   scripts/deploy.sh backend|frontend|all <ref> --autorizou <nome> [--tarefa <id> --motivo <texto>]
#   scripts/deploy.sh migrate <ref> --autorizou <nome>  # só aplica as migrações novas do <ref>
#   scripts/deploy.sh dump                # só gera o dump do banco e imprime o caminho
#
# <ref> é commit ou tag (ex.: origin/main depois de git fetch). O sha no ar de cada
# serviço é o da tag prod/* ou rollback/* mais recente do clone com Alvo igual ao
# serviço ou "all" (a tag-base não tem Alvo e vale para os dois); git fetch --tags antes.
# Em "all" a ref é comparada com o sha no ar do backend e com o do frontend.
#   - ref descendente do sha no ar: DEPLOY;
#   - ref ancestral: ROLLBACK, exige --tarefa e --motivo;
#   - ref divergente (ou sem tag no clone): recusa, salvo FORCE=1;
#   - "all" que avança um serviço e volta o outro: recusa (faça um alvo por vez).
#
# Passos:
#   1. recusa fora do clone de deploy, árvore suja, trava ocupada e carga acima de LOAD_MAX;
#   1b. backend com pasta nova em backend/prisma/migrations (git diff --diff-filter=A do sha
#      no ar do backend até o <ref>), antes do dump e do Easypanel: recusa SKIP_DUMP=1; exige
#      $ENSAIO_LOG_DIR/ensaio-<sha>.log com "resultado: OK", "volta: OK <sha no ar>" e
#      dump_em de até ENSAIO_MAX_H horas; roda cada scripts/precheck/<pasta>.sql do <ref> no
#      banco real (docker exec psql, BEGIN READ ONLY ... ROLLBACK) e recusa se vier linha;
#   2. backend: pg_dump -Fc em $BACKUP_DIR/growthos-AAAAMMDD-HHMM-pre-<sha>.dump;
#   2b. com migração nova e DEPLOY_MIGRATE_ANTES=1: scripts/migrate.sh <sha> (MIGRATE_RUNNER=docker);
#      se falhar, para antes do upload. Desligada, a migração roda no start do contêiner;
#   3. git archive <sha>:<pasta> com o sha em scripts/BUILD_SHA (backend) ou
#      public/BUILD_SHA.txt (frontend) → $UPLOADS_DIR/<serviço>.tar.gz;
#   4. POST /api/upload-code/<projeto>/<serviço> (multipart; o Easypanel já dispara o deploy);
#   5. espera contêiner novo e /health 200 (frontend: FRONT_HEALTH_URL 200); confere o
#      BUILD_SHA dentro do contêiner novo; depois, pela rede, até LIVE_SHA_WAIT_S: backend
#      pelo buildSha do HEALTH_READY_URL (token de HEALTH_TOKEN_FILE; sem arquivo segue e
#      marca READY-NAO-CONFERIDO), frontend pelo FRONT_HEALTH_URL/BUILD_SHA.txt;
#   6. tag anotada prod/AAAAMMDD-HHMM-<sha7> em UTC (volta: rollback/...; "-2", "-3"...
#      se já houver tag no mesmo minuto), empurrada para $TAG_REMOTE;
#   7. uma linha em $DEPLOYS_LOG. Com o log vazio, antes ele é refeito a partir das tags
#      (com só a tag-base, sai uma linha BASE).
#
# migrate <ref>: passo 1 e 1b, dump pre-migrate-<sha>, scripts/migrate.sh <ref> e linha MIGRATE
# no $DEPLOYS_LOG. Sem pasta nova sai 0 com "nada a migrar".
#
# deploys.log, uma linha por deploy, campos separados por TAB:
#   data  sha  alvo  tipo(BASE|DEPLOY|ROLLBACK|MIGRATE)  ids  desfeitos  autorizou  dump  tag  obs
# ids vêm do título do squash "[<id>] ..." em git log --first-parent <anterior>..<sha>,
# com <anterior> do mesmo serviço; na volta, ids = --tarefa e desfeitos = ids de <sha>..<anterior>.
#
# Variáveis (opcionais):
#   DEPLOY_CLONE       default /root/gfb-wt/deploy
#   EASYPANEL_URL      default http://127.0.0.1:3000
#   EASYPANEL_TOKEN_FILE default /root/.easypanel-token
#   UPLOADS_DIR        default /etc/easypanel/projects/grupos/.uploads
#   HEALTH_URL         default https://cliente.gfbdigital.com.br/health
#   HEALTH_WAIT_S      default 600
#   HEALTH_READY_URL   default ${HEALTH_URL%/}/ready
#   HEALTH_TOKEN_FILE  default /root/.growthos-health-token (X-Health-Token; vai ao curl por
#                      arquivo temporário 600, nunca na linha de comando)
#   FRONT_HEALTH_URL   default https://cliente.gfbdigital.com.br/ (espera e BUILD_SHA.txt do frontend)
#   LIVE_SHA_WAIT_S    default 120 (quanto espera o endereço público mostrar o sha novo)
#   UPLOAD_TIMEOUT_S   default 900 (o upload-code espera o build da imagem; o backend passou de 300 s em 14/12)
#   DB_SERVICE         default grupos_growthos-db   (prefixo do container do Postgres)
#   DB_USER / DB_NAME  default growthos / growthos
#   BACKUP_DIR         default /root/backups
#   DEPLOYS_LOG        default $BACKUP_DIR/deploys.log
#   DEPLOY_LOCK        default $BACKUP_DIR/.deploy.lock
#   HEAVY_LOCK         default /tmp/growthos-heavy.lock
#   LOAD_MAX           load de 5 min acima do qual recusa (p75 da linha de base + 2).
#                      Sem valor, a trava de carga fica desligada (aviso no log).
#   LOADAVG_FILE       default /proc/loadavg
#   TAG_REMOTE         default origin
#   DEPLOY_STAMP       default $(date -u +%Y%m%d-%H%M), usado na tag e no nome do dump
#   SKIP_DUMP=1        pula o dump; com pasta nova de migração o script recusa
#   FORCE=1            aceita ref divergente e carga acima de LOAD_MAX
#   ENSAIO_LOG_DIR     default /root/backups/ensaios
#   ENSAIO_MAX_H       default 24 (idade máxima do dump do ensaio, em horas)
#   PRECHECK_TIMEOUT_S default 60 (statement_timeout do precheck)
#   DEPLOY_MIGRATE_ANTES=1  roda scripts/migrate.sh antes do upload (default desligado)
#   MIGRATE_DATABASE_URL_FILE, MIGRATE_NETWORK  repassadas ao scripts/migrate.sh (docs/ENSAIO.md)
# ==============================================================================
set -euo pipefail

usage() {
  echo "uso: $0 backend|frontend|all <ref> --autorizou <nome> [--tarefa <id> --motivo <texto>]" >&2
  echo "     $0 migrate <ref> --autorizou <nome>" >&2
  echo "     $0 dump" >&2
  exit 2
}

TARGET="${1:-}"
[ $# -gt 0 ] && shift
REF="" AUTORIZOU="" TAREFA="" MOTIVO=""
case "$TARGET" in
  dump) [ $# -eq 0 ] || usage ;;
  backend|frontend|all|migrate)
    REF="${1:-}"
    [ -n "$REF" ] || usage
    shift
    while [ $# -gt 0 ]; do
      case "$1" in
        --autorizou) AUTORIZOU="${2:-}"; shift 2 || usage ;;
        --tarefa)    TAREFA="${2:-}"; shift 2 || usage ;;
        --motivo)    MOTIVO="${2:-}"; shift 2 || usage ;;
        *) usage ;;
      esac
    done
    ;;
  *) usage ;;
esac
# Quebra de linha viraria linha "Chave: valor" falsa na mensagem da tag.
AUTORIZOU="${AUTORIZOU//[$'\r\n']/ }"
TAREFA="${TAREFA//[$'\r\n']/ }"
MOTIVO="${MOTIVO//[$'\r\n']/ }"

PROJECT="grupos"
DEPLOY_CLONE="${DEPLOY_CLONE:-/root/gfb-wt/deploy}"
EASYPANEL_URL="${EASYPANEL_URL:-http://127.0.0.1:3000}"
EASYPANEL_TOKEN_FILE="${EASYPANEL_TOKEN_FILE:-/root/.easypanel-token}"
UPLOADS_DIR="${UPLOADS_DIR:-/etc/easypanel/projects/${PROJECT}/.uploads}"
HEALTH_URL="${HEALTH_URL:-https://cliente.gfbdigital.com.br/health}"
HEALTH_WAIT_S="${HEALTH_WAIT_S:-600}"
HEALTH_READY_URL="${HEALTH_READY_URL:-${HEALTH_URL%/}/ready}"
HEALTH_TOKEN_FILE="${HEALTH_TOKEN_FILE:-/root/.growthos-health-token}"
FRONT_HEALTH_URL="${FRONT_HEALTH_URL:-https://cliente.gfbdigital.com.br/}"
LIVE_SHA_WAIT_S="${LIVE_SHA_WAIT_S:-120}"
DB_SERVICE="${DB_SERVICE:-grupos_growthos-db}"
DB_USER="${DB_USER:-growthos}"
DB_NAME="${DB_NAME:-growthos}"
BACKUP_DIR="${BACKUP_DIR:-/root/backups}"
DEPLOYS_LOG="${DEPLOYS_LOG:-${BACKUP_DIR}/deploys.log}"
DEPLOY_LOCK="${DEPLOY_LOCK:-${BACKUP_DIR}/.deploy.lock}"
HEAVY_LOCK="${HEAVY_LOCK:-/tmp/growthos-heavy.lock}"
LOADAVG_FILE="${LOADAVG_FILE:-/proc/loadavg}"
TAG_REMOTE="${TAG_REMOTE:-origin}"
STAMP="${DEPLOY_STAMP:-$(date -u +%Y%m%d-%H%M)}"
ENSAIO_LOG_DIR="${ENSAIO_LOG_DIR:-/root/backups/ensaios}"
ENSAIO_MAX_H="${ENSAIO_MAX_H:-24}"
PRECHECK_TIMEOUT_S="${PRECHECK_TIMEOUT_S:-60}"
BACKEND_SHA_PATH="/app/scripts/BUILD_SHA"
FRONTEND_SHA_PATH="/usr/share/nginx/html/BUILD_SHA.txt"

# Mensagens vão para stderr: no modo dump o stdout leva só o caminho do arquivo.
log() { printf '[deploy %s] %s\n' "$(date +%H:%M:%S)" "$*" >&2; }
# FAIL_HINT: aviso extra para falhas depois que algo já subiu.
FAIL_HINT=""
die() { printf '[deploy] ERRO: %s\n' "$*${FAIL_HINT:+ ${FAIL_HINT}}" >&2; exit 1; }

[[ "$STAMP" =~ ^[0-9]{8}-[0-9]{4}$ ]] || die "DEPLOY_STAMP inválido: ${STAMP} (esperado AAAAMMDD-HHMM)"
[[ "$ENSAIO_MAX_H" =~ ^[1-9][0-9]*$ ]] || die "ENSAIO_MAX_H inválido: ${ENSAIO_MAX_H} (horas, inteiro)"
[[ "$PRECHECK_TIMEOUT_S" =~ ^[1-9][0-9]*$ ]] || die "PRECHECK_TIMEOUT_S inválido: ${PRECHECK_TIMEOUT_S}"
[[ "$LIVE_SHA_WAIT_S" =~ ^[0-9]+$ ]] || die "LIVE_SHA_WAIT_S inválido: ${LIVE_SHA_WAIT_S} (segundos, inteiro)"

take_locks() {
  mkdir -p "$(dirname "$DEPLOY_LOCK")" "$(dirname "$HEAVY_LOCK")"
  exec 8>>"$DEPLOY_LOCK"
  flock -n 8 || die "trava ocupada: ${DEPLOY_LOCK} (outro deploy ou dump rodando)"
  exec 9>>"$HEAVY_LOCK"
  flock -n 9 || die "trava ocupada: ${HEAVY_LOCK} (comando pesado rodando; tente depois)"
}

db_cid() { docker ps --filter "name=${DB_SERVICE}" --format '{{.ID}}' | head -n1; }

# Gera o dump e imprime o caminho. $1 = sufixo do nome.
make_dump() {
  local cid out
  cid="$(db_cid)"
  [ -n "$cid" ] || die "container do Postgres (${DB_SERVICE}) não encontrado"
  mkdir -p "$BACKUP_DIR"
  out="${BACKUP_DIR}/growthos-${STAMP}-$1.dump"
  [ ! -e "$out" ] || die "dump já existe: ${out}"
  log "pg_dump → ${out}"
  if ! docker exec "$cid" pg_dump -U "$DB_USER" -d "$DB_NAME" -Fc > "$out"; then
    rm -f "$out"
    die "pg_dump falhou: deploy abortado"
  fi
  [ -s "$out" ] || { rm -f "$out"; die "dump vazio: deploy abortado"; }
  chmod 600 "$out"
  log "dump ok ($(du -h "$out" | cut -f1))"
  printf '%s\n' "$out"
}

if [ "$TARGET" = "dump" ]; then
  take_locks
  make_dump manual
  exit 0
fi

[ -n "$AUTORIZOU" ] || die "informe quem autorizou: --autorizou <nome>"

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && git rev-parse --show-toplevel)" || die "script fora de um repositório git"
[ "$(realpath -m "$REPO_ROOT")" = "$(realpath -m "$DEPLOY_CLONE")" ] \
  || die "rode só do clone de deploy ${DEPLOY_CLONE} (este é ${REPO_ROOT})"
cd "$REPO_ROOT"

if [ -n "$(git status --porcelain)" ]; then
  git status --short >&2
  die "árvore git suja: faça commit ou stash antes do deploy"
fi

take_locks

if [ -z "${LOAD_MAX:-}" ]; then
  log "LOAD_MAX não definido: trava de carga desligada"
else
  [[ "$LOAD_MAX" =~ ^[0-9]+([.][0-9]+)?$ ]] || die "LOAD_MAX inválido: ${LOAD_MAX} (use ponto, ex.: 8.5)"
  LOAD5="$(awk '{print $2}' "$LOADAVG_FILE")"
  if awk -v l="$LOAD5" -v m="$LOAD_MAX" 'BEGIN { exit !(l > m) }'; then
    [ "${FORCE:-0}" = "1" ] || die "carga de 5 min ${LOAD5} acima de LOAD_MAX=${LOAD_MAX}: espere a carga cair ou use FORCE=1"
    log "carga de 5 min ${LOAD5} acima de LOAD_MAX=${LOAD_MAX}; FORCE=1, seguindo"
  fi
fi

SHA="$(git rev-parse --verify --quiet "${REF}^{commit}")" || die "ref não encontrada: ${REF}"
SHORT="${SHA:0:7}"

# Tags de deploy em ordem: carimbo do nome (AAAAMMDD-HHMM), depois o sufixo -N do minuto.
deploy_tags() {
  git tag -l 'prod/*' 'rollback/*' \
    | awk -F'[/-]' '{ printf "%s%s-%04d\t%s\n", $2, $3, ($5 == "" ? 1 : $5), $0 }' \
    | LC_ALL=C sort | cut -f2
}
tag_field() { git tag -l --format='%(contents)' "$1" | sed -n "s/^$2: //p" | head -n1; }
# Última tag que pôs o serviço $1 no ar: Alvo igual a $1 ou "all" (sem Alvo conta como "all").
last_tag_for() {
  local t a last=""
  while read -r t; do
    [ -n "$t" ] || continue
    a="$(tag_field "$t" Alvo)"
    case "${a:-all}" in "$1"|all) last="$t" ;; esac
  done < <(deploy_tags)
  printf '%s' "$last"
}
task_ids() {
  git log --first-parent --format=%s "$@" | sed -n 's/^\[\([^]]*\)\].*/\1/p'
}
# Junta listas de ids (uma por linha) sem repetir; vazio vira "nenhum".
join_ids() {
  local ids
  ids="$(awk 'NF && !seen[$0]++' | paste -sd, -)"
  printf '%s' "${ids:-nenhum}"
}
# Uma linha no log; TAB e quebra de linha dentro do campo viram espaço, campo vazio vira "-".
write_line() {
  local out="" f
  for f in "$@"; do
    f="${f//$'\t'/ }"; f="${f//$'\n'/ }"
    out+="${out:+$'\t'}${f:--}"
  done
  mkdir -p "$(dirname "$DEPLOYS_LOG")"
  printf '%s\n' "$out" >> "$DEPLOYS_LOG"
}

# Log vazio: refaz a partir das tags (com só a tag-base, uma linha BASE).
if [ ! -s "$DEPLOYS_LOG" ]; then
  while read -r t; do
    [ -n "$t" ] || continue
    write_line "$(git for-each-ref --format='%(taggerdate:iso-strict)' "refs/tags/$t")" \
      "$(git rev-parse "$t^{commit}")" "$(tag_field "$t" Alvo)" "$(tag_field "$t" Tipo)" \
      "$(tag_field "$t" Ids)" "$(tag_field "$t" Desfeitos)" "$(tag_field "$t" Autorizou)" \
      "$(tag_field "$t" Dump)" "$t" "$(tag_field "$t" Motivo)"
  done < <(deploy_tags)
fi

case "$TARGET" in
  all) SERVICES=(backend frontend) ;;
  migrate) SERVICES=(backend) ;;
  *) SERVICES=("$TARGET") ;;
esac
# Compara a ref com o sha no ar de cada serviço do alvo.
# FWD/BACK/ALL_PREV: shas no ar; ODD: texto para a mensagem de divergente.
FWD="" BACK="" ODD="" NONE="" ON_AIR="" ALL_PREV=""
for svc in "${SERVICES[@]}"; do
  ptag="$(last_tag_for "$svc")"
  if [ -z "$ptag" ]; then
    NONE+="${svc} "
    ON_AIR+="${svc}: nenhum; "
    continue
  fi
  prev="$(git rev-parse "${ptag}^{commit}")"
  ON_AIR+="${svc}: ${prev:0:7} (${ptag}); "
  ALL_PREV+="${prev} "
  if git merge-base --is-ancestor "$prev" "$SHA"; then
    FWD+="${prev} "
  elif git merge-base --is-ancestor "$SHA" "$prev"; then
    BACK+="${prev} "
  else
    ODD+="${svc} ${prev:0:7} (${ptag}); "
  fi
done
ON_AIR="${ON_AIR%; }"

KIND=DEPLOY IDS="" UNDONE="" NOTE=""
if [ -n "$NONE" ] || [ -n "$ODD" ]; then
  [ -z "$NONE" ] || [ "${FORCE:-0}" = "1" ] \
    || die "nenhuma tag prod/* ou rollback/* no clone para ${NONE% }: rode git fetch --tags ou use FORCE=1"
  [ -z "$ODD" ] || [ "${FORCE:-0}" = "1" ] \
    || die "ref ${REF} (${SHORT}) divergente do sha no ar de ${ODD%; }; use FORCE=1 só se for de propósito"
  IDS="$( { [ -z "$NONE" ] || task_ids -1 "$SHA"
            for p in $ALL_PREV; do task_ids "${p}..${SHA}"; done; } | join_ids)"
  NOTE="FORCE=1 (no ar: ${ON_AIR})"
elif [ "$TARGET" = migrate ]; then
  IDS="$(for p in $FWD; do task_ids "${p}..${SHA}"; done | join_ids)"
elif [ -n "$BACK" ] && [ -n "$FWD" ]; then
  die "a ref ${SHORT} avança um serviço e volta o outro (no ar: ${ON_AIR}); faça o deploy de cada alvo separado"
elif [ -n "$BACK" ]; then
  KIND=ROLLBACK
  [ -n "$TAREFA" ] && [ -n "$MOTIVO" ] \
    || die "volta de versão para ${SHORT} (no ar: ${ON_AIR}): informe --tarefa <id> e --motivo <texto>"
  IDS="$TAREFA"
  UNDONE="$(for p in $BACK; do task_ids "${SHA}..${p}"; done | join_ids)"
  NOTE="$MOTIVO"
else
  IDS="$(for p in $FWD; do task_ids "${p}..${SHA}"; done | join_ids)"
fi
[ "$TARGET" != migrate ] || KIND=MIGRATE
log "${KIND} ${SHA} (${TARGET}); no ar: ${ON_AIR}; ids: ${IDS}"

# Pastas de backend/prisma/migrations que o SHA traz e o $1 (sha no ar) não tem.
# Sem sha no ar (FORCE=1 sem tag), todas contam como novas.
new_migrations() {
  if [ -n "$1" ]; then
    git diff --name-only --diff-filter=A "${1}..${SHA}" -- backend/prisma/migrations
  else
    git ls-tree -r --name-only "$SHA" -- backend/prisma/migrations
  fi | awk -F/ 'NF >= 5 && !seen[$4]++ { print $4 }'
}

# Log do ensaio do mesmo commit (scripts/stage-up.sh, docs/ENSAIO.md). $1 = sha no ar.
check_ensaio() {
  local f="${ENSAIO_LOG_DIR}/ensaio-${SHA}.log" vsha dump_em t
  [ -r "$f" ] || die "migração nova (${MIG_CSV}) sem log de ensaio do commit ${SHORT}: falta ${f}. Rode scripts/stage-up.sh ${SHA} --volta <sha no ar>"
  grep -qx 'resultado: OK' "$f" || die "log de ensaio ${f} sem a linha 'resultado: OK'"
  grep -Eq '^volta: OK( |$)' "$f" || die "log de ensaio ${f} sem a linha 'volta: OK <sha anterior>' (ensaio sem volta não vale)"
  if [ -n "$1" ]; then
    vsha="$(sed -n 's/^volta: OK //p' "$f" | head -n1)"
    [ "$vsha" = "$1" ] || die "a volta do ensaio foi para '${vsha:-nenhum}', mas o backend no ar é ${1}: ensaie de novo com --volta ${1}"
  fi
  dump_em="$(sed -n 's/^dump_em: //p' "$f" | head -n1)"
  [[ "$dump_em" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T ]] && t="$(date -u -d "$dump_em" +%s 2>/dev/null)" \
    || die "log de ensaio ${f} sem a linha 'dump_em' com data válida"
  [ $(( $(date +%s) - t )) -le $(( ENSAIO_MAX_H * 3600 )) ] \
    || die "o dump do ensaio é de ${dump_em}, mais de ${ENSAIO_MAX_H} h atrás: ensaie de novo num dump novo"
  log "ensaio ok: ${f} (dump_em ${dump_em})"
}

# Roda scripts/precheck/<pasta>.sql do SHA no banco real, só leitura. Linha na saída recusa.
run_prechecks() {
  local m sql cid="" out rc
  while IFS= read -r m; do
    git cat-file -e "${SHA}:scripts/precheck/${m}.sql" 2>/dev/null || continue
    sql="$(git show "${SHA}:scripts/precheck/${m}.sql")"
    ! grep -q '^[[:space:]]*\\' <<< "$sql" || die "precheck ${m} tem comando do psql (linha com \\): só SQL"
    [ -n "$cid" ] || cid="$(db_cid)"
    [ -n "$cid" ] || die "contêiner do Postgres (${DB_SERVICE}) não encontrado para o precheck"
    log "precheck ${m} no banco real (só leitura)"
    rc=0
    # -q: sem BEGIN/SET/ROLLBACK na saída; só as linhas da consulta contam.
    out="$(printf "BEGIN READ ONLY;\nSET LOCAL statement_timeout = '%ss';\n%s\nROLLBACK;\n" "$PRECHECK_TIMEOUT_S" "$sql" \
      | docker exec -i "$cid" psql -X -q -At -v ON_ERROR_STOP=1 -U "$DB_USER" -d "$DB_NAME")" || rc=$?
    [ "$rc" -eq 0 ] || die "precheck ${m} falhou no psql (código ${rc}): deploy recusado"
    if [ -n "$out" ]; then
      head -n 20 <<< "$out" >&2
      die "precheck ${m} achou $(wc -l <<< "$out") linha(s) (acima, até 20): resolva antes (docs/MIGRACOES.md)"
    fi
    log "precheck ${m} sem linha"
  done <<< "$MIGRACOES"
}

MIGRACOES="" MIG_CSV=""
if [ "$TARGET" != frontend ]; then
  BTAG="$(last_tag_for backend)" BPREV=""
  [ -z "$BTAG" ] || BPREV="$(git rev-parse "${BTAG}^{commit}")"
  MIGRACOES="$(new_migrations "$BPREV")"
fi
MIG_CSV="$(printf '%s' "$MIGRACOES" | paste -sd, -)"
MIGRATE_NOW=0
if [ "$TARGET" = migrate ] || { [ -n "$MIGRACOES" ] && [ "${DEPLOY_MIGRATE_ANTES:-0}" = "1" ]; }; then MIGRATE_NOW=1; fi

if [ -n "$MIGRACOES" ]; then
  log "migrações novas: ${MIG_CSV}"
  [ "${SKIP_DUMP:-0}" != "1" ] || die "SKIP_DUMP=1 recusado: há migração nova (${MIG_CSV}); o dump é obrigatório"
  check_ensaio "$BPREV"
  run_prechecks
  if [ "$MIGRATE_NOW" = 1 ]; then
    [ -n "${MIGRATE_DATABASE_URL_FILE:-}${MIGRATE_DATABASE_URL:-}" ] \
      || die "informe MIGRATE_DATABASE_URL_FILE para o scripts/migrate.sh"
    [ -f "${REPO_ROOT}/scripts/migrate.sh" ] || die "scripts/migrate.sh não encontrado no clone"
  fi
fi

# A caixa inbound_events pode ainda não existir ou não cobrir todos os provedores.
# Falha de leitura é aviso, nunca sinal de que a janela está calma.
warn_recent_webhook() {
  local cid result
  cid="$(db_cid)" || cid=""
  if [ -z "$cid" ] || ! result="$(printf '%s\n' "BEGIN READ ONLY; SET LOCAL statement_timeout = '5s'; SELECT EXISTS (SELECT 1 FROM inbound_events WHERE received_at > now() - interval '2 minutes'); ROLLBACK;" | docker exec -i "$cid" psql -X -q -At -v ON_ERROR_STOP=1 -U "$DB_USER" -d "$DB_NAME" 2>/dev/null)"; then
    log "AVISO: não foi possível consultar o último evento de webhook; janela calma não confirmada"
  elif [ "$result" = t ]; then
    log "AVISO: webhook recebido há menos de 2 minutos; espere uma janela calma antes do deploy"
  elif [ "$result" != f ]; then
    log "AVISO: resposta inválida ao consultar eventos de webhook; janela calma não confirmada"
  fi
}

if [ "$TARGET" = backend ] || [ "$TARGET" = all ]; then
  warn_recent_webhook
fi

# Aplica as migrações do SHA antes de trocar o serviço. Falha para tudo antes do upload.
run_migrate() {
  log "scripts/migrate.sh ${SHORT} (MIGRATE_RUNNER=docker)"
  MIGRATE_RUNNER=docker bash "${REPO_ROOT}/scripts/migrate.sh" "$SHA" >&2 \
    || die "scripts/migrate.sh falhou: nada foi enviado ao Easypanel e o contêiner antigo segue no ar (dump em ${DUMP_PATH:-n/a})"
}

if [ "$TARGET" = migrate ]; then
  if [ -z "$MIGRACOES" ]; then
    log "nada a migrar: ${SHORT} não traz pasta nova em backend/prisma/migrations"
    exit 0
  fi
  DUMP_PATH="$(make_dump "pre-migrate-${SHORT}")"
  run_migrate
  write_line "$(date -Iseconds)" "$SHA" backend MIGRATE "$IDS" nenhum \
    "$AUTORIZOU" "$(basename "$DUMP_PATH")" "-" "Migracoes: ${MIG_CSV}${NOTE:+; ${NOTE}}"
  log "migração de ${SHORT} concluída (${MIG_CSV}); linha MIGRATE gravada em ${DEPLOYS_LOG}"
  exit 0
fi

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

# Pacote do código com o sha dentro + upload + rebuild. $3 = caminho do arquivo do sha no pacote.
deploy_service() {
  local dir="$1" svc="$2" shafile="$3" archive
  archive="${UPLOADS_DIR}/${svc}.tar.gz"
  mkdir -p "$UPLOADS_DIR"
  log "git archive ${SHORT}:${dir} (+${shafile}) → ${archive}"
  git archive --format=tar.gz --add-virtual-file="${shafile}:${SHA}"$'\n' -o "$archive" "${SHA}:${dir}"
  # Easypanel 11/12/2026: a rota tRPC uploadCodeArchive saiu. Agora o pacote vai por
  # POST /api/upload-code/<projeto>/<serviço> (multipart), que já dispara o deploy.
  log "upload-code ${svc} (o Easypanel já dispara o deploy)"
  curl -sS --fail-with-body --max-time "${UPLOAD_TIMEOUT_S:-900}" \
    -X POST "${EASYPANEL_URL}/api/upload-code/${PROJECT}/${svc}" \
    -H "Authorization: Bearer ${EASYPANEL_TOKEN}" \
    -F "file=@${archive};type=application/gzip" >/dev/null \
    || die "upload-code falhou para ${svc}"
}

# Imprime o id de um container NOVO do serviço (criado depois do início do deploy).
# Só o /health não basta: durante o build o container antigo continua respondendo 200.
new_container_id() {
  local svc="$1" id created
  for id in $(docker ps --filter "name=${PROJECT}_${svc}" --format '{{.ID}}'); do
    created="$(date -d "$(docker inspect -f '{{.Created}}' "$id")" +%s 2>/dev/null || echo 0)"
    [ "$created" -ge "$DEPLOY_STARTED" ] && { echo "$id"; return 0; }
  done
  return 1
}

# Espera container novo e $3 com 200; depois confere o BUILD_SHA dentro dele. $2 = caminho no container.
wait_and_verify() {
  local svc="$1" shapath="$2" url="$3" deadline=$(( $(date +%s) + HEALTH_WAIT_S )) code="" cid="" got
  log "aguardando container novo de ${svc} e ${url} (até ${HEALTH_WAIT_S}s)"
  while [ "$(date +%s)" -lt "$deadline" ]; do
    if cid="$(new_container_id "$svc")"; then
      code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$url" || true)"
      [ "$code" = "200" ] && break
    fi
    cid=""
    sleep 10
  done
  [ -n "$cid" ] || die "${svc}: sem container novo com ${url} 200 em ${HEALTH_WAIT_S}s (último código: ${code:-n/d}). Ver logs no Easypanel; dump em ${BACKUP_DIR}."
  got="$(docker exec "$cid" cat "$shapath" 2>/dev/null | tr -d '[:space:]' || true)"
  [ "$got" = "$SHA" ] \
    || die "${svc}: BUILD_SHA no container novo (${cid}) é '${got:-vazio}', esperado ${SHA}. Deploy não registrado; confira no Easypanel."
  log "${svc} novo no ar, ${url} 200 e BUILD_SHA ${SHORT} conferido"
}

# Sha para comparar: sem espaço nem quebra de linha; só 40 hexa, senão vazio.
clean_sha() {
  local s="${1//[[:space:]]/}"
  s="${s,,}"
  [[ "$s" =~ ^[0-9a-f]{40}$ ]] && printf '%s' "$s"
  return 0
}
# Texto do que veio, para a mensagem de erro: sha, ou o começo entre aspas.
shown() {
  local s="${1//[[:space:]]/}"
  if [ -n "$(clean_sha "$s")" ]; then printf '%s' "$(clean_sha "$s")"
  elif [ -n "$s" ]; then printf "'%s'" "${s:0:40}"
  else printf 'sem resposta'
  fi
}
# Segundos de espera até a próxima volta (até 5); falha quando o prazo acabou.
live_pause() {
  local rest=$(( $1 - $(date +%s) ))
  [ "$rest" -gt 0 ] || return 1
  sleep $(( rest < 5 ? rest : 5 ))
}

READY_HDR=""
drop_ready_hdr() { [ -z "$READY_HDR" ] || rm -f "$READY_HDR"; READY_HDR=""; }

# buildSha do /health/ready pela rede. Token só em arquivo 600 (curl -H @arquivo).
verify_backend_live() {
  local tok out code body raw got deadline url="${HEALTH_READY_URL%%\?*}"
  tok=""
  [ ! -r "$HEALTH_TOKEN_FILE" ] || tok="$(tr -d '[:space:]' < "$HEALTH_TOKEN_FILE")"
  if [ -z "$tok" ]; then
    log "sem HEALTH_TOKEN_FILE: sha do backend no ar não conferido pela rede"
    NOTE="${NOTE:+${NOTE}; }READY-NAO-CONFERIDO"
    return 0
  fi
  trap drop_ready_hdr EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  READY_HDR="$(mktemp "${TMPDIR:-/tmp}/growthos-ready.XXXXXX")" || die "não deu para criar o arquivo temporário do token"
  chmod 600 "$READY_HDR"
  printf 'X-Health-Token: %s\n' "$tok" > "$READY_HDR"
  tok=""
  deadline=$(( $(date +%s) + LIVE_SHA_WAIT_S ))
  log "conferindo o sha do backend em ${url} (até ${LIVE_SHA_WAIT_S}s)"
  while :; do
    out="$(curl -s --max-time 10 -H "@${READY_HDR}" -w '\n%{http_code}' "$HEALTH_READY_URL" || true)"
    code="${out##*$'\n'}"
    body="${out%$'\n'*}"
    raw="$(printf '%s' "$body" | sed -n 's/.*"buildSha"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n1)"
    got="$(clean_sha "$raw")"
    [ "$got" != "$SHA" ] || break
    live_pause "$deadline" && continue
    drop_ready_hdr
    if [ -n "$raw" ]; then raw="$(shown "$raw")"
    elif [ "${code:-000}" = 000 ]; then raw="sem resposta"
    else raw="sem buildSha"; fi
    die "growthos-backend: ${url} não mostrou o sha novo em ${LIVE_SHA_WAIT_S}s: esperado ${SHA}, recebido ${raw} (HTTP ${code:-000}). O contêiner novo tem o sha certo, mas o endereço público ainda responde com outro. Deploy não registrado (sem tag e sem linha no ${DEPLOYS_LOG}); confira no Easypanel."
  done
  drop_ready_hdr
  log "backend no ar responde com o sha ${SHORT}"
}

# BUILD_SHA.txt da página pública, sem token; ?t= fura cache de proxy.
verify_frontend_live() {
  local base="${FRONT_HEALTH_URL%/}" out="" got deadline
  deadline=$(( $(date +%s) + LIVE_SHA_WAIT_S ))
  log "conferindo o sha do frontend em ${base}/BUILD_SHA.txt (até ${LIVE_SHA_WAIT_S}s)"
  while :; do
    out="$(curl -s --max-time 10 "${base}/BUILD_SHA.txt?t=$(date +%s)" || true)"
    got="$(clean_sha "$out")"
    [ "$got" != "$SHA" ] || break
    live_pause "$deadline" && continue
    die "growthos-frontend: ${base}/BUILD_SHA.txt não mostrou o sha novo em ${LIVE_SHA_WAIT_S}s: esperado ${SHA}, recebido $(shown "$out"). O contêiner novo tem o sha certo, mas o endereço público ainda serve outro. Deploy não registrado; confira no Easypanel."
  done
  log "frontend no ar responde com o sha ${SHORT}"
}

DUMP_NAME="n/a"
DEPLOY_STARTED="$(date +%s)"
if [ "$TARGET" = "backend" ] || [ "$TARGET" = "all" ]; then
  if [ "${SKIP_DUMP:-0}" = "1" ]; then
    log "SKIP_DUMP=1: dump pulado"
  else
    DUMP_PATH="$(make_dump "pre-${SHORT}")"
    DUMP_NAME="$(basename "$DUMP_PATH")"
  fi
  if [ -n "$MIGRACOES" ]; then
    if [ "$MIGRATE_NOW" = 1 ]; then
      run_migrate
    else
      log "DEPLOY_MIGRATE_ANTES desligada: a migração roda no start do contêiner (MIGRATE_ON_START)"
    fi
  fi
  deploy_service backend growthos-backend scripts/BUILD_SHA
fi
if [ "$TARGET" = "frontend" ] || [ "$TARGET" = "all" ]; then
  deploy_service frontend growthos-frontend public/BUILD_SHA.txt
fi
if [ "$TARGET" = "backend" ] || [ "$TARGET" = "all" ]; then
  wait_and_verify growthos-backend "$BACKEND_SHA_PATH" "$HEALTH_URL"
  verify_backend_live
  [ "$TARGET" = "all" ] && FAIL_HINT="ATENÇÃO: o backend ${SHORT} já está no ar, mas sem tag e sem linha no ${DEPLOYS_LOG}."
fi
if [ "$TARGET" = "frontend" ] || [ "$TARGET" = "all" ]; then
  wait_and_verify growthos-frontend "$FRONTEND_SHA_PATH" "$FRONT_HEALTH_URL"
  verify_frontend_live
fi

if [ "$KIND" = "ROLLBACK" ]; then TAG="rollback/"; else TAG="prod/"; fi
TAG+="${STAMP}-${SHORT}"
# Outra tag no mesmo minuto: sufixo -2, -3...
SAME_MIN="$(git tag -l "prod/${STAMP}-*" "rollback/${STAMP}-*" | wc -l)"
[ "$SAME_MIN" -eq 0 ] || TAG+="-$((SAME_MIN + 1))"
TAG_MSG="${KIND} ${SHORT} (${TARGET})

Tipo: ${KIND}
Alvo: ${TARGET}
Ids: ${IDS}
Desfeitos: ${UNDONE:-nenhum}
Autorizou: ${AUTORIZOU}
Dump: ${DUMP_NAME}
Migracoes: ${MIG_CSV:-nenhuma}
Motivo: ${NOTE:--}"
TAG_GIT=(git)
[ -n "$(git config user.email || true)" ] || TAG_GIT=(git -c user.name=deploy -c user.email=deploy@localhost)
if "${TAG_GIT[@]}" tag -a "$TAG" "$SHA" -m "$TAG_MSG"; then
  if ! GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND="${GIT_SSH_COMMAND:-ssh -o BatchMode=yes}" git push --quiet "$TAG_REMOTE" "refs/tags/${TAG}"; then
    log "tag ${TAG} não foi empurrada para ${TAG_REMOTE}"
    NOTE="${NOTE:+${NOTE}; }TAG-NAO-EMPURRADA"
  fi
else
  log "tag ${TAG} não foi criada"
  NOTE="${NOTE:+${NOTE}; }TAG-NAO-CRIADA"
  TAG="-"
fi

write_line "$(date -Iseconds)" "$SHA" "$TARGET" "$KIND" "$IDS" "${UNDONE:-nenhum}" \
  "$AUTORIZOU" "$DUMP_NAME" "$TAG" "$NOTE"
log "${KIND} de ${SHORT} concluído; tag ${TAG}; linha gravada em ${DEPLOYS_LOG}"
