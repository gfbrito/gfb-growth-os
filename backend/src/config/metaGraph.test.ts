import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve, relative, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// No build do Docker só existe backend/ (sem a raiz do repositório): o teste pula.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
test("versões literais da Graph ficam apenas no padrão central", { skip: !existsSync(resolve(root, "backend/src")) }, () => {
  const violations: string[] = [];
  function scan(dir: string): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = resolve(dir, entry.name);
      if (entry.isDirectory()) {
        if (!/^(?:test-fixtures|fixtures|node_modules|__tests__)$/.test(entry.name)) scan(path);
      } else if (entry.isFile() && !/\.(?:test|spec)\.[^.]+$/.test(entry.name) && path !== resolve(root, "backend/src/config/metaGraph.ts")) {
        readFileSync(path, "utf8").split("\n").forEach((line, i) => {
          if (/\bv\d{2,}\.\d+\b/.test(line)) violations.push(`${relative(root, path)}:${i + 1}`);
        });
      }
    }
  }
  scan(resolve(root, "backend/src"));
  if (existsSync(resolve(root, "scripts"))) scan(resolve(root, "scripts"));
  assert.deepEqual(violations, [], `Versões literais fora da constante: ${violations.join(", ")}`);
});
