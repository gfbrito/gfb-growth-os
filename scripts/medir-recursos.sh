#!/usr/bin/env bash
# Mede recursos da VPS e dos contêineres. Só lê; roda o coordenador (D45).
# Uso: medir-recursos.sh coletar | resumo <csv>      Regras: docs/RECURSOS.md
# Coleta: MEDIR_DIR (obrigatório) MEDIR_INTERVALO_S=900 MEDIR_DURACAO_H=24 MEDIR_AMOSTRAS (opcional, vence a duração)
#   MEDIR_PROC=/proc MEDIR_FILTRO=growthos MEDIR_PG_CONTAINER MEDIR_PG_USER=postgres
# CSV: hora_utc,load1,load5,load15,mem_disp_kb,swap_usada_kb,disco_pct,pg,<contêiner>...
#   pg = "estado=n;estado=n"; cada contêiner = "nome|cpu_pct|mem_mib".
set -u

uso() { echo "uso: medir-recursos.sh coletar | resumo <csv>" >&2; exit 2; }

coletar() {
  local dir="${MEDIR_DIR:-}" proc="${MEDIR_PROC:-/proc}" filtro="${MEDIR_FILTRO:-growthos}"
  local inter="${MEDIR_INTERVALO_S:-900}" horas="${MEDIR_DURACAO_H:-24}" n="${MEDIR_AMOSTRAS:-}"
  [ -n "$dir" ] || { echo "defina MEDIR_DIR" >&2; exit 2; }
  case "$inter$horas$n" in *[!0-9]*) echo "intervalo, duração e amostras são números inteiros" >&2; exit 2 ;; esac
  if [ -z "$n" ]; then
    [ "$inter" -gt 0 ] || { echo "intervalo 0 exige MEDIR_AMOSTRAS" >&2; exit 2; }
    n=$((horas * 3600 / inter))
  fi
  mkdir -p "$dir" || exit 1
  local csv="$dir/recursos-$(date -u +%Y-%m-%d).csv"
  [ -s "$csv" ] || echo "hora_utc,load1,load5,load15,mem_disp_kb,swap_usada_kb,disco_pct,pg,conteineres" > "$csv"
  local i=0
  while [ "$i" -lt "$n" ]; do
    amostra "$proc" "$filtro" >> "$csv"
    i=$((i + 1))
    [ "$i" -lt "$n" ] && [ "$inter" -gt 0 ] && sleep "$inter"
  done
  return 0
}

amostra() {
  local proc="$1" filtro="$2" hora l1 l5 l15 _ disp st sf disco pg="" ctr=""
  hora=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  read -r l1 l5 l15 _ < "$proc/loadavg" 2>/dev/null || { l1="" l5="" l15=""; }
  disp=$(awk '/^MemAvailable:/{print $2}' "$proc/meminfo" 2>/dev/null)
  st=$(awk '/^SwapTotal:/{print $2}' "$proc/meminfo" 2>/dev/null)
  sf=$(awk '/^SwapFree:/{print $2}' "$proc/meminfo" 2>/dev/null)
  disco=$(df -P / 2>/dev/null | awk 'NR==2{gsub("%","",$5); print $5}')
  if [ -n "${MEDIR_PG_CONTAINER:-}" ]; then
    pg=$(nice -n 19 docker exec "$MEDIR_PG_CONTAINER" psql -U "${MEDIR_PG_USER:-postgres}" -tAc \
      "SELECT coalesce(state,'sem_estado'), count(*) FROM pg_stat_activity GROUP BY 1" 2>/dev/null |
      awk -F'|' 'NF==2{printf "%s%s=%s", (n++?";":""), $1, $2}')
  fi
  ctr=$(nice -n 19 docker stats --no-stream --format '{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}' 2>/dev/null |
    awk -F'|' -v f="$filtro" '$1 ~ f {
      cpu=$2; sub("%","",cpu); split($3, m, " "); v=m[1]; u=v; sub(/[0-9.]+/,"",u); sub(/[A-Za-z]+$/,"",v)
      if (u=="GiB") v*=1024; else if (u=="KiB"||u=="kB") v/=1024; else if (u=="B") v/=1048576
      printf ",%s|%s|%.1f", $1, cpu, v }')
  [ -n "${st:-}" ] && [ -n "${sf:-}" ] && st=$((st - sf)) || st=""
  printf '%s,%s,%s,%s,%s,%s,%s,%s%s\n' "$hora" "${l1:-}" "${l5:-}" "${l15:-}" "${disp:-}" "${st:-}" "${disco:-}" "$pg" "$ctr"
}

resumo() {
  local csv="${1:-}"
  [ -n "$csv" ] && [ -f "$csv" ] || { echo "CSV não encontrado" >&2; exit 2; }
  awk -F',' '
    function p95(arr, n,   i, j, t, k) {
      for (i = 2; i <= n; i++) { t = arr[i]; j = i - 1; while (j >= 1 && arr[j] > t) { arr[j+1] = arr[j]; j-- } arr[j+1] = t }
      k = int(0.95 * n + 0.999999); if (k < 1) k = 1; return arr[k]
    }
    NR == 1 { next }
    {
      amostras++
      if ($2 != "" && $2 + 0 > lmax) lmax = $2 + 0
      if ($5 != "" && (mmin == "" || $5 + 0 < mmin)) mmin = $5 + 0
      if ($6 != "" && $6 + 0 > smax) smax = $6 + 0
      if ($7 != "" && $7 + 0 > dmax) dmax = $7 + 0
      total = 0; np = split($8, ps, ";")
      for (i = 1; i <= np; i++) { split(ps[i], kv, "="); total += kv[2] }
      if (total > cmax) cmax = total
      for (i = 9; i <= NF; i++) {
        split($i, c, "|"); if (c[1] == "") continue
        if (!(c[1] in nc)) { nomes[++nn] = c[1] }
        k = ++nc[c[1]]; cpu[c[1], k] = c[2] + 0; mem[c[1], k] = c[3] + 0
      }
    }
    END {
      printf "amostras: %d\n", amostras
      printf "load1 pico: %s | regra: docs/RECURSOS.md, linha de base da VPS\n", lmax + 0
      printf "memória disponível mínima (kB): %s | regra: docs/RECURSOS.md, linha de base da VPS\n", mmin
      printf "swap usada pico (kB): %d | disco pico (%%): %d\n", smax, dmax
      printf "conexões pico (pg_stat_activity): %d | regra: docs/RECURSOS.md, DB_CONNECTION_LIMIT\n", cmax
      for (a = 1; a <= nn; a++) {
        nm = nomes[a]; n = nc[nm]; pm = 0; pc = 0
        for (k = 1; k <= n; k++) { am[k] = mem[nm, k]; ac[k] = cpu[nm, k]; if (am[k] > pm) pm = am[k]; if (ac[k] > pc) pc = ac[k] }
        printf "%s | mem MiB pico %.1f p95 %.1f | cpu %% pico %.1f p95 %.1f | regra: docs/RECURSOS.md, limite de memória e NODE_OPTIONS\n", nm, pm, p95(am, n), pc, p95(ac, n)
      }
    }' "$csv"
}

case "${1:-}" in
  coletar) coletar ;;
  resumo) resumo "${2:-}" ;;
  *) uso ;;
esac
