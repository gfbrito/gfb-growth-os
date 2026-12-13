/**
 * Confere a forma de docs/PLANO_AUTOMACOES_INSTAGRAM.md (especificação IG.0) e o ponteiro
 * das linhas D88 e D89 em docs/DECISOES.md.
 *   cd backend && node --import tsx --test src/docs/planoInstagram.test.ts
 */
import { test as nodeTest } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const aqui = path.dirname(fileURLToPath(import.meta.url));
const docs = path.resolve(aqui, "../../../docs");
// O pacote do Docker leva só backend/; lá docs/ não existe e estes testes pulam.
const semDocs = !fs.existsSync(docs);
const test = (nome: string, fn: () => void) =>
  nodeTest(nome, { skip: semDocs && "docs/ fora do pacote do backend" }, fn);
const plano = (semDocs ? "" : fs.readFileSync(path.join(docs, "PLANO_AUTOMACOES_INSTAGRAM.md"), "utf8"));
const decisoes = (semDocs ? "" : fs.readFileSync(path.join(docs, "DECISOES.md"), "utf8"));
const linhas = plano.split("\n");
const titulos = linhas.filter((l) => /^#{1,4} /.test(l));

/** Índice da linha do primeiro título que contém o trecho, ou -1. */
function tituloEm(trecho: string): number {
  return linhas.findIndex((l) => /^#{1,4} /.test(l) && l.includes(trecho));
}

/** Texto da seção que começa no título dado, até o próximo título de mesmo nível ou acima. */
function secao(trecho: string): string {
  const ini = tituloEm(trecho);
  assert.ok(ini >= 0, `título não encontrado: ${trecho}`);
  const nivel = linhas[ini].match(/^#+/)![0].length;
  let fim = ini + 1;
  while (fim < linhas.length && !(linhas[fim].match(/^#+ /) && linhas[fim].match(/^#+/)![0].length <= nivel)) fim++;
  return linhas.slice(ini, fim).join("\n");
}

const ITENS = ["(f)", "(g)", "(h)", "(i)", "(j)", "(w)", "(x)", "(y)", "(z)", "(b2)"];

test("um título por item obrigatório, com a linha do plano", () => {
  for (const item of ITENS) {
    const i = tituloEm(`IG.0 ${item}`);
    assert.ok(i >= 0, `falta título IG.0 ${item}`);
    assert.match(linhas[i], /L\d+/, `título de IG.0 ${item} sem L<n>`);
  }
});

test("todo título de item IG.0 cita a linha do plano", () => {
  const itens = titulos.filter((t) => /^#{2,4} IG\.0 \(/.test(t));
  assert.ok(itens.length >= 20, `só ${itens.length} itens IG.0`);
  for (const t of itens) assert.match(t, /L\d+/, `sem L<n>: ${t}`);
});

test("(f) a (j) escritos como decisão, com escolha e motivo", () => {
  for (const item of ["(f)", "(g)", "(h)", "(i)", "(j)"]) {
    const s = secao(`IG.0 ${item}`);
    assert.match(s, /Escolha:/, `${item} sem escolha`);
    assert.match(s, /Motivo:/, `${item} sem motivo`);
    assert.match(s, /Estado: (fechado|provisório \(D8[89]\))/, `${item} sem estado`);
  }
});

test("tabelas do motor presentes; IgAuto só depois do título Histórico", () => {
  for (const t of ["automation_flows", "automation_triggers", "automation_runs", "automation_run_steps", "channel_accounts", "channel_contacts", "inbound_items"]) {
    assert.ok(plano.includes(t), `falta ${t}`);
  }
  const hist = tituloEm("Histórico");
  assert.ok(hist >= 0, "falta seção Histórico");
  const antes = linhas.slice(0, hist).join("\n");
  assert.ok(!antes.includes("IgAuto"), "IgAuto aparece fora do Histórico");
  assert.ok(linhas.slice(hist).join("\n").includes("IgAuto"), "Histórico sem o desenho antigo");
});

test("nomes únicos meta_app_key e login_type; rota única por app", () => {
  assert.ok(plano.includes("meta_app_key") && plano.includes("login_type"));
  assert.ok(plano.includes("/api/webhooks/meta/instagram"));
  assert.ok(plano.includes("/api/webhooks/meta/whatsapp"));
});

test("mapa de falhas com o que o motor faz e o que a tela mostra", () => {
  const s = secao("Mapa de falhas");
  assert.match(s, /\| *Falha *\|.*O que o motor faz.*\|.*O que a tela mostra.*\|/);
  const linhasTabela = s.split("\n").filter((l) => l.startsWith("|") && !/^\|[\s-|]+$/.test(l));
  assert.ok(linhasTabela.length >= 11, `só ${linhasTabela.length - 1} falhas`);
});

test("textos para aprovar, todos marcados proposta", () => {
  const s = secao("Textos para aprovar");
  const dados = s.split("\n").filter((l) => l.startsWith("|") && !/^\|[\s-|]+$/.test(l)).slice(1);
  assert.ok(dados.length >= 10, `só ${dados.length} textos`);
  for (const l of dados) assert.match(l, /proposta/, `texto sem "proposta": ${l}`);
});

test("correção da L601 conferida no código", () => {
  assert.ok(plano.includes("organic.sync.ts:1489"));
  assert.match(plano, /29 min/);
});

test("D88 e D89 em DECISOES.md apontam para o plano", () => {
  for (const id of ["D88", "D89"]) {
    const l = decisoes.split("\n").find((x) => x.startsWith(`| ${id} |`));
    assert.ok(l, `falta ${id}`);
    assert.ok(l.includes("PLANO_AUTOMACOES_INSTAGRAM.md"), `${id} não aponta para o plano`);
  }
});

test("sem travessão e sem emoji", () => {
  assert.ok(!plano.includes("—"), "travessão U+2014");
  assert.ok(!/\p{Extended_Pictographic}/u.test(plano), "emoji no documento");
});
