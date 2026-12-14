/**
 * Confere a forma de docs/DECISOES.md: o rastreio e o decisao-impacto.sh leem esse arquivo.
 *   cd backend && node --import tsx --test src/docs/decisoes.test.ts
 */
import { test as nodeTest } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const aqui = path.dirname(fileURLToPath(import.meta.url));
const arquivo = path.resolve(aqui, "../../../docs/DECISOES.md");
// O pacote do Docker leva só backend/; lá docs/ não existe e estes testes pulam.
const semDocs = !fs.existsSync(arquivo);
const test = (nome: string, fn: () => void) =>
  nodeTest(nome, { skip: semDocs && "docs/ fora do pacote do backend" }, fn);
const texto = (semDocs ? "" : fs.readFileSync(arquivo, "utf8"));

const CABECALHO = "| id | pergunta | valor_assumido | estado | prazo | trava | fonte |";
const CABECALHO_MARCOS = "| marco | prova | metrica_principal | guarda_corpos | quem_confere | fonte |";
const ESTADOS = ["aberta", "respondida", "provisória", "substituída"];
const ID = /^(D\d+[a-z]?|Q\d+)$/;

function celulas(linha: string): string[] {
  return linha.split("|").slice(1, -1).map((c) => c.trim());
}

/** Linhas de dados da tabela que começa no cabeçalho dado (para na primeira linha que não é tabela). */
function linhasDaTabela(cabecalho: string): string[][] {
  const linhas = texto.split("\n");
  const ini = linhas.indexOf(cabecalho);
  assert.ok(ini >= 0, `cabeçalho não encontrado: ${cabecalho}`);
  assert.match(linhas[ini + 1], /^\|(\s*-+\s*\|)+$/, "falta a linha separadora");
  const out: string[][] = [];
  for (let i = ini + 2; i < linhas.length && linhas[i].startsWith("|"); i++) out.push(celulas(linhas[i]));
  return out;
}

const decisoes = semDocs ? [] : linhasDaTabela(CABECALHO);

test("cabeçalho exato e 7 colunas em toda linha", () => {
  assert.equal(celulas(CABECALHO).length, 7);
  for (const c of decisoes) assert.equal(c.length, 7, `colunas erradas em ${c[0]}`);
});

test("ids únicos, no formato D<n>, D<n><letra> ou Q<n>", () => {
  const ids = decisoes.map((c) => c[0]);
  for (const id of ids) assert.match(id, ID, `id inválido: ${id}`);
  assert.equal(new Set(ids).size, ids.length, "id repetido");
});

test("valor_assumido nunca vazio, estado na lista, fonte aponta linha do plano", () => {
  for (const c of decisoes) {
    assert.ok(c[2].length > 0, `valor_assumido vazio em ${c[0]}`);
    assert.ok(ESTADOS.includes(c[3]), `estado inválido em ${c[0]}: ${c[3]}`);
    assert.match(c[6], /^L\d+/, `fonte sem L<n> em ${c[0]}`);
  }
});

test("D88 e D89 provisórias, D41b substituída", () => {
  const estado = (id: string) => decisoes.find((c) => c[0] === id)?.[3];
  assert.equal(estado("D88"), "provisória");
  assert.equal(estado("D89"), "provisória");
  assert.equal(estado("D41b"), "substituída");
});

test("respostas de 13/12", () => {
  const estado = (id: string) => decisoes.find((c) => c[0] === id)?.[3];
  for (const id of ["D19", "D44", "D62", "D63", "D64", "D65", "D66", "D75", "D85", "Q1"]) {
    assert.equal(estado(id), "respondida", id);
  }
  assert.equal(estado("Q2"), "provisória");
  // 14/12: regra do dono "não para mais esperando" (APROVACOES.md); D73 segue aberta.
  for (const id of ["D71", "D72", "D84"]) assert.equal(estado(id), "provisória", id);
  assert.equal(estado("D73"), "aberta");
  for (const id of ["D19", "D44", "D62", "D63", "D64", "D65", "D66", "D75", "D85", "Q1"]) {
    assert.match(decisoes.find((c) => c[0] === id)![2], /13\/12|APROVACOES/, `${id} sem prova`);
  }
  for (const id of ["D71", "D72", "D84"]) {
    assert.match(decisoes.find((c) => c[0] === id)![2], /^provisória 14\/12 \(regra do dono em APROVACOES\.md\):/, `${id} sem a marca provisória`);
  }
});

test("Q1 e Q2 existem e há pelo menos 100 decisões", () => {
  const ids = decisoes.map((c) => c[0]);
  assert.ok(ids.includes("Q1") && ids.includes("Q2"));
  assert.ok(decisoes.length >= 100, `só ${decisoes.length} linhas`);
});

test("tabela de marcos tem M0a, M2, M3 e a decisão dos 30 dias, com métrica principal única", () => {
  const marcos = linhasDaTabela(CABECALHO_MARCOS);
  assert.deepEqual(
    marcos.map((c) => c[0]),
    ["M0a", "M2", "M3", "Decisão dos 30 dias"],
  );
  for (const c of marcos) {
    assert.equal(c.length, 6);
    for (const cel of c) assert.ok(cel.length > 0, `célula vazia em ${c[0]}`);
    assert.ok(!c[2].includes(";"), `mais de uma métrica principal em ${c[0]}`);
  }
});

test("sem travessão (U+2014)", () => {
  assert.ok(!texto.includes("\u2014"));
});
