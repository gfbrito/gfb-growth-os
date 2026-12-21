/** Prova: o guarda de _system devolve uma linha falsa intacta (valor e updated_at), mesmo com o script de rotação rodando no meio. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import { assertTestDatabase } from "./dbGuard.js";
import { guardarSistema, restaurarSistema } from "./sistemaGuard.js";

const skip = process.env.ALLOW_DB_TESTS === "1" ? false : "sem ALLOW_DB_TESTS=1";
const BACKEND = fileURLToPath(new URL("../..", import.meta.url));
const SCRIPT = fileURLToPath(new URL("../../scripts/rotate-encryption-key.mjs", import.meta.url));

test("linha _system falsa volta intacta depois de guardar, apagar, rotacionar e restaurar", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const db = new PrismaClient();
  const key = `zz-falsa-${randomBytes(4).toString("hex")}`;
  const antigo = new Date("2024-03-05T10:20:30.000Z");
  const valor = { x: 1, token: "enc:v3:desconhecido:lixo" };
  const original = await guardarSistema(db);
  try {
    await db.$executeRawUnsafe(`INSERT INTO app_settings (organization_id, key, value, updated_at) VALUES ('_system', $1, $2::jsonb, $3)`, key, JSON.stringify(valor), antigo);
    const guardadas = await guardarSistema(db);
    assert.ok(guardadas.some((l) => l.key === key));
    await db.$executeRawUnsafe(`DELETE FROM app_settings WHERE organization_id = '_system'`);
    const A = randomBytes(32).toString("base64");
    const r = spawnSync(process.execPath, ["--import", "tsx", SCRIPT, "--aplicar"], {
      cwd: BACKEND,
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", DATABASE_URL: process.env.DATABASE_URL ?? "", NODE_ENV: "test", APP_ENCRYPTION_KEY: A, APP_ENCRYPTION_KEY_ID: "prova" },
    });
    assert.notEqual(r.status, null);
    await restaurarSistema(db, guardadas);
    const depois = (await guardarSistema(db)).find((l) => l.key === key);
    assert.ok(depois, "linha não voltou");
    assert.deepEqual(depois.value, valor);
    assert.equal(depois.updated_at.getTime(), antigo.getTime());
  } finally {
    await restaurarSistema(db, original);
    await db.$disconnect();
  }
});
