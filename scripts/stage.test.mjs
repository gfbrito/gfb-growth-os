// Testes do scripts/stage-up.sh e scripts/stage-down.sh (P4a, P4b), sem docker de verdade.
// Puros e docker falso rodam sempre. Os com banco só com ALLOW_DB_TESTS=1 e STAGE_PG_URL
// (Postgres descartável em 127.0.0.1).
// Rodar: node --test scripts/stage.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const UP = path.join(ROOT, "scripts/stage-up.sh");
const DOWN = path.join(ROOT, "scripts/stage-down.sh");
const SQL = path.join(ROOT, "scripts/stage/zerar-segredos.sql");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");

const FAKE_DOCKER = `#!/bin/bash
# docker falso: registra a chamada e guarda os contêineres "de pé" em $FAKE_STATE.
echo "docker $*" >> "$FAKE_LOG"
case "$1" in
  network)
    case "$2" in
      create) echo net >> "$FAKE_STATE.net"; echo net-id ;;
      ls) cat "$FAKE_STATE.net" 2>/dev/null ;;
      rm) : > "$FAKE_STATE.net" ;;
    esac ;;
  run)
    # migrate.sh: o node:22-alpine é o prisma migrate deploy; --rm não fica de pé.
    [[ "$*" == *node:22-alpine* ]] && exit "\${FAKE_PRISMA_RC:-0}"
    [ "$2" = -d ] || exit 0
    id="c$(wc -l < "$FAKE_STATE" 2>/dev/null || echo 0)"; echo "$id" >> "$FAKE_STATE"; echo "$id" ;;
  ps) cat "$FAKE_STATE" 2>/dev/null ;;
  rm) : > "$FAKE_STATE" ;;
  exec) [ "$2" = -i ] && cat > /dev/null ;;
esac
exit 0
`;
const FAKE_CURL = `#!/bin/bash
echo "curl $*" >> "$FAKE_LOG"
printf 200
`;
const FAKE_PRISMA = `#!/bin/bash
echo "prisma $*" >> "$FAKE_LOG"
exit "\${FAKE_PRISMA_RC:-0}"
`;

function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "stage-test-"));
  const bin = path.join(tmp, "bin");
  const backups = path.join(tmp, "backups");
  fs.mkdirSync(bin);
  fs.mkdirSync(backups);
  fs.writeFileSync(path.join(bin, "docker"), FAKE_DOCKER, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "curl"), FAKE_CURL, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "prisma"), FAKE_PRISMA, { mode: 0o755 });
  const dump = path.join(backups, "growthos-20261213-0300-pre-abc.dump");
  fs.writeFileSync(dump, "DUMP-FALSO");
  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: tmp,
    BACKUP_DIR: backups,
    STAGE_DIR: path.join(tmp, "stage"),
    STAGE_LOCK: path.join(tmp, "stage.lock"),
    STAGE_LOG_DIR: path.join(tmp, "ensaios"),
    STAGE_PRISMA: path.join(bin, "prisma"),
    STAGE_HEALTH_S: "5",
    FAKE_LOG: path.join(tmp, "fake.log"),
    FAKE_STATE: path.join(tmp, "fake.state"),
  };
  const run = (script, args, extra = {}) =>
    spawnSync("bash", [script, ...args], { cwd: ROOT, env: { ...env, ...extra }, encoding: "utf8" });
  const fake = () => (fs.existsSync(env.FAKE_LOG) ? fs.readFileSync(env.FAKE_LOG, "utf8") : "");
  return { tmp, env, dump, run, fake, cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

const refused = (r, re) => {
  assert.equal(r.status, 2, `devia recusar com 2\n${r.stdout}\n${r.stderr}`);
  if (re) assert.match(r.stderr, re);
};
const ok = (r) => assert.equal(r.status, 0, `saída ${r.status}\n${r.stdout}\n${r.stderr}`);
const LOG_KEYS = ["sha", "ref", "modo", "dump", "dump_sha256", "dump_em", "restaurado_s",
  "segredos", "migracoes", "migracao_s", "app", "volta", "volta_tabelas", "env_extra", "resultado"];
const git = (...a) => execFileSync("git", ["-C", ROOT, ...a], { encoding: "utf8" }).trim();
const logKV = (file) =>
  fs.readFileSync(file, "utf8").trim().split("\n").map((l) => {
    const i = l.indexOf(": ");
    return [l.slice(0, i), l.slice(i + 2)];
  });

function flagNamesInOrder() {
  const src = read("backend/src/config/flags.ts");
  const block = src.slice(src.indexOf("export const FLAGS"));
  const body = block.slice(block.indexOf("{") + 1, block.indexOf("\n}"));
  return [...body.matchAll(/^\s+([A-Z][A-Z0-9_]*):/gm)].map((m) => m[1]);
}
const flagNames = () => flagNamesInOrder().sort();

// ---- puros ----

test("sem <ref>: código 2", (t) => {
  const c = setup(); t.after(c.cleanup);
  refused(c.run(UP, []), /uso:/);
});

test("ref que não existe: código 2", (t) => {
  const c = setup(); t.after(c.cleanup);
  refused(c.run(UP, ["nao-existe-p4a"]), /ref não existe/);
});

test("dump ausente: código 2 (com --dump e sem dump no BACKUP_DIR)", (t) => {
  const c = setup(); t.after(c.cleanup);
  refused(c.run(UP, ["HEAD", "--dump", path.join(c.tmp, "nada.dump")]), /dump não existe/);
  fs.rmSync(c.dump);
  refused(c.run(UP, ["HEAD"]), /nenhum growthos-\*\.dump/);
});

test("dump com 25 h: código 2", (t) => {
  const c = setup(); t.after(c.cleanup);
  const old = new Date(Date.now() - 25 * 3600 * 1000);
  fs.utimesSync(c.dump, old, old);
  refused(c.run(UP, ["HEAD"]), /mais de 24 h/);
  refused(c.run(UP, ["HEAD", "--dump", c.dump]), /mais de 24 h/);
});

test("modo local: STAGE_PG_URL com host de fora dá código 2", (t) => {
  const c = setup(); t.after(c.cleanup);
  for (const url of [
    "postgresql://a:b@db.exemplo.com:5432/postgres",
    "postgresql://a:b@db.exemplo.com:5432/postgres@localhost",
    "postgresql://a:b@127.0.0.1.exemplo.com/postgres",
    "postgresql://a:b@127.0.0.1:5432,db.exemplo.com:5432/postgres",
    "postgresql://a:b@127.0.0.1:5432/postgres?host=db.exemplo.com",
    "postgresql://a:b@localhost/postgres?sslmode=disable&hostaddr=10.0.0.1",
    "postgresql:///postgres?host=db.exemplo.com",
    "db.exemplo.com:5432",
  ]) {
    refused(c.run(UP, ["HEAD"], { STAGE_MODE: "local", STAGE_PG_URL: url }), /STAGE_PG_URL/);
    refused(c.run(DOWN, [], { STAGE_MODE: "local", STAGE_PG_URL: url }), /STAGE_PG_URL/);
  }
});

test("ensaio já de pé: código 2", (t) => {
  const c = setup(); t.after(c.cleanup);
  fs.mkdirSync(c.env.STAGE_DIR);
  fs.writeFileSync(path.join(c.env.STAGE_DIR, "estado"), "x\n");
  refused(c.run(UP, ["HEAD"]), /já de pé/);
  assert.equal(c.fake(), "", "não devia chamar nada");
});

test("STAGE_PRINT_ENV=1: todas as FLAGS com =1 e nenhum provedor", (t) => {
  const c = setup(); t.after(c.cleanup);
  const r = c.run(UP, ["HEAD"], { STAGE_PRINT_ENV: "1" });
  ok(r);
  const lines = r.stdout.trim().split("\n");
  const flags = flagNames();
  assert.ok(flags.length >= 18, `lista curta: ${flags}`);
  const on = lines.filter((l) => l.endsWith("=1")).map((l) => l.slice(0, -2)).sort();
  assert.deepEqual(on, flags);
  const rest = lines.filter((l) => !l.endsWith("=1"));
  const keys = rest.map((l) => l.split("=")[0]).sort();
  assert.deepEqual(keys, ["APP_ENCRYPTION_KEY", "COOKIE_SECRET", "DATABASE_URL", "JWT_ACCESS_SECRET", "JWT_REFRESH_SECRET", "NODE_ENV", "PORT"]);
  // Chave descartável: 32 bytes em base64 e nova a cada ensaio (o boot em produção recusa subir sem ela).
  const chave = rest.find((l) => l.startsWith("APP_ENCRYPTION_KEY=")).slice("APP_ENCRYPTION_KEY=".length);
  assert.equal(Buffer.from(chave, "base64").length, 32);
  const r2 = c.run(UP, ["HEAD"], { STAGE_PRINT_ENV: "1" });
  assert.notEqual(r2.stdout.match(/^APP_ENCRYPTION_KEY=(.*)$/m)[1], chave, "a chave do ensaio deve mudar a cada execução");
  assert.ok(lines.includes("NODE_ENV=production"));
  assert.match(r.stdout, /^DATABASE_URL=postgresql:\/\/stage:stage@growthos-stage-db-\d{14}:5432\/stage_\d{14}_test$/m);
  assert.doesNotMatch(rest.filter((l) => !l.startsWith("APP_ENCRYPTION_KEY=")).join("\n"), /EVOLUTION|SMTP|VAPID|META|ENCRYPTION|https?:\/\/(?!localhost)/);
});

// ---- STAGE_ENV_EXTRA (0.28-a) ----

const SEGREDO_TESTE = "segredo-de-teste-do-webhook-123";
const EXTRA_OK = `# webhook da Meta no ensaio

PUBLIC_INGEST_ENABLED=meta_webhooks
META_APP_SECRET_INSTAGRAM=${SEGREDO_TESTE}
NODE_OPTIONS=--max-old-space-size=384
`;
const STAMP = "20261213030000";
// Chave fixa só para comparar texto exato (sem ela, o script sorteia uma por ensaio).
const ENC = "ZW5zYWlvLWNoYXZlLWZpeGEtZGUtMzItYnl0ZXMhISE=";
// Texto do env sem STAGE_ENV_EXTRA, igual ao de antes da 0.28-a.
const envFixo = (port) => [
  ...flagNamesInOrder().map((f) => `${f}=1`),
  "NODE_ENV=production",
  `DATABASE_URL=postgresql://stage:stage@growthos-stage-db-${STAMP}:5432/stage_${STAMP}_test`,
  "JWT_ACCESS_SECRET=ensaio-jwt-access-nao-usar-em-producao",
  "JWT_REFRESH_SECRET=ensaio-jwt-refresh-nao-usar-em-producao",
  "COOKIE_SECRET=ensaio-cookie-nao-usar",
  `APP_ENCRYPTION_KEY=${ENC}`,
  `PORT=${port}`,
].join("\n") + "\n";
const extraFile = (c, txt) => {
  const f = path.join(c.tmp, "extra.env");
  fs.writeFileSync(f, txt);
  return f;
};

test("STAGE_ENV_EXTRA válido: linhas no fim do env, flags seguem =1", (t) => {
  const c = setup(); t.after(c.cleanup);
  const r = c.run(UP, ["HEAD"], { STAGE_PRINT_ENV: "1", STAGE_STAMP: STAMP, STAGE_ENC_KEY: ENC, STAGE_ENV_EXTRA: extraFile(c, EXTRA_OK) });
  ok(r);
  assert.equal(r.stdout, envFixo(3001) + [
    "PUBLIC_INGEST_ENABLED=meta_webhooks",
    `META_APP_SECRET_INSTAGRAM=${SEGREDO_TESTE}`,
    "NODE_OPTIONS=--max-old-space-size=384",
  ].join("\n") + "\n");
  const on = r.stdout.trim().split("\n").filter((l) => l.endsWith("=1")).map((l) => l.slice(0, -2)).sort();
  assert.deepEqual(on, flagNames());
});

test("STAGE_ENV_EXTRA no ensaio: app.env e volta.env com as linhas, log só com as chaves", (t) => {
  const c = setup(); t.after(c.cleanup);
  const r = c.run(UP, ["HEAD", "--volta", "HEAD~1"], {
    STAGE_APP_IMAGE: "growthos-backend:ensaio", STAGE_APP_IMAGE_VOLTA: "growthos-backend:anterior",
    STAGE_STAMP: STAMP, STAGE_ENC_KEY: ENC, STAGE_ENV_EXTRA: extraFile(c, EXTRA_OK),
  });
  ok(r);
  const logFile = r.stdout.trim();
  const v = Object.fromEntries(logKV(logFile));
  assert.deepEqual(Object.keys(v), LOG_KEYS);
  assert.equal(v.env_extra, "PUBLIC_INGEST_ENABLED,META_APP_SECRET_INSTAGRAM,NODE_OPTIONS");
  assert.equal(v.resultado, "OK");
  for (const out of [fs.readFileSync(logFile, "utf8"), r.stdout, r.stderr, c.fake()]) {
    assert.ok(!out.includes(SEGREDO_TESTE), "o valor do segredo vazou");
  }
  for (const f of ["app.env", "volta.env"]) {
    const env = fs.readFileSync(path.join(c.env.STAGE_DIR, f), "utf8");
    assert.ok(env.endsWith(`PORT=3001\nPUBLIC_INGEST_ENABLED=meta_webhooks\nMETA_APP_SECRET_INSTAGRAM=${SEGREDO_TESTE}\nNODE_OPTIONS=--max-old-space-size=384\n`), f);
    assert.match(env, /^WHATSAPP_SENDS_DISABLED=1$/m);
    assert.equal(fs.statSync(path.join(c.env.STAGE_DIR, f)).mode & 0o777, 0o600);
  }
  ok(c.run(DOWN, []));
});

test("STAGE_ENV_EXTRA recusa com 2, sem criar nada: chave fora da lista, linha sem =, valor ruim, repetida", (t) => {
  const c = setup(); t.after(c.cleanup);
  const casos = [
    ["WHATSAPP_SENDS_DISABLED=0", /chave fora da lista: WHATSAPP_SENDS_DISABLED/],
    ["DATABASE_URL=postgresql://u:p@db.prod:5432/growthos", /chave fora da lista: DATABASE_URL/],
    ["EMAIL_SENDS_DISABLED=", /chave fora da lista/],
    ["EVOLUTION_API_URL=https://evo.exemplo.com", /chave fora da lista/],
    ["TELEGRAM_BOT_TOKEN=123:abc", /chave fora da lista/],
    ["ENCRYPTION_KEY=abcdefgh", /chave fora da lista/],
    ["APP_ENCRYPTION_KEY=abcdefgh", /chave fora da lista: APP_ENCRYPTION_KEY/],
    ["tokenSECRETO=abcdefgh", /linha 1: chave fora da lista$/m],
    ["META_APP_SECRET_INSTAGRAM_PREV=abcdefgh", /chave fora da lista/],
    [" PUBLIC_INGEST_ENABLED=meta_webhooks", /chave fora da lista/],
    ["PUBLIC_INGEST_ENABLED", /linha 1 sem '='/],
    ["PUBLIC_INGEST_ENABLED=meta_webhooks\r", /valor inválido para PUBLIC_INGEST_ENABLED/],
    ["NODE_OPTIONS=--require /tmp/x.js", /valor inválido para NODE_OPTIONS/],
    ["DB_CONNECTION_LIMIT=5; rm", /valor inválido para DB_CONNECTION_LIMIT/],
    ["META_APP_SECRET_LEADGEN=com espaço no meio", /valor inválido para META_APP_SECRET_LEADGEN/],
    ["META_APP_SECRET_LEADGEN=acentuação-só-ascii", /valor inválido para META_APP_SECRET_LEADGEN/],
    ["DB_POOL_TIMEOUT=10\nDB_POOL_TIMEOUT=20", /linha 2: chave repetida: DB_POOL_TIMEOUT/],
  ];
  for (const [txt, re] of casos) {
    const f = extraFile(c, `${txt}\n`);
    const r = c.run(UP, ["HEAD"], { STAGE_ENV_EXTRA: f, STAGE_APP_IMAGE: "growthos-backend:ensaio" });
    refused(r, re);
    assert.doesNotMatch(r.stderr, /postgresql:\/\/u:p|123:abc|abcdefgh|tokenSECRETO|rm$/m, "valor apareceu na recusa");
    // Recusa vem antes do STAGE_PRINT_ENV também.
    refused(c.run(UP, ["HEAD"], { STAGE_ENV_EXTRA: f, STAGE_PRINT_ENV: "1" }), re);
  }
  refused(c.run(UP, ["HEAD"], { STAGE_ENV_EXTRA: path.join(c.tmp, "nao-existe.env") }), /STAGE_ENV_EXTRA ilegível/);
  assert.equal(c.fake(), "", "não devia chamar nada");
  assert.ok(!fs.existsSync(c.env.STAGE_DIR));
  assert.ok(!fs.existsSync(c.env.STAGE_LOG_DIR));
});

test("sem STAGE_ENV_EXTRA: app.env e volta.env iguais ao texto de antes", (t) => {
  const c = setup(); t.after(c.cleanup);
  const p = c.run(UP, ["HEAD"], { STAGE_PRINT_ENV: "1", STAGE_STAMP: STAMP, STAGE_ENC_KEY: ENC });
  ok(p);
  assert.equal(p.stdout, envFixo(3001));
  const r = c.run(UP, ["HEAD", "--volta", "HEAD"], {
    STAGE_APP_IMAGE: "growthos-backend:ensaio", STAGE_APP_IMAGE_VOLTA: "growthos-backend:anterior", STAGE_STAMP: STAMP, STAGE_ENC_KEY: ENC,
  });
  ok(r);
  assert.equal(fs.readFileSync(path.join(c.env.STAGE_DIR, "app.env"), "utf8"), envFixo(3001));
  assert.equal(fs.readFileSync(path.join(c.env.STAGE_DIR, "volta.env"), "utf8"), envFixo(3001));
  ok(c.run(DOWN, []));
});

// Lê SECRET_COLUMNS / SECRET_JSON_PROPS e o @@map/@map do schema.prisma.
function secretTargets() {
  const src = read("backend/src/services/prisma.secrets.ts");
  const schema = read("backend/prisma/schema.prisma");
  const objAfter = (name) => {
    const i = src.indexOf(`export const ${name}`);
    const s = src.indexOf("= {", i) + 2;
    return src.slice(s, src.indexOf("\n};", s));
  };
  const model = (m) => {
    const b = schema.match(new RegExp(`^model ${m} \\{([\\s\\S]*?)^\\}`, "m"));
    assert.ok(b, `model ${m} não achado no schema`);
    const table = (b[1].match(/@@map\("([^"]+)"\)/) || [])[1] ?? m;
    const col = (f) => {
      const line = b[1].split("\n").find((l) => new RegExp(`^\\s+${f}\\s`).test(l));
      assert.ok(line, `campo ${m}.${f} não achado`);
      return (line.match(/@map\("([^"]+)"\)/) || [])[1] ?? f;
    };
    return { table, col };
  };
  const out = [];
  for (const m of objAfter("SECRET_COLUMNS").matchAll(/^\s+(\w+):\s*\[([^\]]*)\]/gm)) {
    const md = model(m[1]);
    for (const f of m[2].matchAll(/"(\w+)"/g)) out.push({ kind: "col", table: md.table, col: md.col(f[1]), name: `${m[1]}.${f[1]}` });
  }
  for (const m of objAfter("SECRET_JSON_PROPS").matchAll(/^\s+(\w+):\s*\{([^}]*)\}/gm)) {
    const md = model(m[1]);
    for (const j of m[2].matchAll(/(\w+):\s*\[([^\]]*)\]/g)) {
      for (const p of j[2].matchAll(/"(\w+)"/g)) out.push({ kind: "json", table: md.table, col: md.col(j[1]), prop: p[1], name: `${m[1]}.${j[1]}.${p[1]}` });
    }
  }
  return out;
}

test("zerar-segredos.sql cobre cada coluna de SECRET_COLUMNS e cada propriedade de SECRET_JSON_PROPS", () => {
  const targets = secretTargets();
  assert.ok(targets.filter((x) => x.kind === "col").length >= 7);
  assert.ok(targets.filter((x) => x.kind === "json").length >= 3);
  const stmts = fs.readFileSync(SQL, "utf8").replace(/--.*$/gm, "").split(";").map((s) => s.replace(/\s+/g, " ").trim());
  const updates = (table) => stmts.filter((s) => new RegExp(`^UPDATE ${table} SET `, "i").test(s)).join(" ");
  for (const x of targets) {
    const u = updates(x.table);
    if (x.kind === "col") assert.match(u, new RegExp(`\\b${x.col} = (NULL|'')`), `falta ${x.name} (${x.table}.${x.col})`);
    else assert.match(u, new RegExp(`\\b${x.col} = ${x.col}\\b[^;]*- '${x.prop}'`), `falta ${x.name}`);
  }
  assert.ok(stmts.some((s) => /^DELETE FROM push_subscriptions$/i.test(s)), "falta apagar push_subscriptions");
  assert.match(updates("users"), /password_hash = '\$2[aby]\$\d\d\$[./A-Za-z0-9]{53}'/);
  const doc = read("docs/ENSAIO.md");
  const hash = updates("users").match(/'(\$2[^']+)'/)[1];
  assert.ok(doc.includes(hash), "o hash fixo do ensaio tem que estar no docs/ENSAIO.md");
});

// ---- docker falso ----

test("modo docker: limites, porta local e rótulo; log OK; stage-down remove os rotulados", (t) => {
  const c = setup(); t.after(c.cleanup);
  const r = c.run(UP, ["HEAD"], { STAGE_APP_IMAGE: "growthos-backend:ensaio", STAGE_STAMP: "20261213030000" });
  ok(r);
  const sha = execFileSync("git", ["-C", ROOT, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const logFile = path.join(c.env.STAGE_LOG_DIR, `ensaio-${sha}.log`);
  assert.equal(r.stdout.trim(), logFile);
  const kv = logKV(logFile);
  assert.deepEqual(kv.map(([k]) => k), LOG_KEYS);
  const v = Object.fromEntries(kv);
  assert.equal(v.sha, sha);
  assert.equal(v.modo, "docker");
  assert.equal(v.dump, c.dump);
  assert.equal(v.dump_sha256, crypto.createHash("sha256").update("DUMP-FALSO").digest("hex"));
  assert.match(v.dump_em, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  assert.equal(v.segredos, "zerados");
  assert.equal(v.migracoes, "nenhuma");
  assert.equal(v.app, "200");
  assert.equal(v.volta, "nao_feita");
  assert.equal(v.env_extra, "nenhuma");
  assert.equal(v.resultado, "OK");

  const fake = c.fake();
  const runs = fake.split("\n").filter((l) => l.startsWith("docker run -d "));
  assert.equal(runs.length, 2, fake);
  for (const l of runs) {
    assert.match(l, / --cpus 1 /);
    assert.match(l, / --memory 512m /);
    assert.match(l, / -p 127\.0\.0\.1:\d+:\d+ /);
    assert.match(l, / --label growthos-stage=1 /);
  }
  assert.match(runs[0], /postgres:16-alpine$/);
  assert.match(runs[1], /growthos-backend:ensaio$/);
  assert.match(fake, /docker exec -i c0 pg_restore --no-owner --no-privileges/);
  const mig = fake.split("\n").filter((l) => l.includes("node:22-alpine"));
  assert.equal(mig.length, 1, fake);
  assert.match(mig[0], /^docker run --rm --memory 512m --cpus 1 .*--network growthos-stage-20261213030000 .*prisma@[\d.]+ migrate deploy/);
  const env = fs.readFileSync(path.join(c.env.STAGE_DIR, "app.env"), "utf8");
  assert.match(env, /^WHATSAPP_SENDS_DISABLED=1$/m);

  const d = c.run(DOWN, []);
  ok(d);
  assert.match(c.fake(), /docker ps -aq --filter label=growthos-stage=1\ndocker rm -f c0 c1\n/);
  assert.ok(!fs.existsSync(c.env.STAGE_DIR));
  ok(c.run(DOWN, [])); // de novo, sem nada
});

test("falha no meio: resultado FALHOU com o passo, e desce tudo", (t) => {
  const c = setup(); t.after(c.cleanup);
  const r = c.run(UP, ["HEAD"], { FAKE_PRISMA_RC: "1" });
  assert.equal(r.status, 1, r.stderr);
  const v = Object.fromEntries(logKV(r.stdout.trim()));
  assert.equal(v.resultado, "FALHOU: migracoes");
  assert.equal(v.segredos, "zerados");
  assert.match(c.fake(), /docker rm -f c0/);
  assert.ok(!fs.existsSync(c.env.STAGE_DIR));
  assert.equal(fs.readFileSync(c.env.FAKE_STATE, "utf8"), "");
});

test("--volta: ref que não existe ou sem app da volta dá código 2", (t) => {
  const c = setup(); t.after(c.cleanup);
  refused(c.run(UP, ["HEAD", "--volta"]), /uso:/);
  refused(c.run(UP, ["HEAD", "--volta", "nao-existe-p4b"]), /ref da volta não existe/);
  refused(c.run(UP, ["HEAD", "--volta", "HEAD~1"]), /STAGE_APP_IMAGE_VOLTA/);
  refused(c.run(UP, ["HEAD", "--volta", "HEAD~1"], { STAGE_MODE: "local", STAGE_PG_URL: "postgresql://a:b@127.0.0.1/x" }), /STAGE_APP_CMD_VOLTA/);
  assert.equal(c.fake(), "");
});

test("modo docker com --volta: sobe a imagem anterior em outra porta e grava volta: OK", (t) => {
  const c = setup(); t.after(c.cleanup);
  const r = c.run(UP, ["HEAD", "--volta", "HEAD~1"], {
    STAGE_APP_IMAGE: "growthos-backend:ensaio", STAGE_APP_IMAGE_VOLTA: "growthos-backend:anterior", STAGE_STAMP: "20261213030000",
  });
  ok(r);
  const v = Object.fromEntries(logKV(r.stdout.trim()));
  assert.equal(v.volta, `OK ${git("rev-parse", "HEAD~1")}`);
  assert.equal(v.volta_tabelas, "nenhuma");
  assert.equal(v.resultado, "OK");
  const fake = c.fake();
  const volta = fake.split("\n").filter((l) => l.startsWith("docker run -d --name growthos-stage-volta-20261213030000 "));
  assert.equal(volta.length, 1, fake);
  assert.match(volta[0], / --label growthos-stage=1 .* --memory 512m -p 127\.0\.0\.1:3902:3001 .*growthos-backend:anterior$/);
  assert.match(fake, /curl .*127\.0\.0\.1:3902\/health/);
  assert.match(fake, /docker rm -f growthos-stage-volta-20261213030000/);
  assert.match(fs.readFileSync(path.join(c.env.STAGE_DIR, "volta.env"), "utf8"), /^WHATSAPP_SENDS_DISABLED=1$/m);
  ok(c.run(DOWN, []));
});

test("stage-down sai 1 quando sobra contêiner", (t) => {
  const c = setup(); t.after(c.cleanup);
  const stuck = path.join(c.tmp, "bin/docker");
  fs.writeFileSync(stuck, FAKE_DOCKER.replace('rm) : > "$FAKE_STATE" ;;', "rm) ;;"), { mode: 0o755 });
  fs.writeFileSync(c.env.FAKE_STATE, "c9\n");
  const d = c.run(DOWN, []);
  assert.equal(d.status, 1, d.stderr);
  assert.match(d.stderr, /sobrou contêiner/);
});

// ---- com banco ----

const DB_OK = process.env.ALLOW_DB_TESTS === "1" && !!process.env.STAGE_PG_URL;

test("modo local no Postgres de teste: restaura, zera segredos, sobe o app e desce sem sobra", { skip: !DB_OK && "sem ALLOW_DB_TESTS=1 e STAGE_PG_URL" }, (t) => {
  const c = setup(); t.after(c.cleanup);
  const admin = process.env.STAGE_PG_URL;
  const srcUrl = admin.replace(/\/[^/?]*(\?|$)/, "/growthos_p4a_test$1");
  const psql = (url, sql) => execFileSync("psql", [url, "-v", "ON_ERROR_STOP=1", "-qAtX", "-c", sql], { encoding: "utf8" }).trim();
  psql(admin, "DROP DATABASE IF EXISTS growthos_p4a_test WITH (FORCE)");
  psql(admin, "CREATE DATABASE growthos_p4a_test");
  t.after(() => psql(admin, "DROP DATABASE IF EXISTS growthos_p4a_test WITH (FORCE)"));

  const prisma = path.join(ROOT, "backend/node_modules/.bin/prisma");
  execFileSync(prisma, ["migrate", "deploy", "--schema", path.join(ROOT, "backend/prisma/schema.prisma")], {
    cwd: c.tmp, env: { ...process.env, DATABASE_URL: srcUrl, CHECKPOINT_DISABLE: "1" }, stdio: "pipe",
  });
  psql(srcUrl, `
    INSERT INTO organizations (id, name, slug, updated_at) VALUES ('o1', 'Org', 'org', now());
    INSERT INTO users (id, email, name, password_hash, updated_at) VALUES ('u1', 'a@b.c', 'A', 'hash-de-producao', now());
    INSERT INTO clients (id, organization_id, name, slug, meta_token, created_at, updated_at)
      VALUES ('c1', 'o1', 'Cli', 'cli', 'enc:v1:segredo', now(), now());
    INSERT INTO app_settings (organization_id, key, value, updated_at)
      VALUES ('o1', 'evogo', '{"token":"enc:v1:tok","pass":"p","privateKey":"k","url":"http://x"}', now());
    INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth) VALUES ('p1', 'u1', 'https://push/1', 'k', 'a');
  `);
  const dump = path.join(c.tmp, "growthos-teste.dump");
  execFileSync("pg_dump", ["-Fc", "-f", dump, srcUrl]);
  const sha0 = crypto.createHash("sha256").update(fs.readFileSync(dump)).digest("hex");

  const server = path.join(c.tmp, "app.mjs");
  fs.writeFileSync(server, `import http from "node:http";
http.createServer((req, res) => {
  res.writeHead(req.url === "/health" ? 200 : 404); res.end("ok");
}).listen(Number(process.env.PORT), "127.0.0.1");
`);
  const port = String(39000 + Math.floor(Math.random() * 1000));
  const env = {
    STAGE_MODE: "local", STAGE_PG_URL: admin, STAGE_PRISMA: prisma, STAGE_APP_PORT: port,
    STAGE_APP_CMD: `exec ${process.execPath} ${server}`, STAGE_HEALTH_S: "20",
    PATH: process.env.PATH, // curl de verdade
  };
  const r = c.run(UP, ["HEAD", "--dump", dump], env);
  t.after(() => c.run(DOWN, [], env));
  ok(r);
  const v = Object.fromEntries(logKV(r.stdout.trim()));
  assert.equal(v.resultado, "OK");
  assert.equal(v.modo, "local");
  assert.equal(v.app, "200");
  assert.equal(v.dump_sha256, sha0);
  assert.equal(crypto.createHash("sha256").update(fs.readFileSync(dump)).digest("hex"), sha0);

  const db = psql(admin, "SELECT datname FROM pg_database WHERE datname ~ '^stage_[0-9]{14}_test$'");
  assert.match(db, /^stage_\d{14}_test$/);
  const stageUrl = admin.replace(/\/[^/?]*(\?|$)/, `/${db}$1`);
  assert.equal(psql(stageUrl, "SELECT coalesce(meta_token, '') FROM clients"), "");
  assert.equal(psql(stageUrl, "SELECT value::text FROM app_settings"), '{"url": "http://x"}');
  assert.equal(psql(stageUrl, "SELECT count(*) FROM push_subscriptions"), "0");
  assert.match(psql(stageUrl, "SELECT password_hash FROM users"), /^\$2b\$10\$/);

  ok(c.run(DOWN, [], env));
  assert.equal(psql(admin, "SELECT count(*) FROM pg_database WHERE datname LIKE 'stage\\_%\\_test'"), "0");
  assert.ok(!fs.existsSync(c.env.STAGE_DIR));
  const h = spawnSync("curl", ["-s", "-o", "/dev/null", "-m", "2", "-w", "%{http_code}", `http://127.0.0.1:${port}/health`], { encoding: "utf8" });
  assert.equal(h.stdout, "000", "o app devia ter parado");
});

test("modo local no Postgres de teste: migração nova com --volta grava volta: OK; sem --volta, nao_feita", { skip: !DB_OK && "sem ALLOW_DB_TESTS=1 e STAGE_PG_URL" }, (t) => {
  const c = setup(); t.after(c.cleanup);
  const admin = process.env.STAGE_PG_URL;
  // Banco separado do migrate.test.mjs: os dois arquivos rodam em paralelo.
  const srcUrl = admin.replace(/\/[^/?]*(\?|$)/, "/growthos_p4b_volta_test$1");
  const psql = (url, sql) => execFileSync("psql", [url, "-v", "ON_ERROR_STOP=1", "-qAtX", "-c", sql], { encoding: "utf8" }).trim();
  psql(admin, "DROP DATABASE IF EXISTS growthos_p4b_volta_test WITH (FORCE)");
  psql(admin, "CREATE DATABASE growthos_p4b_volta_test");
  t.after(() => psql(admin, "DROP DATABASE IF EXISTS growthos_p4b_volta_test WITH (FORCE)"));

  // Dump com todas as migrações do HEAD menos a última: o ensaio aplica só ela.
  const migDir = path.join(ROOT, "backend/prisma/migrations");
  const pastas = fs.readdirSync(migDir).filter((n) => /^\d{14}_/.test(n)).sort();
  const ultima = pastas.at(-1);
  const prismaCopy = path.join(c.tmp, "prisma");
  fs.cpSync(path.join(ROOT, "backend/prisma"), prismaCopy, { recursive: true });
  fs.rmSync(path.join(prismaCopy, "migrations", ultima), { recursive: true });
  const prisma = path.join(ROOT, "backend/node_modules/.bin/prisma");
  execFileSync(prisma, ["migrate", "deploy", "--schema", path.join(prismaCopy, "schema.prisma")], {
    cwd: c.tmp, env: { ...process.env, DATABASE_URL: srcUrl, CHECKPOINT_DISABLE: "1" }, stdio: "pipe",
  });
  const sqlNova = fs.readFileSync(path.join(migDir, ultima, "migration.sql"), "utf8");
  const tabela = sqlNova.match(/ALTER TABLE "(\w+)"|CREATE TABLE "(\w+)"/).slice(1).find(Boolean);
  const dump = path.join(c.tmp, "growthos-teste.dump");
  execFileSync("pg_dump", ["-Fc", "-f", dump, srcUrl]);

  const server = path.join(c.tmp, "app.mjs");
  fs.writeFileSync(server, `import http from "node:http";
http.createServer((req, res) => {
  res.writeHead(req.url === "/health" ? 200 : 404); res.end("ok");
}).listen(Number(process.env.PORT), "127.0.0.1");
`);
  const port = 39000 + Math.floor(Math.random() * 900);
  const env = {
    STAGE_MODE: "local", STAGE_PG_URL: admin, STAGE_PRISMA: prisma, STAGE_APP_PORT: String(port),
    STAGE_APP_CMD: `exec ${process.execPath} ${server}`, STAGE_APP_CMD_VOLTA: `exec ${process.execPath} ${server}`,
    STAGE_HEALTH_S: "20", PATH: process.env.PATH,
  };
  t.after(() => c.run(DOWN, [], env));

  const r = c.run(UP, ["HEAD", "--volta", "HEAD~1", "--dump", dump], env);
  ok(r);
  const v = Object.fromEntries(logKV(r.stdout.trim()));
  assert.deepEqual(Object.keys(v), LOG_KEYS);
  assert.equal(v.migracoes, ultima);
  assert.equal(v.volta, `OK ${git("rev-parse", "HEAD~1")}`);
  assert.equal(v.volta_tabelas, `${tabela}=ok`);
  assert.equal(v.resultado, "OK");
  const h = spawnSync("curl", ["-s", "-o", "/dev/null", "-m", "2", "-w", "%{http_code}", `http://127.0.0.1:${port + 1}/health`], { encoding: "utf8" });
  assert.equal(h.stdout, "000", "o app da volta devia ter parado");
  ok(c.run(DOWN, [], env));

  const r2 = c.run(UP, ["HEAD", "--dump", dump], env);
  ok(r2);
  const v2 = Object.fromEntries(logKV(r2.stdout.trim()));
  assert.equal(v2.migracoes, ultima);
  assert.equal(v2.volta, "nao_feita");
  assert.equal(v2.volta_tabelas, "-");
  ok(c.run(DOWN, [], env));
});
