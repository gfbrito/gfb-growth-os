#!/usr/bin/env bash
# Manda <assunto> e <texto> por Telegram e por e-mail, com tudo lido do ambiente.
# Sem destino configurado, só escreve no stderr e sai 0.
# Sai 1 se todos os canais configurados falharam. Variáveis: docs/VIGIA.md.
# Token e senha vão num arquivo do curl -K (modo 600), nunca na linha de comando.
set -uo pipefail

if [ $# -lt 2 ]; then
  echo "uso: alerta.sh <assunto> <texto>" >&2
  exit 2
fi
assunto="$1"
texto="$2"

log() { printf '%s alerta.sh: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }

# Valor direto ou conteúdo do arquivo apontado por <NOME>_FILE, sem quebra de linha no fim.
segredo() {
  local direto="$1" arquivo="$2"
  if [ -n "$direto" ]; then
    printf '%s' "$direto"
  elif [ -n "$arquivo" ]; then
    [ -r "$arquivo" ] || return 1
    local v
    v="$(cat -- "$arquivo")" || return 1
    printf '%s' "${v%$'\r'}"
  fi
}

# Aspas para valor de arquivo -K do curl.
cfg() {
  local v="${1//\\/\\\\}"
  v="${v//\"/\\\"}"
  printf '"%s"' "$v"
}

json_str() {
  local s="$1"
  s="${s//\\/\\\\}"
  s="${s//\"/\\\"}"
  s="${s//$'\n'/\\n}"
  s="${s//$'\r'/}"
  s="${s//$'\t'/\\t}"
  s="$(printf '%s' "$s" | tr -d '\000-\010\013\014\016-\037')"
  printf '"%s"' "$s"
}

# Esconde o segredo em mensagem de erro do curl.
limpa() {
  local msg="$1" s
  shift
  for s in "$@"; do [ -n "$s" ] && msg="${msg//"$s"/***}"; done
  printf '%s' "$msg" | tr '\n' ' '
}

tg_on=0
email_on=0
[ -n "${TELEGRAM_BOT_TOKEN:-}${TELEGRAM_BOT_TOKEN_FILE:-}${TELEGRAM_CHAT_ID:-}" ] && tg_on=1
[ -n "${ALERT_EMAIL_TO:-}${ALERT_SMTP_URL:-}" ] && email_on=1

if [ "$tg_on" = 0 ] && [ "$email_on" = 0 ]; then
  log "sem destino configurado; alerta só no log: $assunto | ${texto//$'\n'/ | }"
  exit 0
fi

umask 077
tmp="$(mktemp -d "${TMPDIR:-/tmp}/alerta.XXXXXX")" || { log "não consegui criar pasta temporária"; exit 1; }
trap 'rm -rf "$tmp"' EXIT
trap 'exit 1' INT TERM HUP

entregues=0
falhas=0

enviar_telegram() {
  local token
  if ! token="$(segredo "${TELEGRAM_BOT_TOKEN:-}" "${TELEGRAM_BOT_TOKEN_FILE:-}")" || [ -z "$token" ]; then
    log "telegram: falta TELEGRAM_BOT_TOKEN ou TELEGRAM_BOT_TOKEN_FILE legível"
    return 1
  fi
  if [ -z "${TELEGRAM_CHAT_ID:-}" ]; then
    log "telegram: falta TELEGRAM_CHAT_ID"
    return 1
  fi
  local msg="$assunto"$'\n'"$texto"
  msg="${msg:0:4000}"
  printf '{"chat_id":%s,"text":%s}' "$(json_str "$TELEGRAM_CHAT_ID")" "$(json_str "$msg")" > "$tmp/tg.json"
  {
    printf 'url = %s\n' "$(cfg "https://api.telegram.org/bot$token/sendMessage")"
    printf 'data-binary = "@%s"\n' "$tmp/tg.json"
  } > "$tmp/tg.cfg"
  local err rc
  err="$(curl -q -sS --fail --max-time 15 -o /dev/null -H 'Content-Type: application/json' -K "$tmp/tg.cfg" 2>&1)"
  rc=$?
  if [ "$rc" != 0 ]; then
    log "telegram falhou (curl $rc): $(limpa "$err" "$token")"
    return 1
  fi
}

enviar_email() {
  local falta=""
  for v in ALERT_EMAIL_TO ALERT_EMAIL_FROM ALERT_SMTP_URL; do
    [ -n "${!v:-}" ] || falta="$falta $v"
  done
  if [ -n "$falta" ]; then
    log "e-mail: falta$falta"
    return 1
  fi
  local senha=""
  if [ -n "${ALERT_SMTP_PASS:-}${ALERT_SMTP_PASS_FILE:-}" ]; then
    if ! senha="$(segredo "${ALERT_SMTP_PASS:-}" "${ALERT_SMTP_PASS_FILE:-}")"; then
      log "e-mail: ALERT_SMTP_PASS_FILE não pôde ser lido"
      return 1
    fi
  fi
  local rcpts=() r
  IFS=',' read -ra lista <<< "$ALERT_EMAIL_TO"
  for r in "${lista[@]}"; do
    r="${r//[[:space:]]/}"
    [ -n "$r" ] && rcpts+=(--mail-rcpt "$r")
  done
  {
    printf 'From: %s\r\n' "$ALERT_EMAIL_FROM"
    printf 'To: %s\r\n' "$ALERT_EMAIL_TO"
    printf 'Subject: =?UTF-8?B?%s?=\r\n' "$(printf '%s' "$assunto" | base64 -w0)"
    printf 'Date: %s\r\n' "$(LC_ALL=C date -R)"
    printf 'MIME-Version: 1.0\r\n'
    printf 'Content-Type: text/plain; charset=UTF-8\r\n'
    printf 'Content-Transfer-Encoding: 8bit\r\n\r\n'
    printf '%s\r\n' "${texto//$'\n'/$'\r\n'}"
  } > "$tmp/email.txt"
  if [ -n "${ALERT_SMTP_USER:-}" ]; then
    printf 'user = %s\n' "$(cfg "$ALERT_SMTP_USER:$senha")" > "$tmp/email.cfg"
  else
    : > "$tmp/email.cfg"
  fi
  local err rc
  err="$(curl -q -sS --max-time 15 --ssl-reqd -K "$tmp/email.cfg" --url "$ALERT_SMTP_URL" \
    --mail-from "$ALERT_EMAIL_FROM" "${rcpts[@]}" --upload-file "$tmp/email.txt" 2>&1)"
  rc=$?
  if [ "$rc" != 0 ]; then
    log "e-mail falhou (curl $rc): $(limpa "$err" "$senha")"
    return 1
  fi
}

if [ "$tg_on" = 1 ]; then
  if enviar_telegram; then entregues=$((entregues + 1)); else falhas=$((falhas + 1)); fi
fi
if [ "$email_on" = 1 ]; then
  if enviar_email; then entregues=$((entregues + 1)); else falhas=$((falhas + 1)); fi
fi

if [ "$entregues" -gt 0 ]; then
  [ "$falhas" -gt 0 ] && log "entregue em $entregues canal, $falhas falhou: $assunto"
  exit 0
fi
log "nenhum canal entregou: $assunto"
exit 1
