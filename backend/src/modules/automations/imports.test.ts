/**
 * Guarda: o motor não importa canal nem lê o relógio.
 *   cd backend && node --import tsx --test src/modules/automations/imports.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const dir = fileURLToPath(new URL(".", import.meta.url));
const arquivos = readdirSync(dir).filter((f) => f.endsWith(".ts"));
const PROIBIDOS = [/instagram/, /whatsapp/, /organic/, /traffic/, /notifications/, /prisma/, /channels/];

function importsDe(codigo: string): string[] {
  const re = /(?:import|export)\s[^'"]*?from\s*["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']\s*\)|import\s*["']([^"']+)["']/g;
  return [...codigo.matchAll(re)].map((m) => m[1] ?? m[2] ?? m[3] ?? "");
}

function violacoes(codigo: string): string[] {
  const erros = importsDe(codigo).filter((i) => PROIBIDOS.some((p) => p.test(i))).map((i) => `import ${i}`);
  if (/\bgraphPost\b/.test(codigo)) erros.push("graphPost");
  return erros;
}

function leRelogio(codigo: string): boolean {
  return /Date\.now\s*\(/.test(codigo) || /new Date\s*\(\s*\)/.test(codigo);
}

test("a guarda pega import proibido e relógio (mutação)", () => {
  assert.deepEqual(violacoes(`import { x } from "../instagram/match.js";`), ["import ../instagram/match.js"]);
  assert.deepEqual(violacoes(`const m = await import("../whatsapp/x.js");`), ["import ../whatsapp/x.js"]);
  assert.deepEqual(violacoes(`import { graphPost } from "../organic/organic.graph.js";`), [
    "import ../organic/organic.graph.js",
    "graphPost",
  ]);
  assert.deepEqual(violacoes(`import "../notifications/push.js";`), ["import ../notifications/push.js"]);
  assert.equal(leRelogio("const t = Date.now();"), true);
  assert.equal(leRelogio("const t = new Date();"), true);
  assert.equal(leRelogio("const t = new Date(x);"), false);
});

test("nenhum arquivo de automations/ importa módulo proibido", () => {
  assert.ok(arquivos.includes("engine.ts"));
  for (const f of arquivos.filter((f) => f !== "imports.test.ts")) {
    assert.deepEqual(violacoes(readFileSync(dir + f, "utf8")), [], f);
  }
});

test("a lógica não lê o relógio (sem Date.now() nem new Date() vazio)", () => {
  for (const f of arquivos.filter((f) => !f.endsWith(".test.ts"))) {
    assert.equal(leRelogio(readFileSync(dir + f, "utf8")), false, f);
  }
});
