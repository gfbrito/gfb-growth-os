// Testes do scripts/migrate.sh, backend/scripts/start.sh e migracoesPendentes.mjs (P4b), sem docker de verdade.
// Os com banco só com ALLOW_DB_TESTS=1 e MIGRATE_PG_URL (Postgres descartável em 127.0.0.1).
// Rodar: node --test scripts/migrate.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const MIGRATE = path.join(ROOT, "scripts/migrate.sh");
const START = path.join(ROOT, "backend/scripts/start.sh");
const PENDENTES = path.join(ROOT, "backend/scripts/migracoesPendentes.mjs");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");

const fakeBin = (dir, name, body) =>
  fs.writeFileSync(path.join(dir, name), `#!/bin/bash\necho "${name} $*" >> "$FAKE_LOG"\n${body}\n`, { mode: 0o755 });

function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "migrate-test-"));
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(bin);
  const env = { PATH: `${bin}:${process.env.PATH}`, HOME: tmp, FAKE_LOG: path.join(tmp, "fake.log") };
  const run = (args, extra = {}) =>
    spawnSync("bash", [MIGRATE, ...args], { cwd: ROOT, env: { ...env, ...extra }, encoding: "utf8" });
  const fake = () => (fs.existsSync(env.FAKE_LOG) ? fs.readFileSync(env.FAKE_LOG, "utf8") : "");
  return { tmp, bin, env, run, fake, cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

const refused = (r, re) => {
  assert.equal(r.status, 2, `devia recusar com 2\n${r.stdout}\n${r.stderr}`);
  if (re) assert.match(r.stderr, re);
};

// ---- puros ----

test("migrate.sh: sem <ref>, sem MIGRATE_DATABASE_URL e ref inexistente dão código 2", (t) => {
  const c = setup(); t.after(c.cleanup);
  refused(c.run([]), /uso:/);
  refused(c.run(["HEAD"]), /MIGRATE_DATABASE_URL/);
  refused(c.run(["HEAD"], { MIGRATE_DATABASE_URL_FILE: path.join(c.tmp, "nada") }), /ilegível/);
  refused(c.run(["nao-existe-p4b"], { MIGRATE_DATABASE_URL: "postgresql://a:b@127.0.0.1/x", MIGRATE_RUNNER: "local" }), /ref não existe/);
  refused(c.run(["HEAD"], { MIGRATE_DATABASE_URL: "postgresql://a:b@127.0.0.1/x", MIGRATE_RUNNER: "outro" }), /MIGRATE_RUNNER/);
  assert.equal(c.fake(), "");
});

test("migrate.sh modo local: host de fora dá código 2", (t) => {
  const c = setup(); t.after(c.cleanup);
  for (const url of [
    "postgresql://a:b@db.exemplo.com:5432/postgres",
    "postgresql://a:b@127.0.0.1.exemplo.com/postgres",
    "postgresql://a:b@127.0.0.1:5432/postgres?host=db.exemplo.com",
    "postgresql://a:b@db.exemplo.com/x@localhost",
  ]) {
    const r = c.run(["HEAD"], { MIGRATE_RUNNER: "local", MIGRATE_DATABASE_URL: url });
    refused(r, /127\.0\.0\.1\/localhost/);
    assert.ok(!r.stderr.includes(url), "não pode imprimir a URL");
  }
});

function runStart(extra) {
  const c = setup();
  fakeBin(c.bin, "npx", "");
  fakeBin(c.bin, "node", "");
  const r = spawnSync("sh", [START], { cwd: c.tmp, env: { ...c.env, ...extra }, encoding: "utf8" });
  const log = c.fake();
  c.cleanup();
  return { r, log };
}

test("start.sh: padrão migra antes do bootstrap e faz exec no server", () => {
  for (const v of [undefined, "1"]) {
    const { r, log } = runStart(v === undefined ? {} : { MIGRATE_ON_START: v });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(log, "npx prisma migrate deploy\nnode scripts/bootstrap.mjs\nnode dist/server.js\n");
  }
  assert.match(read("backend/scripts/start.sh"), /^exec node dist\/server\.js$/m);
});

test("start.sh: MIGRATE_ON_START=0 não chama o migrate deploy", () => {
  const { r, log } = runStart({ MIGRATE_ON_START: "0" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(log, "node scripts/bootstrap.mjs\nnode dist/server.js\n");
});

test("Dockerfile e start:prod chamam o start.sh", () => {
  const cmds = read("backend/Dockerfile").split("\n").filter((l) => /^CMD /.test(l));
  assert.deepEqual(cmds, ['CMD ["sh", "scripts/start.sh"]']);
  const pkg = JSON.parse(read("backend/package.json"));
  assert.equal(pkg.scripts["start:prod"], "sh scripts/start.sh");
});

test("migrate.sh modo docker: node:22-alpine com limites, versão do lock, e a URL fora da linha de comando", (t) => {
  const c = setup(); t.after(c.cleanup);
  // O psql do contêiner recebe a URL por env, sem senha e sem ?schema=.
  fakeBin(c.bin, "docker", `case "$*" in *postgres:16-alpine*)
  case "$PSQL_URL" in ""|*schema=*|*SENHA*) exit 3 ;; esac
  [ "$PGPASSWORD" = SENHA-SECRETA ] && [ "$PGOPTIONS" = "-c search_path=public" ] || exit 3 ;; esac
exit 0`);
  const lock = JSON.parse(execFileSync("git", ["-C", ROOT, "show", "HEAD:backend/package-lock.json"], { encoding: "utf8" }));
  const ver = lock.packages["node_modules/prisma"].version;
  const url = "postgresql://u:SENHA-SECRETA@db-prod:5432/growthos?schema=public";
  const urlFile = path.join(c.tmp, "url");
  fs.writeFileSync(urlFile, `${url}\n`);
  const r = c.run(["HEAD"], { MIGRATE_DATABASE_URL_FILE: urlFile, MIGRATE_NETWORK: "rede-x" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^aplicadas: nenhuma$/m);
  assert.match(r.stdout, /^segundos: \d+$/m);
  assert.match(r.stdout, /^resultado: OK$/m);
  const runs = c.fake().split("\n").filter((l) => l.includes("node:22-alpine"));
  assert.equal(runs.length, 1, c.fake());
  assert.match(runs[0], /^docker run --rm --memory 512m --cpus 1 .* --network rede-x .*node:22-alpine /);
  assert.ok(runs[0].includes(`nice -n 10 timeout 1200 npx -y prisma@${ver} migrate deploy`), runs[0]);
  for (const s of [r.stdout, r.stderr, c.fake()]) assert.ok(!s.includes("SENHA-SECRETA"), "URL vazou");
});

test("migrate.sh modo local: prisma que falha ou passa do tempo dá código 1", (t) => {
  const c = setup(); t.after(c.cleanup);
  fakeBin(c.bin, "psql", "exit 0");
  fakeBin(c.bin, "prisma", 'sleep "${FAKE_SLEEP:-0}"; exit "${FAKE_RC:-0}"');
  const base = { MIGRATE_RUNNER: "local", MIGRATE_DATABASE_URL: "postgresql://a:b@127.0.0.1:1/x", MIGRATE_PRISMA: path.join(c.bin, "prisma") };
  const ok = c.run(["HEAD"], base);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(c.fake(), /^prisma migrate deploy --schema \S+\/prisma\/schema\.prisma$/m);
  const bad = c.run(["HEAD"], { ...base, FAKE_RC: "1" });
  assert.equal(bad.status, 1, bad.stderr);
  assert.match(bad.stdout, /^resultado: FALHOU$/m);
  const slow = c.run(["HEAD"], { ...base, FAKE_SLEEP: "5", MIGRATE_TIMEOUT_S: "1" });
  assert.equal(slow.status, 1, slow.stderr);
  assert.match(slow.stderr, /passou de 1 s/);
});

// psql falso: recusa ?schema= e senha na linha de comando, como o de verdade (sem senha).
const PSQL_FALSO = `case "$*" in *schema=*|*SENHA*) echo 'psql: error: invalid URI query parameter: "schema"' >&2; exit 2 ;; esac
[ "$PGPASSWORD" = SENHA-X ] && [ "$PGOPTIONS" = "-c search_path=public" ] || exit 2
[ -n "$FAKE_PSQL_FALHA" ] && [ -e "$FAKE_LOG.migrou" ] && case "$*" in $FAKE_PSQL_FALHA) exit 2 ;; esac
[ -n "$FAKE_PSQL_FALHA_SEMPRE" ] && exit 2
case "$*" in *to_regclass*) echo t ;; esac
exit 0`;

function localComPsql(t) {
  const c = setup(); t.after(c.cleanup);
  fakeBin(c.bin, "psql", PSQL_FALSO);
  fakeBin(c.bin, "prisma", 'touch "$FAKE_LOG.migrou"');
  const base = { MIGRATE_RUNNER: "local", MIGRATE_DATABASE_URL: "postgresql://a:SENHA-X@127.0.0.1:1/x?schema=public",
    MIGRATE_PRISMA: path.join(c.bin, "prisma") };
  return { c, base };
}

const fechou = (r) => {
  assert.equal(r.status, 1, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /^aplicadas: .+$/m);
  assert.match(r.stdout, /^segundos: \d+$/m);
  assert.match(r.stdout, /^resultado: FALHOU$/m);
};

test("migrate.sh modo local: URL do prisma com ?schema=public, senha só por env", (t) => {
  const { c, base } = localComPsql(t);
  const r = c.run(["HEAD"], base);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /^resultado: OK$/m);
  const linhas = c.fake().split("\n").filter((l) => l.startsWith("psql "));
  assert.ok(linhas.length >= 4, c.fake());
  for (const l of linhas) assert.ok(l.startsWith("psql postgresql://a@127.0.0.1:1/x -v"), l);
});

test("migrate.sh: psql que falha antes de migrar dá código 1 e não chama o prisma", (t) => {
  const { c, base } = localComPsql(t);
  const r = c.run(["HEAD"], { ...base, FAKE_PSQL_FALHA_SEMPRE: "1" });
  fechou(r);
  assert.match(r.stderr, /não consegui ler _prisma_migrations/);
  assert.ok(!c.fake().includes("prisma migrate"), c.fake());
});

test("migrate.sh: psql que falha depois de migrar não vira 'tabela não existe'", (t) => {
  for (const [padrao, msg, aplicadas] of [
    ["*to_regclass*", /não consegui ler _prisma_migrations/, "desconhecido"],
    ["*finished_at?IS?NULL*", /não consegui ler _prisma_migrations/, "nenhuma"],
    ["*pg_index*", /não consegui ler pg_index/, "nenhuma"],
  ]) {
    const { c, base } = localComPsql(t);
    const r = c.run(["HEAD"], { ...base, FAKE_PSQL_FALHA: padrao });
    fechou(r);
    assert.match(r.stderr, msg);
    assert.match(r.stdout, new RegExp(`^aplicadas: ${aplicadas}$`, "m"));
    assert.ok(c.fake().includes("prisma migrate deploy"), c.fake());
  }
});

test("pendentes(): pasta nova, linha com falha e linha desfeita", async () => {
  const { pendentes } = await import(pathToFileURL(PENDENTES).href);
  const feita = (n) => ({ migration_name: n, finished_at: new Date(), rolled_back_at: null });
  assert.deepEqual(pendentes(["a", "b"], [feita("a"), feita("b")]), []);
  assert.deepEqual(pendentes(["a", "c", "b"], [feita("a")]), ["b", "c"]);
  assert.deepEqual(pendentes(["a"], [{ migration_name: "a", finished_at: null, rolled_back_at: null }]), ["a"]);
  // Desfeita (migrate resolve --rolled-back) e depois sem nova linha terminada: pendente.
  assert.deepEqual(pendentes(["a"], [{ migration_name: "a", finished_at: null, rolled_back_at: new Date() }]), ["a"]);
  assert.deepEqual(pendentes(["a"], [{ migration_name: "a", finished_at: new Date(), rolled_back_at: new Date() }]), ["a"]);
  // Falhou, foi desfeita e aplicada de novo: duas linhas, a última terminada.
  assert.deepEqual(pendentes(["a"], [{ migration_name: "a", finished_at: null, rolled_back_at: new Date() }, feita("a")]), []);
});

// ---- com banco ----

const DB_OK = process.env.ALLOW_DB_TESTS === "1" && !!process.env.MIGRATE_PG_URL;

function gitRepo(dir) {
  const git = (...a) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8", stdio: "pipe" });
  git("init", "-q");
  git("config", "user.email", "p4b@teste");
  git("config", "user.name", "p4b");
  const prisma = path.join(dir, "backend/prisma");
  fs.mkdirSync(path.join(prisma, "migrations"), { recursive: true });
  fs.writeFileSync(path.join(prisma, "schema.prisma"), 'datasource db {\n  provider = "postgresql"\n  url      = env("DATABASE_URL")\n}\n');
  fs.writeFileSync(path.join(prisma, "migrations/migration_lock.toml"), 'provider = "postgresql"\n');
  fs.writeFileSync(path.join(dir, "backend/package-lock.json"),
    JSON.stringify({ lockfileVersion: 3, packages: { "node_modules/prisma": { version: "6.19.3" } } }, null, 2));
  const add = (name, sql) => {
    fs.mkdirSync(path.join(prisma, "migrations", name));
    fs.writeFileSync(path.join(prisma, "migrations", name, "migration.sql"), sql);
  };
  const commit = (m) => { git("add", "-A"); git("commit", "-qm", m); };
  return { add, commit, migrations: path.join(prisma, "migrations") };
}

test("com banco: aplica duas, a terceira falha e o bootstrap recusa pendente", { skip: !DB_OK && "sem ALLOW_DB_TESTS=1 e MIGRATE_PG_URL" }, async (t) => {
  const c = setup(); t.after(c.cleanup);
  const admin = process.env.MIGRATE_PG_URL;
  const url = admin.replace(/\/[^/?]*(\?|$)/, "/growthos_p4b_test$1");
  const psql = (u, sql) => execFileSync("psql", [u, "-v", "ON_ERROR_STOP=1", "-qAtX", "-c", sql], { encoding: "utf8" }).trim();
  psql(admin, "DROP DATABASE IF EXISTS growthos_p4b_test WITH (FORCE)");
  psql(admin, "CREATE DATABASE growthos_p4b_test");
  t.after(() => psql(admin, "DROP DATABASE IF EXISTS growthos_p4b_test WITH (FORCE)"));

  const repo = path.join(c.tmp, "repo");
  fs.mkdirSync(repo);
  const g = gitRepo(repo);
  g.add("20260101000000_p4b_tabela", "CREATE TABLE p4b_a (id int PRIMARY KEY);\n");
  g.add("20260102000000_p4b_coluna", "ALTER TABLE p4b_a ADD COLUMN nome text;\n");
  g.commit("duas");
  // Formato do .env.example (?schema=public): o psql de verdade recusa esse parâmetro.
  const urlPrisma = `${url}${url.includes("?") ? "&" : "?"}schema=public`;
  const env = { MIGRATE_REPO: repo, MIGRATE_RUNNER: "local", MIGRATE_DATABASE_URL: urlPrisma, PATH: process.env.PATH };

  const r1 = c.run(["HEAD"], env);
  assert.equal(r1.status, 0, `${r1.stdout}\n${r1.stderr}`);
  assert.match(r1.stdout, /^aplicadas: 20260101000000_p4b_tabela,20260102000000_p4b_coluna$/m);
  assert.equal(psql(url, "SELECT count(*) FROM information_schema.columns WHERE table_name = 'p4b_a'"), "2");
  for (const s of [r1.stdout, r1.stderr]) assert.ok(!s.includes(urlPrisma), "URL vazou");

  g.add("20260103000000_p4b_falha", "SELECT 1/0;\n");
  g.commit("falha");
  const r2 = c.run(["HEAD"], env);
  assert.equal(r2.status, 1, `${r2.stdout}\n${r2.stderr}`);
  assert.match(r2.stderr, /migração com falha: 20260103000000_p4b_falha/);
  assert.match(r2.stdout, /^resultado: FALHOU$/m);
  assert.equal(psql(url, "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL"),
    "20260103000000_p4b_falha");

  // Função do bootstrap, com uma pasta nova a mais e sem passar pelo resto do bootstrap.
  g.add("20260104000000_p4b_nova", "SELECT 1;\n");
  const { migracoesPendentes } = await import(pathToFileURL(PENDENTES).href);
  const { PrismaClient } = createRequire(path.join(ROOT, "backend/package.json"))("@prisma/client");
  const prisma = new PrismaClient({ datasourceUrl: url });
  try {
    assert.deepEqual(await migracoesPendentes(prisma, g.migrations), ["20260103000000_p4b_falha", "20260104000000_p4b_nova"]);
  } finally {
    await prisma.$disconnect();
  }

  // bootstrap.mjs com MIGRATE_ON_START=0: as pastas do backend não estão neste banco.
  const b = spawnSync(process.execPath, [path.join(ROOT, "backend/scripts/bootstrap.mjs")], {
    cwd: path.join(ROOT, "backend"), encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: c.tmp, DATABASE_URL: url, MIGRATE_ON_START: "0" },
  });
  assert.equal(b.status, 1, b.stderr);
  const primeira = fs.readdirSync(path.join(ROOT, "backend/prisma/migrations")).filter((n) => /^\d{14}_/.test(n)).sort()[0];
  assert.match(b.stderr, new RegExp(`Migração pendente, o app não sobe: ${primeira}`));
});
