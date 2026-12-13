#!/usr/bin/env bash
# Gera o STATUS.md (resumo de sexta) a partir de ESTADO.md, deploys.log e APROVACOES.md.
# Só lê as entradas; só escreve no arquivo de saída. Só contagens, sem número inventado.
#
# Uso: status-resumo.sh --estado F --deploys F --aprovacoes F --saida F --data AAAA-MM-DD
#        [--csv TAREFAS.csv] [--ultimo STATUS-anterior.md]
#        [--t-aviso TEXTO] [--instagram TEXTO] [--horas TEXTO]
# A data vem por argumento: a mesma entrada dá a mesma saída.
set -euo pipefail
export LC_ALL=C.UTF-8

ESTADO="" DEPLOYS="" APROV="" SAIDA="" DATA="" CSV="" ULTIMO="" TAVISO="" INSTA="" HORAS=""
die() { echo "status-resumo: $*" >&2; exit 2; }
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || die "falta valor em $1"
  case "$1" in
    --estado) ESTADO="$2" ;; --deploys) DEPLOYS="$2" ;; --aprovacoes) APROV="$2" ;;
    --saida) SAIDA="$2" ;; --data) DATA="$2" ;; --csv) CSV="$2" ;; --ultimo) ULTIMO="$2" ;;
    --t-aviso) TAVISO="$2" ;; --instagram) INSTA="$2" ;; --horas) HORAS="$2" ;;
    *) die "argumento desconhecido: $1" ;;
  esac
  shift 2
done
[ -n "$ESTADO" ] && [ -n "$DEPLOYS" ] && [ -n "$APROV" ] && [ -n "$SAIDA" ] && [ -n "$DATA" ] \
  || die "uso: --estado F --deploys F --aprovacoes F --saida F --data AAAA-MM-DD"
[[ "$DATA" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || die "data inválida: $DATA"
for f in "$ESTADO" "$DEPLOYS" "$APROV" "$CSV" "$ULTIMO"; do
  [ -n "$f" ] && [ "$f" = "$SAIDA" ] && die "a saída não pode ser um arquivo de entrada: $f"
done
SEM="sem medida ainda"

# Linhas de tarefa: id|pista|estado, só da tabela da seção "Tarefas". Arquivo ausente = sem linhas.
linhas=""
if [ -r "$ESTADO" ]; then
  linhas="$(awk -F'|' '
    /^## / { dentro = ($0 ~ /^## Tarefas[[:space:]]*$/); next }
    dentro && /^\|/ {
      for (i = 1; i <= NF; i++) { gsub(/^[ \t]+|[ \t]+$/, "", $i) }
      if ($2 == "" || $2 == "id" || $2 ~ /^-+$/) next
      print $2 "|" $3 "|" $4
    }' "$ESTADO")"
fi
total_linhas=0
[ -n "$linhas" ] && total_linhas="$(printf '%s\n' "$linhas" | wc -l)"

conta() { [ -n "$linhas" ] && printf '%s\n' "$linhas" | awk -F'|' -v e="$1" '$3 == e { n++ } END { print n + 0 }' || echo 0; }
ids_de() { [ -n "$linhas" ] && printf '%s\n' "$linhas" | awk -F'|' -v e="$1" '$3 == e { print $1 }' | sort | paste -sd' ' - || true; }
lista() { [ -n "$1" ] && echo "$1" || echo "nenhuma"; }

ESTADOS="FILA DEV REVISÃO CI BLOQUEADA PRONTA-CI PRONTA-PROD"

# No ar hoje: última linha do deploys.log por serviço. Campos: data sha alvo tipo ids desfeitos autorizou dump tag obs.
no_ar() {
  local alvo="$1" l=""
  [ -r "$DEPLOYS" ] && l="$(awk -F'\t' -v a="$alvo" 'NF >= 9 && ($3 == a || $3 == "all") { last = $0 } END { print last }' "$DEPLOYS")"
  if [ -z "$l" ]; then echo "- $alvo: $SEM"; return; fi
  printf '%s\n' "$l" | awk -F'\t' -v a="$alvo" '{ print "- " a ": BUILD_SHA " $2 ", tag " $9 ", data " $1 }'
}

fechados="$(ids_de PRONTA-PROD)"
ultimos=""
if [ -n "$ULTIMO" ] && [ -r "$ULTIMO" ]; then
  ultimos="$(sed -n 's/^Fechados no total: //p' "$ULTIMO" | head -1)"
fi
novos=""
for id in $fechados; do
  case " $ultimos " in *" $id "*) ;; *) novos="$novos $id" ;; esac
done
novos="${novos# }"

aprovado() { [ -r "$APROV" ] && grep -Eq "APROVADO[[:space:]]+$1([[:space:]]|\$)" "$APROV"; }
espera=""
for id in $(ids_de PRONTA-CI); do aprovado "$id" || espera="$espera $id"; done
espera="${espera# }"
n_espera=0; [ -n "$espera" ] && n_espera="$(wc -w <<<"$espera")"
n_aprov=0; [ -r "$APROV" ] && n_aprov="$(grep -Ec 'APROVADO[[:space:]]+[^[:space:]]+' "$APROV" || true)"

{
  echo "# STATUS $DATA"
  echo
  echo "## No ar hoje"
  no_ar backend
  no_ar frontend
  echo
  echo "## Fechado desde o último resumo"
  if [ "$total_linhas" -eq 0 ]; then
    echo "- $SEM"
  else
    if [ -n "$ULTIMO" ] && [ -r "$ULTIMO" ]; then
      echo "- Novos: $(lista "$novos")"
    else
      echo "- Sem resumo anterior: tudo que está fechado conta como novo."
      echo "- Novos: $(lista "$fechados")"
    fi
    echo "Fechados no total: $fechados"
  fi
  echo
  echo "## Esperando seu ok"
  if [ "$total_linhas" -eq 0 ]; then
    echo "- $SEM"
  else
    echo "- PRONTA-CI sem APROVADO: $n_espera ($(lista "$espera"))"
    echo "- Linhas APROVADO em APROVACOES.md: $n_aprov"
  fi
  echo
  echo "## Bloqueado"
  if [ "$total_linhas" -eq 0 ]; then
    echo "- $SEM"
  else
    echo "- BLOQUEADA: $(conta BLOQUEADA) ($(lista "$(ids_de BLOQUEADA)"))"
    echo "- Motivo e quem destrava: está no ESTADO.md, o resumo só conta."
  fi
  echo
  echo "## Em andamento por pista"
  if [ "$total_linhas" -eq 0 ]; then
    echo "- $SEM"
  else
    pistas="$(printf '%s\n' "$linhas" | awk -F'|' '{ print $2 }' | sort -u)"
    for p in $pistas; do
      printf '%s\n' "$linhas" | awk -F'|' -v p="$p" '
        $2 == p { c[$3]++ }
        END { printf "- Pista %s: DEV %d, REVISÃO %d, CI %d\n", p, c["DEV"], c["REVISÃO"], c["CI"] }'
    done
  fi
  echo
  echo "## Números da semana"
  echo "- T_aviso p95 e n: ${TAVISO:-$SEM}"
  echo "- Instagram, comentários que casaram, Directs simulados e duplicados: ${INSTA:-$SEM}"
  echo "- Horas do dono na semana: ${HORAS:-$SEM}"
  echo
  echo "## Contagem por estado"
  if [ "$total_linhas" -eq 0 ]; then
    echo "- $SEM"
  else
    soma=0
    for e in $ESTADOS; do
      n="$(conta "$e")"; soma=$((soma + n))
      echo "- $e: $n"
    done
    [ "$soma" -lt "$total_linhas" ] && echo "- outro estado: $((total_linhas - soma))"
    echo "- Total de linhas: $total_linhas"
    if [ -n "$CSV" ] && [ -r "$CSV" ]; then
      csv_total="$(awk 'NR > 1 && NF { n++ } END { print n + 0 }' "$CSV")"
      if [ "$csv_total" -gt 0 ]; then
        echo "- PRONTA-PROD sobre o CSV: $(conta PRONTA-PROD) de $csv_total ($(( $(conta PRONTA-PROD) * 100 / csv_total ))%)"
      fi
    fi
  fi
} > "$SAIDA"
