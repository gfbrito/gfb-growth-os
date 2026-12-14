#!/usr/bin/env bash
# Envelope do gerador de carga (D53): janela de madrugada, nice 19, uma carga por vez.
# Uso: carga.sh --alvo http://127.0.0.1:PORTA --degraus 1,5 --segundos 10 [--cenario arq.mjs]
# Ambiente: CARGA_JANELA=01-05 (hora de Brasília, início inclusivo, fim exclusivo)
#   CARGA_HORA (só para teste) CARGA_LOCK=/tmp/carga.lock   O resto vai para o carga.mjs.
set -u

dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
janela="${CARGA_JANELA:-01-05}"
hora="${CARGA_HORA:-$(TZ=America/Sao_Paulo date +%H)}"
[ -n "${CARGA_HORA:-}" ] && echo "aviso: hora forçada por CARGA_HORA=$CARGA_HORA" >&2

case "$janela" in [0-9][0-9]-[0-9][0-9]) ;; *) echo "CARGA_JANELA no formato HH-HH" >&2; exit 2 ;; esac
case "$hora" in [0-9] | [0-9][0-9]) ;; *) echo "hora inválida: $hora" >&2; exit 2 ;; esac
ini=$((10#${janela%-*}))
fim=$((10#${janela#*-}))
h=$((10#$hora))
if [ "$ini" -le "$fim" ]; then
  [ "$h" -ge "$ini" ] && [ "$h" -lt "$fim" ] && dentro=1 || dentro=0
else
  [ "$h" -ge "$ini" ] || [ "$h" -lt "$fim" ] && dentro=1 || dentro=0
fi
if [ "$dentro" -ne 1 ]; then
  echo "fora da janela $janela (hora $h em Brasília): carga recusada" >&2
  exit 2
fi

exec 9> "${CARGA_LOCK:-/tmp/carga.lock}" || exit 1
flock -n 9 || { echo "já existe uma carga rodando" >&2; exit 1; }
nice -n 19 node "$dir/carga/carga.mjs" "$@"
