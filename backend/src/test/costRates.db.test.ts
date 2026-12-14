/**
 * V3.10: tabela cost_rates, CHECKs e único por vigência. Só SQL cru (cliente Prisma gerado não tem a tabela).
 * Valores de teste são falsos de propósito.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { assertTestDatabase } from "./dbGuard.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const RUN = `v310${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;

type Prisma = (typeof import("../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../services/db.js")).prisma;
}

after(async () => {
  if (!enabled) return;
  const p = await db();
  await p.$executeRaw`DELETE FROM cost_rates WHERE id LIKE ${`${RUN}%`}`;
  await p.$executeRaw`DELETE FROM users WHERE id LIKE ${`${RUN}%`}`;
  await p.$disconnect();
});

let n = 0;
type Campos = { category: string; country: string; currency: string; amount: string; url: string; validFrom: string; user: string | null };
async function insere(o: Partial<Campos> = {}): Promise<string> {
  const c: Campos = { category: "marketing", country: "BR", currency: "BRL", amount: "0.123456", url: "https://exemplo.invalid/tarifa", validFrom: "2000-01-01", user: null, ...o };
  const p = await db();
  const id = `${RUN}-${++n}`;
  await p.$executeRaw`INSERT INTO cost_rates (id, provider, category, country, amount, currency, valid_from, read_at, source_url, created_by_user_id)
    VALUES (${id}, 'meta_whatsapp', ${c.category}, ${c.country}, ${c.amount}::numeric, ${c.currency}, ${c.validFrom}::date, '2000-01-02'::date, ${c.url}, ${c.user})`;
  return id;
}

test("valor negativo recusado, zero aceito", { skip }, async () => {
  await assert.rejects(insere({ amount: "-0.000001", validFrom: "2001-01-01" }), /cost_rates_amount_chk/);
  await insere({ amount: "0", validFrom: "2001-01-02" });
});
test("categoria fora da lista recusada", { skip }, async () => {
  await assert.rejects(insere({ category: "promo", validFrom: "2002-01-01" }), /cost_rates_category_chk/);
});
test("country em minúscula recusado", { skip }, async () => {
  await assert.rejects(insere({ country: "br", validFrom: "2003-01-01" }), /cost_rates_country_chk/);
});
test("currency fora do padrão recusada", { skip }, async () => {
  await assert.rejects(insere({ currency: "brl", validFrom: "2003-02-01" }), /cost_rates_currency_chk/);
});
test("source_url http recusado", { skip }, async () => {
  await assert.rejects(insere({ url: "http://exemplo.invalid/x", validFrom: "2004-01-01" }), /cost_rates_source_url_chk/);
});
test("mesma chave e vigência recusada; vigência nova aceita", { skip }, async () => {
  await insere({ validFrom: "2005-01-01" });
  await assert.rejects(insere({ validFrom: "2005-01-01" }), /23505.*already exists/);
  await insere({ validFrom: "2005-06-01", amount: "0.654321" });
  await insere({ validFrom: "2005-01-01", currency: "USD" });
});
test("apagar o usuário deixa created_by_user_id nulo", { skip }, async () => {
  const p = await db();
  const uid = `${RUN}-user`;
  await p.$executeRaw`INSERT INTO users (id, email, name, password_hash, updated_at) VALUES (${uid}, ${`${uid}@exemplo.invalid`}, 'Teste', 'x', now())`;
  const id = await insere({ validFrom: "2006-01-01", user: uid });
  await p.$executeRaw`DELETE FROM users WHERE id = ${uid}`;
  const r = await p.$queryRaw<{ created_by_user_id: string | null }[]>`SELECT created_by_user_id FROM cost_rates WHERE id = ${id}`;
  assert.equal(r.length, 1);
  assert.equal(r[0].created_by_user_id, null);
});
