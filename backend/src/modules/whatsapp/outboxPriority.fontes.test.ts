import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

test("toda criação na fila inclui os dados de prioridade", () => {
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? files(join(dir, entry.name)) : entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [join(dir, entry.name)] : []);
  let count = 0;
  for (const file of files("src")) {
    if (file === join("src", "test", "factory.ts")) continue;
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(/whatsAppOutbox\.(?:create|createMany|upsert)\s*\(/g)) {
      let depth = 1, end = match.index! + match[0].length;
      for (; end < text.length && depth; end++) {
        if (text[end] === "(") depth++;
        if (text[end] === ")") depth--;
      }
      const call = text.slice(match.index, end);
      assert.match(call, /data\s*:/, file);
      assert.match(call, /outboxPriorityData\s*\(/, file);
      count++;
    }
  }
  assert.equal(count, 7); // 6.8/2: resposta da IA aprovada (whatsappReply.store.ts)
});
