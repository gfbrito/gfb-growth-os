/**
 *   cd backend && node --import tsx --test src/modules/automations/simulador.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { simular, type OpcoesSimulacao } from "./simulador.js";
import { cenarios, gravarConversa, grafoEmail, grafoGuia, textoDosCenarios } from "./cenarios.js";

const conta = { id: "conta-ig-1", provider: "instagram", scope: "instagram_manage_messages" };
const t0 = new Date("2026-12-13T10:00:00Z");
const opcoes = (extra: Partial<OpcoesSimulacao> = {}): OpcoesSimulacao => ({
  grafo: grafoGuia,
  clientId: "cli-1",
  conta,
  contato: { id: "c1", ultimaMensagemEm: null, saiu: false, etiquetas: [], campos: {} },
  ...extra,
});
const evento = { evento: { id: "ig-comment-1", tipo: "comentario" as const, texto: "QUERO", em: t0 } };

test("comentário de fixture com QUERO vira exatamente 1 Direct simulado", () => {
  const r = simular(opcoes(), [evento]);
  assert.equal(r.envios.length, 1);
  assert.match(r.linhas.join("\n"), /Robô \(Direct\)/);
});

test("mesmo evento entregue 2 vezes vira 1 disparo; sem dedupe viram 2", () => {
  const com = simular(opcoes(), [evento, evento]);
  assert.equal(com.envios.length, 1);
  assert.match(com.linhas.join("\n"), /Evento repetido/);
  // variante sem dedupe: prova que a asserção acima mede a regra
  const sem = simular(opcoes({ dedupeEventos: false }), [evento, evento]);
  assert.equal(sem.envios.length, 2);
});

test("nova tentativa da passagem 2 não duplica o envio", () => {
  const r = simular(opcoes({ grafo: grafoEmail }), [
    evento,
    { evento: { id: "m1", tipo: "mensagem", texto: "joao@", em: new Date("2026-12-13T10:02:00Z") } },
    { reprocessar: true },
  ]);
  assert.equal(r.envios.length, 2);
  assert.notEqual(r.envios[0]?.chave, r.envios[1]?.chave);
  assert.equal(r.bloqueados.length, 1);
  assert.equal(r.bloqueados[0]?.chave, r.envios[1]?.chave);
});

test("cenários: saída e janela de 24 h não enviam nada depois do bloqueio", () => {
  const porTitulo = new Map(cenarios.map((c) => [c.titulo, c]));
  const saida = porTitulo.get("Pessoa respondeu SAIR");
  const janela = porTitulo.get("Última mensagem da pessoa há 25 h");
  assert.ok(saida && janela);
  const rs = simular(saida.opcoes, saida.entradas);
  assert.equal(rs.envios.length, 1); // só a resposta ao comentário, antes do SAIR
  assert.match(rs.linhas.join("\n"), /Motivo: saída\./);
  const rj = simular(janela.opcoes, janela.entradas);
  assert.equal(rj.envios.length, 1);
  assert.match(rj.linhas.join("\n"), /Motivo: janela de 24 h\./);
});

test("simulador grava a conversa e ela bate com o arquivo esperado", () => {
  const dir = mkdtempSync(join(tmpdir(), "automations-"));
  const arquivo = join(dir, "conversa.txt");
  gravarConversa(arquivo);
  const esperado = readFileSync(fileURLToPath(new URL("./conversa-esperada.txt", import.meta.url)), "utf8");
  assert.equal(readFileSync(arquivo, "utf8"), esperado);
  assert.equal(textoDosCenarios(), esperado);
});

test("simulação mostra o texto preenchido e o aviso no 1º envio, como o executor", async () => {
  const { AVISO_AUTOMATICO, variaveisDoContato } = await import("./engine.js");
  const g = {
    ...grafoGuia,
    nos: [{ id: "guia", tipo: "mensagem" as const, sideEffect: "envio" as const, texto: "Oi {{first_name}}! Guia aqui." }, grafoGuia.nos[1]],
  };
  const r = simular(opcoes({ grafo: g, variaveis: variaveisDoContato({ display_name: "Ana Souza", username: "ana.s" }) }), [evento]);
  assert.equal(r.envios[0]?.texto, `Oi Ana! Guia aqui.\n\n${AVISO_AUTOMATICO}`);
  assert.match(r.linhas.join("\n"), /Robô \(Direct\): "Oi Ana! Guia aqui\.\n\nMensagem automática\."/);
  assert.equal(simular(opcoes({ grafo: g }), [evento]).envios[0]?.texto, `Oi! Guia aqui.\n\n${AVISO_AUTOMATICO}`);
});
