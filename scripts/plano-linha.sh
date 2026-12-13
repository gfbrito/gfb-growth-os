#!/usr/bin/env bash
# Mostra as linhas do plano em que <id> aparece como id de tarefa, e a ficha dele.
# Uso: scripts/plano-linha.sh <id> --plano <arquivo> [--fichas <pasta>]
# Só lê. Sai 1 se o id não aparece em nenhuma linha.
set -u

uso() { echo "uso: plano-linha.sh <id> --plano <arquivo> [--fichas <pasta>]" >&2; exit 2; }

ID="" PLANO="" FICHAS=""
while [ $# -gt 0 ]; do
  case "$1" in
    --plano) PLANO="${2:-}"; shift 2 ;;
    --fichas) FICHAS="${2:-}"; shift 2 ;;
    -*) uso ;;
    *) [ -z "$ID" ] && ID="$1" || uso; shift ;;
  esac
done
[ -n "$ID" ] && [ -n "$PLANO" ] || uso
[ -r "$PLANO" ] || { echo "plano não encontrado: $PLANO" >&2; exit 2; }

# Aceita "| id |", "| id (", "- id." (fim ou espaço depois do ponto) e "- id (".
ACHOU=$(awk -v id="$ID" '
  function prefixo(s, p) { return substr(s, 1, length(p)) == p }
  {
    l = $0; ok = 0
    if (prefixo(l, "| " id " |") || prefixo(l, "| " id " (")) ok = 1
    else if (prefixo(l, "- " id " (")) ok = 1
    else if (prefixo(l, "- " id ".")) {
      c = substr(l, length(id) + 4, 1)
      if (c == "" || c == " ") ok = 1
    }
    if (ok) print "L" NR ": " l
  }' "$PLANO")

[ -n "$ACHOU" ] || { echo "id sem linha no plano: $ID" >&2; exit 1; }
printf '%s\n' "$ACHOU"

if [ -n "$FICHAS" ]; then
  F="$FICHAS/${ID//\//-}.md"
  if [ -f "$F" ]; then echo "ficha: $F"; else echo "ficha: não existe ($F)"; fi
fi
exit 0
