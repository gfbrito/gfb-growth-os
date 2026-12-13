// Confere os scripts de teste do package.json: npm test é puro e test:db junta os testes de banco.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
const { test: puro, "test:db": db } = pkg.scripts as Record<string, string>;

test("npm test exclui testes de banco e conversion.test.ts", () => {
  assert.match(puro, /^NODE_ENV=test /);
  assert.match(puro, /! -name conversion\.test\.ts/);
  assert.match(puro, /! -name '\*\.db\.test\.ts'/);
  assert.doesNotMatch(puro, /ALLOW_DB_TESTS/);
});

test("test:db roda os dois grupos, em série, com ALLOW_DB_TESTS=1", () => {
  assert.match(db, /^NODE_ENV=test /);
  assert.match(db, /ALLOW_DB_TESTS=1/);
  assert.match(db, /--test-concurrency=1/);
  assert.match(db, /find src -name '\*\.db\.test\.ts'/);
  assert.match(db, /src\/modules\/conversions\/conversion\.test\.ts/);
});
