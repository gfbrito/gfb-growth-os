import { test } from "node:test";
import assert from "node:assert/strict";
import { poolUrl } from "./dbPool.js";

const opts = { connectionLimit: 5, poolTimeout: 20 };

test("sem valores devolve a mesma URL", () => {
  const u = "postgresql://u:p@h:5432/db?schema=public";
  assert.equal(poolUrl(u), u);
  assert.equal(poolUrl(u, {}), u);
});

test("URL sem consulta ganha os dois parametros", () => {
  assert.equal(poolUrl("postgresql://u:p@h:5432/db", opts), "postgresql://u:p@h:5432/db?connection_limit=5&pool_timeout=20");
});

test("URL com schema mantem e acrescenta com &", () => {
  assert.equal(
    poolUrl("postgresql://u:p@h:5432/db?schema=public", opts),
    "postgresql://u:p@h:5432/db?schema=public&connection_limit=5&pool_timeout=20",
  );
});

test("parametro que ja esta na URL ganha", () => {
  assert.equal(
    poolUrl("postgresql://u:p@h/db?connection_limit=9", opts),
    "postgresql://u:p@h/db?connection_limit=9&pool_timeout=20",
  );
});

test("senha codificada continua igual", () => {
  assert.equal(poolUrl("postgresql://u:p%40ss@h/db?sslmode=require", { connectionLimit: 3 }), "postgresql://u:p%40ss@h/db?sslmode=require&connection_limit=3");
});
