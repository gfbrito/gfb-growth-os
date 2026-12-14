// Testes do scripts/medir-recursos.sh com docker, df e /proc falsos.
// Rodar: node --test scripts/medir-recursos.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./medir-recursos.sh", import.meta.url));
const TMPS = [];
process.on("exit", () => {
  for (const d of TMPS) fs.rmSync(d, { recursive: true, force: true });
});

function ambiente() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "medir-"));
  TMPS.push(dir);
  const bin = path.join(dir, "bin");
  const proc = path.join(dir, "proc");
  fs.mkdirSync(bin);
  fs.mkdirSync(proc);
  const log = path.join(dir, "docker.log");
  fs.writeFileSync(path.join(proc, "loadavg"), "0.50 0.40 0.30 1/200 999\n");
  fs.writeFileSync(
    path.join(proc, "meminfo"),
    "MemTotal: 12000000 kB\nMemAvailable: 8000000 kB\nSwapTotal: 2000000 kB\nSwapFree: 1500000 kB\n",
  );
  fs.writeFileSync(
    path.join(bin, "docker"),
    `#!/bin/sh
echo "$@" >> "${log}"
case "$1" in
  stats) printf 'growthos-api|12.50%%|512MiB / 1GiB\\nGrowthos-db|3.00%%|1.5GiB / 4GiB\\noutro|99%%|9MiB / 1GiB\\n' ;;
  exec) printf 'active|2\\nidle|5\\n' ;;
esac
`,
    { mode: 0o755 },
  );
  fs.writeFileSync(
    path.join(bin, "df"),
    `#!/bin/sh
echo "Filesystem 1024-blocks Used Available Capacity Mounted on"
echo "/dev/x 100 68 32 68% /"
`,
    { mode: 0o755 },
  );
  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    MEDIR_DIR: path.join(dir, "out"),
    MEDIR_PROC: proc,
    MEDIR_INTERVALO_S: "0",
    MEDIR_AMOSTRAS: "2",
    MEDIR_FILTRO: "growthos|Growthos",
  };
  return { dir, log, env };
}

function rodar(args, env) {
  return spawnSync("bash", [SCRIPT, ...args], { encoding: "utf8", env });
}

function lerCsv(env) {
  const f = fs.readdirSync(env.MEDIR_DIR).find((n) => /^recursos-\d{4}-\d{2}-\d{2}\.csv$/.test(n));
  return fs.readFileSync(path.join(env.MEDIR_DIR, f), "utf8").trim().split("\n");
}

test("coletar com 2 amostras grava cabeçalho e 2 linhas com as colunas certas", () => {
  const { env } = ambiente();
  const r = rodar(["coletar"], env);
  assert.equal(r.status, 0, r.stderr);
  const linhas = lerCsv(env);
  assert.equal(linhas.length, 3);
  const c = linhas[1].split(",");
  assert.match(c[0], /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  assert.deepEqual(c.slice(1, 8), ["0.50", "0.40", "0.30", "8000000", "500000", "68", ""]);
  assert.equal(c[8], "growthos-api|12.50|512.0");
  assert.equal(c[9], "Growthos-db|3.00|1536.0");
  assert.equal(c.length, 10);
});

test("sem MEDIR_PG_CONTAINER o docker não recebe exec", () => {
  const { env, log } = ambiente();
  rodar(["coletar"], env);
  const chamadas = fs.readFileSync(log, "utf8");
  assert.match(chamadas, /^stats /m);
  assert.doesNotMatch(chamadas, /^exec /m);
});

test("com MEDIR_PG_CONTAINER o comando do psql começa com SELECT", () => {
  const { env, log } = ambiente();
  const r = rodar(["coletar"], { ...env, MEDIR_PG_CONTAINER: "pg1", MEDIR_PG_USER: "leitor" });
  assert.equal(r.status, 0, r.stderr);
  const exec = fs.readFileSync(log, "utf8").split("\n").find((l) => l.startsWith("exec "));
  assert.match(exec, /^exec pg1 psql -U leitor -tAc SELECT /);
  assert.match(lerCsv(env)[1], /,active=2;idle=5,/);
});

test("intervalo 0 sem MEDIR_AMOSTRAS dá erro", () => {
  const { env } = ambiente();
  const { MEDIR_AMOSTRAS, ...sem } = env;
  const r = rodar(["coletar"], sem);
  assert.equal(r.status, 2);
});

test("resumo de CSV fixo imprime picos e p95", () => {
  const { dir, env } = ambiente();
  const csv = path.join(dir, "fixo.csv");
  fs.writeFileSync(
    csv,
    [
      "hora_utc,load1,load5,load15,mem_disp_kb,swap_usada_kb,disco_pct,pg,conteineres",
      "t1,1.0,1,1,9000000,0,60,active=2;idle=3,growthos-api|10.0|100.0",
      "t2,3.5,1,1,4000000,100,61,active=4;idle=6,growthos-api|50.0|300.0",
      "t3,2.0,1,1,7000000,0,62,,growthos-api|20.0|200.0",
    ].join("\n") + "\n",
  );
  const r = rodar(["resumo", csv], env);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /amostras: 3/);
  assert.match(r.stdout, /load1 pico: 3\.5/);
  assert.match(r.stdout, /memória disponível mínima \(kB\): 4000000/);
  assert.match(r.stdout, /conexões pico \(pg_stat_activity\): 10/);
  assert.match(r.stdout, /growthos-api \| mem MiB pico 300\.0 p95 300\.0 \| cpu % pico 50\.0 p95 50\.0/);
  assert.match(r.stdout, /docs\/RECURSOS\.md/);
});
