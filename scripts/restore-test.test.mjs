// Testes do scripts/restore-test.sh.
// Casos puros sempre rodam. Casos com banco pedem ALLOW_DB_TESTS=1 e RESTORE_PG_URL
// (admin do Postgres de teste em 127.0.0.1). Rodar: node --test scripts/restore-test.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./restore-test.sh", import.meta.url));
const ADMIN = process.env.RESTORE_PG_URL || "";
const COM_BANCO = process.env.ALLOW_DB_TESTS === "1" && ADMIN !== "";
const PULAR = COM_BANCO ? false : "precisa de ALLOW_DB_TESTS=1 e RESTORE_PG_URL";
const SRC_DB = "growthos_p2_test";

const TMPS = [];
function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "restore-test-"));
  TMPS.push(d);
  return d;
}
process.on("exit", () => {
  for (const d of TMPS) fs.rmSync(d, { recursive: true, force: true });
});

function rodar(args, env = {}, base = {}) {
  const dir = tmp();
  const r = spawnSync("bash", [SCRIPT, ...args], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      RESTORE_LOG_DIR: path.join(dir, "logs"),
      RESTORE_LOCK: path.join(dir, "lock"),
      ...base,
      ...env,
    },
  });
  return { ...r, dir };
}

function dumpFalso() {
  const f = path.join(tmp(), "x.dump");
  fs.writeFileSync(f, "nada");
  return f;
}

test("sem argumento: código 2", () => {
  const r = rodar([], { RESTORE_PG_URL: "postgresql://a:b@127.0.0.1:55432/postgres" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /uso/);
});

test("sem RESTORE_PG_URL: código 2", () => {
  const r = rodar([dumpFalso()]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /RESTORE_PG_URL/);
});

test("host de fora: código 2", () => {
  for (const h of ["db.exemplo.com", "10.0.0.5", "localhost.evil.com"]) {
    const r = rodar([dumpFalso()], { RESTORE_PG_URL: `postgresql://a:b@${h}:5432/postgres` });
    assert.equal(r.status, 2, h);
    assert.match(r.stderr, /127\.0\.0\.1 ou localhost/);
  }
});

test("'@' depois do '/' não esconde host de fora: código 2", () => {
  for (const u of ["postgresql://a:b@db.exemplo.com:5432/postgres@localhost", "postgresql://db.exemplo.com/x@127.0.0.1"]) {
    const r = rodar([dumpFalso()], { RESTORE_PG_URL: u });
    assert.equal(r.status, 2, u);
  }
});

test("parâmetro na URL que muda o destino: código 2", () => {
  const base = "postgresql://a:b@127.0.0.1:55432/postgres";
  for (const q of ["?host=db.exemplo.com", "?hostaddr=10.0.0.5", "?service=prod", "?sslmode=disable"]) {
    const r = rodar([dumpFalso()], { RESTORE_PG_URL: base + q });
    assert.equal(r.status, 2, q);
    assert.match(r.stderr, /parâmetros/);
  }
  const r = rodar([dumpFalso()], { RESTORE_PG_URL: "postgresql://a:b@127.0.0.1:1,db.exemplo.com:5432/postgres" });
  assert.equal(r.status, 2);
});

test("carregar com source não liga set -e nem troca o trap do chamador", () => {
  const r = spawnSync("bash", ["-c", `trap 'echo meu-trap' EXIT; source "$1"; type restore_dump >/dev/null && echo TEM_RESTORE_DUMP; trap -p EXIT; case $- in *e*) echo COM_E;; esac`, "_", SCRIPT], { encoding: "utf8" });
  assert.match(r.stdout, /TEM_RESTORE_DUMP/);
  assert.match(r.stdout, /meu-trap/);
  assert.doesNotMatch(r.stdout, /drop_created_db|COM_E/);
});

test("dump inexistente: código 2", () => {
  const r = rodar(["/nao/existe.dump"], { RESTORE_PG_URL: "postgresql://a:b@127.0.0.1:55432/postgres" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /ilegível/);
});

test("servidor inacessível: código 1, linha FALHOU 'não consegui conectar' no log", () => {
  const r = rodar([dumpFalso()], { RESTORE_PG_URL: "postgresql://a:b@127.0.0.1:1/postgres" });
  assert.equal(r.status, 1, r.stderr);
  assert.doesNotMatch(r.stderr, /já existe/);
  const log = fs.readFileSync(r.stdout.trim(), "utf8");
  assert.equal(log.trim().split("\n").length, 1);
  assert.match(log, /\tFALHOU\t.*\tnão consegui conectar\t/);
});

test("variáveis do libpq não mudam o destino", () => {
  const r = spawnSync("bash", ["-c", `source "$1"; RESTORE_PG_URL=postgresql://a:b@127.0.0.1:1/postgres; check_target; echo "[$PGHOSTADDR$PGSERVICE$PGSERVICEFILE$PGHOST$PGPORT$PGDATABASE]"`, "_", SCRIPT], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, PGHOSTADDR: "10.0.0.5", PGSERVICE: "prod", PGSERVICEFILE: "/x", PGHOST: "h", PGPORT: "1", PGDATABASE: "d" },
  });
  assert.equal(r.stdout.trim(), "[]");
});

function psql(url, sql) {
  const r = spawnSync("psql", [url, "-qAt", "-v", "ON_ERROR_STOP=1", "-c", sql], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

function urlDb(nome) {
  const u = new URL(ADMIN);
  u.pathname = `/${nome}`;
  return u.toString();
}

function restoresSobrando() {
  return psql(ADMIN, "SELECT count(*) FROM pg_database WHERE datname LIKE 'restore\\_%\\_test'");
}

function preparar() {
  psql(ADMIN, `DROP DATABASE IF EXISTS ${SRC_DB} WITH (FORCE)`);
  psql(ADMIN, `CREATE DATABASE ${SRC_DB}`);
  const u = urlDb(SRC_DB);
  psql(u, `
    CREATE TABLE chat_messages (id int primary key, body text);
    CREATE TABLE chat_conversations (id int primary key);
    CREATE TABLE leads (id int primary key);
    INSERT INTO chat_messages SELECT g, 'm' FROM generate_series(1,5) g;
    INSERT INTO chat_conversations SELECT g FROM generate_series(1,3) g;
    INSERT INTO leads SELECT g FROM generate_series(1,7) g;`);
  const dir = tmp();
  const custom = path.join(dir, "a.dump");
  const sql = path.join(dir, "b.sql.gz");
  let r = spawnSync("pg_dump", ["-Fc", "-f", custom, u], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  r = spawnSync("bash", ["-c", `pg_dump "$1" | gzip > "$2"`, "_", u, sql], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return { dir, custom, sql };
}

const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");

test("restaura custom e sql.gz, conta, confere sha e apaga o banco", { skip: PULAR }, () => {
  const { custom, sql } = preparar();
  try {
    const antes = [sha(custom), sha(sql)];
    const r = rodar([custom, sql], { RESTORE_PG_URL: ADMIN });
    assert.equal(r.status, 0, r.stderr);
    const logPath = r.stdout.trim();
    assert.match(path.basename(logPath), /^restore-test-\d{8}-\d{4}\.log$/);
    const linhas = fs.readFileSync(logPath, "utf8").trim().split("\n");
    assert.equal(linhas.length, 2);
    for (const [i, l] of linhas.entries()) {
      assert.match(l, /\tOK\t/);
      assert.match(l, /server_version=16\./);
      assert.match(l, /chat_messages=5 chat_conversations=3 leads=7 clients=ausente/);
      assert.match(l, /\trestore_\d{14}_test\t/);
      assert.match(l, /tempo=\d+\.\d+s/);
      assert.ok(l.includes(`sha256=${antes[i]}`));
    }
    assert.deepEqual([sha(custom), sha(sql)], antes);
    assert.equal(restoresSobrando(), "0");
  } finally {
    psql(ADMIN, `DROP DATABASE IF EXISTS ${SRC_DB} WITH (FORCE)`);
  }
});

test("dump corrompido: código 1, linha FALHOU, banco apagado", { skip: PULAR }, () => {
  const dir = tmp();
  const ruim = path.join(dir, "ruim.dump");
  fs.writeFileSync(ruim, "PGDMP-lixo-que-nao-abre");
  const ruimGz = path.join(dir, "ruim.sql.gz");
  fs.writeFileSync(ruimGz, "isto nao e gzip");
  for (const f of [ruim, ruimGz]) {
    const r = rodar([f], { RESTORE_PG_URL: ADMIN });
    assert.equal(r.status, 1, r.stderr);
    const log = fs.readFileSync(r.stdout.trim(), "utf8");
    assert.match(log, /\tFALHOU\t/);
    assert.equal(restoresSobrando(), "0");
  }
});

test("banco já existe: código 2 e linha FALHOU no log", { skip: PULAR }, () => {
  const bin = tmp();
  const fake = path.join(bin, "date");
  fs.writeFileSync(fake, `#!/bin/bash\n[ "$1" = "+%Y%m%d%H%M%S" ] && { echo 20200101000000; exit 0; }\nexec /bin/date "$@"\n`, { mode: 0o755 });
  psql(ADMIN, "DROP DATABASE IF EXISTS restore_20200101000000_test WITH (FORCE)");
  psql(ADMIN, "CREATE DATABASE restore_20200101000000_test");
  try {
    const r = rodar([dumpFalso()], { RESTORE_PG_URL: ADMIN, PATH: `${bin}:${process.env.PATH}` });
    assert.equal(r.status, 2, r.stderr);
    assert.match(fs.readFileSync(r.stdout.trim(), "utf8"), /\tFALHOU\t.*\to banco já existe\t/);
    assert.equal(psql(ADMIN, "SELECT count(*) FROM pg_database WHERE datname='restore_20200101000000_test'"), "1");
  } finally {
    psql(ADMIN, "DROP DATABASE IF EXISTS restore_20200101000000_test WITH (FORCE)");
  }
});

test("sql.gz com \\connect ou CREATE DATABASE é recusado", { skip: PULAR }, () => {
  const dir = tmp();
  for (const [i, sql] of ["\\connect postgres\nSELECT 1;\n", "CREATE DATABASE fora;\n"].entries()) {
    const f = path.join(dir, `c${i}.sql.gz`);
    const g = spawnSync("gzip", ["-c"], { input: sql });
    fs.writeFileSync(f, g.stdout);
    const r = rodar([f], { RESTORE_PG_URL: ADMIN });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /recusado/);
    assert.match(fs.readFileSync(r.stdout.trim(), "utf8"), /\tFALHOU\t/);
    assert.equal(psql(ADMIN, "SELECT count(*) FROM pg_database WHERE datname='fora'"), "0");
    assert.equal(restoresSobrando(), "0");
  }
});
