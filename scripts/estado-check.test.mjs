// Testes do scripts/estado-check.sh com repositório de brinquedo (sem ler /root).
// Rodar: node --test scripts/estado-check.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./estado-check.sh", import.meta.url));
const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t",
  GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null",
};

function git(repo, ...a) {
  const r = spawnSync("git", ["-C", repo, ...a], { encoding: "utf8", env: ENV });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

function commit(repo, arq, msg) {
  fs.mkdirSync(path.dirname(path.join(repo, arq)), { recursive: true });
  fs.appendFileSync(path.join(repo, arq), msg + "\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", msg);
  return git(repo, "rev-parse", "HEAD");
}

// main: a (base), b (feature), c (migração). Branch "lado" com d fora do main.
function montar(estadoLinhas, deploysDe) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "estado-check-"));
  const repo = path.join(dir, "repo");
  fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  const a = commit(repo, "x.txt", "a");
  const b = commit(repo, "x.txt", "[T1] b");
  const c = commit(repo, "backend/prisma/migrations/001/migration.sql", "[T2] c");
  git(repo, "checkout", "-q", "-b", "lado", b);
  const d = commit(repo, "y.txt", "d");
  git(repo, "checkout", "-q", "main");
  const shas = { a, b, c, d };
  const estado = path.join(dir, "ESTADO.md");
  fs.writeFileSync(estado, "# ESTADO\n\n## Leva\n| id | pista | estado | branch | main |\n|---|---|---|---|---|\n" + estadoLinhas(shas) + "\n");
  const log = path.join(dir, "deploys.log");
  if (deploysDe) {
    fs.writeFileSync(log, deploysDe(shas).map((s) => ["2026-12-13T10:00:00+00:00", s, "backend", "DEPLOY", "x", "", "dono", "d", "t", ""].join("\t")).join("\n") + "\n");
  }
  return { dir, repo, estado, log, shas };
}

function rodar(m, extra = []) {
  const args = [SCRIPT, "--estado", m.estado, "--repo", m.repo, ...extra];
  return spawnSync("bash", args, { encoding: "utf8", env: ENV });
}

test("NO-MAIN com sha no main passa", () => {
  const m = montar((s) => `| T1 | A | NO-MAIN | feat/T1--x | ${s.b.slice(0, 7)} |`);
  const r = rodar(m);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout.trim(), "");
});

test("NO-MAIN com sha fora do main: código 1 e a linha do achado", () => {
  const m = montar((s) => `| T1 | A | NO-MAIN | feat/T1--x | ${s.d} |`);
  const r = rodar(m);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /^linha 6: T1 NO-MAIN sha [0-9a-f]{40} não está em main$/m);
});

test("PRONTA-CI com sha desconhecido é achado", () => {
  const m = montar(() => `| T1 | A | PRONTA-CI | feat/T1--x | deadbee |`);
  const r = rodar(m);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /T1 PRONTA-CI sha deadbee não está em main/);
});

test("PRONTA-PROD sem deploy é achado; com commit depois dele no log passa", () => {
  const linha = (s) => `| T1 | A | PRONTA-PROD | feat/T1--x | ${s.b} |`;
  const sem = montar(linha, (s) => [s.a]);
  const r = rodar(sem, ["--deploys", sem.log]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /T1 PRONTA-PROD sha [0-9a-f]{40} sem deploy no deploys\.log/);
  const com = montar(linha, (s) => [s.b]);
  assert.equal(rodar(com, ["--deploys", com.log]).status, 1); // a migração c ainda está pendente
  const depois = montar(linha, (s) => [s.c]);
  const r3 = rodar(depois, ["--deploys", depois.log]);
  assert.equal(r3.status, 0, r3.stdout);
});

test("migração no main depois do último deploy: MAIN-COM-MIGRACAO-PENDENTE", () => {
  const m = montar((s) => `| T1 | A | NO-MAIN | feat/T1--x | ${s.b} |`, (s) => [s.b]);
  const r = rodar(m, ["--deploys", m.log]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^MAIN-COM-MIGRACAO-PENDENTE/m);
  const ok = montar((s) => `| T1 | A | NO-MAIN | feat/T1--x | ${s.b} |`, (s) => [s.c]);
  const r2 = rodar(ok, ["--deploys", ok.log]);
  assert.equal(r2.status, 0, r2.stdout);
  assert.doesNotMatch(r2.stdout, /MIGRACAO/);
});

test("tabela sem coluna de sha fica sem conferência e isso aparece", () => {
  const m = montar(() => "");
  fs.writeFileSync(m.estado, "## T\n| id | pista | estado |\n|---|---|---|\n| T1 | A | NO-MAIN |\n");
  const r = rodar(m);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /SEM-CONFERENCIA.*sem coluna main\/sha/);
});

test("tabela do plano (coluna sha) e outros estados são aceitos", () => {
  const m = montar(() => "");
  fs.writeFileSync(m.estado, "## T\n| id | pista | estado | tentativa | branch | PR | sha | custo |\n|---|---|---|---|---|---|---|---|\n" +
    `| T1 | A | PRONTA-CI | 1 | f | 1 | ${m.shas.d} | |\n| T2 | A | DEV | 1 | f | | zzzz | |\n`);
  const r = rodar(m);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /T1 PRONTA-CI/);
  assert.doesNotMatch(r.stdout, /T2/);
});

test("não escreve: git status limpo e ESTADO.md com a mesma data", () => {
  const m = montar((s) => `| T1 | A | NO-MAIN | feat/T1--x | ${s.d} |`, (s) => [s.a]);
  const antes = fs.statSync(m.estado).mtimeMs;
  const logAntes = fs.statSync(m.log).mtimeMs;
  rodar(m, ["--deploys", m.log]);
  assert.equal(git(m.repo, "status", "--porcelain"), "");
  assert.equal(fs.statSync(m.estado).mtimeMs, antes);
  assert.equal(fs.statSync(m.log).mtimeMs, logAntes);
  assert.deepEqual(fs.readdirSync(m.dir).sort(), ["ESTADO.md", "deploys.log", "repo"]);
});

test("linha com menos células não herda a célula da linha de cima", () => {
  const m = montar(() => "");
  fs.writeFileSync(m.estado, "## T\n| id | pista | estado | branch | main |\n|---|---|---|---|---|\n" +
    `| T1 | A | NO-MAIN (squash) | f | deadbeef00 |\n| T2 | A | PRONTA-CI | f |\n`);
  const r = rodar(m);
  assert.match(r.stdout, /T1 NO-MAIN sha deadbeef00 não está em main/);
  assert.match(r.stdout, /SEM-CONFERENCIA linha 5: T2 PRONTA-CI sem sha/);
  assert.doesNotMatch(r.stdout, /T2 PRONTA-CI sha/);
  // o contrário: sha válido em cima não vale para a linha sem sha
  fs.writeFileSync(m.estado, "## T\n| id | pista | estado | branch | main |\n|---|---|---|---|---|\n" +
    `| T1 | A | NO-MAIN | f | ${m.shas.b.slice(0, 7)} |\n| T2 | A | PRONTA-CI | f |\n`);
  const r2 = rodar(m);
  assert.match(r2.stdout, /SEM-CONFERENCIA linha 5: T2 PRONTA-CI sem sha/);
});

test("estado anotado vale pela primeira palavra", () => {
  const m = montar(() => "");
  fs.writeFileSync(m.estado, "## T\n| id | pista | estado | branch | main |\n|---|---|---|---|---|\n" +
    `| T1 | A | NO-MAIN (squash) | f | deadbeef00 |\n| T2 | A | PRONTA-CI, espera ok do texto | f | ${m.shas.d} |\n| T3 | A | NO-MAIN-X | f | deadbeef00 |\n`);
  const r = rodar(m);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /T1 NO-MAIN sha deadbeef00/);
  assert.match(r.stdout, /T2 PRONTA-CI sha/);
  assert.doesNotMatch(r.stdout, /T3/);
});

test("sha depois de texto na célula ('de 58a3da5') é achado", () => {
  const m = montar((s) => `| T1 | A | NO-MAIN | f | de ${s.b.slice(0, 7)} |\n| T2 | A | NO-MAIN | f | de ${m_d()} |`);
  function m_d() { return "deadbee"; }
  const r = rodar(m);
  assert.doesNotMatch(r.stdout, /T1/);
  assert.match(r.stdout, /T2 NO-MAIN sha deadbee não está em main/);
});
