import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { OTHER_ENV } from "./flags.js";

test("estrutura da IA fica documentada e desligada até implementação e cobertura LGPD", () => {
  const schema = readFileSync("prisma/schema.prisma", "utf8");
  // No build do Docker só existe backend/: sem ../docs, a parte da política pula.
  const politica = existsSync("../docs/POLITICA_GUARDA.md") ? readFileSync("../docs/POLITICA_GUARDA.md", "utf8") : null;
  const cobertura = readFileSync("src/modules/crm/privacy.cobertura.db.test.ts", "utf8");
  for (const nome of ["ai_suggestions", "ai_usage"]) {
    assert.ok(schema.includes(`@@map("${nome}")`));
    if (politica !== null) assert.ok(politica.includes(nome));
    assert.ok(cobertura.includes(`${nome}:`));
  }
  assert.ok(OTHER_ENV.AI_SUGGESTIONS_ENABLED);
});
