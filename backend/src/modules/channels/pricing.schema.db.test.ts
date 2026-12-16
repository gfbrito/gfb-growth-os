/** V3.13b-e: dados de cobrança opcionais no registro da mensagem. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { assertTestDatabase } from "../../test/dbGuard.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";

test("pricing da mensagem preserva desconhecido e não cobrável", { skip: enabled ? false : "sem ALLOW_DB_TESTS=1" }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma } = await import("../../services/db.js");
  const id = `pricing-${randomBytes(12).toString("hex")}`;
  try {
    const message = await prisma.chatMessage.create({ data: {
      id, conversationId: id, sender: "AGENT", text: "", status: "SENT",
    } });
    assert.equal(message.pricingCategory, null);
    assert.equal(message.pricingBillable, null);
    const updated = await prisma.chatMessage.update({ where: { id }, data: {
      pricingCategory: "utility", pricingBillable: false,
    } });
    assert.equal(updated.pricingCategory, "utility");
    assert.equal(updated.pricingBillable, false);
  } finally {
    await prisma.chatMessage.deleteMany({ where: { id } });
    await prisma.$disconnect();
  }
});
