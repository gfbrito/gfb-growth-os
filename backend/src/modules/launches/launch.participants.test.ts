/**
 * Transição de participante (pura).
 *   cd backend && node --import tsx --test src/modules/launches/launch.participants.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { nextParticipantsCursor, parseParticipantsPage, participantTransition } from "./launch.participants.js";

test("entrada nova cria e soma 1; repetir não soma de novo", () => {
  const t1 = participantTransition(null, "g1", "join");
  assert.deepEqual(t1, { next: { groupIds: ["g1"], status: "ACTIVE" }, counterDelta: 1, create: true });
  assert.deepEqual(participantTransition(t1.next, "g1", "join"), { next: null, counterDelta: 0, create: false });
});

test("saída só desconta se estava no grupo; LEFT só sem grupo nenhum", () => {
  assert.equal(participantTransition(null, "g1", "leave").counterDelta, 0);
  assert.equal(participantTransition({ groupIds: ["g2"], status: "ACTIVE" }, "g1", "leave").counterDelta, 0);
  const two = participantTransition({ groupIds: ["g1", "g2"], status: "ACTIVE" }, "g1", "leave");
  assert.deepEqual(two.next, { groupIds: ["g2"], status: "ACTIVE" });
  assert.equal(two.counterDelta, -1);
  const last = participantTransition({ groupIds: ["g2"], status: "ACTIVE" }, "g2", "leave");
  assert.deepEqual(last.next, { groupIds: [], status: "LEFT" });
  // saída repetida
  assert.equal(participantTransition(last.next, "g2", "leave").counterDelta, 0);
});

test("reentrada de quem saiu volta a ACTIVE e soma 1", () => {
  const t = participantTransition({ groupIds: [], status: "LEFT" }, "g1", "join");
  assert.deepEqual(t.next, { groupIds: ["g1"], status: "ACTIVE" });
  assert.equal(t.counterDelta, 1);
});

test("paginação: default 200, teto 1000, cursor inválido volta ao início", () => {
  assert.deepEqual(parseParticipantsPage({}), { skip: 0, take: 200 });
  assert.deepEqual(parseParticipantsPage({ limit: "50", cursor: "400" }), { skip: 400, take: 50 });
  assert.deepEqual(parseParticipantsPage({ limit: "99999" }), { skip: 0, take: 1000 });
  assert.deepEqual(parseParticipantsPage({ limit: "-3", cursor: "abc" }), { skip: 0, take: 200 });
});

test("proximo: só quando veio mais do que a página", () => {
  assert.equal(nextParticipantsCursor(0, 200, 201), "200");
  assert.equal(nextParticipantsCursor(200, 200, 200), null);
  assert.equal(nextParticipantsCursor(0, 200, 5), null);
});
