/** O LeadRadar saiu do backend: nenhum .ts em src pode citá-lo. */
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const self = fileURLToPath(import.meta.url);
const srcDir = resolve(self, "../../..");

function listTs(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return listTs(p);
    return p.endsWith(".ts") && p !== self ? [p] : [];
  });
}

test("nenhum arquivo .ts de src cita leadradar", () => {
  const achados: string[] = [];
  for (const file of listTs(srcDir)) {
    readFileSync(file, "utf8").split("\n").forEach((line, i) => {
      if (/leadradar/i.test(line)) achados.push(`${file.slice(srcDir.length + 1)}:${i + 1}`);
    });
  }
  assert.deepEqual(achados, []);
});
