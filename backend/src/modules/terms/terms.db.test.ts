/**
 * Aceite dos termos contra Postgres descartável (só com ALLOW_DB_TESTS=1).
 *   ALLOW_DB_TESTS=1 node --import tsx --test src/modules/terms/terms.db.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { assertTestDatabase } from "../../test/dbGuard.js";

test("aceite dos termos grava a prova, não duplica e isola por cliente", { skip: process.env.ALLOW_DB_TESTS !== "1" }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma } = await import("../../services/db.js");
  const { acceptTerms, termsStatus, TERMS_VERSION } = await import("./terms.service.js");
  const { hashIpKeyed } = await import("../../utils/ipHash.js");
  const db = prisma as any;
  const tag = `t123c${randomUUID().slice(0, 8)}`;
  const orgId = `${tag}-org`;
  const mk = async (n: string) => (await db.client.create({ data: { name: `${tag}-${n}`, slug: `${tag}-${n}`, organizationId: orgId, createdAt: new Date(), updatedAt: new Date() } })).id as string;
  const uid = `${tag}-u`;
  try {
    await db.organization.create({ data: { id: orgId, name: tag, slug: tag } });
    await db.$executeRaw`INSERT INTO users (id, email, name, password_hash, updated_at) VALUES (${uid}, ${`${uid}@exemplo.invalid`}, 'Teste', 'x', now())`;
    const c1 = await mk("a");
    const c2 = await mk("b");
    const c3 = await mk("c");

    assert.equal((await termsStatus(db, c1)).aceito, false);
    const base = { userId: uid, userRole: "CLIENT", versao: TERMS_VERSION };

    await acceptTerms(db, { ...base, clientId: c1, ip: "203.0.113.9" });
    const rows = await db.$queryRaw<{ user_role: string; terms_version: string; ip_hash: string }[]>`SELECT user_role::text AS user_role, terms_version, ip_hash FROM terms_acceptances WHERE client_id = ${c1}`;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].user_role, "CLIENT");
    assert.equal(rows[0].terms_version, TERMS_VERSION);
    assert.match(rows[0].ip_hash, /^[0-9a-f]{64}$/);
    assert.notEqual(rows[0].ip_hash, "203.0.113.9");
    assert.equal((await termsStatus(db, c1)).aceito, true);
    assert.equal((await termsStatus(db, c2)).aceito, false, "outro cliente segue sem aceite");

    // dois aceites em paralelo: uma linha só
    await Promise.all([1, 2, 3].map(() => acceptTerms(db, { ...base, clientId: c2, ip: "203.0.113.10" })));
    const n2 = await db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM terms_acceptances WHERE client_id = ${c2}`;
    assert.equal(n2[0].n, 1);

    // sem IP: hash de "sem-ip"
    await acceptTerms(db, { ...base, clientId: c3, ip: undefined });
    const r3 = await db.$queryRaw<{ ip_hash: string }[]>`SELECT ip_hash FROM terms_acceptances WHERE client_id = ${c3}`;
    assert.equal(r3[0].ip_hash, hashIpKeyed("sem-ip"));

    await assert.rejects(() => acceptTerms(db, { ...base, clientId: c3, ip: "1.1.1.1", versao: "2020-01-01" }), /VERSAO_ANTIGA/);
  } finally {
    await db.$executeRaw`DELETE FROM terms_acceptances WHERE client_id IN (SELECT id FROM clients WHERE organization_id = ${orgId})`;
    await db.$executeRaw`DELETE FROM clients WHERE organization_id = ${orgId}`;
    await db.$executeRaw`DELETE FROM users WHERE id = ${uid}`;
    await db.$executeRaw`DELETE FROM organizations WHERE id = ${orgId}`;
    await db.$disconnect();
  }
});
