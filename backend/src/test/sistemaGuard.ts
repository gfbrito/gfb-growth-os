/** Guarda e restaura as linhas app_settings da org `_system` (valor e updated_at originais). Só para testes de banco. */
import type { PrismaClient } from "@prisma/client";

export type LinhaSistema = { key: string; value: unknown; updated_at: Date };

export async function guardarSistema(db: PrismaClient): Promise<LinhaSistema[]> {
  return db.$queryRawUnsafe<LinhaSistema[]>(`SELECT key, value, updated_at FROM app_settings WHERE organization_id = '_system'`);
}

/** Apaga as linhas _system atuais e recoloca as guardadas, com o updated_at original. */
export async function restaurarSistema(db: PrismaClient, linhas: LinhaSistema[]): Promise<void> {
  await db.$executeRawUnsafe(`DELETE FROM app_settings WHERE organization_id = '_system'`);
  for (const r of linhas) {
    await db.$executeRawUnsafe(
      `INSERT INTO app_settings (organization_id, key, value, updated_at) VALUES ('_system', $1, $2::jsonb, $3)`,
      r.key,
      JSON.stringify(r.value),
      r.updated_at,
    );
  }
}
