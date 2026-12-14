/**
 * Confere a forma de docs/ADENDO_WHATSAPP_MOTOR.md (4.0): linha PROVISÓRIO, dez seções, D29 a D33,
 * mapa de falhas, caminhos que existem, FATO (alguns conferidos na linha) e sem travessão.
 *   cd backend && node --import tsx --test src/docs/adendoWhatsapp.test.ts
 */
import { test as nodeTest } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const aqui = path.dirname(fileURLToPath(import.meta.url));
const raiz = path.resolve(aqui, "../../..");
const ARQ = "docs/ADENDO_WHATSAPP_MOTOR.md";
// O pacote do Docker leva só backend/; lá docs/ não existe e estes testes pulam.
const semDocs = !fs.existsSync(path.join(raiz, "docs"));
const test = (nome: string, fn: () => void) =>
  nodeTest(nome, { skip: semDocs && "docs/ fora do pacote do backend" }, fn);
const ler = () => fs.readFileSync(path.join(raiz, ARQ), "utf8");

const SECOES = [
  "## O que este adendo acrescenta à IG.0",
  "## Gatilhos",
  "## Passos",
  "## Condições",
  "## Paradas e limites",
  "## Janela e modelo no número oficial",
  "## Estados da execução",
  "## Mapa de falhas",
  "## 4A e 4B",
  "## Decisões provisórias",
];

/** Corpo de uma seção "## ", até a próxima. */
function secao(texto: string, titulo: string): string {
  const linhas = texto.split("\n");
  const i = linhas.indexOf(titulo);
  if (i < 0) return "";
  const fim = linhas.findIndex((l, j) => j > i && l.startsWith("## "));
  return linhas.slice(i + 1, fim < 0 ? undefined : fim).join("\n");
}

test("o documento existe", () => {
  assert.ok(fs.existsSync(path.join(raiz, ARQ)), `falta ${ARQ}`);
});

test("primeira linha depois do título é a marca PROVISÓRIO", () => {
  const linhas = ler().split("\n").filter((l) => l.trim() !== "");
  assert.ok(linhas[0].startsWith("# "), "a primeira linha deve ser o título");
  assert.equal(
    linhas[1],
    "PROVISÓRIO: rascunho para o dono aprovar antes de qualquer migração da Fase 4 (L1187).",
  );
});

test("tem as dez seções, nesta ordem", () => {
  const linhas = ler().split("\n");
  const pos = SECOES.map((s) => linhas.indexOf(s));
  for (const [i, s] of SECOES.entries()) assert.ok(pos[i] >= 0, `falta a seção: ${s}`);
  for (let i = 1; i < pos.length; i++) assert.ok(pos[i] > pos[i - 1], `fora de ordem: ${SECOES[i]}`);
});

test("D29 a D33 aparecem, e cada uma tem bloco na seção de decisões", () => {
  const texto = ler();
  const dec = secao(texto, "## Decisões provisórias");
  for (const d of ["D29", "D30", "D31", "D32", "D33"]) {
    assert.ok(texto.includes(d), `falta ${d}`);
    assert.ok(dec.includes(`### ${d}`), `falta o bloco ### ${d}`);
    const bloco = dec.split(`### ${d}`)[1].split("\n### ")[0];
    for (const campo of ["Pergunta:", "Opção provisória:", "Motivo:", "Se o dono escolher a outra:"]) {
      assert.ok(bloco.includes(campo), `${d} sem "${campo}"`);
    }
  }
});

test("gatilhos, passos e condições dizem a tarefa que constrói", () => {
  const texto = ler();
  const tarefa = /\b(4\.(3|4|7|8|9|10|11)|IG\.(3|7|8|9))\b/;
  for (const s of ["## Gatilhos", "## Passos", "## Condições"]) {
    const linhas = secao(texto, s).split("\n").filter((l) => l.startsWith("| ") && !l.startsWith("| ---"));
    assert.ok(linhas.length >= 3, `${s}: tabela curta`);
    for (const l of linhas.slice(1)) assert.match(l, tarefa, `${s}: linha sem tarefa: ${l}`);
  }
});

test("mapa de falhas tem o cabeçalho e as nove falhas pedidas", () => {
  const mapa = secao(ler(), "## Mapa de falhas");
  assert.ok(mapa.includes("| Falha | O que o motor faz | O que a tela mostra (rótulo, sem texto final) |"));
  for (const f of [
    "Chip desconectado",
    "Chip em quarentena",
    "Número recusado",
    "Janela fechada sem modelo",
    "Teto do lead atingido",
    "Teto do fluxo atingido",
    "Lead pediu para sair",
    "Lead comprou",
    "Reinício no meio do passo",
  ]) {
    assert.ok(mapa.includes(`| ${f}`), `falta a linha: ${f}`);
  }
});

test("cada caminho citado entre crases existe no repositório", () => {
  const caminhos = new Set<string>();
  for (const m of ler().matchAll(/`([^`\s]+)`/g)) {
    const t = m[1].replace(/:\d+(-\d+)?(,\s*\d+)*$/, "");
    if (t.includes("/") && /\.(ts|tsx|md|prisma|sh)$/.test(t) && !t.startsWith("/")) caminhos.add(t);
  }
  assert.ok(caminhos.size >= 10, `poucos caminhos citados: ${caminhos.size}`);
  for (const c of caminhos) assert.ok(fs.existsSync(path.join(raiz, c)), `caminho não existe: ${c}`);
});

test("marca FATO, PROPOSTA e INFERÊNCIA; sem travessão (U+2014)", () => {
  const texto = ler();
  for (const m of ["FATO", "PROPOSTA", "INFERÊNCIA"]) assert.ok(texto.includes(m), `falta ${m}`);
  assert.ok(!texto.includes("—"), "tem travessão");
});
