#!/usr/bin/env bash
# Compara worktrees, branches feat/* e linhas do ESTADO.md. Só lê.
# Uso: scripts/coord-reconcile.sh --estado <ESTADO.md> --clone <repo> [--wt-dir <pasta>]
#        [--deps <pasta>] [--hoje AAAA-MM-DD] [--sem-pr]
# Sem GitHub: a parte de PR fica para quando o P0 existir (--sem-pr é o padrão).
# --deps: cada entrada que é link, ou pasta com node_modules que é link, tem o nome de um worktree.
# Saída: uma linha por achado. Código 0 sem achado, 1 com achado.
set -u

uso() { echo "uso: coord-reconcile.sh --estado <ESTADO.md> --clone <repo> [--wt-dir <pasta>] [--deps <pasta>] [--hoje AAAA-MM-DD] [--sem-pr]" >&2; exit 2; }

ESTADO="" CLONE="" WTDIR="" DEPS="" HOJE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --estado) ESTADO="${2:-}"; shift 2 ;;
    --clone) CLONE="${2:-}"; shift 2 ;;
    --wt-dir) WTDIR="${2:-}"; shift 2 ;;
    --deps) DEPS="${2:-}"; shift 2 ;;
    --hoje) HOJE="${2:-}"; shift 2 ;;
    --sem-pr) shift ;;
    *) uso ;;
  esac
done
[ -n "$ESTADO" ] && [ -n "$CLONE" ] || uso
[ -r "$ESTADO" ] || { echo "ESTADO.md não encontrado: $ESTADO" >&2; exit 2; }
git -C "$CLONE" rev-parse --git-dir >/dev/null 2>&1 || { echo "não é repositório git: $CLONE" >&2; exit 2; }

G() { git -C "$CLONE" "$@"; }
ACHADOS=0
achado() { echo "$*"; ACHADOS=1; }

# Linhas do ESTADO: id, estado, branch, sha, texto inteiro (TAB).
LINHAS=$(awk -F'|' '
  function trim(s) { gsub(/^[ \t]+|[ \t]+$/, "", s); return s }
  # Primeiro trecho de 7 a 40 caracteres hexadecimais, entre fronteiras de palavra.
  function acha_sha(m,   k, p, np) {
    np = split(m, p, /[^0-9A-Za-z]+/)
    for (k = 1; k <= np; k++) if (p[k] ~ /^[0-9a-f]+$/ && length(p[k]) >= 7 && length(p[k]) <= 40) return p[k]
    return ""
  }
  # Estado pode vir anotado ("NO-MAIN (squash)"): vale a primeira palavra.
  function palavra1(m,   w) {
    split(m, w, /[ \t,;(]+/)
    return w[1]
  }
  /^\|/ {
    for (k in c) delete c[k]
    for (i = 2; i < NF; i++) c[i - 1] = trim($i)
    n = NF - 2
    sep = 1
    for (i = 1; i <= n; i++) if (c[i] !~ /^[-: ]+$/) sep = 0
    if (sep) next
    if (c[1] == "id") {
      ie = ib = is = 0
      for (i = 1; i <= n; i++) {
        if (c[i] == "estado") ie = i
        if (c[i] == "branch") ib = i
        if (c[i] == "main" && !is) is = i
        if (c[i] == "sha" && !is) is = i
      }
      hdr = ie ? 1 : 0
      next
    }
    if (!hdr) next
    sha = ""
    if (is) sha = acha_sha(c[is])
    id = c[1]; gsub("/", "-", id)
    print id "\t" palavra1(c[ie]) "\t" ((ib && c[ib] != "") ? c[ib] : "-") "\t" (sha != "" ? sha : "-") "\t" $0
    next
  }
  { hdr = 0 }
' "$ESTADO")

estado_de() { awk -F'\t' -v id="$1" '$1 == id { print $2; exit }' <<< "$LINHAS"; }
sha_de() { awk -F'\t' -v id="$1" '$1 == id { print $4; exit }' <<< "$LINHAS"; }
tem_linha() { awk -F'\t' -v id="$1" '$1 == id { f = 1 } END { exit !f }' <<< "$LINHAS"; }
norm_id() { echo "${1//\//-}"; }

# O squash do main tem título "[<id>] ...". Também vale o sha da linha estar no main.
id_no_main() { # id sha
  # O título pode trazer o id com "/" ("[0.6/a]"); compara com "/" virado em "-".
  G log main --format='%s' 2>/dev/null | awk -v id="$1" '
    match($0, /^\[[^]]*\]/) { t = substr($0, 2, RLENGTH - 2); gsub("/", "-", t); if (t == id) f = 1 }
    END { exit !f }' && return 0
  [ -n "$2" ] && [ "$2" != "-" ] && G merge-base --is-ancestor "$2" main 2>/dev/null && return 0
  return 1
}

# Worktrees: caminho e branch. O primeiro é o próprio clone.
WTS=$(G worktree list --porcelain | awk '
  /^worktree / { if (p != "") print p "\t" b; p = substr($0, 10); b = "" }
  /^branch refs\/heads\// { b = substr($0, 19) }
  END { if (p != "") print p "\t" b }' | tail -n +2)
NOMES_WT=""
while IFS=$'\t' read -r caminho branch; do
  [ -n "$caminho" ] || continue
  if [ -n "$WTDIR" ]; then case "$caminho" in "${WTDIR%/}"/*) ;; *) continue ;; esac; fi
  NOMES_WT="$NOMES_WT
$(basename "$caminho")"
  case "$branch" in
    feat/*) id="${branch#feat/}"; id="${id%%--*}" ;;
    *) b="$(basename "$caminho")"; id="${b#*--}" ;;
  esac
  id=$(norm_id "$id")
  if ! tem_linha "$id"; then
    achado "worktree sem linha no ESTADO.md: $caminho ($id)"
    continue
  fi
  if id_no_main "$id" "$(sha_de "$id")"; then
    achado "worktree de tarefa já no main, pode remover: $caminho ($id)"
  fi
done <<< "$WTS"

# Linhas em andamento sem branch.
BRANCHES=$(G for-each-ref --format='%(refname:short)' refs/heads/feat/)
while IFS=$'\t' read -r id estado branch sha resto; do
  [ -n "$id" ] || continue
  case "$estado" in DEV|REVISÃO|REVISAO|CI) ;; *) continue ;; esac
  if [ "$branch" = "-" ] || [ "$branch" = "—" ]; then
    achado "linha em andamento sem branch: $id $estado"
  elif ! grep -qxF "$branch" <<< "$BRANCHES"; then
    achado "linha em andamento sem branch no clone: $id $estado ($branch)"
  fi
done <<< "$LINHAS"

# BLOQUEADA há mais de 7 dias (data na linha, AAAA-MM-DD ou DD/MM/AAAA).
SEM_HOJE=0
while IFS=$'\t' read -r id estado branch sha resto; do
  [ -n "$id" ] || continue
  [ "$estado" = "BLOQUEADA" ] || continue
  if [ -z "$HOJE" ]; then SEM_HOJE=1; continue; fi
  d=$(grep -oE '[0-9]{4}-[0-9]{2}-[0-9]{2}' <<< "$resto" | head -1)
  if [ -z "$d" ]; then
    d=$(grep -oE '[0-9]{2}/[0-9]{2}/[0-9]{4}' <<< "$resto" | head -1)
    [ -z "$d" ] || d="${d:6:4}-${d:3:2}-${d:0:2}"
  fi
  if [ -z "$d" ]; then echo "SEM-CONFERENCIA: $id BLOQUEADA sem data na linha"; continue; fi
  t1=$(date -u -d "$d" +%s 2>/dev/null) && t2=$(date -u -d "$HOJE" +%s 2>/dev/null) || { echo "SEM-CONFERENCIA: data inválida para $id ($d)"; continue; }
  dias=$(( (t2 - t1) / 86400 ))
  [ "$dias" -le 7 ] || achado "BLOQUEADA há $dias dias: $id (desde $d)"
done <<< "$LINHAS"
[ "$SEM_HOJE" -eq 0 ] || echo "SEM-CONFERENCIA: sem --hoje, BLOQUEADA não conferida"

# Links de node_modules em --deps sem worktree (L327).
if [ -n "$DEPS" ] && [ -d "$DEPS" ]; then
  for e in "$DEPS"/*; do
    [ -e "$e" ] || [ -L "$e" ] || continue
    nome=$(basename "$e")
    if [ -L "$e" ] || { [ -d "$e" ] && find "$e" -maxdepth 2 -name node_modules -type l | grep -q .; }; then
      grep -qxF "$nome" <<< "$NOMES_WT" || achado "link em deps sem worktree: $e"
    fi
  done
fi

exit "$ACHADOS"
