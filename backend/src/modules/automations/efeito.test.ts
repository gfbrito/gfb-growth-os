/**
 * applyEffect sem banco: mapa de categorias, teste-guarda de sideEffect (L514) e modo fora de `real`.
 *   cd backend && node --import tsx --test src/modules/automations/efeito.test.ts
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { SIDE_EFFECT_POR_TIPO, TIPOS_NO, type Aresta, type Grafo, type No, type TipoNo } from "./graph.js";
import type { Efeito } from "./engine.js";

// 4.4: nós mover_etapa e criar_tarefa só existem com a chave; cada arquivo de teste roda no seu processo.
process.env.AUTOMATIONS_WHATSAPP_ENABLED = "1";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const { applyEffect, CATEGORIA_POR_EFEITO, MODOS, registrarPortasEfeito, limparPortasEfeito, VALIDADE_WHATSAPP_MS } = await import("./efeito.js");
const { decideNext, novaExecucao } = await import("./engine.js");

const T0 = new Date("2026-12-15T12:00:00.000Z");
const limpezas: Array<() => void> = [];
const t_cleanup = (fn: () => void) => limpezas.push(fn);
after(() => limpezas.forEach((f) => f()));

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
  mover_etapa: () => ({ no: { id: "n", tipo: "mover_etapa", sideEffect: "crm", etapa: "QUALIFICADO" }, rotulos: ["proximo"] }),
  criar_tarefa: () => ({ no: { id: "n", tipo: "criar_tarefa", sideEffect: "atendimento", titulo: "Ligar" }, rotulos: ["proximo"] }),
  fim: () => ({ no: { id: "n", tipo: "fim", sideEffect: "nenhum" }, rotulos: [] }),
  resposta_publica: () => ({ no: { id: "n", tipo: "resposta_publica", sideEffect: "publico", texto: "Te chamei no Direct!" }, rotulos: ["proximo"] }),
  // 4.10: na conta do Instagram o modelo não sai; com semModelo "seguir" vira passo pulado (categoria envio).
  modelo: () => ({ no: { id: "n", tipo: "modelo", sideEffect: "envio", modelo: { nome: "oi", idioma: "pt_BR", valores: [] }, semModelo: "seguir" }, rotulos: ["proximo"] }),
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
  process.env.IG_PUBLIC_REPLY_ENABLED = "1";
  process.env.AUTOMATION_WHATSAPP_TEMPLATES_ENABLED = "1";
  t_cleanup(() => delete process.env.IG_PUBLIC_REPLY_ENABLED);
  t_cleanup(() => delete process.env.AUTOMATION_WHATSAPP_TEMPLATES_ENABLED);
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
  delete process.env.AUTOMATION_WHATSAPP_TEMPLATES_ENABLED;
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
    { chave: "k6", nodeId: "me", passagem: 1, tipo: "mover_etapa", etapa: "VENDA" },
    { chave: "k7", nodeId: "ta", passagem: 1, tipo: "criar_tarefa", titulo: "Ligar" },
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

// 4.4: passos do WhatsApp pelas portas registradas.
type Pedido = { porta: string; p: Record<string, unknown> };
function portasFalsas(ok = true) {
  const pedidos: Pedido[] = [];
  registrarPortasEfeito({
    enfileirarWhatsApp: async (_tx, p) => { pedidos.push({ porta: "fila", p }); return ok; },
    moverEtapa: async (_tx, p) => { pedidos.push({ porta: "etapa", p }); return "ATUALIZADO"; },
    criarTarefa: async (_tx, p) => { pedidos.push({ porta: "tarefa", p }); },
  });
  return pedidos;
}
const runWa = (mode: string, leadRef: string | null = "L1") => ({ ...(run(mode) as object), canal: "whatsapp", leadRef }) as never;
const moverEtapa: Efeito = { chave: "k6", nodeId: "me", passagem: 1, tipo: "mover_etapa", etapa: "QUALIFICADO" };
const criarTarefa: Efeito = { chave: "k7", nodeId: "ta", passagem: 1, tipo: "criar_tarefa", titulo: "Ligar para o lead" };
const TRES: Efeito[] = [enviar, moverEtapa, criarTarefa];

test("4.4 real WhatsApp: envio vai para a fila do WhatsApp com a chave do passo, nunca para a do Instagram", async () => {
  const pedidos = portasFalsas();
  try {
    const { chamadas, tx } = txFalso();
    assert.equal(await applyEffect(tx, runWa("real"), enviar, ctx), 1);
    assert.equal(chamadas.length, 1);
    assert.ok(chamadas[0].valores.includes("aguardando"));
    assert.equal(chamadas.filter((c) => /instagram_outbox/.test(c.sql)).length, 0);
    assert.equal(pedidos.length, 1);
    assert.deepEqual(
      { ...pedidos[0].p },
      { clientId: "c1", organizationId: "o1", channelAccountId: "ca", channelContactId: "ct", sourceId: "k1", texto: "Oi", agora: T0, expiresAt: new Date(T0.getTime() + VALIDADE_WHATSAPP_MS) },
    );
  } finally { limparPortasEfeito(); }
});

test("4.4: fila recusa (conta ou contato fora do cliente) lança para a transação voltar", async () => {
  portasFalsas(false);
  try {
    const { tx } = txFalso();
    await assert.rejects(applyEffect(tx, runWa("real"), enviar, ctx), /fila do WhatsApp recusou/);
  } finally { limparPortasEfeito(); }
});

test("4.4: passo repetido (mesma chave) não chama porta nenhuma", async () => {
  const pedidos = portasFalsas();
  try {
    for (const e of TRES) {
      const { tx } = txContato(0);
      assert.equal(await applyEffect(tx, runWa("real"), e, ctx), 0);
    }
    assert.equal(pedidos.length, 0);
  } finally { limparPortasEfeito(); }
});

test("4.4: fora de real nenhuma porta é chamada", async () => {
  const pedidos = portasFalsas();
  try {
    for (const mode of ["sem_envio", "simulacao"]) {
      for (const e of TRES) {
        const { tx } = txFalso();
        assert.equal(await applyEffect(tx, runWa(mode), e, ctx), 1);
      }
    }
    assert.equal(pedidos.length, 0);
  } finally { limparPortasEfeito(); }
});

test("4.4 real: mover etapa usa a porta do funil com o lead e o cliente da execução e grava o resultado", async () => {
  const pedidos = portasFalsas();
  try {
    const { chamadas, tx } = txFalso();
    assert.equal(await applyEffect(tx, runWa("real"), moverEtapa, ctx), 1);
    assert.deepEqual(pedidos, [{ porta: "etapa", p: { clientId: "c1", leadId: "L1", etapa: "QUALIFICADO", agora: T0 } }]);
    assert.match(chamadas[1].sql, /UPDATE automation_run_steps SET outcome/);
    assert.ok(chamadas[1].valores.includes("ATUALIZADO"));
  } finally { limparPortasEfeito(); }
});

test("4.4 real: sem lead na execução, mover etapa fica feito e pulado, sem porta", async () => {
  const pedidos = portasFalsas();
  try {
    const { chamadas, tx } = txFalso();
    assert.equal(await applyEffect(tx, runWa("real", null), moverEtapa, ctx), 1);
    assert.equal(pedidos.length, 0);
    assert.ok(chamadas[0].valores.includes("pulado: sem lead"));
  } finally { limparPortasEfeito(); }
});

test("4.4 real: criar tarefa leva cliente, organização da execução e sourceRef pela chave", async () => {
  const pedidos = portasFalsas();
  try {
    const { tx } = txFalso();
    assert.equal(await applyEffect(tx, runWa("real"), criarTarefa, ctx), 1);
    assert.deepEqual(pedidos, [{ porta: "tarefa", p: { clientId: "c1", organizationId: "o1", sourceRef: "automacao:k7", titulo: "Ligar para o lead" } }]);
  } finally { limparPortasEfeito(); }
});

test("4.4: porta não registrada lança (nada sai pela metade)", async () => {
  limparPortasEfeito();
  for (const e of TRES) {
    const { tx } = txFalso();
    await assert.rejects(applyEffect(tx, runWa("real"), e, ctx), /porta|recusou/);
  }
});

test("4.4: chave desligada, applyEffect recusa mover etapa e criar tarefa em todo modo, sem gravar", async () => {
  const pedidos = portasFalsas();
  delete process.env.AUTOMATIONS_WHATSAPP_ENABLED;
  try {
    for (const mode of MODOS) {
      for (const e of [moverEtapa, criarTarefa]) {
        const { chamadas, tx } = txFalso();
        await assert.rejects(applyEffect(tx, run(mode), e, ctx), /AUTOMATIONS_WHATSAPP_ENABLED/);
        assert.equal(chamadas.length, 0);
      }
    }
    assert.equal(pedidos.length, 0);
    const { tx } = txFalso();
    assert.equal(await applyEffect(tx, run("real"), enviar, ctx), 1, "envio do Instagram segue igual");
  } finally {
    process.env.AUTOMATIONS_WHATSAPP_ENABLED = "1";
    limparPortasEfeito();
  }
});

test("4.4: a linha do WhatsApp vence no que vier primeiro, 6 h ou 24 h desde a última mensagem", async () => {
  const pedidos = portasFalsas();
  try {
    for (const [ultima, vence] of [
      [new Date(T0.getTime() - 20 * 3600_000), new Date(T0.getTime() + 4 * 3600_000)],
      [new Date(T0.getTime() - 3600_000), new Date(T0.getTime() + VALIDADE_WHATSAPP_MS)],
      [null, new Date(T0.getTime() + VALIDADE_WHATSAPP_MS)],
    ] as Array<[Date | null, Date]>) {
      pedidos.length = 0;
      const { tx } = txFalso();
      await applyEffect(tx, runWa("real"), enviar, { ...ctx, ultimaEntrada: ultima });
      assert.deepEqual(pedidos[0].p.expiresAt, vence, String(ultima));
    }
  } finally { limparPortasEfeito(); }
});

// ---------------------------------------------------------------------------
// IG.6/c: resposta pública (fila própria, uma por comentário, chave desligada = nada muda)
// ---------------------------------------------------------------------------
const publica: Efeito = { chave: "kp", nodeId: "p1", passagem: 1, tipo: "responder_publico", texto: "Te chamei no Direct!" };

async function comChaveAsync<T>(valor: string | undefined, fn: () => Promise<T>): Promise<T> {
  const antes = process.env.IG_PUBLIC_REPLY_ENABLED;
  if (valor === undefined) delete process.env.IG_PUBLIC_REPLY_ENABLED;
  else process.env.IG_PUBLIC_REPLY_ENABLED = valor;
  try {
    return await fn();
  } finally {
    if (antes === undefined) delete process.env.IG_PUBLIC_REPLY_ENABLED;
    else process.env.IG_PUBLIC_REPLY_ENABLED = antes;
  }
}

test("IG.6/c: chave desligada, responder_publico é efeito desconhecido em todo modo e nada é gravado", async () => {
  await comChaveAsync(undefined, async () => {
    for (const mode of MODOS) {
      const { chamadas, tx } = txFalso();
      await assert.rejects(applyEffect(tx, run(mode), publica, { ...ctx, comentarioOrigemId: "cm1" }), /efeito desconhecido/);
      assert.equal(chamadas.length, 0, mode);
    }
  });
});

test("IG.6/c real: passo aguardando e linha própria com comment_id pub:<id> e atraso maior que o do Direct", async () => {
  await comChaveAsync("1", async () => {
    const { chamadas, tx } = txFalso();
    // commentId nulo (a privada já saiu): a pública usa o comentário de origem.
    assert.equal(await applyEffect(tx, run("real"), publica, { ...ctx, commentId: null, atrasoMs: () => 5_000, comentarioOrigemId: "cm1" }), 1);
    assert.equal(chamadas.length, 2);
    assert.ok(chamadas[0].valores.includes("aguardando"));
    assert.match(chamadas[1].sql, /INSERT INTO instagram_outbox/);
    assert.match(chamadas[1].sql, /ON CONFLICT \(channel_account_id, comment_id\) WHERE comment_id IS NOT NULL DO NOTHING/);
    assert.ok(chamadas[1].valores.includes("pub:cm1"), "comment_id prefixado");
    assert.ok(chamadas[1].valores.includes("kp"), "source_id = chave do passo");
    assert.ok(chamadas[1].valores.includes("Te chamei no Direct!"), "texto vem do fluxo");
    const prox = chamadas[1].valores.find((v) => v instanceof Date && v.getTime() !== T0.getTime() && v.getTime() !== T0.getTime() + 3600_000) as Date;
    assert.equal(prox.getTime() - T0.getTime(), 10_000, "atraso = 2 x o do Direct");
  });
});

test("IG.6/c real: comentário já com resposta pública (conflito) fecha o passo como cancelado, sem repetir", async () => {
  await comChaveAsync("1", async () => {
    const chamadas: Chamada[] = [];
    const grava = async (s: TemplateStringsArray, ...valores: unknown[]) => {
      chamadas.push({ sql: s.join("?"), valores });
      return /instagram_outbox/.test(s.join("?")) ? 0 : 1;
    };
    await applyEffect({ $executeRaw: grava, $queryRaw: grava } as never, run("real"), publica, { ...ctx, comentarioOrigemId: "cm1" });
    const fecha = chamadas.find((c) => /UPDATE automation_run_steps/.test(c.sql));
    assert.ok(fecha, "fecha o passo");
    assert.match(fecha!.sql, /state = 'cancelado'/);
    assert.ok(fecha!.valores.includes("comentário já tem resposta pública"));
  });
});

test("IG.6/c real: sem comentário de origem não enfileira e cancela o passo", async () => {
  await comChaveAsync("1", async () => {
    const { chamadas, tx } = txFalso();
    await applyEffect(tx, run("real"), publica, { ...ctx, commentId: null, comentarioOrigemId: null });
    assert.equal(chamadas.filter((c) => /instagram_outbox/.test(c.sql)).length, 0);
    assert.ok(chamadas.some((c) => /state = 'cancelado'/.test(c.sql) && c.valores.includes("sem comentário para responder em público")));
  });
});

test("IG.6/c fora de real: só o passo simulado", async () => {
  await comChaveAsync("1", async () => {
    for (const mode of ["sem_envio", "simulacao"]) {
      const { chamadas, tx } = txFalso();
      assert.equal(await applyEffect(tx, run(mode), publica, { ...ctx, comentarioOrigemId: "cm1" }), 1);
      assert.equal(chamadas.length, 1);
      assert.ok(chamadas[0].valores.includes(true));
    }
  });
});
