// Testes do scripts/deploy.sh sem rede, sem docker e sem /root.
// Cada teste monta um repositório git temporário (com remoto bare local) e troca
// docker e curl (trpc, /health, pg_dump) por executáveis falsos no PATH.
// Rodar: node --test scripts/deploy.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./deploy.sh", import.meta.url));
const MIGRATE = fileURLToPath(new URL("./migrate.sh", import.meta.url));

const GIT_ENV = {
  GIT_AUTHOR_NAME: "teste",
  GIT_AUTHOR_EMAIL: "teste@local",
  GIT_COMMITTER_NAME: "teste",
  GIT_COMMITTER_EMAIL: "teste@local",
  GIT_CONFIG_NOSYSTEM: "1",
};

const FAKE_DOCKER = `#!/bin/bash
# docker falso: registra a chamada e responde o mínimo que o deploy.sh usa.
echo "docker $*" >> "$FAKE_LOG"
case "$1" in
  ps)
    name=""; while [ $# -gt 0 ]; do case "$1" in --filter) name="\${2#name=}"; shift;; esac; shift; done
    echo "cid-\${name#grupos_}" ;;
  inspect) date -u +%Y-%m-%dT%H:%M:%SZ ;;
  run) exit "\${FAKE_RUN_RC:-0}" ;;
  exec)
    if [ "$2" = -i ] && [ "$4" = psql ]; then
      shift 4
      if [ "\${FAKE_PSQL_REAL:-}" = 1 ]; then tee -a "$FAKE_LOG.sql" | psql "$@"; exit; fi
      sql="$(cat)"
      printf '%s\n' "$sql" >> "$FAKE_LOG.sql"
      if [[ "$sql" == *"SELECT EXISTS (SELECT 1 FROM inbound_events"* ]]; then
        printf '%s' "\${FAKE_WEBHOOK_OUT:-f}"
        exit "\${FAKE_WEBHOOK_RC:-0}"
      fi
      printf '%s' "\${FAKE_PRECHECK_OUT:-}"
      exit "\${FAKE_PRECHECK_RC:-0}"
    fi
    cid="$2"; shift 2
    case "$1" in
      pg_dump) echo "DUMP-FALSO" ;;
      cat)
        if [ -n "\${FAKE_CONTAINER_SHA:-}" ]; then echo "$FAKE_CONTAINER_SHA"; exit 0; fi
        if [ "$cid" = cid-growthos-frontend ] && [ -n "\${FAKE_FRONTEND_SHA:-}" ]; then echo "$FAKE_FRONTEND_SHA"; exit 0; fi
        case "$cid" in
          cid-growthos-backend) tar -xzOf "$UPLOADS_DIR/growthos-backend.tar.gz" scripts/BUILD_SHA ;;
          cid-growthos-frontend) tar -xzOf "$UPLOADS_DIR/growthos-frontend.tar.gz" public/BUILD_SHA.txt ;;
          *) exit 1 ;;
        esac ;;
      *) exit 1 ;;
    esac ;;
  *) exit 1 ;;
esac
`;

const FAKE_CURL = `#!/bin/bash
# curl falso: /health responde 200; chamada tRPC responde JSON vazio.
# /health/ready devolve o buildSha do pacote do backend (ou FAKE_READY_SHA); com
# FAKE_READY_TOKEN, cabeçalho -H @arquivo diferente ou sem modo 600 vira 401.
# BUILD_SHA.txt devolve o sha do pacote do frontend (ou FAKE_LIVE_FRONT_SHA).
echo "curl $*" >> "$FAKE_LOG"
case "$*" in
  *health/ready*)
    hdr="" prev=""
    for a in "$@"; do [ "$prev" = -H ] && [ "\${a#@}" != "$a" ] && hdr="\${a#@}"; prev="$a"; done
    code="\${FAKE_READY_CODE:-200}"
    if [ -n "\${FAKE_READY_TOKEN:-}" ]; then
      if [ -z "$hdr" ] || [ "$(stat -c %a "$hdr")" != 600 ] || [ "$(cat "$hdr")" != "X-Health-Token: $FAKE_READY_TOKEN" ]; then code=401; fi
    fi
    if [ "$code" = 401 ]; then
      printf '{"error":"Token inválido"}'
    else
      sha="\${FAKE_READY_SHA:-$(tar -xzOf "$UPLOADS_DIR/growthos-backend.tar.gz" scripts/BUILD_SHA | tr -d '\\n')}"
      printf '{"ok":true,"buildSha":"%s"}' "$sha"
    fi
    printf '\\n%s' "$code" ;;
  *BUILD_SHA.txt*)
    if [ -n "\${FAKE_LIVE_FRONT_SHA+x}" ]; then printf '%s' "$FAKE_LIVE_FRONT_SHA"
    else tar -xzOf "$UPLOADS_DIR/growthos-frontend.tar.gz" public/BUILD_SHA.txt; fi ;;
  *http_code*) printf 200 ;;
  *) echo '{"result":{}}' ;;
esac
`;

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: "utf8" }).trim();
}

function commit(repo, file, content, msg) {
  fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  fs.writeFileSync(path.join(repo, file), content);
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", msg);
  return git(repo, "rev-parse", "HEAD");
}

// Repositório: A (base, com tag prod/20261212-0000-<A>) -> B "[0.22a] ..." -> D "[0.14] ...";
// C sai de A (divergente de B).
function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "deploy-test-"));
  const repo = path.join(tmp, "deploy");
  const remote = path.join(tmp, "remote.git");
  const bin = path.join(tmp, "bin");
  const backups = path.join(tmp, "backups");
  const uploads = path.join(tmp, "uploads");
  fs.mkdirSync(repo);
  fs.mkdirSync(bin);
  execFileSync("git", ["init", "-q", "--bare", remote]);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "remote", "add", "origin", remote);
  fs.mkdirSync(path.join(repo, "scripts"));
  fs.copyFileSync(SCRIPT, path.join(repo, "scripts/deploy.sh"));
  fs.copyFileSync(MIGRATE, path.join(repo, "scripts/migrate.sh"));
  fs.mkdirSync(path.join(repo, "frontend/public"), { recursive: true });
  fs.writeFileSync(path.join(repo, "frontend/public/favicon.svg"), "<svg/>");
  const A = commit(repo, "backend/package.json", "{}\n", "base");
  git(repo, "tag", "-a", `prod/20261212-0000-${A.slice(0, 7)}`, A, "-m",
    "Base de produção\n\nTipo: BASE\nIds: nenhum (histórico anterior ao rastreio)\nAutorizou: dono (produção em 12/12/2026)\nDump: n/a\nMigracoes: 0001_init");
  const B = commit(repo, "backend/b.txt", "b\n", "[0.22a] deploy com ref (#1)");
  const D = commit(repo, "frontend/d.txt", "d\n", "[0.14] outra tarefa (#2)");
  git(repo, "checkout", "-q", "-b", "lado", A);
  const C = commit(repo, "backend/c.txt", "c\n", "[X.1] ramo divergente");
  git(repo, "checkout", "-q", "main");

  fs.writeFileSync(path.join(bin, "docker"), FAKE_DOCKER, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "curl"), FAKE_CURL, { mode: 0o755 });
  const token = path.join(tmp, "token");
  fs.writeFileSync(token, "tok\n");
  const healthToken = path.join(tmp, "health-token");
  fs.writeFileSync(healthToken, "tok-padrao\n");
  const loadavg = path.join(tmp, "loadavg");
  fs.writeFileSync(loadavg, "1.00 2.00 3.00 1/100 1\n");

  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: tmp,
    ...GIT_ENV,
    DEPLOY_CLONE: repo,
    BACKUP_DIR: backups,
    UPLOADS_DIR: uploads,
    EASYPANEL_TOKEN_FILE: token,
    LOADAVG_FILE: loadavg,
    HEAVY_LOCK: path.join(tmp, "heavy.lock"),
    HEALTH_URL: "http://fake/health",
    HEALTH_WAIT_S: "5",
    HEALTH_TOKEN_FILE: healthToken,
    FAKE_READY_TOKEN: "tok-padrao",
    FRONT_HEALTH_URL: "http://fake-front/",
    LIVE_SHA_WAIT_S: "1",
    FAKE_LOG: path.join(tmp, "fake.log"),
    ENSAIO_LOG_DIR: path.join(tmp, "ensaios"),
  };
  const ctx = { tmp, repo, remote, backups, uploads, env, A, B, C, D };
  ctx.run = (args, extra = {}) =>
    spawnSync("bash", [path.join(repo, "scripts/deploy.sh"), ...args], {
      cwd: repo, env: { ...env, ...extra }, encoding: "utf8",
    });
  ctx.log = () => {
    const f = path.join(backups, "deploys.log");
    return fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim().split("\n").map((l) => l.split("\t")) : [];
  };
  ctx.cleanup = () => fs.rmSync(tmp, { recursive: true, force: true });
  return ctx;
}

const ok = (r) => assert.equal(r.status, 0, `saída ${r.status}\n${r.stdout}\n${r.stderr}`);
const s7 = (sha) => sha.slice(0, 7);
const refused = (r, re) => {
  assert.notEqual(r.status, 0, `devia recusar\n${r.stdout}\n${r.stderr}`);
  assert.match(r.stderr, re);
};

test("ref descendente passa como DEPLOY; pacote leva o BUILD_SHA; log com BASE; tag anotada empurrada", (t) => {
  const c = setup(); t.after(c.cleanup);
  const r = c.run(["all", c.B, "--autorizou", "dono"], { DEPLOY_STAMP: "20261218-1400" });
  ok(r);

  // pacotes com o sha da ref
  const be = execFileSync("tar", ["-xzOf", path.join(c.uploads, "growthos-backend.tar.gz"), "scripts/BUILD_SHA"], { encoding: "utf8" });
  const fe = execFileSync("tar", ["-xzOf", path.join(c.uploads, "growthos-frontend.tar.gz"), "public/BUILD_SHA.txt"], { encoding: "utf8" });
  assert.equal(be.trim(), c.B);
  assert.equal(fe.trim(), c.B);

  // o sha foi conferido dentro dos dois contêineres novos
  const fake = fs.readFileSync(c.env.FAKE_LOG, "utf8");
  assert.match(fake, /docker exec cid-growthos-backend cat \/app\/scripts\/BUILD_SHA/);
  assert.match(fake, /docker exec cid-growthos-frontend cat \/usr\/share\/nginx\/html\/BUILD_SHA.txt/);

  const lines = c.log();
  assert.equal(lines.length, 2);
  const [base, dep] = lines;
  assert.equal(base[1], c.A);
  assert.equal(base[3], "BASE");
  assert.equal(base[8], `prod/20261212-0000-${c.A.slice(0, 7)}`);
  assert.equal(dep[1], c.B);
  assert.equal(dep[2], "all");
  assert.equal(dep[3], "DEPLOY");
  assert.equal(dep[4], "0.22a");
  assert.equal(dep[6], "dono");
  assert.match(dep[7], /^growthos-20261218-1400-pre-[0-9a-f]{7}\.dump$/);
  const tag = `prod/20261218-1400-${s7(c.B)}`;
  assert.equal(dep[8], tag);
  assert.ok(fs.existsSync(path.join(c.backups, dep[7])));

  assert.equal(git(c.repo, "cat-file", "-t", tag), "tag");
  assert.equal(git(c.repo, "rev-parse", `${tag}^{commit}`), c.B);
  assert.match(git(c.repo, "tag", "-l", "--format=%(contents)", tag), /Tipo: DEPLOY[\s\S]*Alvo: all[\s\S]*Ids: 0.22a[\s\S]*Autorizou: dono/);
  assert.equal(git(c.remote, "rev-parse", `${tag}^{commit}`), c.B);

  // segundo deploy: ids só do intervalo <anterior>..<sha>; BASE não se repete
  ok(c.run(["frontend", c.D, "--autorizou", "dono"], { DEPLOY_STAMP: "20261218-1500" }));
  const l2 = c.log();
  assert.equal(l2.length, 3);
  assert.equal(l2[2][4], "0.14");
  assert.equal(l2[2][7], "n/a");
});

test("ref ancestral passa como ROLLBACK e exige tarefa e motivo", (t) => {
  const c = setup(); t.after(c.cleanup);
  ok(c.run(["backend", c.D, "--autorizou", "dono"], { DEPLOY_STAMP: "20261218-1400" }));

  refused(c.run(["backend", c.A, "--autorizou", "dono"], { DEPLOY_STAMP: "20261218-1500" }), /volta de versão.*--tarefa.*--motivo/);
  refused(c.run(["backend", c.A, "--autorizou", "dono", "--tarefa", "REV.1"], { DEPLOY_STAMP: "20261218-1500" }), /--motivo/);

  const r = c.run(["backend", c.A, "--autorizou", "dono", "--tarefa", "REV.1", "--motivo", "erro no login"], { DEPLOY_STAMP: "20261218-1500" });
  ok(r);
  const last = c.log().at(-1);
  assert.equal(last[1], c.A);
  assert.equal(last[3], "ROLLBACK");
  assert.equal(last[4], "REV.1");
  assert.equal(last[5], "0.14,0.22a");
  assert.equal(last[8], `rollback/20261218-1500-${s7(c.A)}`);
  assert.equal(last[9], "erro no login");
  assert.equal(git(c.repo, "rev-parse", `rollback/20261218-1500-${s7(c.A)}^{commit}`), c.A);
});

test("sha no ar é por serviço: frontend em D não faz o backend B parecer volta de versão", (t) => {
  const c = setup(); t.after(c.cleanup);
  ok(c.run(["frontend", c.D, "--autorizou", "dono"], { DEPLOY_STAMP: "20261218-1400" }));

  // backend ainda em A (tag-base): B é avanço e entrega a 0.22a
  ok(c.run(["backend", c.B, "--autorizou", "dono"], { DEPLOY_STAMP: "20261218-1500" }));
  let last = c.log().at(-1);
  assert.equal(last[2], "backend");
  assert.equal(last[3], "DEPLOY");
  assert.equal(last[4], "0.22a");

  // backend de B para D: entrega só a 0.14
  ok(c.run(["backend", c.D, "--autorizou", "dono"], { DEPLOY_STAMP: "20261218-1600" }));
  last = c.log().at(-1);
  assert.equal(last[3], "DEPLOY");
  assert.equal(last[4], "0.14");

  // all em D com os dois já em D: nada novo
  ok(c.run(["all", c.D, "--autorizou", "dono"], { DEPLOY_STAMP: "20261218-1700" }));
  assert.equal(c.log().at(-1)[4], "nenhum");
});

test("all compara com os dois serviços: avança um e volta o outro é recusado", (t) => {
  const c = setup(); t.after(c.cleanup);
  ok(c.run(["frontend", c.D, "--autorizou", "dono"], { DEPLOY_STAMP: "20261218-1400" }));
  const r = c.run(["all", c.B, "--autorizou", "dono", "--tarefa", "REV.1", "--motivo", "x"], { DEPLOY_STAMP: "20261218-1500" });
  refused(r, /avança um serviço e volta o outro/);
  assert.equal(c.log().length, 2);

  // all em D: backend vai de A para D, frontend fica; ids da faixa do backend
  ok(c.run(["all", c.D, "--autorizou", "dono"], { DEPLOY_STAMP: "20261218-1500" }));
  assert.equal(c.log().at(-1)[4], "0.14,0.22a");
});

test("tag em UTC com o sha; mesmo minuto ganha sufixo -2, -3 e conta como a mais nova", (t) => {
  const c = setup(); t.after(c.cleanup);
  const utc = (d) => d.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 13);
  const before = utc(new Date());
  ok(c.run(["backend", c.B, "--autorizou", "dono"], { TZ: "America/Sao_Paulo" }));
  const after = utc(new Date());
  const tag = c.log().at(-1)[8];
  const m = tag.match(/^prod\/(\d{8}-\d{4})-([0-9a-f]{7})$/);
  assert.ok(m, tag);
  assert.ok(m[1] === before || m[1] === after, `${m[1]} fora de ${before}..${after}`);
  assert.equal(m[2], s7(c.B));

  const env = { DEPLOY_STAMP: "20261218-1400" };
  ok(c.run(["backend", c.B, "--autorizou", "dono"], env));
  assert.equal(c.log().at(-1)[8], `prod/20261218-1400-${s7(c.B)}`);
  ok(c.run(["backend", c.D, "--autorizou", "dono"], env));
  assert.equal(c.log().at(-1)[8], `prod/20261218-1400-${s7(c.D)}-2`);
  // a -2 (D) é a mais nova: voltar para A desfaz 0.14 e 0.22a
  ok(c.run(["backend", c.A, "--autorizou", "dono", "--tarefa", "REV.1", "--motivo", "teste"], env));
  const last = c.log().at(-1);
  assert.equal(last[8], `rollback/20261218-1400-${s7(c.A)}-3`);
  assert.equal(last[5], "0.14,0.22a");
});

test("quebra de linha em --autorizou não cria linha falsa na mensagem da tag", (t) => {
  const c = setup(); t.after(c.cleanup);
  ok(c.run(["backend", c.B, "--autorizou", "dono\nDump: falso"], { DEPLOY_STAMP: "20261218-1400" }));
  const last = c.log().at(-1);
  const msg = git(c.repo, "tag", "-l", "--format=%(contents)", last[8]);
  assert.doesNotMatch(msg, /^Dump: falso$/m);
  assert.match(msg, /^Autorizou: dono Dump: falso$/m);
  assert.match(msg, /^Dump: growthos-/m);
});

test("ref divergente é recusada, salvo FORCE=1", (t) => {
  const c = setup(); t.after(c.cleanup);
  ok(c.run(["backend", c.B, "--autorizou", "dono"], { DEPLOY_STAMP: "20261218-1400" }));

  refused(c.run(["backend", c.C, "--autorizou", "dono"], { DEPLOY_STAMP: "20261218-1500" }), /divergente/);
  assert.equal(c.log().length, 2);

  ok(c.run(["backend", c.C, "--autorizou", "dono"], { DEPLOY_STAMP: "20261218-1500", FORCE: "1" }));
  const last = c.log().at(-1);
  assert.equal(last[1], c.C);
  assert.equal(last[3], "DEPLOY");
  assert.match(last[9], /FORCE=1/);
});

test("BUILD_SHA diferente no contêiner novo: falha com mensagem, sem tag e sem linha de deploy", (t) => {
  const c = setup(); t.after(c.cleanup);
  const r = c.run(["backend", c.B, "--autorizou", "dono"], {
    DEPLOY_STAMP: "20261218-1400", FAKE_CONTAINER_SHA: "0000000000000000000000000000000000000000",
  });
  refused(r, /BUILD_SHA.*0000000000000000000000000000000000000000/);
  assert.equal(git(c.repo, "tag", "-l", "prod/20261218-1400*"), "");
  assert.ok(c.log().every((l) => l[3] !== "DEPLOY"));
});

test("all com frontend errado depois do backend ok: erro avisa que o backend já está no ar", (t) => {
  const c = setup(); t.after(c.cleanup);
  const r = c.run(["all", c.B, "--autorizou", "dono"], {
    DEPLOY_STAMP: "20261218-1400", FAKE_FRONTEND_SHA: "0000000000000000000000000000000000000000",
  });
  refused(r, /growthos-frontend: BUILD_SHA.*backend \w{7} já está no ar/);
  assert.equal(git(c.repo, "tag", "-l", "prod/20261218-1400*"), "");
});

test("tag que não sobe para o remoto fica marcada TAG-NAO-EMPURRADA no log", (t) => {
  const c = setup(); t.after(c.cleanup);
  ok(c.run(["backend", c.B, "--autorizou", "dono"], { DEPLOY_STAMP: "20261218-1400", TAG_REMOTE: "nao-existe" }));
  assert.match(c.log().at(-1)[9], /TAG-NAO-EMPURRADA/);
});

test("recusas: árvore suja, fora do clone de deploy, trava ocupada, carga alta, sem quem autorizou", async (t) => {
  const c = setup(); t.after(c.cleanup);
  const args = ["backend", c.B, "--autorizou", "dono"];
  const env = { DEPLOY_STAMP: "20261218-1400" };

  refused(c.run(["backend", c.B], env), /--autorizou/);

  fs.writeFileSync(path.join(c.repo, "sujo.txt"), "x");
  refused(c.run(args, env), /árvore git suja/);
  fs.rmSync(path.join(c.repo, "sujo.txt"));

  refused(c.run(args, { ...env, DEPLOY_CLONE: path.join(c.tmp, "outro") }), /clone de deploy/);

  for (const lock of [path.join(c.backups, ".deploy.lock"), c.env.HEAVY_LOCK]) {
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    // -o: só o processo flock segura a trava; matar o grupo solta na hora.
    const holder = spawn("flock", ["-o", lock, "sleep", "30"], { stdio: "ignore", detached: true });
    try {
      for (let i = 0; i < 50 && spawnSync("flock", ["-n", lock, "true"]).status === 0; i++) {
        await new Promise((res) => setTimeout(res, 50));
      }
      refused(c.run(args, env), /trava ocupada/);
    } finally {
      const exited = new Promise((res) => holder.once("exit", res));
      process.kill(-holder.pid, "SIGTERM");
      await exited;
    }
  }

  // load de 5 min (segundo campo) = 2.00
  refused(c.run(args, { ...env, LOAD_MAX: "1.5" }), /carga/);
  // vírgula ou texto não pode desligar a trava
  refused(c.run(args, { ...env, LOAD_MAX: "8,5" }), /LOAD_MAX inválido/);
  refused(c.run(args, { ...env, LOAD_MAX: "abc" }), /LOAD_MAX inválido/);
  assert.equal(c.log().filter((l) => l[3] === "DEPLOY").length, 0);
  ok(c.run(args, { ...env, LOAD_MAX: "1.5", FORCE: "1" }));
  ok(c.run(["backend", c.D, "--autorizou", "dono"], { DEPLOY_STAMP: "20261218-1500", LOAD_MAX: "2.5" }));
});

test("deploy.sh dump só gera o dump e imprime o nome", (t) => {
  const c = setup(); t.after(c.cleanup);
  const r = c.run(["dump"], { DEPLOY_STAMP: "20261218-1400" });
  ok(r);
  const name = r.stdout.trim();
  assert.match(name, /^\S+\/growthos-20261218-1400-manual\.dump$/);
  assert.equal(fs.readFileSync(name, "utf8"), "DUMP-FALSO\n");
  const fake = fs.readFileSync(c.env.FAKE_LOG, "utf8");
  assert.doesNotMatch(fake, /^curl/m);
  assert.equal(c.log().length, 0);
  assert.equal(git(c.repo, "tag", "-l", "prod/2026121[3-9]*"), "");
});

// ---- P4c: migração nova (pasta em backend/prisma/migrations) ----

const PASTA = "20261220000000_p4c_teste";
const MIG_URL = { MIGRATE_DATABASE_URL: "postgresql://u:p@db:5432/x" };

// Commit em cima de D com pasta nova de migração (e o que o migrate.sh lê). precheck: SQL opcional.
function withMigration(c, precheck) {
  fs.mkdirSync(path.join(c.repo, "backend/prisma/migrations", PASTA), { recursive: true });
  fs.writeFileSync(path.join(c.repo, "backend/prisma/schema.prisma"), "// teste\n");
  fs.writeFileSync(path.join(c.repo, "backend/prisma/migrations/migration_lock.toml"), 'provider = "postgresql"\n');
  fs.writeFileSync(path.join(c.repo, "backend/package-lock.json"),
    JSON.stringify({ packages: { "node_modules/prisma": { version: "5.22.0" } } }, null, 2) + "\n");
  if (precheck) {
    fs.mkdirSync(path.join(c.repo, "scripts/precheck"), { recursive: true });
    fs.writeFileSync(path.join(c.repo, "scripts/precheck", `${PASTA}.sql`), precheck);
  }
  return commit(c.repo, `backend/prisma/migrations/${PASTA}/migration.sql`, "SELECT 1;\n", "[P4c.t] migração de teste (#3)");
}

const horasAtras = (h) => new Date(Date.now() - h * 3600e3).toISOString().replace(/\.\d{3}Z$/, "Z");

function writeEnsaio(c, sha, over = {}) {
  const v = { resultado: "OK", volta: `OK ${c.A}`, dump_em: horasAtras(2), ...over };
  const linhas = [`sha: ${sha}`, `dump_em: ${v.dump_em}`, `migracoes: ${PASTA}`, `volta: ${v.volta}`, `resultado: ${v.resultado}`]
    .filter((l) => !l.endsWith(": undefined"));
  fs.mkdirSync(c.env.ENSAIO_LOG_DIR, { recursive: true });
  fs.writeFileSync(path.join(c.env.ENSAIO_LOG_DIR, `ensaio-${sha}.log`), linhas.join("\n") + "\n");
}

const fakeLog = (c) => (fs.existsSync(c.env.FAKE_LOG) ? fs.readFileSync(c.env.FAKE_LOG, "utf8") : "");
const sentSql = (c) => (fs.existsSync(`${c.env.FAKE_LOG}.sql`) ? fs.readFileSync(`${c.env.FAKE_LOG}.sql`, "utf8") : "");
const nadaSaiu = (c) => {
  const f = fakeLog(c);
  assert.doesNotMatch(f, /^curl/m, "não pode chamar o Easypanel");
  assert.doesNotMatch(f, /pg_dump/, "não pode fazer dump");
};

test("migração nova: sem ensaio certo ou com SKIP_DUMP=1 recusa antes do dump e do Easypanel", (t) => {
  const c = setup(); t.after(c.cleanup);
  const M = withMigration(c);
  const args = ["backend", M, "--autorizou", "dono"];
  const env = { DEPLOY_STAMP: "20261218-1400" };

  refused(c.run(args, env), new RegExp(`sem log de ensaio do commit ${s7(M)}`));
  writeEnsaio(c, M, { volta: undefined });
  refused(c.run(args, env), /sem a linha 'volta: OK/);
  writeEnsaio(c, M, { volta: "nao_feita" });
  refused(c.run(args, env), /sem a linha 'volta: OK/);
  writeEnsaio(c, M, { volta: `OK ${c.B}` });
  refused(c.run(args, env), /a volta do ensaio foi para/);
  writeEnsaio(c, M, { resultado: "FALHOU: migracao" });
  refused(c.run(args, env), /sem a linha 'resultado: OK'/);
  writeEnsaio(c, M, { dump_em: undefined });
  refused(c.run(args, env), /sem a linha 'dump_em'/);
  writeEnsaio(c, M, { dump_em: horasAtras(25) });
  refused(c.run(args, env), /mais de 24 h atrás/);
  writeEnsaio(c, M);
  refused(c.run(args, { ...env, SKIP_DUMP: "1" }), new RegExp(`SKIP_DUMP=1 recusado.*${PASTA}`));
  nadaSaiu(c);
  assert.equal(c.log().filter((l) => l[3] === "DEPLOY").length, 0);

  // log certo e sem precheck: segue; migração fica para o start do contêiner
  const r = c.run(args, env);
  ok(r);
  assert.match(r.stderr, /a migração roda no start do contêiner \(MIGRATE_ON_START\)/);
  assert.doesNotMatch(fakeLog(c), /^docker run/m);
  const tag = c.log().at(-1)[8];
  assert.match(git(c.repo, "tag", "-l", "--format=%(contents)", tag), new RegExp(`^Migracoes: ${PASTA}$`, "m"));
});

test("sem pasta nova de migração nada muda: sem ensaio, tag com Migracoes: nenhuma; frontend não olha migração", (t) => {
  const c = setup(); t.after(c.cleanup);
  ok(c.run(["backend", c.B, "--autorizou", "dono"], { DEPLOY_STAMP: "20261218-1400", SKIP_DUMP: "1" }));
  const tag = c.log().at(-1)[8];
  assert.match(git(c.repo, "tag", "-l", "--format=%(contents)", tag), /^Migracoes: nenhuma$/m);
  const M = withMigration(c);
  ok(c.run(["frontend", M, "--autorizou", "dono"], { DEPLOY_STAMP: "20261218-1500" }));
  assert.match(git(c.repo, "tag", "-l", "--format=%(contents)", c.log().at(-1)[8]), /^Migracoes: nenhuma$/m);
});

test("precheck: roda no banco em BEGIN READ ONLY ... ROLLBACK; linha ou erro do psql recusa, vazio segue", (t) => {
  const c = setup(); t.after(c.cleanup);
  const M = withMigration(c, "SELECT numero FROM contas GROUP BY numero HAVING count(*) > 1;\n");
  writeEnsaio(c, M);
  const args = ["backend", M, "--autorizou", "dono"];
  const env = { DEPLOY_STAMP: "20261218-1400" };

  const r = c.run(args, { ...env, FAKE_PRECHECK_OUT: "5511999990000\n" });
  refused(r, new RegExp(`precheck ${PASTA} achou 1 linha`));
  assert.match(r.stderr, /^5511999990000$/m);
  refused(c.run(args, { ...env, FAKE_PRECHECK_RC: "3" }), /falhou no psql \(código 3\)/);
  nadaSaiu(c);
  assert.match(fakeLog(c), /^docker exec -i cid-growthos-db psql -X -q -At -v ON_ERROR_STOP=1 -U growthos -d growthos$/m);
  const sql = sentSql(c);
  assert.ok(sql.startsWith("BEGIN READ ONLY;\n"), sql);
  assert.match(sql, /HAVING count\(\*\) > 1;\nROLLBACK;\n$/);

  // comando do psql no precheck não chega ao banco
  const N = commit(c.repo, `scripts/precheck/${PASTA}.sql`, "\\! id\nSELECT 1;\n", "[P4c.t] precheck com meta-comando");
  writeEnsaio(c, N);
  fs.rmSync(`${c.env.FAKE_LOG}.sql`);
  refused(c.run(["backend", N, "--autorizou", "dono"], { DEPLOY_STAMP: "20261218-1400" }), /tem comando do psql/);
  assert.equal(sentSql(c), "");

  ok(c.run(args, env));
  assert.equal(c.log().at(-1)[3], "DEPLOY");
});

test("DEPLOY_MIGRATE_ANTES=1: migrate.sh roda depois do dump e antes do upload; falha para o deploy", (t) => {
  const c = setup(); t.after(c.cleanup);
  const M = withMigration(c);
  writeEnsaio(c, M);
  const args = ["backend", M, "--autorizou", "dono"];

  refused(c.run(args, { DEPLOY_STAMP: "20261218-1400", DEPLOY_MIGRATE_ANTES: "1" }), /MIGRATE_DATABASE_URL_FILE/);
  nadaSaiu(c);

  const r = c.run(args, { DEPLOY_STAMP: "20261218-1400", DEPLOY_MIGRATE_ANTES: "1", FAKE_RUN_RC: "1", ...MIG_URL });
  refused(r, /migrate.sh falhou: nada foi enviado ao Easypanel/);
  assert.match(fakeLog(c), /^docker run/m);
  assert.doesNotMatch(fakeLog(c), /upload-code/);
  assert.equal(c.log().filter((l) => l[3] === "DEPLOY").length, 0);

  ok(c.run(args, { DEPLOY_STAMP: "20261218-1500", DEPLOY_MIGRATE_ANTES: "1", ...MIG_URL }));
  const f = fakeLog(c).split("\n");
  const dump = f.findLastIndex((l) => /pg_dump/.test(l));
  const mig = f.findLastIndex((l) => /^docker run .*node:22-alpine/.test(l));
  const up = f.findIndex((l) => /upload-code/.test(l));
  assert.ok(dump >= 0 && mig > dump && up > mig, `ordem errada: dump ${dump}, migrate ${mig}, upload ${up}`);
});

test("deploy.sh migrate <ref>: aplica com node:22-alpine e grava MIGRATE; sem pasta nova sai 0 sem docker run", (t) => {
  const c = setup(); t.after(c.cleanup);
  const M = withMigration(c);
  const args = ["migrate", M, "--autorizou", "dono"];
  const env = { DEPLOY_STAMP: "20261218-1400", ...MIG_URL };

  refused(c.run(args, env), /sem log de ensaio/);
  writeEnsaio(c, M);
  refused(c.run(args, { ...env, SKIP_DUMP: "1" }), /SKIP_DUMP=1 recusado/);
  fs.writeFileSync(path.join(c.repo, "sujo.txt"), "x");
  refused(c.run(args, env), /árvore git suja/);
  fs.rmSync(path.join(c.repo, "sujo.txt"));
  refused(c.run(args, { ...env, DEPLOY_CLONE: path.join(c.tmp, "outro") }), /clone de deploy/);
  refused(c.run(args, { ...env, LOAD_MAX: "1.5" }), /carga/);
  assert.doesNotMatch(fakeLog(c), /^docker run/m);

  const failed = c.run(args, { ...env, FAKE_RUN_RC: "1" });
  refused(failed, /migrate.sh falhou: nada foi enviado ao Easypanel/);
  assert.doesNotMatch(fakeLog(c), /^curl/m);
  assert.equal(c.log().filter((l) => l[3] === "MIGRATE").length, 0);

  const r = c.run(args, { ...env, DEPLOY_STAMP: "20261218-1500" });
  ok(r);
  assert.match(fakeLog(c), /^docker run .*node:22-alpine/m);
  assert.doesNotMatch(fakeLog(c), /^curl/m);
  const last = c.log().at(-1);
  assert.equal(last[1], M);
  assert.equal(last[3], "MIGRATE");
  assert.match(last[7], new RegExp(`^growthos-20261218-1500-pre-migrate-${s7(M)}\\.dump$`));
  assert.equal(last[9], `Migracoes: ${PASTA}`);
  assert.equal(git(c.repo, "tag", "-l", "prod/20261218-1400*"), "");

  fs.rmSync(c.env.FAKE_LOG);
  const r2 = c.run(["migrate", c.A, "--autorizou", "dono"], { DEPLOY_STAMP: "20261218-1500" });
  ok(r2);
  assert.match(r2.stderr, /nada a migrar/);
  assert.doesNotMatch(fakeLog(c), /^docker (run|exec)/m);
});

// ---- 0.23-a: sha no ar conferido pela rede ----

const ZERO = "0".repeat(40);
// Sem tag nova no minuto e sem linha DEPLOY além das n que já havia.
const semDeploy = (c, stamp, n = 0) => {
  assert.equal(git(c.repo, "tag", "-l", `prod/${stamp}*`), "");
  assert.equal(c.log().filter((l) => l[3] === "DEPLOY").length, n);
};

test("backend: /health/ready com sha velho falha mostrando esperado e recebido; 401 também falha", (t) => {
  const c = setup(); t.after(c.cleanup);
  const r = c.run(["backend", c.B, "--autorizou", "dono"], { DEPLOY_STAMP: "20261218-1400", FAKE_READY_SHA: c.A });
  refused(r, new RegExp(`growthos-backend: .*esperado ${c.B}.*recebido ${c.A}`));
  assert.match(r.stderr, /O contêiner novo tem o sha certo/);
  semDeploy(c, "20261218-1400");

  const r2 = c.run(["backend", c.B, "--autorizou", "dono"], { DEPLOY_STAMP: "20261218-1500", FAKE_READY_CODE: "401" });
  refused(r2, /recebido sem buildSha \(HTTP 401\)/);
  semDeploy(c, "20261218-1500");
});

test("backend: token vai por arquivo 600 apagado no fim, nunca na linha do curl nem no stderr", (t) => {
  const c = setup(); t.after(c.cleanup);
  const segredo = "segredo-de-teste-123";
  fs.writeFileSync(c.env.HEALTH_TOKEN_FILE, `${segredo}\n`);
  const r = c.run(["backend", c.B, "--autorizou", "dono"], { DEPLOY_STAMP: "20261218-1400", FAKE_READY_TOKEN: segredo });
  ok(r);
  const fake = fakeLog(c);
  const ready = fake.split("\n").filter((l) => l.includes("http://fake/health/ready"));
  assert.equal(ready.length, 1, fake);
  assert.ok(!fake.includes(segredo), "token no log do curl");
  assert.ok(!r.stderr.includes(segredo), "token no stderr");
  const hdr = ready[0].match(/-H @(\S+)/)[1];
  assert.equal(fs.existsSync(hdr), false, "arquivo do cabeçalho ficou no disco");
  assert.match(r.stderr, new RegExp(`backend no ar responde com o sha ${s7(c.B)}`));
  assert.doesNotMatch(c.log().at(-1)[9], /READY-NAO-CONFERIDO/);
});

test("backend sem arquivo de token (ausente ou vazio): segue e marca READY-NAO-CONFERIDO no log e na tag", (t) => {
  const c = setup(); t.after(c.cleanup);
  const r = c.run(["backend", c.B, "--autorizou", "dono"], {
    DEPLOY_STAMP: "20261218-1400", HEALTH_TOKEN_FILE: path.join(c.tmp, "nao-existe"),
  });
  ok(r);
  assert.match(r.stderr, /sem HEALTH_TOKEN_FILE: sha do backend no ar não conferido pela rede/);
  assert.doesNotMatch(fakeLog(c), /health\/ready/);
  let last = c.log().at(-1);
  assert.equal(last[3], "DEPLOY");
  assert.equal(last[9], "READY-NAO-CONFERIDO");
  assert.match(git(c.repo, "tag", "-l", "--format=%(contents)", last[8]), /^Motivo: READY-NAO-CONFERIDO$/m);

  // vazio conta como ausente; junta com o motivo que já houver
  fs.writeFileSync(c.env.HEALTH_TOKEN_FILE, " \n");
  ok(c.run(["backend", c.A, "--autorizou", "dono", "--tarefa", "REV.1", "--motivo", "erro no login"], { DEPLOY_STAMP: "20261218-1500" }));
  last = c.log().at(-1);
  assert.equal(last[9], "erro no login; READY-NAO-CONFERIDO");
  assert.match(git(c.repo, "tag", "-l", "--format=%(contents)", last[8]), /^Motivo: erro no login; READY-NAO-CONFERIDO$/m);
});

test("frontend: espera pelo FRONT_HEALTH_URL e confere /BUILD_SHA.txt; sha errado ou HTML falha", (t) => {
  const c = setup(); t.after(c.cleanup);
  const r = c.run(["frontend", c.D, "--autorizou", "dono"], { DEPLOY_STAMP: "20261218-1400", FAKE_LIVE_FRONT_SHA: `  ${c.D}\r\n` });
  ok(r);
  const fake = fakeLog(c);
  assert.match(fake, /^curl .*http_code.* http:\/\/fake-front\/$/m);
  assert.doesNotMatch(fake, /http:\/\/fake\/health/);
  assert.match(fake, /^curl .*http:\/\/fake-front\/BUILD_SHA\.txt\?t=\d+$/m);
  assert.match(r.stderr, new RegExp(`frontend no ar responde com o sha ${s7(c.D)}`));
  assert.doesNotMatch(c.log().at(-1)[9], /READY-NAO-CONFERIDO/);

  refused(c.run(["frontend", c.D, "--autorizou", "dono"], { DEPLOY_STAMP: "20261218-1500", FAKE_LIVE_FRONT_SHA: c.B }),
    new RegExp(`growthos-frontend: .*esperado ${c.D}.*recebido ${c.B}`));
  semDeploy(c, "20261218-1500", 1);
  refused(c.run(["frontend", c.D, "--autorizou", "dono"], { DEPLOY_STAMP: "20261218-1500", FAKE_LIVE_FRONT_SHA: "<!doctype html><html></html>\n" }),
    /growthos-frontend: .*recebido '<!doctypehtml>/);
  semDeploy(c, "20261218-1500", 1);
});

test("all com frontend no ar errado: erro avisa que o backend já está no ar", (t) => {
  const c = setup(); t.after(c.cleanup);
  const r = c.run(["all", c.B, "--autorizou", "dono"], { DEPLOY_STAMP: "20261218-1400", FAKE_LIVE_FRONT_SHA: ZERO });
  refused(r, new RegExp(`growthos-frontend: .*recebido ${ZERO}.*backend ${s7(c.B)} já está no ar`));
  assert.match(fakeLog(c), /health\/ready/);
  semDeploy(c, "20261218-1400");
});

// Com banco: o docker falso repassa o psql para o Postgres de teste (pronto da L433).
const PG = process.env.ALLOW_DB_TESTS === "1" && process.env.PRECHECK_PG_URL ? new URL(process.env.PRECHECK_PG_URL) : null;
const DB = "growthos_p4c_test";

test("com banco: 2 contas com o mesmo número recusam o deploy; sem a duplicata segue; precheck não escreve",
  { skip: !PG && "sem ALLOW_DB_TESTS=1 e PRECHECK_PG_URL" }, (t) => {
  assert.ok(["127.0.0.1", "localhost"].includes(PG.hostname), "PRECHECK_PG_URL só local");
  const pgEnv = { ...process.env, PGHOST: PG.hostname, PGPORT: PG.port || "5432", PGUSER: decodeURIComponent(PG.username), PGPASSWORD: decodeURIComponent(PG.password) };
  const psql = (db, sql) => execFileSync("psql", ["-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-d", db, "-c", sql], { env: pgEnv, encoding: "utf8" });
  psql("postgres", `DROP DATABASE IF EXISTS ${DB}`);
  psql("postgres", `CREATE DATABASE ${DB}`);
  t.after(() => psql("postgres", `DROP DATABASE IF EXISTS ${DB}`));
  psql(DB, "CREATE TABLE p4c_contas (id serial PRIMARY KEY, numero text NOT NULL); INSERT INTO p4c_contas (numero) VALUES ('5511999990000'), ('5511999990000'), ('5511888880000')");

  const c = setup(); t.after(c.cleanup);
  const M = withMigration(c, "SELECT numero, count(*) FROM p4c_contas GROUP BY numero HAVING count(*) > 1;\n");
  writeEnsaio(c, M);
  const env = {
    DEPLOY_STAMP: "20261218-1400", FAKE_PSQL_REAL: "1", DB_USER: pgEnv.PGUSER, DB_NAME: DB,
    PGHOST: pgEnv.PGHOST, PGPORT: pgEnv.PGPORT, PGPASSWORD: pgEnv.PGPASSWORD,
  };
  const args = ["backend", M, "--autorizou", "dono"];

  const r = c.run(args, env);
  refused(r, /achou 1 linha/);
  assert.match(r.stderr, /^5511999990000\|2$/m);
  nadaSaiu(c);

  psql(DB, "DELETE FROM p4c_contas WHERE id = 2");
  ok(c.run(args, env));
  assert.equal(c.log().at(-1)[3], "DEPLOY");

  // precheck que tenta escrever falha no READ ONLY e o deploy é recusado
  const c2 = setup(); t.after(c2.cleanup);
  const M2 = withMigration(c2, "INSERT INTO p4c_contas (numero) VALUES ('1') RETURNING id;\n");
  writeEnsaio(c2, M2);
  refused(c2.run(["backend", M2, "--autorizou", "dono"], env), /falhou no psql/);
  assert.equal(psql(DB, "SELECT count(*) FROM p4c_contas").trim(), "2");
});


test("janela de webhook: avisa sem bloquear e consulta somente leitura", (t) => {
  const c = setup(); t.after(c.cleanup);
  const args = ["backend", c.B, "--autorizou", "dono"];
  const r = c.run(args, { DEPLOY_STAMP: "20261218-1400", FAKE_WEBHOOK_OUT: "t" });
  ok(r);
  assert.match(r.stderr, /webhook recebido há menos de 2 minutos/);
  assert.match(sentSql(c), /BEGIN READ ONLY;.*received_at > now\(\) - interval '2 minutes'.*ROLLBACK;/);
  const r2 = c.run(args, { DEPLOY_STAMP: "20261218-1500", FAKE_WEBHOOK_RC: "1" });
  ok(r2);
  assert.match(r2.stderr, /janela calma não confirmada/);
  const r3 = c.run(args, { DEPLOY_STAMP: "20261218-1600", FAKE_WEBHOOK_OUT: "f" });
  ok(r3);
  assert.doesNotMatch(r3.stderr, /AVISO:.*webhook/);
});
