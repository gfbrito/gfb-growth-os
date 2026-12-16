/**
 * Textos de motivo e de alerta sem travessão e sem emoji (0.13a-2).
 *   cd backend && node --import tsx --test src/modules/whatsapp/reasonText.test.ts
 *
 * Reprova U+2014 em texto (fora de comentário) e U+2013 com espaço dos dois lados entre palavras.
 * U+2013 entre dois números (08h–21h) fica liberado.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const MODULES = join(dirname(fileURLToPath(import.meta.url)), "..");
const FILES = [
  "whatsapp/sendGate.ts", "whatsapp/outbox.executor.ts", "whatsapp/utilityTemplateOutbox.ts", "whatsapp/whatsapp.controller.ts",
  "crm/broadcast.audience.ts", "launches/launch.executor.ts", "notifications/leadNotify.ts",
  "notifications/leadNotify.admin.routes.ts", "ops/alertOps.ts",
  "whatsapp/sendGate.test.ts", "whatsapp/notSentReason.test.ts", "whatsapp/outbox.executor.test.ts",
  "whatsapp/utilityTemplateOutbox.test.ts",
  "whatsapp/tickContext.test.ts", "launches/launch.executor.test.ts", "notifications/leadNotify.test.ts",
  "crm/broadcast.test.ts", "whatsapp/whatsapp.controller.test.ts",
];
const EM = "—";
const EN_SPACED = /\p{L} – \p{L}/u;
// Formato do aviso de WhatsApp (leadNotify.ts:183) é da 0.37, fora desta tarefa.
const EXEMPT = "NOVO LEAD " + EM;

// Varredor de um passo: tira comentários e mantém o conteúdo de strings (aspas e crase).
function codeLines(src: string): Array<[number, string]> {
  const out: Array<[number, string]> = [];
  let block = false;
  let quote = "";
  src.split("\n").forEach((raw, i) => {
    let line = "";
    if (quote !== "`") quote = "";
    for (let k = 0; k < raw.length; k++) {
      const c = raw[k];
      const two = raw.slice(k, k + 2);
      if (block) {
        if (two === "*/") { block = false; k++; }
        continue;
      }
      if (quote) {
        line += c;
        if (c === "\\") { line += raw[k + 1] ?? ""; k++; }
        else if (c === quote) quote = "";
        continue;
      }
      if (two === "//") break;
      if (two === "/*") { block = true; k++; continue; }
      if (c === '"' || c === "'" || c === "`") quote = c;
      line += c;
    }
    out.push([i + 1, line]);
  });
  return out;
}

test("sem travessão nem hífen longo solto em texto de sistema", () => {
  const found: string[] = [];
  for (const f of FILES) {
    if (!existsSync(join(MODULES, f))) continue; // arquivo de outra tarefa ainda fora do main
    for (const [n, line] of codeLines(readFileSync(join(MODULES, f), "utf8"))) {
      if (line.includes(EXEMPT)) continue;
      if (line.includes(EM) || EN_SPACED.test(line)) found.push(`${f}:${n}: ${line.trim()}`);
    }
  }
  assert.deepEqual(found, [], `travessão em texto:\n${found.join("\n")}`);
});

test("alerta de operação e teste do aviso saem sem emoji", () => {
  const alert = readFileSync(join(MODULES, "ops/alertOps.ts"), "utf8");
  assert.ok(alert.includes("`${subject}\\n\\n${text}`"));
  assert.ok(!/[⚠✅]/u.test(alert));
  const routes = readFileSync(join(MODULES, "notifications/leadNotify.admin.routes.ts"), "utf8");
  assert.ok(routes.includes('"Teste do aviso de novo lead. GFB Growth OS"'));
});

test("o varredor acha travessão e ignora U+2013 entre números", () => {
  assert.equal(codeLines(`const a = "x ${EM} y";`).some(([, l]) => l.includes(EM)), true);
  assert.equal(EN_SPACED.test("janela 08h–21h"), false);
  assert.equal(EN_SPACED.test("sim – não"), true);
  assert.equal(codeLines(`// a ${EM} b`).some(([, l]) => l.includes(EM)), false);
  // '/*' e ' //' dentro de string não abrem comentário.
  const probe = codeLines(`const u = "//***@";\nconst t = "x ${EM} y";`);
  assert.equal(probe[1][1].includes(EM), true);
  assert.equal(codeLines(`const t = "a // b ${EM} c";`)[0][1].includes(EM), true);
  assert.equal(codeLines(`/* a\n ${EM} b */ const x = 1;`).some(([, l]) => l.includes(EM)), false);
});
