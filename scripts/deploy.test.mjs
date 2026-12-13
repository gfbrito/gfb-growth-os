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
  exec)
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
echo "curl $*" >> "$FAKE_LOG"
case "$*" in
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
    FAKE_LOG: path.join(tmp, "fake.log"),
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
