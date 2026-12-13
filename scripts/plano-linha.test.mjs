// Testes do scripts/plano-linha.sh com plano e fichas de exemplo (sem ler /root).
// Rodar: node --test scripts/plano-linha.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./plano-linha.sh", import.meta.url));

const PLANO = `# Plano
texto solto que cita 0.1 no meio
## Tabela
| id | o que |
|---|---|
| 0.1 (ampliada) | Exclusão LGPD |
| 0.12 | outra coisa |
| 0.1d | mais uma |
| 0.6/a | parte a |
## Lista
- 0.1. Depende da 0.25a.
- 0.12. Outra.
- 0.1d (nota). Mais.
- 0.1.2 filho
- 0.6/a. Parte a em lista
`;

function montar() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plano-linha-"));
  fs.writeFileSync(path.join(dir, "plano.md"), PLANO);
  fs.mkdirSync(path.join(dir, "fichas"));
  fs.writeFileSync(path.join(dir, "fichas", "0.6-a.md"), "ficha\n");
  fs.writeFileSync(path.join(dir, "fichas", "0.1.md"), "ficha\n");
  return dir;
}

function rodar(dir, id, extra = []) {
  return spawnSync("bash", [SCRIPT, id, "--plano", path.join(dir, "plano.md"), ...extra], { encoding: "utf8" });
}

test("acha o id na tabela e na lista, com número da linha", () => {
  const d = montar();
  const r = rodar(d, "0.1");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split("\n"), [
    "L6: | 0.1 (ampliada) | Exclusão LGPD |",
    "L11: - 0.1. Depende da 0.25a.",
  ]);
});

test("não confunde 0.1 com 0.12, 0.1d nem 0.1.2", () => {
  const d = montar();
  const r12 = rodar(d, "0.12");
  assert.deepEqual(r12.stdout.trim().split("\n"), ["L7: | 0.12 | outra coisa |", "L12: - 0.12. Outra."]);
  const r1d = rodar(d, "0.1d");
  assert.deepEqual(r1d.stdout.trim().split("\n"), ["L8: | 0.1d | mais uma |", "L13: - 0.1d (nota). Mais."]);
  assert.doesNotMatch(rodar(d, "0.1").stdout, /0\.1\.2|0\.12|0\.1d/);
});

test("mostra a ficha: 0.6/a vira 0.6-a.md", () => {
  const d = montar();
  const r = rodar(d, "0.6/a", ["--fichas", path.join(d, "fichas")]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^L9: \| 0\.6\/a \|/m);
  assert.match(r.stdout, /^L15: - 0\.6\/a\./m);
  assert.ok(r.stdout.trim().endsWith(`ficha: ${path.join(d, "fichas", "0.6-a.md")}`));
});

test("ficha que não existe é dita, sem falhar", () => {
  const d = montar();
  const r = rodar(d, "0.12", ["--fichas", path.join(d, "fichas")]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /ficha: não existe/);
});

test("id inexistente sai 1", () => {
  const d = montar();
  const r = rodar(d, "9.9");
  assert.equal(r.status, 1);
  assert.equal(r.stdout, "");
});

test("não escreve: plano com a mesma data e pasta intacta", () => {
  const d = montar();
  const antes = fs.statSync(path.join(d, "plano.md")).mtimeMs;
  rodar(d, "0.1", ["--fichas", path.join(d, "fichas")]);
  assert.equal(fs.statSync(path.join(d, "plano.md")).mtimeMs, antes);
  assert.deepEqual(fs.readdirSync(d).sort(), ["fichas", "plano.md"]);
});
