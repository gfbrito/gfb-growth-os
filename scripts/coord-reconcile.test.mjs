// Testes do scripts/coord-reconcile.sh com clone e worktrees de brinquedo (sem ler /root).
// Rodar: node --test scripts/coord-reconcile.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./coord-reconcile.sh", import.meta.url));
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

const CAB = "| id | pista | estado | branch | main |\n|---|---|---|---|---|\n";

// Clone com main (a, "[DONE] b") e worktrees em wt/. ids: lista de [id, comCommitExtra].
function montar({ worktrees = [], branchesSemWt = [], estado = "" } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "coord-reconcile-"));
  const clone = path.join(dir, "clone");
  const wt = path.join(dir, "wt");
  fs.mkdirSync(clone);
  fs.mkdirSync(wt);
  git(clone, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(clone, "a.txt"), "a\n");
  git(clone, "add", "-A");
  git(clone, "commit", "-q", "-m", "a");
  fs.appendFileSync(path.join(clone, "a.txt"), "b\n");
  git(clone, "commit", "-q", "-am", "[DONE] b");
  for (const id of worktrees) {
    git(clone, "worktree", "add", "-q", "-b", `feat/${id}--x`, path.join(wt, `C--${id}`), "main");
  }
  for (const id of branchesSemWt) git(clone, "branch", `feat/${id}--x`, "main");
  const arq = path.join(dir, "ESTADO.md");
  fs.writeFileSync(arq, "# ESTADO\n\n## Leva\n" + CAB + estado);
  return { dir, clone, wt, arq };
}

function rodar(m, extra = []) {
  return spawnSync("bash", [SCRIPT, "--estado", m.arq, "--clone", m.clone, "--wt-dir", m.wt, ...extra], { encoding: "utf8", env: ENV });
}

test("caso limpo sai 0 sem saída", () => {
  const m = montar({ worktrees: ["T1"], estado: "| T1 | C | DEV | feat/T1--x | — |\n" });
  const r = rodar(m, ["--hoje", "2026-12-20"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout.trim(), "");
});

test("worktree sem linha no ESTADO.md", () => {
  const m = montar({ worktrees: ["T1", "ORF"], estado: "| T1 | C | DEV | feat/T1--x | — |\n" });
  const r = rodar(m);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^worktree sem linha no ESTADO\.md: .*C--ORF \(ORF\)$/m);
  assert.doesNotMatch(r.stdout, /C--T1/);
});

test("linha em andamento sem branch (vazia ou inexistente)", () => {
  const m = montar({ estado: "| T1 | C | DEV | | — |\n| T2 | C | CI | feat/T2--x | — |\n| T3 | C | REVISÃO | feat/T3--x | — |\n", branchesSemWt: ["T3"] });
  const r = rodar(m);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^linha em andamento sem branch: T1 DEV$/m);
  assert.match(r.stdout, /^linha em andamento sem branch no clone: T2 CI \(feat\/T2--x\)$/m);
  assert.doesNotMatch(r.stdout, /T3/);
});

test("worktree de tarefa já no main: pode remover", () => {
  const m = montar({ worktrees: ["DONE", "T1"], estado: "| DONE | C | NO-MAIN | feat/DONE--x | — |\n| T1 | C | DEV | feat/T1--x | — |\n" });
  const r = rodar(m);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^worktree de tarefa já no main, pode remover: .*C--DONE \(DONE\)$/m);
  assert.doesNotMatch(r.stdout, /C--T1/); // worktree novo, sem commit próprio, não é "já no main"
});

test("BLOQUEADA há mais de 7 dias aparece; 7 dias não", () => {
  const m = montar({ estado: "| B8 | C | BLOQUEADA 2026-12-12 | | — |\n| B7 | C | BLOQUEADA | | 2026-12-13 |\n" });
  // a data fica na linha, em qualquer coluna
  fs.writeFileSync(m.arq, "## L\n| id | pista | estado | branch | main | obs |\n|---|---|---|---|---|---|\n| B8 | C | BLOQUEADA | | — | desde 2026-12-12 |\n| B7 | C | BLOQUEADA | | — | desde 13/12/2026 |\n");
  const r = rodar(m, ["--hoje", "2026-12-20"]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^BLOQUEADA há 8 dias: B8 \(desde 2026-12-12\)$/m);
  assert.doesNotMatch(r.stdout, /B7/);
});

test("sem --hoje a BLOQUEADA fica sem conferência e isso aparece", () => {
  const m = montar({ estado: "| B8 | C | BLOQUEADA | | — |\n" });
  const r = rodar(m);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /SEM-CONFERENCIA: sem --hoje/);
});

test("link de node_modules em --deps sem worktree", () => {
  const m = montar({ worktrees: ["T1"], estado: "| T1 | C | DEV | feat/T1--x | — |\n" });
  const deps = path.join(m.dir, "deps");
  fs.mkdirSync(path.join(deps, "backend", "node_modules"), { recursive: true }); // pasta real: ignorada
  for (const n of ["C--T1", "C--SUMIU"]) {
    fs.mkdirSync(path.join(deps, n));
    fs.symlinkSync(deps, path.join(deps, n, "node_modules"));
  }
  const r = rodar(m, ["--deps", deps]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^link em deps sem worktree: .*C--SUMIU$/m);
  assert.doesNotMatch(r.stdout, /C--T1|backend/);
});

test("não escreve: git status limpo, ESTADO.md com a mesma data, nenhum arquivo novo", () => {
  const m = montar({ worktrees: ["T1", "ORF"], estado: "| T1 | C | DEV | | — |\n" });
  const antes = fs.statSync(m.arq).mtimeMs;
  const wtAntes = fs.readdirSync(m.wt).sort();
  rodar(m, ["--hoje", "2026-12-20"]);
  assert.equal(git(m.clone, "status", "--porcelain"), "");
  assert.equal(fs.statSync(m.arq).mtimeMs, antes);
  assert.deepEqual(fs.readdirSync(m.wt).sort(), wtAntes);
  assert.deepEqual(fs.readdirSync(m.dir).sort(), ["ESTADO.md", "clone", "wt"]);
});

test("BLOQUEADA com anotação no estado entra na conta dos dias", () => {
  const m = montar({ estado: "| B1 | C | BLOQUEADA por escopo desde 2026-11-01 | | — |\n" });
  const r = rodar(m, ["--hoje", "2026-12-13"]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^BLOQUEADA há 42 dias: B1 \(desde 2026-11-01\)$/m);
});

test("estado anotado em andamento e NO-MAIN (squash) valem pela primeira palavra", () => {
  const m = montar({ worktrees: ["DONE"], estado: "| DONE | C | NO-MAIN (squash) | feat/DONE--x | deadbeef00 |\n| T2 | C | DEV, revisando | | — |\n" });
  const r = rodar(m);
  assert.match(r.stdout, /worktree de tarefa já no main, pode remover: .*C--DONE/);
  assert.match(r.stdout, /^linha em andamento sem branch: T2 DEV$/m);
});

test("id com barra no ESTADO.md casa com a branch/pasta com hífen", () => {
  const m = montar({ worktrees: ["0.6-a"], estado: "| 0.6/a | C | DEV | feat/0.6-a--x | — |\n" });
  const r = rodar(m);
  assert.equal(r.status, 0, r.stdout);
  assert.equal(r.stdout.trim(), "");
});

test("linha com menos células não herda a célula da linha de cima", () => {
  const m = montar({ worktrees: ["T2"], estado: "| T1 | C | NO-MAIN | f | deadbeef00 |\n| T2 | C | NO-MAIN | f |\n" });
  const r = rodar(m);
  assert.doesNotMatch(r.stdout, /C--T2/); // T2 sem sha não pode herdar o de T1
});
