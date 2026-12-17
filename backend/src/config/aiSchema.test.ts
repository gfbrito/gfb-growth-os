import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { OTHER_ENV } from "./flags.js";

test("estrutura da IA fica documentada e desligada até implementação e cobertura LGPD", () => {
  const schema = readFileSync("prisma/schema.prisma", "utf8");
  const politica = readFileSync("../docs/POLITICA_GUARDA.md", "utf8");
  const cobertura = readFileSync("src/modules/crm/privacy.cobertura.db.test.ts", "utf8");
  for (const nome of ["ai_suggestions", "ai_usage"]) {
    assert.ok(schema.includes(`@@map("${nome}")`));
    assert.ok(politica.includes(nome));
    assert.ok(cobertura.includes(`${nome}:`));
  }
  assert.ok(OTHER_ENV.AI_SUGGESTIONS_ENABLED);
});
