/**
 * 6.6/1 (R2): benchmark com relógio da máscara de dado pessoal. FORA do `npm test` (o nome não termina em .test.ts):
 * tempo de parede varia com a carga da máquina e não serve de portão. Rodar à mão, com a máquina calma:
 *   cd backend && npm run test:perf
 * Critério: 50 mil caracteres sem espaço e o caso da revisão (20 mil) abaixo de 200 ms; as demais formas abaixo de 1 s
 * em 48 mil caracteres e com 4x o texto custando menos de 10x o tempo (antes da correção, 20 mil letras levavam ~5 s).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { maskFreeText } from "./context.js";

const medir = (t: string) => {
  maskFreeText(t.slice(0, 1000)); // aquecimento
  let melhor = Infinity;
  for (let r = 0; r < 5; r++) {
    const ini = process.hrtime.bigint();
    maskFreeText(t, ["Souzalima"]);
    melhor = Math.min(melhor, Number(process.hrtime.bigint() - ini) / 1e6);
  }
  return melhor;
};

test("máscara: tempo dos casos longos", () => {
  const linhas: string[] = [];
  for (const [nome, t] of [["50 mil letras sem espaço", "a".repeat(50_000)], ["caso da revisão (20 mil)", "a".repeat(20_000)]] as const) {
    const ms = medir(t);
    linhas.push(`${nome}: ${ms.toFixed(1)} ms`);
    assert.ok(ms < 200, `${nome}: ${ms.toFixed(0)} ms`);
  }
  const formas: Array<[string, (n: number) => string]> = [
    ["a.a.a", (n) => "a.".repeat(n / 2)],
    ["a . a . a", (n) => "a . ".repeat(n / 4)],
    ["espaços e uma letra", (n) => `${" ".repeat(n - 1)}a`],
    ["palavras curtas", (n) => "ana at ".repeat(Math.floor(n / 7))],
    ["arroba sem domínio", (n) => `x@${"b".repeat(n - 2)}`],
    ["dígitos com letra", (n) => "1234567x".repeat(n / 8)],
    ["sinais sem @", (n) => "a_b-c+d%".repeat(n / 8)],
  ];
  for (const [nome, gerar] of formas) {
    // Amostras intercaladas: pequeno, grande, pequeno, grande...
    let p = Infinity; let g = Infinity;
    for (let r = 0; r < 3; r++) { p = Math.min(p, medir(gerar(12_000))); g = Math.min(g, medir(gerar(48_000))); }
    linhas.push(`${nome}: 12 mil ${p.toFixed(1)} ms, 48 mil ${g.toFixed(1)} ms`);
    assert.ok(g < 1000, `${nome}: ${g.toFixed(0)} ms em 48 mil`);
    assert.ok(g / Math.max(p, 1) < 10, `${nome}: ${p.toFixed(1)} -> ${g.toFixed(1)} ms`);
  }
  console.log(linhas.join("\n"));
});
