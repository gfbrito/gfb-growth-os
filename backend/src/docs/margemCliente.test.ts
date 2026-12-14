/**
 * Confere a forma de docs/MARGEM_POR_CLIENTE.md: aviso PROVISÓRIO, seções, colunas, decisões, sem valor em reais.
 *   cd backend && node --import tsx --test src/docs/margemCliente.test.ts
 */
import { test as nodeTest } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const aqui = path.dirname(fileURLToPath(import.meta.url));
const raiz = path.resolve(aqui, "../../..");
// O pacote do Docker leva só backend/; lá docs/ não existe e estes testes pulam.
const semDocs = !fs.existsSync(path.join(raiz, "docs"));
const test = (nome: string, fn: () => void) =>
  nodeTest(nome, { skip: semDocs && "docs/ fora do pacote do backend" }, fn);
const arquivo = path.join(raiz, "docs/MARGEM_POR_CLIENTE.md");
// Com docs/ presente e o arquivo ausente, o texto fica vazio e os testes falham.
const texto = !semDocs && fs.existsSync(arquivo) ? fs.readFileSync(arquivo, "utf8") : "";
const linhas = texto.split("\n");

test("primeira linha depois do título é o aviso PROVISÓRIO", () => {
  const i = linhas.findIndex((l) => l.startsWith("# "));
  assert.equal(i, 0);
  const prox = linhas.slice(i + 1).find((l) => l.trim() !== "");
  assert.equal(prox, "PROVISÓRIO: rascunho para o dono revisar; nenhum valor aqui foi medido.");
});

test("tem as sete seções", () => {
  for (const t of [
    "## Colunas da página",
    "## De onde vem cada número",
    "## Regras",
    "## Teto de clientes",
    "## Ponto de equilíbrio e opção 0",
    "## Decisões provisórias",
    "## O que falta",
  ]) assert.ok(linhas.includes(t), `falta a seção: ${t}`);
});

test("as colunas obrigatórias estão na tabela e o cabeçalho CSV está listado", () => {
  for (const c of [
    "cliente", "mês", "preço cobrado", "custo Meta", "custo IA", "horas de montagem",
    "horas de suporte", "margem", "automações ativas", "Directs no mês",
    "mensagens WhatsApp por categoria", "renovou no mês",
  ]) assert.ok(texto.includes(`| ${c} |`), `falta a coluna: ${c}`);
  assert.ok(linhas.includes(
    "cliente,mes,preco_cobrado,custo_meta,custo_ia,horas_montagem,horas_suporte,margem,automacoes_ativas,directs_no_mes,mensagens_whatsapp_por_categoria,renovou_no_mes",
  ));
});

test("cita as decisões D78, D80b, D96 e D98", () => {
  for (const d of ["D78", "D80b", "D96", "D98"]) assert.ok(texto.includes(d), `falta ${d}`);
});

test("nenhum valor em reais", () => {
  assert.ok(!/R\$\s*\d/.test(texto));
});

test("cada caminho citado entre crases existe no repositório", () => {
  const caminhos = new Set<string>();
  for (const m of texto.matchAll(/`([^`\s]+)`/g)) {
    const t = m[1].replace(/:\d+(-\d+)?$/, "");
    if (t.includes("/") && /\.(ts|tsx|md|prisma|sh)$/.test(t)) caminhos.add(t);
  }
  assert.ok(caminhos.size >= 3, `poucos caminhos citados: ${caminhos.size}`);
  for (const c of caminhos) assert.ok(fs.existsSync(path.join(raiz, c)), `caminho não existe: ${c}`);
});

test("sem travessão (U+2014)", () => {
  assert.ok(!texto.includes("—"));
});
