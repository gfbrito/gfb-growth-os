/** FIX-sending-incerto: casamento puro da resposta aprovada com as respostas do comentário. Na dúvida, "incerto". */
import { test } from "node:test";
import assert from "node:assert/strict";

import { procurarResposta } from "./envioBusca.js";

const aprovadaEm = new Date("2026-12-28T12:00:00Z");
const p = { textos: ["Obrigado! Chamamos no direct."], igUserId: "17840000000001", usuario: "loja", aprovadaEm, usados: new Set<string>() };
const r = (o: Partial<{ id: string; texto: string; autorId: string | null; autorNome: string | null; em: Date | null }> = {}) =>
  ({ id: "1", texto: p.textos[0], autorId: p.igUserId, autorNome: "loja", em: new Date("2026-12-28T12:00:10Z"), ...o });
const tipo = (x: object) => Object.keys(x)[0];

test("acha pelo id da página ou pelo usuário, ignorando espaços", () => {
  assert.equal(tipo(procurarResposta([r()], p)), "achou");
  assert.equal(tipo(procurarResposta([r({ autorId: null, autorNome: "@Loja", texto: "  Obrigado!  Chamamos no direct. " })], p)), "achou");
});

test("não existe: lista vazia, outra pessoa (mesmo texto) ou resposta antiga da página com outro texto", () => {
  assert.equal(tipo(procurarResposta([], p)), "naoExiste");
  assert.equal(tipo(procurarResposta([r({ autorId: "999", autorNome: "fulano" })], p)), "naoExiste");
  assert.equal(tipo(procurarResposta([r({ texto: "outra", em: new Date("2026-12-28T10:00:00Z") })], p)), "naoExiste");
});

test("incerto: autor desconhecido, texto diferente depois da aprovação, id já usado, usuário da página desconhecido", () => {
  assert.equal(tipo(procurarResposta([r({ autorId: null, autorNome: null })], p)), "incerto");
  assert.equal(tipo(procurarResposta([r({ autorId: null, autorNome: null, texto: "outra" })], p)), "incerto");
  assert.equal(tipo(procurarResposta([r({ texto: "Obrigado! Chamamos no Direct" })], p)), "incerto");
  assert.equal(tipo(procurarResposta([r({ texto: "outra", em: null })], p)), "incerto");
  assert.equal(tipo(procurarResposta([r()], { ...p, usados: new Set(["1"]) })), "incerto");
  assert.equal(tipo(procurarResposta([r({ autorId: "999", autorNome: "fulano" })], { ...p, usuario: null })), "incerto");
});
