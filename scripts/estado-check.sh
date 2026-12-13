#!/usr/bin/env bash
# Confere o ESTADO.md com o git e com o deploys.log. Só lê.
# Uso: scripts/estado-check.sh --estado <ESTADO.md> --repo <git> [--main main] [--deploys <deploys.log>]
# Saída: uma linha por achado. Código 0 sem achado, 1 com achado.
# deploys.log: campos separados por TAB (data sha alvo tipo ...), ver scripts/deploy.sh.
set -u

uso() { echo "uso: estado-check.sh --estado <ESTADO.md> --repo <git> [--main main] [--deploys <log>]" >&2; exit 2; }

ESTADO="" REPO="" MAIN="main" DEPLOYS=""
while [ $# -gt 0 ]; do
  case "$1" in
    --estado) ESTADO="${2:-}"; shift 2 ;;
    --repo) REPO="${2:-}"; shift 2 ;;
    --main) MAIN="${2:-}"; shift 2 ;;
    --deploys) DEPLOYS="${2:-}"; shift 2 ;;
    *) uso ;;
  esac
done
[ -n "$ESTADO" ] && [ -n "$REPO" ] || uso
[ -r "$ESTADO" ] || { echo "ESTADO.md não encontrado: $ESTADO" >&2; exit 2; }
git -C "$REPO" rev-parse --verify -q "$MAIN^{commit}" >/dev/null || { echo "ref $MAIN não existe em $REPO" >&2; exit 2; }

G() { git -C "$REPO" "$@"; }
ACHADOS=0
achado() { echo "$*"; ACHADOS=1; }

# Lê as tabelas pelo cabeçalho. Saída por TAB: "L<n>", id, estado, sha; ou "H<n>", colunas que faltam.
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
      ie = is = 0
      for (i = 1; i <= n; i++) {
        if (c[i] == "estado") ie = i
        if (c[i] == "main" && !is) is = i
        if (c[i] == "sha" && !is) is = i
      }
      hdr = ie ? 1 : 0
      if (hdr && !is) print "H" NR "\tsem coluna main/sha"
      next
    }
    if (!hdr) next
    sha = ""
    if (is) {
      sha = acha_sha(c[is])
    }
    print "L" NR "\t" c[1] "\t" palavra1(c[ie]) "\t" sha
    next
  }
  { hdr = 0 }
' "$ESTADO")

no_main() { G merge-base --is-ancestor "$1" "$MAIN" 2>/dev/null; }
existe() { G rev-parse --verify -q "$1^{commit}" >/dev/null 2>&1; }

# Deploys do log: sha por linha.
DEPLOY_SHAS=""
if [ -n "$DEPLOYS" ] && [ -r "$DEPLOYS" ]; then
  DEPLOY_SHAS=$(awk -F'\t' 'NF >= 2 && $2 != "" { print $2 }' "$DEPLOYS")
fi

foi_deployado() { # sha: ele ou um commit depois dele no main está no log
  local s d
  s="$1"
  while IFS= read -r d; do
    [ -n "$d" ] || continue
    existe "$d" || continue
    G merge-base --is-ancestor "$s" "$d" 2>/dev/null && return 0
  done <<< "$DEPLOY_SHAS"
  return 1
}

while IFS=$'\t' read -r tipo a b c; do
  [ -n "$tipo" ] || continue
  case "$tipo" in
    H*) echo "SEM-CONFERENCIA linha ${tipo#H}: tabela $a" ;;
    L*)
      id="$a" estado="$b" sha="$c" ln="${tipo#L}"
      case "$estado" in NO-MAIN|PRONTA-CI|PRONTA-PROD) ;; *) continue ;; esac
      if [ -z "$sha" ]; then echo "SEM-CONFERENCIA linha $ln: $id $estado sem sha"; continue; fi
      if ! existe "$sha" || ! no_main "$sha"; then
        achado "linha $ln: $id $estado sha $sha não está em $MAIN"
        continue
      fi
      if [ "$estado" = "PRONTA-PROD" ]; then
        if [ -z "$DEPLOYS" ] || [ ! -r "$DEPLOYS" ]; then
          echo "SEM-CONFERENCIA linha $ln: $id PRONTA-PROD sem deploys.log"
        elif ! foi_deployado "$sha"; then
          achado "linha $ln: $id PRONTA-PROD sha $sha sem deploy no deploys.log"
        fi
      fi
      ;;
  esac
done <<< "$LINHAS"

# Migração no main depois do último deploy (alvo backend; sem coluna alvo, a última linha).
if [ -n "$DEPLOYS" ] && [ -r "$DEPLOYS" ]; then
  ULT=$(awk -F'\t' '$2 != "" && $3 == "backend" { s = $2 } END { print s }' "$DEPLOYS")
  [ -n "$ULT" ] || ULT=$(awk -F'\t' '$2 != "" { s = $2 } END { print s }' "$DEPLOYS")
  if [ -n "$ULT" ] && existe "$ULT"; then
    MIG=$(G log "$ULT..$MAIN" --format='%h' -- backend/prisma/migrations/ | tr '\n' ' ')
    [ -z "${MIG// /}" ] || achado "MAIN-COM-MIGRACAO-PENDENTE: commits $MIG depois do deploy $ULT"
  elif [ -n "$ULT" ]; then
    echo "SEM-CONFERENCIA: último sha do deploys.log ($ULT) não existe em $REPO"
  fi
fi

exit "$ACHADOS"
