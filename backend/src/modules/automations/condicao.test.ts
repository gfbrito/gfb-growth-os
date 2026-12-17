/**
 *   cd backend && node --import tsx --test src/modules/automations/condicao.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { avaliarCondicaoV2, horaBrt, validarSe } from "./condicao.js";
import { decideNext, novaExecucao } from "./engine.js";
import { SCHEMA_VERSION, validarGrafo, type Grafo } from "./graph.js";
import { politicaWhatsApp, type ContatoCanal } from "./policy.js";
import { simular } from "./simulador.js";

const conta = { id: "a1", provider: "instagram", scope: "instagram_manage_messages" };
const contato = (extra: Partial<ContatoCanal> = {}): ContatoCanal => ({ id: "c1", ultimaMensagemEm: null, saiu: false, etiquetas: [], campos: {}, ...extra });
// 2026-12-14 é segunda; 13:00Z = 10:00 em Brasília.
const seg10 = new Date("2026-12-14T13:00:00Z");

async function comChave<T>(valor: string | undefined, fn: () => T): Promise<T> {
  const antes = process.env.AUTOMATION_CONDITIONS_V2_ENABLED;
  if (valor === undefined) delete process.env.AUTOMATION_CONDITIONS_V2_ENABLED;
  else process.env.AUTOMATION_CONDITIONS_V2_ENABLED = valor;
  try {
    return fn();
  } finally {
    if (antes === undefined) delete process.env.AUTOMATION_CONDITIONS_V2_ENABLED;
    else process.env.AUTOMATION_CONDITIONS_V2_ENABLED = antes;
  }
}

const grafoCom = (se: unknown): Grafo => ({
  schemaVersion: SCHEMA_VERSION,
  id: "g1",
  gatilho: { tipo: "comentario", palavras: ["quero"] },
  inicio: "c",
  nos: [
    { id: "c", tipo: "condicao", sideEffect: "nenhum", se } as never,
    { id: "m-sim", tipo: "mensagem", sideEffect: "envio", texto: "sim" },
    { id: "m-nao", tipo: "mensagem", sideEffect: "envio", texto: "nao" },
    { id: "f", tipo: "fim", sideEffect: "nenhum" },
  ],
  arestas: [
    { de: "c", rotulo: "sim", para: "m-sim" },
    { de: "c", rotulo: "nao", para: "m-nao" },
    { de: "m-sim", rotulo: "proximo", para: "f" },
    { de: "m-nao", rotulo: "proximo", para: "f" },
  ],
});

const ev = (em: Date) => ({ evento: { id: "e1", tipo: "comentario" as const, texto: "quero", em } });
const textoEnviado = (se: unknown, c: ContatoCanal, em = seg10) => simular({ grafo: grafoCom(se), clientId: "cli", conta, contato: c }, [ev(em)]);

test("horaBrt: fuso de Brasília e dia da semana", () => {
  assert.deepEqual(horaBrt(seg10), { hora: 10, minuto: 0, dia: 1 });
  assert.deepEqual(horaBrt(new Date("2026-12-14T02:30:00Z")), { hora: 23, minuto: 30, dia: 0 });
});

test("validação: chave desligada recusa tipo novo e deixa etiqueta e campo como eram", async () => {
  await comChave(undefined, () => {
    assert.ok(validarGrafo(grafoCom({ etapa: "VENDA" })).some((e) => /AUTOMATION_CONDITIONS_V2_ENABLED/.test(e)));
    assert.deepEqual(validarGrafo(grafoCom({ etiqueta: "vip" })), []);
    assert.deepEqual(validarGrafo(grafoCom({ campo: "email" })), []);
  });
});

test("validação: chave ligada confere cada tipo", async () => {
  await comChave("1", () => {
    for (const se of [{ etapa: "VENDA" }, { origem: "ADS" }, { horario: { de: 8, ate: 18, dias: [1, 2] } }, { horario: { de: 22, ate: 6 } }, { janela: "aberta" }, { descadastrado: true }, { etiqueta: "x" }]) {
      assert.deepEqual(validarGrafo(grafoCom(se)), [], JSON.stringify(se));
    }
    for (const se of [{}, { etapa: "XX" }, { origem: "ads" }, { origem: "OUTRA" }, { horario: { de: 8, ate: 8 } }, { horario: { de: 25, ate: 3 } }, { horario: { de: 1, ate: 2, dias: [7] } }, { horario: { de: 1, ate: 2, dias: [] } }, { janela: "fechada" }, { descadastrado: false }, { etapa: "VENDA", origem: "ADS" }, { foo: 1 }, null]) {
      assert.ok(validarSe("c", se).length > 0, JSON.stringify(se));
      assert.ok(validarGrafo(grafoCom(se)).length > 0, JSON.stringify(se));
    }
  });
});

test("etapa e origem: sim, não e dado ausente (falha fechada)", async () => {
  await comChave("1", () => {
    const lead = { etapa: "VENDA", origem: "ADS" };
    assert.equal(avaliarCondicaoV2({ etapa: "VENDA" }, contato({ lead }), seg10).sim, true);
    assert.equal(avaliarCondicaoV2({ etapa: "NOVO" }, contato({ lead }), seg10).sim, false);
    assert.equal(avaliarCondicaoV2({ origem: "ADS" }, contato({ lead }), seg10).sim, true);
    assert.equal(avaliarCondicaoV2({ origem: "ORGANIC" }, contato({ lead }), seg10).sim, false);
    for (const c of [contato(), contato({ lead: null }), contato({ lead: { etapa: null, origem: null } })]) {
      assert.equal(avaliarCondicaoV2({ etapa: "NOVO" }, c, seg10).sim, false);
      assert.equal(avaliarCondicaoV2({ origem: "ADS" }, c, seg10).sim, false);
    }
  });
});

test("horário: borda de hora, dias e faixa que atravessa a meia-noite", async () => {
  await comChave("1", () => {
    const h = (se: unknown, iso: string) => avaliarCondicaoV2(se, contato(), new Date(iso)).sim;
    // segunda 10:00 BRT
    assert.equal(h({ horario: { de: 8, ate: 18 } }, "2026-12-14T13:00:00Z"), true);
    assert.equal(h({ horario: { de: 10, ate: 18 } }, "2026-12-14T13:00:00Z"), true); // início inclusivo
    assert.equal(h({ horario: { de: 8, ate: 10 } }, "2026-12-14T13:00:00Z"), false); // fim exclusivo
    assert.equal(h({ horario: { de: 8, ate: 18, dias: [1] } }, "2026-12-14T13:00:00Z"), true);
    assert.equal(h({ horario: { de: 8, ate: 18, dias: [0, 6] } }, "2026-12-14T13:00:00Z"), false);
    assert.equal(h({ horario: { de: 18, ate: 24 } }, "2026-12-14T21:30:00Z"), true); // 18:30 BRT
    // noite: 22h às 6h, dias [1] (segunda). Segunda 23:00 BRT = terça 02:00Z; terça 03:00 BRT ainda é a faixa de segunda.
    const noite = { horario: { de: 22, ate: 6, dias: [1] } };
    assert.equal(h(noite, "2026-12-15T02:00:00Z"), true);
    assert.equal(h(noite, "2026-12-15T06:00:00Z"), true);
    assert.equal(h(noite, "2026-12-15T09:00:00Z"), false); // terça 06:00 BRT, fora
    assert.equal(h(noite, "2026-12-16T02:00:00Z"), false); // terça 23:00 BRT, faixa de terça
    // 21h de BRT no UTC já é o dia seguinte: o dia vale em Brasília
    assert.equal(h({ horario: { de: 20, ate: 23, dias: [1] } }, "2026-12-15T00:30:00Z"), true); // segunda 21:30 BRT
  });
});

test("janela 24 h: mesma regra do envio (lastInboundAt), com bordas", async () => {
  await comChave("1", () => {
    const q = (ult: Date | null) => avaliarCondicaoV2({ janela: "aberta" }, contato({ ultimaMensagemEm: ult }), seg10).sim;
    assert.equal(q(null), false);
    assert.equal(q(new Date(seg10.getTime() - (24 * 3600_000 - 1))), true);
    assert.equal(q(new Date(seg10.getTime() - 24 * 3600_000)), false);
    assert.equal(q(new Date(seg10.getTime() + 1)), false); // futuro = fechada
    const c = contato({ ultimaMensagemEm: new Date(seg10.getTime() - 3600_000) });
    assert.equal(politicaWhatsApp.windowFor(c, conta, seg10).aberta, avaliarCondicaoV2({ janela: "aberta" }, c, seg10).sim);
    assert.equal(q(new Date("invalido")), false);
  });
});

test("descadastrado: sim/não e, no fluxo, o ramo segue mas o envio para", async () => {
  await comChave("1", () => {
    assert.equal(avaliarCondicaoV2({ descadastrado: true }, contato({ saiu: true }), seg10).sim, true);
    assert.equal(avaliarCondicaoV2({ descadastrado: true }, contato(), seg10).sim, false);
    const r = textoEnviado({ descadastrado: true }, contato({ saiu: true }));
    assert.equal(r.envios.length, 0);
    assert.match(r.linhas.join("\n"), /Condição: contato descadastrado\? sim/);
    assert.equal(r.execucoes[0]?.status, "parada");
  });
});

test("descadastrado sem a condição no grafo: para na entrada, como antes", async () => {
  await comChave("1", () => {
    const r = textoEnviado({ etiqueta: "x" }, contato({ saiu: true }));
    assert.equal(r.execucoes[0]?.motivo, "saída");
    assert.equal(r.linhas.some((l) => /Condição/.test(l)), false);
  });
});

test("simulador: linha legível por tipo e ramo escolhido", async () => {
  await comChave("1", () => {
    const aberto = contato({ ultimaMensagemEm: new Date(seg10.getTime() - 3600_000), lead: { etapa: "QUALIFICADO", origem: "ORGANIC" } });
    const casos: Array<[unknown, RegExp, string]> = [
      [{ etapa: "QUALIFICADO" }, /lead está na etapa QUALIFICADO\? sim/, "sim"],
      [{ etapa: "VENDA" }, /etapa VENDA\? não \(está em QUALIFICADO\)/, "nao"],
      [{ origem: "ORGANIC" }, /origem do lead é ORGANIC\? sim/, "sim"],
      [{ horario: { de: 8, ate: 12, dias: [1] } }, /horário 08h às 12h \(seg\), hora de Brasília 10:00 \(seg\)\? sim/, "sim"],
      [{ janela: "aberta" }, /janela de 24 h aberta\? sim/, "sim"],
    ];
    for (const [se, re, ramo] of casos) {
      const r = textoEnviado(se, aberto);
      assert.match(r.linhas.join("\n"), re);
      assert.equal(r.envios[0]?.texto.startsWith(ramo === "sim" ? "sim" : "nao"), true, JSON.stringify(se));
    }
  });
});

test("chave desligada: decideNext não devolve avaliações e etiqueta/campo ficam iguais", async () => {
  await comChave(undefined, () => {
    const g = grafoCom({ etiqueta: "vip" });
    const d = decideNext({ grafo: g, execucao: novaExecucao({ clientId: "c", runId: "r", grafo: g, conta }), evento: ev(seg10).evento, contato: contato({ etiquetas: ["vip"], ultimaMensagemEm: seg10 }), politica: politicaWhatsApp, agora: seg10 });
    assert.equal("avaliacoes" in d, false);
    assert.equal(d.efeitos[0]?.tipo === "enviar" && d.efeitos[0].texto.startsWith("sim"), true);
  });
});

test("tipo desconhecido que escapa da validação responde não (falha fechada)", () => {
  assert.equal(avaliarCondicaoV2({ foo: 1 }, contato(), seg10).sim, false);
  assert.equal(avaliarCondicaoV2(null, contato(), seg10).sim, false);
});

test("4.9 revisão: comentário não abre a janela; mensagem recebida abre", async () => {
  await comChave("1", () => {
    const g = grafoCom({ janela: "aberta" });
    const rodar = (tipo: "comentario" | "mensagem") =>
      decideNext({ grafo: g, execucao: novaExecucao({ clientId: "c", runId: "r", grafo: g, conta }), evento: { id: "e", tipo, texto: "quero", em: seg10 }, contato: contato({ ultimaMensagemEm: null }), politica: politicaWhatsApp, agora: seg10 }, { gatilhoCasado: true });
    // comentário abre a execução (o envio do ramo "não" é a resposta privada, janela do canal); o ramo da condição é "não"
    assert.equal(rodar("comentario").avaliacoes?.[0]?.sim, false);
    assert.equal(rodar("mensagem").avaliacoes?.[0]?.sim, true);
  });
});

test("4.9 revisão: grafo publicado com condição desconhecida não lança na execução; vai por não", async () => {
  await comChave("1", () => {
    for (const se of [{ foo: 1 }, {}, null, { etapa: "XX" }]) {
      const g = grafoCom(se);
      const d = decideNext({ grafo: g, execucao: novaExecucao({ clientId: "c", runId: "r", grafo: g, conta }), evento: ev(seg10).evento, contato: contato({ ultimaMensagemEm: seg10 }), politica: politicaWhatsApp, agora: seg10 });
      assert.equal(d.efeitos[0]?.tipo === "enviar" && d.efeitos[0].texto.startsWith("nao"), true, JSON.stringify(se));
    }
  });
  // chave desligada: chave nova numa versão já publicada não lança (avalia como antes: campo indefinido = não)
  return comChave(undefined, () => {
    const g = grafoCom({ etapa: "VENDA" });
    const d = decideNext({ grafo: g, execucao: novaExecucao({ clientId: "c", runId: "r", grafo: g, conta }), evento: ev(seg10).evento, contato: contato({ ultimaMensagemEm: seg10 }), politica: politicaWhatsApp, agora: seg10 });
    assert.equal(d.efeitos[0]?.tipo === "enviar" && d.efeitos[0].texto.startsWith("nao"), true);
  });
});

test("4.9 revisão: relógio inválido responde não, sem lançar", async () => {
  await comChave("1", () => {
    const ruim = new Date("invalido");
    assert.equal(avaliarCondicaoV2({ horario: { de: 8, ate: 18 } }, contato(), ruim).sim, false);
    assert.equal(avaliarCondicaoV2({ janela: "aberta" }, contato({ ultimaMensagemEm: seg10 }), ruim).sim, false);
    assert.equal(horaBrt(ruim).dia, -1);
  });
});
