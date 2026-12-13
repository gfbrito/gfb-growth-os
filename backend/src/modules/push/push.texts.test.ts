/**
 * Texto de push de sistema não leva emoji.
 *   cd backend && node --import tsx --test src/modules/push/push.texts.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2190}-\u{21FF}\u{2300}-\u{23FF}\u{2460}-\u{27BF}\u{2900}-\u{297F}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}]/u;
const ARQUIVOS = ["push.routes.ts", "push.events.ts"];

function semComentario(linha: string): string {
  return linha.replace(/\/\/.*$/, "").replace(/\/\*.*?\*\//g, "");
}

test("push.routes.ts e push.events.ts não têm emoji em texto", () => {
  const achados: string[] = [];
  for (const arq of ARQUIVOS) {
    const linhas = readFileSync(new URL(`./${arq}`, import.meta.url), "utf8").split("\n");
    let emBloco = false;
    linhas.forEach((l, i) => {
      if (emBloco) { if (l.includes("*/")) emBloco = false; return; }
      if (/^\s*\/\*/.test(l) && !l.includes("*/")) { emBloco = true; return; }
      if (EMOJI.test(semComentario(l))) achados.push(`${arq}:${i + 1}: ${l.trim()}`);
    });
  }
  assert.deepEqual(achados, []);
});

test("o detector pega os emojis da ficha", () => {
  assert.ok(EMOJI.test("Notificações ativadas ✅"));
  assert.ok(EMOJI.test("⚠️ conta"));
  assert.ok(!EMOJI.test("Notificações ativadas: ação"));
});
