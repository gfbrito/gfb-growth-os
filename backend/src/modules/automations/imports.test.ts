/**
 * Guarda: o motor só importa o que está na lista (L384 (a)) e não lê o relógio.
 *   cd backend && node --import tsx --test src/modules/automations/imports.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const dir = fileURLToPath(new URL(".", import.meta.url));
const arquivos = readdirSync(dir).filter((f) => f.endsWith(".ts"));
const PROIBIDOS = [/instagram/, /whatsapp/, /organic/, /traffic/, /notifications/, /prisma/];
/** Caminhos vistos de automations/. Teste também pode importar ../../test/. */
const PERMITIDOS = [
  /^node:/,
  /^\.\/[^/]+$/,
  /^\.\.\/\.\.\/services\/db\.js$/,
  /^\.\.\/\.\.\/utils\//,
  /^\.\.\/\.\.\/config\/env\.js$/,
  /^\.\.\/ops\/heartbeat\.js$/,
  /^\.\.\/channels\/sendAllowed\.js$/,
  /^\.\.\/governance\//,
];
const PERMITIDOS_TESTE = [/^\.\.\/\.\.\/test\//];

type Import = { de: string; soTipo: boolean };

function importsDe(codigo: string): Import[] {
  const re = /(import|export)(\s+type)?\s[^'"]*?from\s*["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']\s*\)|import\s*["']([^"']+)["']/g;
  return [...codigo.matchAll(re)].map((m) => ({ de: m[3] ?? m[4] ?? m[5] ?? "", soTipo: Boolean(m[2]) }));
}

function violacoes(codigo: string, teste = false): string[] {
  const erros: string[] = [];
  for (const { de, soTipo } of importsDe(codigo)) {
    const proibido = PROIBIDOS.some((p) => p.test(de));
    // De channels/ só sendAllowed ou import de tipo.
    const tipoDeCanal = soTipo && /^\.\.\/channels\//.test(de);
    const permitido = tipoDeCanal || PERMITIDOS.some((p) => p.test(de)) || (teste && PERMITIDOS_TESTE.some((p) => p.test(de)));
    if (proibido || !permitido) erros.push(`import ${de}`);
  }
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
  assert.deepEqual(violacoes(`import { Prisma } from "@prisma/client";`), ["import @prisma/client"]);
  assert.deepEqual(violacoes(`import { runInboundCycleOnce } from "../channels/inbound.cycle.js";`), ["import ../channels/inbound.cycle.js"]);
  assert.deepEqual(violacoes(`import { x } from "../traffic/x.js";`), ["import ../traffic/x.js"]);
  assert.deepEqual(violacoes(`import { x } from "../crm/x.js";`), ["import ../crm/x.js"]);
  assert.deepEqual(violacoes(`import { novaFabrica } from "../../test/factory.js";`), ["import ../../test/factory.js"]);
  assert.equal(leRelogio("const t = Date.now();"), true);
  assert.equal(leRelogio("const t = new Date();"), true);
  assert.equal(leRelogio("const t = new Date(x);"), false);
});

test("a lista deixa passar o que a L384 (a) permite", () => {
  const ok = [
    `import { sendAllowed } from "../channels/sendAllowed.js";`,
    `import type { InboundItem } from "../channels/inbound.cycle.js";`,
    `import { prisma } from "../../services/db.js";`,
    `import { logger } from "../../utils/logger.js";`,
    `import { env } from "../../config/env.js";`,
    `import { beat } from "../ops/heartbeat.js";`,
    `import { x } from "../governance/events.js";`,
    `import { decideNext } from "./engine.js";`,
    `import { randomUUID } from "node:crypto";`,
  ];
  for (const c of ok) assert.deepEqual(violacoes(c), [], c);
  assert.deepEqual(violacoes(`import { novaFabrica } from "../../test/factory.js";`, true), []);
});

test("nenhum arquivo de automations/ importa fora da lista", () => {
  assert.ok(arquivos.includes("engine.ts"));
  for (const f of arquivos.filter((f) => f !== "imports.test.ts")) {
    assert.deepEqual(violacoes(readFileSync(dir + f, "utf8"), f.endsWith(".test.ts")), [], f);
  }
});

test("a lógica não lê o relógio (sem Date.now() nem new Date() vazio)", () => {
  for (const f of arquivos.filter((f) => !f.endsWith(".test.ts"))) {
    assert.equal(leRelogio(readFileSync(dir + f, "utf8")), false, f);
  }
});
