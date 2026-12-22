/** GT.10a: função pura de classificação e argumentos do relatório de conflitos de responsável. Sem banco. */
import { test } from "node:test";
import assert from "node:assert/strict";

type Entrada = { managerId?: string | null; assignedGestorId?: string | null; titularIds?: string[]; validos: (id: string) => boolean };
const caminho = new URL("../../scripts/relatorio-conflitos-responsavel.mjs", import.meta.url).href;
const m = (await import(caminho)) as {
  classificar: (e: Entrada) => string;
  lerArgs: (a: string[]) => Record<string, unknown>;
  CASOS: string[];
};
const todos = () => true;

test("CONCORDAM: os três apontam para o mesmo usuário (e dois de três também)", () => {
  assert.equal(m.classificar({ managerId: "u1", assignedGestorId: "u1", titularIds: ["u1"], validos: todos }), "CONCORDAM");
  assert.equal(m.classificar({ managerId: "u1", assignedGestorId: null, titularIds: ["u1"], validos: todos }), "CONCORDAM");
});

test("DIVERGEM: preenchidos apontam para usuários diferentes, inclusive dois titulares", () => {
  assert.equal(m.classificar({ managerId: "u1", assignedGestorId: "u2", titularIds: [], validos: todos }), "DIVERGEM");
  assert.equal(m.classificar({ managerId: "u1", assignedGestorId: "u1", titularIds: ["u1", "u3"], validos: todos }), "DIVERGEM");
});

test("SO_UM: só um dos três preenchido", () => {
  assert.equal(m.classificar({ managerId: "u1", assignedGestorId: null, titularIds: [], validos: todos }), "SO_UM");
  assert.equal(m.classificar({ managerId: null, assignedGestorId: "u2", titularIds: [], validos: todos }), "SO_UM");
  assert.equal(m.classificar({ managerId: null, assignedGestorId: undefined, titularIds: ["u3"], validos: todos }), "SO_UM");
});

test("NENHUM: nada preenchido (string vazia conta como vazio)", () => {
  assert.equal(m.classificar({ managerId: null, assignedGestorId: null, titularIds: [], validos: todos }), "NENHUM");
  assert.equal(m.classificar({ managerId: "", assignedGestorId: null, validos: todos }), "NENHUM");
});

test("ID_INVALIDO: id fora da organização vence os demais casos", () => {
  const validos = (id: string) => id !== "fantasma";
  assert.equal(m.classificar({ managerId: "fantasma", assignedGestorId: null, titularIds: [], validos }), "ID_INVALIDO");
  assert.equal(m.classificar({ managerId: "u1", assignedGestorId: "fantasma", titularIds: ["u1"], validos }), "ID_INVALIDO");
  assert.equal(m.classificar({ managerId: "u1", assignedGestorId: "u2", titularIds: ["fantasma"], validos }), "ID_INVALIDO");
  // usuário inativo: quem monta `validos` o deixa de fora; todos os campos apontando para ele continuam ID_INVALIDO
  const semInativo = (id: string) => id !== "desligado";
  assert.equal(m.classificar({ managerId: "desligado", assignedGestorId: "desligado", titularIds: ["desligado"], validos: semInativo }), "ID_INVALIDO");
});

test("lerArgs: --org, --help e opção desconhecida", () => {
  assert.deepEqual(m.lerArgs([]), { org: undefined });
  assert.deepEqual(m.lerArgs(["--org", "o1"]), { org: "o1" });
  assert.deepEqual(m.lerArgs(["--org=o2"]), { org: "o2" });
  assert.deepEqual(m.lerArgs(["--help"]), { ajuda: true });
  assert.ok(m.lerArgs(["--aplicar"]).erro);
  assert.ok(m.lerArgs(["--org"]).erro);
  assert.deepEqual(m.CASOS, ["CONCORDAM", "DIVERGEM", "SO_UM", "NENHUM", "ID_INVALIDO"]);
});
