import { test } from "node:test";
import { strict as assert } from "node:assert";
import { processarEventoChip } from "./evogoQuarantine.js";

test("ban e logout geram quarentena e tarefa urgente; chave desligada não altera", async () => {
  const calls: unknown[] = [];
  const deps = { quarantine: async () => { calls.push("quarentena"); }, ensure: async (p: unknown) => { calls.push(p); }, done: async () => { calls.push("feito"); } };
  const chip = { instanceKey: "chip-a", organizationId: "org-a", clientId: null, name: "Chip A" };
  await processarEventoChip(false, "chip_banido", chip, deps);
  assert.deepEqual(calls, []);
  for (const kind of ["chip_banido", "chip_deslogado"]) {
    calls.length = 0;
    await processarEventoChip(true, kind, chip, deps);
    assert.equal(calls[0], "quarentena");
    assert.match(JSON.stringify(calls[1]), /URGENT/);
    assert.match(JSON.stringify(calls[1]), /org-a/);
    assert.match(JSON.stringify(calls[1]), /chip-a/);
    assert.equal(calls[2], "feito");
  }
  calls.length = 0;
  await processarEventoChip(true, "mensagem", chip, deps);
  assert.deepEqual(calls, []);
});

test("falha ao criar tarefa mantém item pendente para repetição", async () => {
  const calls: string[] = [];
  const chip = { instanceKey: "chip-a", organizationId: "org-a", clientId: null, name: "Chip A" };
  await assert.rejects(processarEventoChip(true, "chip_banido", chip, {
    quarantine: async () => { calls.push("quarentena"); },
    ensure: async () => { throw new Error("banco indisponível"); },
    done: async () => { calls.push("feito"); },
  }));
  assert.deepEqual(calls, ["quarentena"]);
});
