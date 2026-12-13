// Testes do scripts/status-resumo.sh com arquivos de exemplo (sem ler /root).
// Rodar: node --test scripts/status-resumo.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./status-resumo.sh", import.meta.url));
const SEM = "sem medida ainda";

const ESTADO = `# ESTADO

## Tarefas
| id | pista | estado | tentativa | branch | PR | sha | custo |
|---|---|---|---|---|---|---|---|
| 0.38 | A | PRONTA-PROD | 1 | feat/0.38--x | 1 | aaa | 1 |
| V1a | A | DEV | 1 | feat/V1a--x | | | |
| 0.22a | C | PRONTA-CI | 3 | feat/0.22a--x | 2 | bbb | |
| 0.14 | B | REVISÃO | 1 | feat/0.14--x | 3 | ccc | |
| 0.3 | B | CI | 1 | feat/0.3--x | 4 | ddd | |
| 0.4 | B | BLOQUEADA | 1 | | | | |
| 0.41b | C | FILA | 0 | | | | |
| 0.37 | A | PRONTA-PROD | 1 | feat/0.37--x | 5 | eee | |

## Outra seção
| x | y | z |
| 9.99 | Z | DEV |
`;

const DEPLOYS =
  ["2026-12-13T10:00:00+00:00", "1111111111111111111111111111111111111111", "backend", "DEPLOY", "0.38", "nenhum", "dono", "d.dump", "prod/20261213-1000-1111111", ""].join("\t") + "\n" +
  ["2026-12-13T11:00:00+00:00", "2222222222222222222222222222222222222222", "frontend", "DEPLOY", "0.37", "nenhum", "dono", "d.dump", "prod/20261213-1100-2222222", ""].join("\t") + "\n";

const APROVACOES = "# Aprovações\n- 2026-12-13 — APROVADO 0.38 abc123\n";
const EMOJI = /\p{Extended_Pictographic}/u;

function sha(f) {
  return crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
}

function montar(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "status-resumo-"));
  const p = (n) => path.join(dir, n);
  fs.writeFileSync(p("ESTADO.md"), opts.estado ?? ESTADO);
  if (opts.deploys !== null) fs.writeFileSync(p("deploys.log"), opts.deploys ?? DEPLOYS);
  fs.writeFileSync(p("APROVACOES.md"), opts.aprov ?? APROVACOES);
  if (opts.csv) fs.writeFileSync(p("TAREFAS.csv"), opts.csv);
  return { dir, p };
}

function rodar(m, extra = []) {
  const args = [
    SCRIPT, "--estado", m.p("ESTADO.md"), "--deploys", m.p("deploys.log"),
    "--aprovacoes", m.p("APROVACOES.md"), "--saida", m.p("STATUS.md"), "--data", "2026-12-18",
    ...extra,
  ];
  const r = spawnSync("bash", args, { encoding: "utf8" });
  return { ...r, out: fs.existsSync(m.p("STATUS.md")) ? fs.readFileSync(m.p("STATUS.md"), "utf8") : "" };
}

test("seções na ordem pedida e contagens por estado", () => {
  const m = montar();
  const r = rodar(m);
  assert.equal(r.status, 0, r.stderr);
  const titulos = ["## No ar hoje", "## Fechado desde o último resumo", "## Esperando seu ok", "## Bloqueado", "## Em andamento por pista", "## Números da semana"];
  const pos = titulos.map((t) => r.out.indexOf(t));
  assert.ok(pos.every((x) => x >= 0), r.out);
  assert.deepEqual([...pos].sort((a, b) => a - b), pos);
  for (const [e, n] of [["FILA", 1], ["DEV", 1], ["REVISÃO", 1], ["CI", 1], ["BLOQUEADA", 1], ["PRONTA-CI", 1], ["PRONTA-PROD", 2]]) {
    assert.match(r.out, new RegExp(`^- ${e}: ${n}$`, "m"), e);
  }
  assert.match(r.out, /Total de linhas: 8/);
  assert.doesNotMatch(r.out, /outro estado/);
  assert.doesNotMatch(r.out, /9\.99/); // tabela de outra seção não conta
});

test("no ar, esperando ok, bloqueado e pistas", () => {
  const r = rodar(montar());
  assert.match(r.out, /- backend: BUILD_SHA 1{40}, tag prod\/20261213-1000-1111111, data 2026-12-13T10:00:00\+00:00/);
  assert.match(r.out, /- frontend: BUILD_SHA 2{40}, tag prod\/20261213-1100-2222222/);
  assert.match(r.out, /PRONTA-CI sem APROVADO: 1 \(0\.22a\)/);
  assert.match(r.out, /BLOQUEADA: 1 \(0\.4\)/);
  assert.match(r.out, /- Pista B: DEV 0, REVISÃO 1, CI 1/);
  assert.match(r.out, /- Pista C: DEV 0, REVISÃO 0, CI 0/);
  assert.match(r.out, /- Novos: 0\.37 0\.38/);
});

test("aprovação registrada tira a tarefa de 'esperando seu ok'", () => {
  const m = montar({ aprov: APROVACOES + "- APROVADO 0.22a def456\n" });
  assert.match(rodar(m).out, /PRONTA-CI sem APROVADO: 0 \(nenhuma\)/);
});

test("fechado desde o último resumo usa o resumo anterior", () => {
  const m = montar();
  fs.writeFileSync(m.p("ANT.md"), "Fechados no total: 0.38\n");
  const r = rodar(m, ["--ultimo", m.p("ANT.md")]);
  assert.match(r.out, /- Novos: 0\.37$/m);
  assert.match(r.out, /^Fechados no total: 0\.37 0\.38$/m);
});

test("números da semana: 3 linhas fixas, 'sem medida ainda' sem dado", () => {
  const r = rodar(montar());
  const bloco = r.out.split("## Números da semana\n")[1].split("\n## ")[0].trim().split("\n");
  assert.equal(bloco.length, 3);
  for (const l of bloco) assert.ok(l.endsWith(SEM), l);
  const r2 = rodar(montar(), ["--t-aviso", "p95 42 s, n 27", "--horas", "6 h"]);
  assert.match(r2.out, /- T_aviso p95 e n: p95 42 s, n 27$/m);
  assert.match(r2.out, /- Horas do dono na semana: 6 h$/m);
  assert.match(r2.out, /Directs simulados e duplicados: sem medida ainda$/m);
});

test("porcentagem só com o CSV, sobre o total de linhas", () => {
  assert.doesNotMatch(rodar(montar()).out, /%/);
  const csv = "id,titulo\n" + Array.from({ length: 8 }, (_, i) => `T${i},x`).join("\n") + "\n";
  const r = rodar(montar({ csv }), ["--csv", path.join(os.tmpdir(), "nao-existe.csv")]);
  assert.doesNotMatch(r.out, /%/);
  const m = montar({ csv });
  assert.match(rodar(m, ["--csv", m.p("TAREFAS.csv")]).out, /PRONTA-PROD sobre o CSV: 2 de 8 \(25%\)/);
});

test("sem deploys.log e sem linhas de tarefa não falha", () => {
  const m = montar({ deploys: null, estado: "# ESTADO\n\n## Tarefas\n| id | pista | estado | tentativa | branch | PR | sha | custo |\n|---|---|---|---|---|---|---|---|\n" });
  const r = rodar(m);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.out, /- backend: sem medida ainda/);
  assert.match(r.out, /## Fechado desde o último resumo\n- sem medida ainda/);
  assert.match(r.out, /## Em andamento por pista\n- sem medida ainda/);
});

test("não muda as entradas, sem emoji e saída repetível", () => {
  const m = montar({ csv: "id\nA\nB\n" });
  const ent = ["ESTADO.md", "deploys.log", "APROVACOES.md", "TAREFAS.csv"].map(m.p);
  const antes = ent.map(sha);
  const r1 = rodar(m, ["--csv", m.p("TAREFAS.csv")]);
  const r2 = rodar(m, ["--csv", m.p("TAREFAS.csv")]);
  assert.deepEqual(ent.map(sha), antes);
  assert.equal(r1.out, r2.out);
  assert.doesNotMatch(r1.out, EMOJI);
  assert.doesNotMatch(r1.out, /[█▓▒░]/);
  assert.match(r1.out, /^# STATUS 2026-12-18$/m);
});

test("recusa saída igual a uma entrada e data inválida", () => {
  const m = montar();
  const a = spawnSync("bash", [SCRIPT, "--estado", m.p("ESTADO.md"), "--deploys", m.p("deploys.log"), "--aprovacoes", m.p("APROVACOES.md"), "--saida", m.p("ESTADO.md"), "--data", "2026-12-18"], { encoding: "utf8" });
  assert.notEqual(a.status, 0);
  assert.equal(fs.readFileSync(m.p("ESTADO.md"), "utf8"), ESTADO);
  assert.notEqual(rodar(m, ["--data", "hoje"]).status, 0);
});
