/**
 * applyEffect sem banco: mapa de categorias, teste-guarda de sideEffect (L514) e modo fora de `real`.
 *   cd backend && node --import tsx --test src/modules/automations/efeito.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { SIDE_EFFECT_POR_TIPO, TIPOS_NO, type Aresta, type Grafo, type No, type TipoNo } from "./graph.js";
import type { Efeito } from "./engine.js";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const { applyEffect, CATEGORIA_POR_EFEITO, MODOS } = await import("./efeito.js");
const { decideNext, novaExecucao } = await import("./engine.js");

const T0 = new Date("2026-12-15T12:00:00.000Z");

/** Um nó de cada tipo, com as arestas obrigatórias apontando para o fim. */
const AMOSTRA = {
  mensagem: () => ({ no: { id: "n", tipo: "mensagem", sideEffect: "envio", texto: "Oi" }, rotulos: ["proximo"] }),
  botoes: () => ({ no: { id: "n", tipo: "botoes", sideEffect: "envio", texto: "Qual?", opcoes: ["a"] }, rotulos: ["a"] }),
  espera: () => ({ no: { id: "n", tipo: "espera", sideEffect: "nenhum", horas: 1 }, rotulos: ["proximo"] }),
  condicao: () => ({ no: { id: "n", tipo: "condicao", sideEffect: "nenhum", se: { etiqueta: "x" } }, rotulos: ["sim", "nao"] }),
  etiqueta: () => ({ no: { id: "n", tipo: "etiqueta", sideEffect: "contato", etiqueta: "x", acao: "adicionar" }, rotulos: ["proximo"] }),
  campo: () => ({ no: { id: "n", tipo: "campo", sideEffect: "contato", campo: "c", valor: "v" }, rotulos: ["proximo"] }),
  humano: () => ({ no: { id: "n", tipo: "humano", sideEffect: "atendimento", nota: "ver" }, rotulos: [] }),
  pedir_dado: () => ({ no: { id: "n", tipo: "pedir_dado", sideEffect: "envio", texto: "Email?", dado: "email", campo: "email" }, rotulos: ["valido", "invalido"] }),
  iniciar_lead: () => ({ no: { id: "n", tipo: "iniciar_lead", sideEffect: "crm" }, rotulos: ["proximo"] }),
  fim: () => ({ no: { id: "n", tipo: "fim", sideEffect: "nenhum" }, rotulos: [] }),
} satisfies Record<TipoNo, () => { no: Record<string, unknown>; rotulos: string[] }>;

function efeitosDo(tipo: TipoNo): Efeito[] {
  const { no, rotulos } = AMOSTRA[tipo]();
  const nos = tipo === "fim" ? [no] : [no, { id: "f", tipo: "fim", sideEffect: "nenhum" }];
  const arestas: Aresta[] = rotulos.map((rotulo) => ({ de: "n", rotulo, para: "f" }));
  const grafo: Grafo = { schemaVersion: 1, id: `g-${tipo}`, gatilho: { tipo: "comentario", palavras: ["quero"] }, inicio: "n", nos: nos as unknown as No[], arestas };
  const conta = { id: "ca", provider: "instagram", scope: "CLIENT" };
  const d = decideNext({
    grafo,
    execucao: novaExecucao({ clientId: "c1", runId: "r1", grafo, conta }),
    evento: { id: "ev", tipo: "comentario", texto: "quero", em: T0 },
    contato: { id: "ct", ultimaMensagemEm: T0, saiu: false, etiquetas: [], campos: {} },
    politica: { windowFor: () => ({ aberta: true, fechaEm: null, motivo: null }) } as never,
    agora: T0,
  });
  return d.efeitos.filter((e) => e.nodeId === "n");
}

test("teste-guarda: todo tipo de nó com efeito gera efeito coberto pelo mapa, com a mesma categoria", () => {
  for (const tipo of TIPOS_NO) {
    const efeitos = efeitosDo(tipo);
    const lado = SIDE_EFFECT_POR_TIPO[tipo];
    if (lado === "nenhum") {
      assert.equal(efeitos.length, 0, tipo);
      continue;
    }
    assert.equal(efeitos.length, 1, tipo);
    const t = efeitos[0].tipo;
    assert.ok(Object.hasOwn(CATEGORIA_POR_EFEITO, t), `${tipo} gera ${t}, fora do mapa`);
    assert.equal(CATEGORIA_POR_EFEITO[t], lado, tipo);
  }
});

type Chamada = { sql: string; valores: unknown[] };
function txFalso() {
  const chamadas: Chamada[] = [];
  const grava = async (s: TemplateStringsArray, ...valores: unknown[]) => {
    chamadas.push({ sql: s.join("?"), valores });
    return 1;
  };
  return { chamadas, tx: { $executeRaw: grava, $queryRaw: grava } as never };
}

const run = (mode: string) => ({ id: "r1", clientId: "c1", organizationId: "o1", channelAccountId: "ca", channelContactId: "ct", mode }) as never;
const ctx = { agora: T0, commentId: "cm1", expiresAt: new Date(T0.getTime() + 3600_000), atrasoMs: () => 0 };
const enviar: Efeito = { chave: "k1", nodeId: "m1", passagem: 1, tipo: "enviar", texto: "Oi" };

test("efeito de tipo desconhecido lança antes de gravar", async () => {
  for (const mode of MODOS) {
    const { chamadas, tx } = txFalso();
    const torto = { chave: "k", nodeId: "x", passagem: 1, tipo: "apagar_conta" } as unknown as Efeito;
    await assert.rejects(applyEffect(tx, run(mode), torto, ctx), /efeito desconhecido/);
    assert.equal(chamadas.length, 0, mode);
  }
});

test("modo desconhecido lança antes de gravar", async () => {
  const { chamadas, tx } = txFalso();
  await assert.rejects(applyEffect(tx, run("ensaio"), enviar, ctx), /modo/);
  assert.equal(chamadas.length, 0);
});

test("fora de real: só o passo, com simulated e feito; nada na fila", async () => {
  const efeitos: Efeito[] = [
    enviar,
    { chave: "k2", nodeId: "e1", passagem: 1, tipo: "etiqueta", etiqueta: "x", acao: "adicionar" },
    { chave: "k3", nodeId: "c1", passagem: 1, tipo: "campo", campo: "c", valor: "v" },
    { chave: "k4", nodeId: "h1", passagem: 1, tipo: "humano", nota: "ver" },
    { chave: "k5", nodeId: "l1", passagem: 1, tipo: "iniciar_lead", campos: {} },
  ];
  for (const mode of ["sem_envio", "simulacao"]) {
    for (const e of efeitos) {
      const { chamadas, tx } = txFalso();
      assert.equal(await applyEffect(tx, run(mode), e, ctx), 1);
      assert.equal(chamadas.length, 1, `${mode} ${e.tipo}`);
      assert.match(chamadas[0].sql, /INSERT INTO automation_run_steps/);
      assert.ok(chamadas[0].valores.includes(true), "simulated = true");
      assert.ok(chamadas[0].valores.includes("feito"));
    }
  }
});

test("real: envio grava passo aguardando e a linha da fila", async () => {
  const { chamadas, tx } = txFalso();
  await applyEffect(tx, run("real"), enviar, ctx);
  assert.equal(chamadas.length, 2);
  assert.match(chamadas[0].sql, /INSERT INTO automation_run_steps/);
  assert.ok(chamadas[0].valores.includes("aguardando"));
  assert.ok(chamadas[0].valores.includes(false), "simulated = false");
  assert.match(chamadas[1].sql, /INSERT INTO instagram_outbox/);
});

/** Passo gravado (`passo` linhas) e contato que devolve `contagem` para o limite. */
function txContato(passo: number, contagem = 0) {
  const chamadas: Chamada[] = [];
  const grava = async (s: TemplateStringsArray, ...valores: unknown[]) => {
    chamadas.push({ sql: s.join("?"), valores });
    return /automation_run_steps/.test(s.join("?")) ? passo : 1;
  };
  const le = async (s: TemplateStringsArray, ...valores: unknown[]) => {
    chamadas.push({ sql: s.join("?"), valores });
    return [{ aplicado: false, total: contagem }];
  };
  return { chamadas, tx: { $executeRaw: grava, $queryRaw: le } as never };
}
const noContato = (c: Chamada[]) => c.filter((x) => /channel_contacts/.test(x.sql));
const etiqueta = (t: string, acao: "adicionar" | "remover" = "adicionar"): Efeito => ({ chave: "k", nodeId: "e1", passagem: 1, tipo: "etiqueta", etiqueta: t, acao });
const campo = (k: string, v: string): Efeito => ({ chave: "k", nodeId: "c1", passagem: 1, tipo: "campo", campo: k, valor: v });

test("IG.4b real: etiqueta e campo escrevem uma vez no contato, filtrado por id e cliente", async () => {
  for (const e of [etiqueta("cliente_quente"), etiqueta("cliente_quente", "remover"), campo("cidade", "Goiânia")]) {
    const { chamadas, tx } = txContato(1);
    assert.equal(await applyEffect(tx, run("real"), e, ctx), 1);
    const ct = noContato(chamadas);
    assert.equal(ct.length, 1, `${e.tipo}`);
    assert.match(ct[0].sql, /UPDATE channel_contacts/);
    assert.ok(ct[0].valores.includes("ct") && ct[0].valores.includes("c1"), "id e client_id");
  }
});

test("IG.4b: passo já gravado (mesma chave) não escreve no contato; fora de real também não", async () => {
  for (const e of [etiqueta("x"), campo("c", "v")]) {
    const { chamadas, tx } = txContato(0);
    assert.equal(await applyEffect(tx, run("real"), e, ctx), 0);
    assert.equal(noContato(chamadas).length, 0);
    for (const mode of ["sem_envio", "simulacao"]) {
      const t = txContato(1);
      await applyEffect(t.tx, run(mode), e, ctx);
      assert.equal(noContato(t.chamadas).length, 0, mode);
    }
  }
});

test("IG.4b: fora do formato o passo fica feito e o contato não muda", async () => {
  const ruins = [
    etiqueta("x".repeat(41)), etiqueta(""), etiqueta(" lead"), etiqueta("lead "),
    campo("Cidade", "v"), campo("", "v"), campo("a".repeat(41), "v"), campo("cidade-1", "v"), campo("cidade", "v".repeat(501)),
  ];
  for (const e of ruins) {
    const { chamadas, tx } = txContato(1);
    assert.equal(await applyEffect(tx, run("real"), e, ctx), 1);
    assert.equal(noContato(chamadas).length, 0, JSON.stringify(e).slice(0, 80));
    assert.ok(chamadas[0].valores.includes("feito"));
  }
  for (const e of [etiqueta("x".repeat(40)), etiqueta("çã"), campo("a_1", "v".repeat(500))]) {
    const { chamadas, tx } = txContato(1);
    await applyEffect(tx, run("real"), e, ctx);
    assert.equal(noContato(chamadas).length, 1);
  }
});
