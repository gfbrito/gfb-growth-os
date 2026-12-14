/**
 * Confere a forma de docs/TEXTOS_FASE0.md: o dono aprova os textos por essa tabela.
 *   cd backend && node --import tsx --test src/docs/textosFase0.test.ts
 */
import { test as nodeTest } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const aqui = path.dirname(fileURLToPath(import.meta.url));
const arquivo = path.resolve(aqui, "../../../docs/TEXTOS_FASE0.md");
const dirDocs = path.dirname(arquivo);
// O pacote do Docker leva só backend/; lá docs/ não existe e estes testes pulam.
const semDocs = !fs.existsSync(dirDocs);
const test = (nome: string, fn: () => void) =>
  nodeTest(nome, { skip: semDocs && "docs/ fora do pacote do backend" }, fn);
const texto = semDocs ? "" : fs.existsSync(arquivo) ? fs.readFileSync(arquivo, "utf8") : "";

const CABECALHO =
  "| id | tela e caminho para abrir | arquivo:linha | texto de hoje | texto proposto | situação | captura 360 px | captura 1280 px |";
const SITUACAO = /^(proposto|aprovado \d\d\/\d\d( \(APROVACOES\.md \d\d\/\d\d\))?)$/;

function celulas(linha: string): string[] {
  return linha.split("|").slice(1, -1).map((c) => c.trim());
}

/** Linhas de dados de todas as tabelas que começam no cabeçalho exato. */
function linhas(): string[][] {
  const todas = texto.split("\n");
  const out: string[][] = [];
  for (let i = 0; i < todas.length; i++) {
    if (todas[i] !== CABECALHO) continue;
    assert.match(todas[i + 1] ?? "", /^\|(\s*-+\s*\|)+$/, "falta a linha separadora");
    for (let j = i + 2; j < todas.length && todas[j].startsWith("|"); j++) out.push(celulas(todas[j]));
  }
  return out;
}

test("o documento existe e tem o cabeçalho exato", () => {
  assert.ok(texto.length > 0, "docs/TEXTOS_FASE0.md não existe");
  assert.ok(texto.split("\n").includes(CABECALHO), "cabeçalho da tabela não encontrado");
});

test("8 colunas em toda linha", () => {
  assert.equal(celulas(CABECALHO).length, 8);
  const l = linhas();
  assert.ok(l.length > 0, "tabela vazia");
  for (const c of l) assert.equal(c.length, 8, `colunas erradas em ${c[0]}`);
});

test("situação é proposto ou aprovado DD/MM, e nenhuma célula fica vazia", () => {
  for (const c of linhas()) {
    assert.match(c[5], SITUACAO, `situação inválida em ${c[0]}: ${c[5]}`);
    for (const cel of c) assert.ok(cel.length > 0, `célula vazia em ${c[0]}`);
  }
});

test("ids da lista fechada da 3.03 e da 0.35 presentes", () => {
  const ids = new Set(linhas().map((c) => c[0]));
  for (const id of ["0.12", "0.16", "0.29", "0.30", "0.33", "0.34", "0.35"]) {
    assert.ok(ids.has(id), `falta o id ${id}`);
  }
});

test("textos já aprovados da Fase 0 têm linha", () => {
  const ids = new Set(linhas().map((c) => c[0]));
  for (const id of ["0.37", "0.13a-2", "0.7", "0.16-b", "0.19c", "3L-b-1", "0.36c", "0.17-a", "0.8", "1.22a"]) {
    assert.ok(ids.has(id), `falta o id ${id}`);
  }
});

test("sem travessão (U+2014)", () => {
  assert.ok(texto.length > 0, "docs/TEXTOS_FASE0.md não existe");
  assert.ok(!texto.includes("—"));
});
