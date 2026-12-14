#!/usr/bin/env bash
# Vigia do /health do Growth OS, para rodar por cron a cada minuto fora do contêiner.
# Depois de VIGIA_FALHAS falhas seguidas chama alerta.sh; repete a cada
# VIGIA_REPETIR_MIN enquanto seguir fora; avisa uma vez quando voltar.
# vigia.sh --teste manda só o alerta de teste mensal. Variáveis: docs/VIGIA.md.
set -uo pipefail

AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ALERTA="$AQUI/alerta.sh"
URL="${VIGIA_URL:-https://cliente.gfbdigital.com.br/health}"
FALHAS_MAX="${VIGIA_FALHAS:-3}"
REPETIR_MIN="${VIGIA_REPETIR_MIN:-60}"
TIMEOUT_S="${VIGIA_TIMEOUT_S:-10}"
ESTADO_DIR="${VIGIA_ESTADO_DIR:-/var/lib/growthos-vigia}"
AGORA="${VIGIA_AGORA:-$(date +%s)}"
PRIMEIRA_ACAO="Primeira ação: abrir o Easypanel e ver o log do growthos-backend."

log() { printf '%s vigia.sh: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }

for v in FALHAS_MAX REPETIR_MIN TIMEOUT_S AGORA; do
  if ! [[ "${!v}" =~ ^[0-9]+$ ]]; then
    log "valor inválido em $v: ${!v}"
    exit 2
  fi
done

# Brasília sem horário de verão desde 2019; TZ fixo não depende de tzdata.
hora() { TZ='<-03>3' date -d "@$1" '+%d/%m/%Y %H:%M'; }

if [ "${1:-}" = --teste ]; then
  "$ALERTA" "TESTE: alerta do Growth OS" "Teste mensal do alerta. Nada está fora do ar.
Enviado em $(hora "$AGORA") (horário de Brasília).
Primeira ação: nenhuma. Se esta mensagem chegou, o canal funciona."
  exit $?
fi

mkdir -p "$ESTADO_DIR" || { log "não consegui criar $ESTADO_DIR"; exit 1; }
exec 9>"$ESTADO_DIR/lock"
if ! flock -n 9; then
  log "outra rodada em andamento; saindo"
  exit 0
fi

# Estado: falhas seguidas, início da queda, se o alerta de queda saiu e quando.
falhas=0 desde=0 fora=0 ultimo=0
if [ -f "$ESTADO_DIR/estado" ]; then
  while IFS='=' read -r k v; do
    [[ "$v" =~ ^[0-9]+$ ]] || continue
    case "$k" in
      falhas) falhas="$v" ;;
      desde) desde="$v" ;;
      fora) fora="$v" ;;
      ultimo) ultimo="$v" ;;
    esac
  done < "$ESTADO_DIR/estado"
fi

gravar() {
  if ! printf 'falhas=%s\ndesde=%s\nfora=%s\nultimo=%s\n' "$falhas" "$desde" "$fora" "$ultimo" > "$ESTADO_DIR/estado.tmp" ||
    ! mv -f "$ESTADO_DIR/estado.tmp" "$ESTADO_DIR/estado"; then
    log "não consegui gravar o estado em $ESTADO_DIR"
    return 1
  fi
}

alertar() {
  if "$ALERTA" "$1" "$2"; then
    return 0
  fi
  log "alerta não saiu ($1); tento de novo na próxima rodada"
  return 1
}

codigo="$(curl -q -sS -o /dev/null -w '%{http_code}' --max-time "$TIMEOUT_S" "$URL" 2>/dev/null)"
[[ "$codigo" =~ ^[0-9]{3}$ ]] || codigo=000
if [ "$codigo" = 000 ]; then
  resposta="sem resposta em ${TIMEOUT_S} s"
else
  resposta="código $codigo"
fi

rc=0
if [ "$codigo" = 200 ]; then
  falhas=0
  if [ "$fora" = 1 ]; then
    if alertar "Growth OS voltou" "O $URL respondeu 200 em $(hora "$AGORA") (horário de Brasília).
Ficou fora desde $(hora "$desde").
Primeira ação: abrir o painel e conferir se os envios da última hora saíram."; then
      fora=0 ultimo=0 desde=0
    else
      rc=1
    fi
  fi
else
  [ "$falhas" = 0 ] && desde="$AGORA"
  falhas=$((falhas + 1))
  log "falha $falhas em $URL ($resposta)"
  if [ "$falhas" -ge "$FALHAS_MAX" ]; then
    if [ "$fora" = 0 ]; then
      if alertar "Growth OS fora do ar" "O $URL falhou $falhas vezes seguidas (última: $resposta).
Fora desde $(hora "$desde") (horário de Brasília).
$PRIMEIRA_ACAO"; then
        fora=1 ultimo="$AGORA"
      else
        rc=1
      fi
    elif [ $((AGORA - ultimo)) -ge $((REPETIR_MIN * 60)) ]; then
      if alertar "Growth OS continua fora do ar" "O $URL segue falhando (última: $resposta).
Fora desde $(hora "$desde") (horário de Brasília).
$PRIMEIRA_ACAO
Novo aviso em $REPETIR_MIN min se não voltar."; then
        ultimo="$AGORA"
      else
        rc=1
      fi
    fi
  fi
fi

gravar || rc=1
exit "$rc"
