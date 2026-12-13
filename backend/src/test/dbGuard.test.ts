import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "./dbGuard.js";

test("aceita a URL do CI", () => {
  assert.doesNotThrow(() => assertTestDatabase("postgresql://ci:ci@localhost:5432/growthos_test"));
  assert.doesNotThrow(() => assertTestDatabase("postgresql://ci:ci@127.0.0.1:5432/growthos_test?schema=public"));
  assert.doesNotThrow(() => assertTestDatabase("postgresql://ci:ci@postgres:5432/growthos_test"));
});

test("recusa banco sem _test no fim", () => {
  assert.throws(() => assertTestDatabase("postgresql://x:y@localhost:5432/growthos"), /não termina em _test/);
  assert.throws(() => assertTestDatabase("postgresql://x:y@localhost:5432/growthos_test_prod"), /não termina em _test/);
});

test("recusa host de fora", () => {
  assert.throws(() => assertTestDatabase("postgresql://x:y@db.exemplo.com:5432/growthos_test"), /não é local nem de CI/);
  assert.throws(() => assertTestDatabase("postgresql://x:y@localhost.exemplo.com:5432/growthos_test"), /não é local nem de CI/);
});

test("recusa URL vazia ou quebrada", () => {
  assert.throws(() => assertTestDatabase(""), /vazia/);
  assert.throws(() => assertTestDatabase(undefined), /vazia/);
  assert.throws(() => assertTestDatabase("isto nao e url"), /inválida/);
});
