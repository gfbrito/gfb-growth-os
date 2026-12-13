/**
 * Confere a forma de docs/MAPA_FUNIL.md: três seções, as 5 etapas do Tráfego, caminhos que existem e sem travessão.
 *   cd backend && node --import tsx --test src/docs/mapaFunil.test.ts
 */
import { test as nodeTest } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const aqui = path.dirname(fileURLToPath(import.meta.url));
const raiz = path.resolve(aqui, "../../..");
// O pacote do Docker leva só backend/; lá docs/ não existe e estes testes pulam.
const semDocs = !fs.existsSync(path.join(raiz, "docs/MAPA_FUNIL.md"));
const test = (nome: string, fn: () => void) =>
  nodeTest(nome, { skip: semDocs && "docs/ fora do pacote do backend" }, fn);
const texto = (semDocs ? "" : fs.readFileSync(path.join(raiz, "docs/MAPA_FUNIL.md"), "utf8"));

test("tem as três seções", () => {
  for (const t of ["## O que existe", "## O que falta", "## Decisão do dono"]) {
    assert.ok(texto.split("\n").includes(t), `falta a seção: ${t}`);
  }
});

test("as 5 etapas do Tráfego aparecem", () => {
  for (const e of ["NOVO", "CONTATO", "QUALIFICADO", "VENDA", "DESQUALIFICADO"]) {
    assert.ok(texto.includes(`| ${e} |`), `falta a etapa ${e}`);
  }
});

test("cada caminho citado entre crases existe no repositório", () => {
  const caminhos = new Set<string>();
  for (const m of texto.matchAll(/`([^`\s]+)`/g)) {
    const t = m[1].replace(/:\d+(-\d+)?$/, "");
    if (t.includes("/") && /\.(ts|tsx|md|prisma|sh)$/.test(t) && !t.startsWith("/api/")) caminhos.add(t);
  }
  assert.ok(caminhos.size >= 20, `poucos caminhos citados: ${caminhos.size}`);
  for (const c of caminhos) assert.ok(fs.existsSync(path.join(raiz, c)), `caminho não existe: ${c}`);
});

test("toda tabela de fatos marca FATO ou INFERÊNCIA e a decisão traz as duas opções", () => {
  assert.ok(texto.includes("FATO") && texto.includes("INFERÊNCIA"));
  assert.ok(texto.includes("### Opção A") && texto.includes("### Opção B"));
  assert.ok(texto.includes("### Recomendação (recomendação, não decisão)"));
  assert.ok(texto.includes("D83"));
});

test("sem travessão (U+2014)", () => {
  assert.ok(!texto.includes("—"));
});
