/**
 * Testes puros do comentário da agência no relatório.
 *   cd backend && node --import tsx --test src/modules/dashboard/reports.notes.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { canWriteReportNote, parseNoteText, NOTE_MAX_CHARS } = await import("./reports.notes.js");
const { modulesForPath } = await import("../../middlewares/access.js");

test("papéis: OWNER, ADMIN e GESTOR escrevem; CLIENT e COLLABORATOR só leem", () => {
  for (const r of ["SUPER_ADMIN", "OWNER", "ADMIN", "GESTOR"]) assert.equal(canWriteReportNote(r), true, r);
  for (const r of ["CLIENT", "COLLABORATOR", "", undefined]) assert.equal(canWriteReportNote(r), false, String(r));
});

test("texto do comentário: aparado, quebras normalizadas, vazio apaga, limite e tipo", () => {
  assert.deepEqual(parseNoteText({ texto: "  Bom mês.\r\nSegue.  " }), { ok: true, texto: "Bom mês.\nSegue." });
  assert.deepEqual(parseNoteText({ texto: "   " }), { ok: true, texto: "" });
  assert.equal(parseNoteText({ texto: "a".repeat(NOTE_MAX_CHARS) }).ok, true);
  assert.equal(parseNoteText({ texto: "a".repeat(NOTE_MAX_CHARS + 1) }).ok, false);
  for (const bad of [null, undefined, {}, { texto: 5 }, "x"]) assert.equal(parseNoteText(bad).ok, false);
});

test("rota de notas exige o módulo reports", () => {
  assert.deepEqual(modulesForPath("GET", "/api/reports/c1/notes/2026-10"), ["reports"]);
  assert.deepEqual(modulesForPath("PUT", "/api/reports/c1/notes/2026-10"), ["reports"]);
});
