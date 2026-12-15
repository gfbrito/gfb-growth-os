/**
 * Confere docs/MODELOS_MESTRE.md: formato que a Meta pede para os modelos do número mestre.
 *   cd backend && node --import tsx --test src/docs/modelosMestre.test.ts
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
const test = (nome: string, fn: () => void) => nodeTest(nome, { skip: semDocs && "docs/ fora do pacote do backend" }, fn);
const arquivo = path.join(raiz, "docs/MODELOS_MESTRE.md");
const texto = !semDocs && fs.existsSync(arquivo) ? fs.readFileSync(arquivo, "utf8") : "";

const CAMPOS = ["nome", "categoria", "idioma", "quem recebe", "quando sai", "corpo", "variáveis", "rodapé", "situação"];
const VENDA = /promoção|promocao|oferta|desconto|compre|grátis|gratis/i;

type Modelo = { nome: string; campos: Record<string, string>; ordem: string[]; corpo: string; vars: { v: string; exemplo: string }[] };

function parse(doc: string): Modelo[] {
  return doc.split(/^## Modelo: /m).slice(1).map((sec) => {
    const campos: Record<string, string> = {};
    const ordem: string[] = [];
    for (const m of sec.matchAll(/^- ([^:\n]+): ?(.*)$/gm)) {
      ordem.push(m[1]);
      campos[m[1]] = m[2].trim().replace(/^`(.*)`$/, "$1");
    }
    const corpo = /^- corpo:.*\n+```[^\n]*\n([\s\S]*?)\n```/m.exec(sec)?.[1] ?? "";
    // Células separadas por | sem barra antes; um pipe escapado no exemplo vale "|".
    const vars = sec.split("\n").filter((l) => /^\|\s*\{\{\d+\}\}/.test(l)).map((l) => {
      const c = l.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((x) => x.trim());
      return { v: c[0], exemplo: (c[2] ?? "").replace(/\\\|/g, "|") };
    });
    return { nome: campos.nome ?? "", campos, ordem, corpo, vars };
  });
}
const modelos = parse(texto);
const rodape = (m: Modelo) => m.campos["rodapé"] ?? "";

test("os três modelos existem", () => {
  assert.ok(texto, "docs/MODELOS_MESTRE.md não existe");
  const nomes = modelos.map((m) => m.nome);
  for (const n of ["aviso_lead_novo", "relatorio_mensal_pronto", "aviso_teste"]) assert.ok(nomes.includes(n), `falta o modelo ${n}`);
});

test("campos na ordem, categoria, idioma, nome e situação", () => {
  const vistos = new Set<string>();
  for (const m of modelos) {
    assert.deepEqual(m.ordem, CAMPOS, `${m.nome}: campos fora de ordem`);
    assert.equal(m.campos["categoria"], "UTILITY", m.nome);
    assert.equal(m.campos["idioma"], "pt_BR", m.nome);
    assert.match(m.nome, /^[a-z0-9_]{1,512}$/, m.nome);
    assert.ok(!vistos.has(m.nome), `nome repetido: ${m.nome}`);
    vistos.add(m.nome);
    assert.equal(m.campos["situação"], "proposto", m.nome);
  }
});

test("corpo: tamanho, variáveis em sequência, tabela e bordas", () => {
  for (const m of modelos) {
    assert.ok(m.corpo.length > 0, `${m.nome}: corpo vazio`);
    assert.ok(m.corpo.length <= 1024, `${m.nome}: corpo com ${m.corpo.length} caracteres`);
    const nums = [...m.corpo.matchAll(/\{\{(\d+)\}\}/g)].map((x) => Number(x[1]));
    assert.deepEqual(nums, nums.map((_, i) => i + 1), `${m.nome}: variáveis fora de sequência ou repetidas`);
    assert.deepEqual(m.vars.map((x) => x.v), nums.map((n) => `{{${n}}}`), `${m.nome}: tabela não bate com o corpo`);
    for (const x of m.vars) assert.ok(x.exemplo, `${m.nome}: ${x.v} sem exemplo`);
    assert.doesNotMatch(m.corpo.trim(), /^\{\{\d+\}\}/, `${m.nome}: corpo começa com variável`);
    assert.doesNotMatch(m.corpo.trim(), /\{\{\d+\}\}$/, `${m.nome}: corpo termina com variável`);
  }
});

test("rodapé: até 60 caracteres e sem variável", () => {
  for (const m of modelos) {
    assert.ok(rodape(m).length > 0 && rodape(m).length <= 60, `${m.nome}: rodapé com ${rodape(m).length} caracteres`);
    assert.doesNotMatch(rodape(m), /\{\{/, m.nome);
  }
});

test("exemplos: sem quebra de linha, dados inventados e telefone com final 0000", () => {
  for (const m of modelos) {
    for (const x of m.vars) {
      assert.doesNotMatch(x.exemplo, /[\n\r\t]/, `${m.nome}: ${x.v}`);
      // Telefone com 9 ou mais dígitos, com espaço, parênteses, hífen ou ponto entre eles.
      for (const f of x.exemplo.match(/\d[\d().\s-]*\d/g) ?? []) {
        const d = f.replace(/\D/g, "");
        if (d.length >= 9) assert.match(d, /0000$/, `${m.nome}: ${x.v} tem telefone que não termina em 0000`);
      }
    }
  }
});

test("estilo: sem travessão, emoji, linha decorativa nem palavra de venda", () => {
  assert.doesNotMatch(texto, /[–—]/, "travessão no documento");
  for (const m of modelos) {
    const visivel = `${m.corpo}\n${rodape(m)}\n${m.vars.map((x) => x.exemplo).join("\n")}`;
    assert.doesNotMatch(visivel, /\p{Extended_Pictographic}/u, `${m.nome}: emoji`);
    assert.doesNotMatch(visivel, /━|---|\*\*\*/, `${m.nome}: linha decorativa`);
    assert.doesNotMatch(`${m.corpo}\n${rodape(m)}`, VENDA, `${m.nome}: palavra de venda`);
  }
});
