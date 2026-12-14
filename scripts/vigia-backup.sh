#!/usr/bin/env bash
# Vigia do backup diário da VPS, para rodar por cron (como root) fora do script de backup.
# Só lê o log e o latest.json. Alerta via alerta.sh em: último fim de rodada = backup_failed,
# latest.json velho (BACKUP_MAX_H, padrão 26) ou ausente. Um aviso por motivo por dia;
# quando tudo volta ao normal manda "voltou" uma vez. Variáveis: docs/VIGIA.md.
set -uo pipefail

AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ALERTA="$AQUI/alerta.sh"
LOG_BACKUP="${BACKUP_LOG:-/var/log/vps-backups.log}"
LATEST="${BACKUP_LATEST_JSON:-/opt/backups/vps/latest.json}"
MAX_H="${BACKUP_MAX_H:-26}"
ESTADO_DIR="${VIGIA_ESTADO_DIR:-/var/lib/growthos-vigia}"
AGORA="${VIGIA_AGORA:-$(date +%s)}"

log() { printf '%s vigia-backup.sh: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }

for v in MAX_H AGORA; do
  if ! [[ "${!v}" =~ ^[0-9]+$ ]]; then
    log "valor inválido em $v: ${!v}"
    exit 2
  fi
done

# Brasília sem horário de verão desde 2019; TZ fixo não depende de tzdata.
hora() { TZ='<-03>3' date -d "@$1" '+%d/%m/%Y %H:%M'; }
HOJE="$(TZ='<-03>3' date -d "@$AGORA" '+%Y-%m-%d')"

mkdir -p "$ESTADO_DIR" || { log "não consegui criar $ESTADO_DIR"; exit 1; }
exec 9>"$ESTADO_DIR/backup.lock"
if ! flock -n 9; then
  log "outra rodada em andamento; saindo"
  exit 0
fi

# Estado: dia do último aviso de cada motivo.
declare -A aviso=([falhou]="" [velho]="" [sumiu]="" [semlog]="" [rodar]="" [voltar]="")
ESTADO="$ESTADO_DIR/backup.estado"
if [ -f "$ESTADO" ]; then
  while IFS='=' read -r k v; do
    [[ "$v" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || continue
    [[ -v "aviso[$k]" ]] && aviso[$k]="$v"
  done < "$ESTADO"
fi

# Node: NODE_BIN, senão o do PATH, senão o mais novo do nvm (o cron não tem PATH do usuário).
acha_node() {
  if [ -n "${NODE_BIN:-}" ]; then [ -x "$NODE_BIN" ] && printf '%s' "$NODE_BIN"; return; fi
  command -v node && return
  ls -1 "${NVM_DIR:-$HOME/.nvm}"/versions/node/*/bin/node 2>/dev/null | sort -V | tail -n 1
}
NODE="$(acha_node)"

# Lê os dois arquivos sem alterá-los. Saída: LOG=<ok|falhou|nada|erro> FALHAS=<n> QUANDO=<epoch> LATEST=<epoch|erro>
leitura=""
leu=0
[ -n "$NODE" ] && leitura="$("$NODE" -e '
const fs = require("fs");
const [logPath, latestPath] = process.argv.slice(1);
const out = {};
let ultimo = null;
try {
  // Só o fim do log (até 1 MB); a primeira linha pode vir cortada e é descartada.
  const MAX = 1024 * 1024;
  const fd = fs.openSync(logPath, "r");
  let texto;
  try {
    const { size } = fs.fstatSync(fd);
    const ini = Math.max(0, size - MAX);
    const buf = Buffer.alloc(size - ini);
    fs.readSync(fd, buf, 0, buf.length, ini);
    texto = buf.toString("utf8");
    if (ini > 0) texto = texto.slice(texto.indexOf("\n") + 1);
  } finally { fs.closeSync(fd); }
  for (const l of texto.split("\n")) {
    if (!l.startsWith("{")) continue;
    let o;
    try { o = JSON.parse(l); } catch { continue; }
    if (o && ["backup_failed", "backup_complete"].includes(o.event)) ultimo = o;
  }
  if (!ultimo) out.LOG = "nada";
  else {
    out.LOG = ultimo.event === "backup_failed" ? "falhou" : "ok";
    out.FALHAS = Number.isFinite(Number(ultimo.failures)) ? Number(ultimo.failures) : 0;
    const t = Date.parse(ultimo.time);
    out.QUANDO = Number.isNaN(t) ? 0 : Math.floor(t / 1000);
  }
} catch { out.LOG = "erro"; }
try {
  const t = Date.parse(JSON.parse(fs.readFileSync(latestPath, "utf8")).completed_at);
  out.LATEST = Number.isNaN(t) ? "erro" : Math.floor(t / 1000);
} catch { out.LATEST = "erro"; }
for (const [k, v] of Object.entries(out)) console.log(k + "=" + v);
' -- "$LOG_BACKUP" "$LATEST")" && leu=1

LOG_ST=erro FALHAS=0 QUANDO=0 LATEST_T=erro
while IFS='=' read -r k v; do
  case "$k" in
    LOG) LOG_ST="$v" ;;
    FALHAS) [[ "$v" =~ ^[0-9]+$ ]] && FALHAS="$v" ;;
    QUANDO) [[ "$v" =~ ^[0-9]+$ ]] && QUANDO="$v" ;;
    LATEST) LATEST_T="$v" ;;
  esac
done <<< "$leitura"

# Motivos ativos: motivo -> "assunto|texto".
declare -A ativo
if [ "$leu" = 0 ]; then
  log "não consegui rodar a leitura (node: ${NODE:-ausente})"
  ativo[rodar]="Vigia do backup não conseguiu rodar|O vigia do backup não conseguiu ler os arquivos (node: ${NODE:-não achei}). Não sei se o backup está bom.
Primeira ação: conferir o node no cron (variável NODE_BIN) e o fim de /var/log/growthos-vigia.log."
  LOG_ST=pulou LATEST_T=pulou
fi
ARQ_LOG="Primeira ação: ver o fim de $LOG_BACKUP."
if [ "$LOG_ST" = pulou ]; then
  :
elif [ "$LOG_ST" = erro ]; then
  ativo[semlog]="Backup da VPS: não achei o log|Não achei ou não consegui ler $LOG_BACKUP.
Primeira ação: conferir se o arquivo existe e se o vigia roda como root."
elif [ "$LOG_ST" = falhou ]; then
  quando="sem data"
  [ "$QUANDO" -gt 0 ] && quando="$(hora "$QUANDO") (horário de Brasília)"
  ativo[falhou]="Backup da VPS falhou|O backup diário terminou com falha em $quando.
Arquivos com erro: $FALHAS.
$ARQ_LOG"
fi

if [ "$LATEST_T" = pulou ]; then
  :
elif [ "$LATEST_T" = erro ]; then
  ativo[sumiu]="Backup da VPS: não achei o resumo|Não achei ou não consegui ler $LATEST.
Primeira ação: conferir se o arquivo existe e se o vigia roda como root."
elif [ $((AGORA - LATEST_T)) -gt $((MAX_H * 3600)) ]; then
  horas=$(((AGORA - LATEST_T) / 3600))
  ativo[velho]="Backup da VPS sem cópia nova|O último backup completo foi em $(hora "$LATEST_T") (horário de Brasília), há $horas horas. O limite é $MAX_H horas.
Primeira ação: ver o fim de $LOG_BACKUP."
fi

rc=0
tinha=0
n_ativos=0
# Log novo sem nenhum fim de rodada (rotação): não dá para dizer que o backup voltou.
segura=0
[ "$LOG_ST" = nada ] && [ -n "${aviso[falhou]}" ] && segura=1
for m in falhou velho sumiu semlog rodar; do [ -n "${ativo[$m]:-}" ] && n_ativos=$((n_ativos + 1)); done
[ "$segura" = 1 ] && n_ativos=$((n_ativos + 1))
[ -n "${aviso[voltar]}" ] && tinha=1
for m in falhou velho sumiu semlog rodar; do
  [ -n "${aviso[$m]}" ] && tinha=1
  if [ -z "${ativo[$m]:-}" ]; then
    # Leitura que não rodou não diz nada sobre os outros motivos: mantém o estado.
    [ "$leu" = 0 ] && [ "$m" != rodar ] && continue
    [ "$m" = falhou ] && [ "$segura" = 1 ] && continue
    aviso[$m]=""
    continue
  fi
  [ "${aviso[$m]}" = "$HOJE" ] && continue
  if "$ALERTA" "${ativo[$m]%%|*}" "${ativo[$m]#*|}"; then
    aviso[$m]="$HOJE"
  else
    log "alerta não saiu ($m); tento de novo na próxima rodada"
    rc=1
  fi
done

if [ "$n_ativos" -gt 0 ]; then
  aviso[voltar]=""
elif [ "$tinha" = 1 ]; then
  if "$ALERTA" "Backup da VPS voltou ao normal" "$([ "$LOG_ST" = ok ] && echo "O último backup terminou bem e o resumo tem" || echo "O resumo do backup tem") menos de $MAX_H horas (último: $(hora "$LATEST_T"), horário de Brasília).
Primeira ação: nenhuma."; then
    aviso[voltar]=""
  else
    log "alerta de volta não saiu; tento de novo na próxima rodada"
    aviso[voltar]="$HOJE"
    rc=1
  fi
fi

if ! { for m in falhou velho sumiu semlog rodar voltar; do [ -n "${aviso[$m]}" ] && printf '%s=%s\n' "$m" "${aviso[$m]}"; done; true; } > "$ESTADO.tmp" ||
  ! mv -f "$ESTADO.tmp" "$ESTADO"; then
  log "não consegui gravar o estado em $ESTADO_DIR"
  rc=1
fi
exit "$rc"
