// Migrações do prisma/migrations que o banco ainda não tem (P4b).
// Usado pelo bootstrap.mjs com MIGRATE_ON_START=0.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const MIGRATIONS_DIR = fileURLToPath(new URL("../prisma/migrations", import.meta.url));

// Pasta sem linha terminada e não desfeita em _prisma_migrations.
export function pendentes(pastas, linhas) {
  const feitas = new Set(
    linhas.filter((l) => l.finished_at != null && l.rolled_back_at == null).map((l) => l.migration_name)
  );
  return pastas.filter((p) => !feitas.has(p)).sort();
}

export function pastasDeMigracao(dir = MIGRATIONS_DIR) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(dir, d.name, "migration.sql")))
    .map((d) => d.name);
}

// prisma: PrismaClient já conectado ao banco de destino.
export async function migracoesPendentes(prisma, dir = MIGRATIONS_DIR) {
  const [{ existe }] = await prisma.$queryRawUnsafe(
    "SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS existe"
  );
  const linhas = existe
    ? await prisma.$queryRawUnsafe(
        "SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations"
      )
    : [];
  return pendentes(pastasDeMigracao(dir), linhas);
}
