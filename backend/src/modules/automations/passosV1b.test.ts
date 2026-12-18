/**
 * IG.7b/2: passos v1, parte 2 (condição `ref`, pedir dado com 2 tentativas, pedido de ajuda, link rastreado)
 * e os pendentes da IG.7b/1 (limite em bytes, textoInvalido, chave simples, erro de janela no laço). Puro.
 *   cd backend && node --import tsx --test src/modules/automations/passosV1b.test.ts
 */
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { decideNext, novaExecucao, type ContatoCanal, type Evento, type Execucao } from "./engine.js";
import { validarGrafo, type Grafo, type No } from "./graph.js";
import { politicaInstagramSimulada } from "./policy.js";
import { bytesPiorCaso, errosPassosV1, TEXTO_DIRECT_UTIL_BYTES, temChaveSolta } from "./passosV1.js";
import {
  CAMPOS_MAX_CONTATO, dominioPermitido, dominioValido, ehEncurtador, errosPassosV1b, idAuxiliar, LINK_SIMULADO, linkValido,
  MARCA_LINK, normalizarDominio, NOTA_AJUDA, passosV1bOn, pediuAjuda, reservaLinkBytes, SUFIXO_AJUDA, SUFIXO_DADO,
  validarDado,
} from "./passosV1b.js";
import { MOTIVO_DADO_SEM_ESPACO } from "./engine.js";
import { assinarClique, chaveClique, ehRobo, execucaoDoClique, urlRastreada } from "./linkRastreado.js";
import { simular } from "./simulador.js";
import { stepKey } from "./stepKey.js";

const conta = { id: "conta-ig-1", provider: "instagram", scope: "instagram_manage_messages" };
const t0 = new Date("2026-12-13T10:00:00Z");
const mais = (min: number) => new Date(t0.getTime() + min * 60_000);
const contato = (extra: Partial<ContatoCanal> = {}): ContatoCanal => ({ id: "c1", ultimaMensagemEm: t0, saiu: false, etiquetas: [], campos: {}, ...extra });
const exec = (g: Grafo, c = conta): Execucao => novaExecucao({ clientId: "cli-1", runId: "run-1", grafo: g, conta: c });
const comentario = (texto: string, em = t0): Evento => ({ id: "ev-1", tipo: "comentario", texto, em });
const msg = (texto: string, em: Date, id = `ev-${texto}`): Evento => ({ id, tipo: "mensagem", texto, em });

/** A /2 só vale com a /1 ligada (revisão IG.7b/2, decisão 1). */
const ligar = () => {
  process.env.IG_FLOW_STEPS_V1B_ENABLED = "1";
  process.env.IG_FLOW_STEPS_V1_ENABLED = "1";
};
afterEach(() => {
  delete process.env.IG_FLOW_STEPS_V1B_ENABLED;
  delete process.env.IG_FLOW_STEPS_V1_ENABLED;
});

function grafo(nos: No[], arestas: Grafo["arestas"], inicio = nos[0]!.id): Grafo {
  return { schemaVersion: 1, id: "g", gatilho: { tipo: "comentario", palavras: ["QUERO"] }, inicio, nos, arestas };
}
const fim: No = { id: "fim", tipo: "fim", sideEffect: "nenhum" };
const BASE = "https://painel.exemplo.com";
const lim = { bytesPiorCaso, utilBytes: TEXTO_DIRECT_UTIL_BYTES, baseUrl: BASE };

/** Pede e-mail; válido agradece, "não informou" termina noutra mensagem. */
const gDado = (invalidoPara = "semEmail"): Grafo => grafo(
  [
    { id: "pede", tipo: "pedir_dado", sideEffect: "envio", texto: "Qual seu e-mail?", textoInvalido: "Não entendi, manda de novo?", dado: "email", campo: "email" },
    { id: "obrigado", tipo: "mensagem", sideEffect: "envio", texto: "Obrigado!" },
    { id: "semEmail", tipo: "mensagem", sideEffect: "envio", texto: "Sem problema." },
    fim,
  ],
  [
    { de: "pede", rotulo: "valido", para: "obrigado" },
    { de: "pede", rotulo: "invalido", para: invalidoPara },
    { de: "obrigado", rotulo: "proximo", para: "fim" },
    { de: "semEmail", rotulo: "proximo", para: "fim" },
  ],
);

function passo(g: Grafo, e: Execucao, ev: Evento, c = contato()) {
  return decideNext({ grafo: g, execucao: e, evento: ev, contato: c, politica: politicaInstagramSimulada, agora: ev.em });
}

test("pedir dado (chave ligada): errada pede de novo com outra chave; 2ª errada segue por 'não informou'", () => {
  ligar();
  const g = gDado();
  const r1 = passo(g, exec(g), comentario("QUERO"));
  assert.equal(r1.efeitos.length, 1);
  assert.match((r1.efeitos[0] as { texto: string }).texto, /^Qual seu e-mail\?/);
  const r2 = passo(g, r1.proximoEstado, msg("nao sei", mais(1)));
  assert.equal(r2.efeitos.length, 1);
  const repete = r2.efeitos[0]!;
  assert.ok(repete.tipo === "enviar");
  assert.equal(repete.texto, "Não entendi, manda de novo?");
  assert.equal(repete.nodeId, "pede");
  assert.equal(repete.passagem, 2);
  assert.notEqual(repete.chave, r1.efeitos[0]!.chave);
  assert.equal(r2.proximoEstado.status, "esperando");
  const r3 = passo(g, r2.proximoEstado, msg("ainda nao", mais(2)));
  assert.deepEqual(r3.efeitos.map((e) => e.nodeId), ["semEmail"]);
  assert.equal(r3.proximoEstado.status, "concluida");
  assert.equal(r3.proximoEstado.campos.email, undefined);
  assert.deepEqual(r3.proximoEstado.dadoTentativas ?? {}, {});
});

test("pedir dado: válido grava o campo no contato (linha própria, valor normalizado) e segue por 'valido'", () => {
  ligar();
  const g = gDado();
  const r1 = passo(g, exec(g), comentario("QUERO"));
  const r2 = passo(g, r1.proximoEstado, msg("errado", mais(1)));
  const r3 = passo(g, r2.proximoEstado, msg("  Ana@Exemplo.com ", mais(2)));
  assert.deepEqual(r3.efeitos.map((e) => [e.tipo, e.nodeId]), [["campo", `pede${SUFIXO_DADO}`], ["enviar", "obrigado"]]);
  const campo = r3.efeitos[0]!;
  assert.ok(campo.tipo === "campo");
  assert.equal(campo.valor, "ana@exemplo.com");
  assert.equal(campo.dadoDaPessoa, true);
  assert.equal(campo.chave, stepKey({ clientId: "cli-1", runId: "run-1", nodeId: `pede${SUFIXO_DADO}`, passagem: 2 }));
  assert.equal(r3.proximoEstado.campos.email, "ana@exemplo.com");
  assert.equal(validarDado("telefone", "+55 (11) 98888-7777"), "5511988887777");
});

test("pedir dado: SAIR para sem contar tentativa nem gravar campo; 'humano' passa para a equipe", () => {
  ligar();
  const g = gDado();
  const r1 = passo(g, exec(g), comentario("QUERO"));
  const sair = passo(g, r1.proximoEstado, msg("SAIR", mais(1)));
  assert.deepEqual(sair.efeitos, []);
  assert.equal(sair.proximoEstado.status, "parada");
  assert.equal(sair.proximoEstado.motivo, "saída");
  assert.deepEqual(sair.proximoEstado.campos, {});
  assert.equal(sair.proximoEstado.dadoTentativas, undefined);

  const r2 = passo(g, r1.proximoEstado, msg("errado", mais(1)));
  const ajuda = passo(g, r2.proximoEstado, msg("Quero falar com uma pessoa!", mais(2)));
  assert.deepEqual(ajuda.efeitos.map((e) => [e.tipo, e.nodeId]), [["humano", `pede${SUFIXO_AJUDA}`]]);
  assert.equal((ajuda.efeitos[0] as { nota: string }).nota, NOTA_AJUDA);
  assert.equal(ajuda.proximoEstado.status, "humano");
  assert.ok(pediuAjuda("HUMANO."));
  assert.ok(pediuAjuda("atendente"));
  assert.ok(!pediuAjuda("sou humano sim"));
});

test("pedir dado com a chave desligada: igual a antes (errada já segue por 'invalido', sem campo no contato)", () => {
  const g = gDado();
  const r1 = passo(g, exec(g), comentario("QUERO"));
  const r2 = passo(g, r1.proximoEstado, msg("errado", mais(1)));
  assert.deepEqual(r2.efeitos.map((e) => e.nodeId), ["semEmail"]);
  const r3 = passo(g, r1.proximoEstado, msg("a@b.com", mais(1)));
  assert.deepEqual(r3.efeitos.map((e) => e.tipo), ["enviar"]);
  assert.equal(r3.proximoEstado.campos.email, "a@b.com");
});

test("pedir dado no WhatsApp segue como antes mesmo com a chave ligada", () => {
  ligar();
  const g = gDado();
  const wa = { id: "wa-1", provider: "whatsapp", scope: "CLIENT" };
  const politica = { ...politicaInstagramSimulada, windowFor: () => ({ aberta: true, fechaEm: null, motivo: null }) };
  const e0 = { ...exec(g, wa), status: "esperando" as const, noAtual: "pede", visitas: { pede: 1 }, esperandoDesde: t0.toISOString() };
  const r = decideNext({ grafo: g, execucao: e0, evento: msg("errado", mais(1)), contato: contato(), politica, agora: mais(1) });
  assert.deepEqual(r.efeitos.map((e) => e.nodeId), ["semEmail"]);
});

test("condição ref: compara com a origem do contato; sem chave, a forma é ignorada como antes", () => {
  const g = grafo(
    [
      { id: "se", tipo: "condicao", sideEffect: "nenhum", se: { ref: "promo" } },
      { id: "sim", tipo: "mensagem", sideEffect: "envio", texto: "Veio da promo" },
      { id: "nao", tipo: "mensagem", sideEffect: "envio", texto: "Oi" },
      fim,
    ],
    [
      { de: "se", rotulo: "sim", para: "sim" },
      { de: "se", rotulo: "nao", para: "nao" },
      { de: "sim", rotulo: "proximo", para: "fim" },
      { de: "nao", rotulo: "proximo", para: "fim" },
    ],
  );
  const desligada = passo(g, exec(g), comentario("QUERO"), contato({ origemRef: "promo" }));
  assert.deepEqual(desligada.efeitos.map((e) => e.nodeId), ["nao"]);
  ligar();
  assert.deepEqual(validarGrafo(g), []);
  const sim = passo(g, exec(g), comentario("QUERO"), contato({ origemRef: "promo" }));
  assert.deepEqual(sim.efeitos.map((e) => e.nodeId), ["sim"]);
  assert.match(sim.avaliacoes?.[0]?.texto ?? "", /ref "promo"\? sim/);
  const outro = passo(g, exec(g), comentario("QUERO"), contato({ origemRef: "outra" }));
  assert.deepEqual(outro.efeitos.map((e) => e.nodeId), ["nao"]);
  const sem = passo(g, exec(g), comentario("QUERO"));
  assert.deepEqual(sem.efeitos.map((e) => e.nodeId), ["nao"]);
  const ruim = { ...g, nos: g.nos.map((n) => (n.id === "se" ? { ...n, se: { ref: " " } } : n)) } as Grafo;
  assert.ok(validarGrafo(ruim).some((e) => /ref inválido/.test(e)));
});

const gLink = (link: string, extra: Partial<Record<string, unknown>> = {}): Grafo => grafo(
  [
    { id: "oi", tipo: "mensagem", sideEffect: "envio", texto: "Oi {{first_name}}, veja:", link, ...extra } as No,
    fim,
  ],
  [{ de: "oi", rotulo: "proximo", para: "fim" }],
);

test("link: marca no fim do texto antes do aviso; desligada, o link é ignorado", () => {
  const g = gLink("https://loja.exemplo.com.br/produto");
  const off = passo(g, exec(g), comentario("QUERO"));
  const e0 = off.efeitos[0]!;
  assert.ok(e0.tipo === "enviar" && !e0.link && !e0.texto.includes(MARCA_LINK));
  ligar();
  const on = decideNext({ grafo: g, execucao: exec(g), evento: comentario("QUERO"), contato: contato(), politica: politicaInstagramSimulada, agora: t0, variaveis: { first_name: "Ana" } });
  const e1 = on.efeitos[0]!;
  assert.ok(e1.tipo === "enviar");
  assert.equal(e1.link, true);
  assert.equal(e1.texto, `Oi Ana, veja:\n${MARCA_LINK}\n\nMensagem automática.`);
  const sim = simular({ grafo: g, clientId: "cli-1", conta, contato: contato() }, [{ evento: comentario("QUERO") }]);
  assert.ok(sim.linhas.some((l) => l.includes(LINK_SIMULADO) && !l.includes(MARCA_LINK)));
});

test("link: regras da publicação (https, encurtador, imagem junto, texto com o link no limite)", () => {
  assert.deepEqual(errosPassosV1b(gLink("https://loja.exemplo.com.br/p?x=1"), lim), []);
  assert.ok(errosPassosV1b(gLink("http://loja.exemplo.com.br"), lim).some((e) => /https válido/.test(e)));
  assert.ok(errosPassosV1b(gLink("https://user:x@loja.exemplo.com.br"), lim).some((e) => /https válido/.test(e)));
  assert.ok(errosPassosV1b(gLink("https://loja.exemplo.com.br:8443/"), lim).some((e) => /https válido/.test(e)));
  assert.ok(errosPassosV1b(gLink("https://bit.ly/abc"), lim).some((e) => /encurtador/.test(e)));
  assert.ok(errosPassosV1b(gLink("https://x.exemplo.com", { imagem: "https://cdn.exemplo.com/a.png", texto: "" }), lim).some((e) => /imagem vai sozinha/.test(e)));
  assert.ok(errosPassosV1b(gLink("https://x.exemplo.com", { texto: "a".repeat(TEXTO_DIRECT_UTIL_BYTES - 100) }), lim).some((e) => /com o link passa/.test(e)));
  // Reserva calculada pela base configurada (decisão 5), não fixa: base longa reprova o mesmo texto.
  const texto = "a".repeat(TEXTO_DIRECT_UTIL_BYTES - reservaLinkBytes(BASE) - 40);
  assert.deepEqual(errosPassosV1b(gLink("https://x.exemplo.com", { texto }), lim), []);
  assert.ok(errosPassosV1b(gLink("https://x.exemplo.com", { texto }), { ...lim, baseUrl: `https://${"p".repeat(60)}.exemplo.com` }).some((e) => /com o link passa/.test(e)));
  assert.ok(errosPassosV1b(gLink("https://x.exemplo.com"), { ...lim, baseUrl: "" }).some((e) => /PUBLIC_BASE_URL/.test(e)));
  assert.ok(linkValido("https://a.exemplo.com/x"));
  assert.ok(!linkValido("https://10.0.0.1/x"));
  assert.ok(ehEncurtador("https://www.bit.ly/x"));
  assert.ok(dominioPermitido("https://loja.exemplo.com.br/a", ["exemplo.com.br"]));
  assert.ok(dominioPermitido("https://exemplo.com.br/a", ["Exemplo.com.br."]));
  assert.ok(!dominioPermitido("https://exemplo.com.br.mal.com/a", ["exemplo.com.br"]));
  assert.ok(!dominioPermitido("https://outroexemplo.com.br/a", ["exemplo.com.br"]));
  assert.ok(dominioValido("exemplo.com.br"));
  assert.ok(!dominioValido("https://exemplo.com.br"));
  assert.ok(!dominioValido("exemplo"));
});

test("pedir dado: regras da publicação (campo, dado, 'invalido' não volta para o mesmo passo)", () => {
  assert.deepEqual(errosPassosV1b(gDado(), lim), []);
  assert.ok(errosPassosV1b(gDado("pede"), lim).some((e) => /não pode voltar para o mesmo passo/.test(e)));
  const ruim = { ...gDado(), nos: gDado().nos.map((n) => (n.id === "pede" ? { ...n, campo: "E-mail" } : n)) } as Grafo;
  assert.ok(errosPassosV1b(ruim, lim).some((e) => /campo do contato/.test(e)));
});

test("URL rastreada: assinatura confere só para o mesmo token e execução; robôs não contam", () => {
  const env = { COOKIE_SECRET: "segredo-de-teste-0000", PUBLIC_BASE_URL: "https://painel.exemplo.com/" };
  const token = "a".repeat(32);
  const url = urlRastreada(token, "run_1_abc", env);
  const m = /^https:\/\/painel\.exemplo\.com\/r\/(a{32})\/(run_1_abc\.[A-Za-z0-9_-]{22})$/.exec(url);
  assert.ok(m, url);
  const chave = chaveClique(env);
  assert.equal(execucaoDoClique(token, m[2]!, chave), "run_1_abc");
  assert.equal(execucaoDoClique("b".repeat(32), m[2]!, chave), null);
  assert.equal(execucaoDoClique(token, `run_2_abc.${assinarClique(token, "run_1_abc", chave!)}`, chave), null);
  assert.equal(execucaoDoClique(token, m[2]!, null), null);
  assert.equal(chaveClique({}), null);
  assert.ok(ehRobo("facebookexternalhit/1.1"));
  assert.ok(ehRobo("meta-externalagent/1.1"));
  assert.ok(ehRobo(undefined));
  assert.ok(!ehRobo("Mozilla/5.0 (iPhone) Instagram 300.0"));
});

test("pendentes da IG.7b/1: limite em bytes, textoInvalido, chave simples e um erro de janela por nó no laço", () => {
  process.env.IG_FLOW_STEPS_V1_ENABLED = "1";
  // 900 "ç" são 900 caracteres e 1800 bytes: antes passava.
  const g1 = grafo([{ id: "m", tipo: "mensagem", sideEffect: "envio", texto: "ç".repeat(900) }, fim], [{ de: "m", rotulo: "proximo", para: "fim" }]);
  assert.ok(errosPassosV1(g1).some((e) => /passa do limite do Direct/.test(e)));
  assert.equal(bytesPiorCaso("ção"), 5);
  assert.equal(bytesPiorCaso("{{username}}"), 31);
  const g2 = { ...gDado(), nos: gDado().nos.map((n) => (n.id === "pede" ? { ...n, textoInvalido: "x".repeat(1500) } : n)) } as Grafo;
  assert.ok(errosPassosV1(g2).some((e) => /nova tentativa de pede passa do limite/.test(e)));
  assert.ok(temChaveSolta("Oi {first_name}"));
  assert.ok(temChaveSolta("Oi { username }"));
  assert.ok(!temChaveSolta("Oi {{first_name}}"));
  assert.ok(!temChaveSolta("Preço {10%}"));
  const laco = grafo(
    [
      { id: "m", tipo: "mensagem", sideEffect: "envio", texto: "Oi" },
      { id: "e", tipo: "espera", sideEffect: "nenhum", horas: 12 },
    ],
    [
      { de: "m", rotulo: "proximo", para: "e" },
      { de: "e", rotulo: "proximo", para: "m" },
    ],
  );
  const janela = errosPassosV1(laco).filter((e) => /antes de m passa da janela/.test(e));
  assert.equal(janela.length, 1);
});

test("revisão (decisão 1): a /2 só liga com a /1; sozinha, motor e publicação seguem como antes", () => {
  process.env.IG_FLOW_STEPS_V1B_ENABLED = "1";
  assert.equal(passosV1bOn(), false);
  const g = gDado();
  const r1 = passo(g, exec(g), comentario("QUERO"));
  assert.deepEqual(passo(g, r1.proximoEstado, msg("errado", mais(1))).efeitos.map((e) => e.nodeId), ["semEmail"], "sem a /1, a 2ª tentativa não vale");
  process.env.IG_FLOW_STEPS_V1_ENABLED = "1";
  delete process.env.IG_FLOW_STEPS_V1B_ENABLED;
  assert.equal(passosV1bOn(), false);
  process.env.IG_FLOW_STEPS_V1B_ENABLED = "1";
  assert.equal(passosV1bOn(), true);
});

test("revisão F5: linha extra do pedir dado nunca colide com nó do grafo; publicação recusa '#' no id", () => {
  ligar();
  assert.equal(idAuxiliar(gDado(), "pede", SUFIXO_DADO), `pede${SUFIXO_DADO}`);
  // Versão antiga com um nó chamado "pede#dado" (e "pede##dado"): a linha extra vai para o espaço reservado.
  const base = gDado();
  const g = grafo(
    [
      ...base.nos.filter((n) => n.id !== "obrigado"),
      { id: "pede#dado", tipo: "mensagem", sideEffect: "envio", texto: "Obrigado!" },
      { id: "pede##dado", tipo: "mensagem", sideEffect: "envio", texto: "nunca" },
    ],
    [
      ...base.arestas.map((a) => ({ ...a, de: a.de === "obrigado" ? "pede#dado" : a.de, para: a.para === "obrigado" ? "pede#dado" : a.para })),
      { de: "pede##dado", rotulo: "proximo", para: "fim" },
    ],
  );
  assert.equal(idAuxiliar(g, "pede", SUFIXO_DADO), "#dado:pede");
  const r1 = passo(g, exec(g), comentario("QUERO"));
  const r2 = passo(g, r1.proximoEstado, msg("ana@exemplo.com", mais(1)));
  assert.deepEqual(r2.efeitos.map((e) => [e.tipo, e.nodeId]), [["campo", "#dado:pede"], ["enviar", "pede#dado"]]);
  assert.equal(new Set(r2.efeitos.map((e) => e.chave)).size, 2, "duas chaves diferentes");
  // Pedido de ajuda: mesma regra para o outro sufixo.
  assert.equal(idAuxiliar({ nos: [{ id: "pede#ajuda" } as No] }, "pede", SUFIXO_AJUDA), "#ajuda:pede");
  assert.ok(errosPassosV1b(g, lim).some((e) => /pede#dado: o id do passo não pode ter "#"/.test(e)));
});

test("rev2 R2.3: linhas extras não colidem entre si nem com nós (p, p# e p#dado; os dois sufixos; ids com # no começo)", () => {
  const nos = (ids: string[]) => ({ nos: ids.map((id) => ({ id }) as No) });
  const casos = [
    ["p", "p#", "p#dado", "p##dado", "p#ajuda"],
    ["#dado:p", "p", "#", "##x"],
    ["a#", "a", "a##ajuda", "#ajuda:a"],
  ];
  for (const ids of casos) {
    const g = nos(ids);
    const aux = ids.flatMap((id) => [idAuxiliar(g, id, SUFIXO_DADO), idAuxiliar(g, id, SUFIXO_AJUDA)]);
    assert.equal(new Set(aux).size, aux.length, `auxiliares distintos: ${aux.join(" ")}`);
    for (const a of aux) assert.ok(!ids.includes(a), `${a} não é nó de ${ids.join(" ")}`);
    assert.equal(idAuxiliar(g, "p", SUFIXO_DADO), idAuxiliar(nos([...ids]), "p", SUFIXO_DADO), "determinístico");
  }
  // O caso da revisão: p e p# na mesma versão, ambos pedir dado, na 1ª e na 2ª passagem: chaves distintas.
  const base = gDado();
  const pede2 = { ...base.nos.find((n) => n.id === "pede")!, id: "pede#" } as No;
  const g = grafo(
    [...base.nos.map((n) => (n.id === "obrigado" ? { ...n, id: "pede#dado" } : n)), pede2],
    [
      ...base.arestas.map((a) => ({ ...a, de: a.de === "obrigado" ? "pede#dado" : a.de, para: a.para === "obrigado" ? "pede#" : a.para })),
      ...base.arestas.filter((a) => a.de === "pede").map((a) => ({ ...a, de: "pede#", para: a.para === "obrigado" ? "pede#dado" : a.para })),
    ],
  );
  ligar();
  const r1 = passo(g, exec(g), comentario("QUERO"));
  const r2 = passo(g, r1.proximoEstado, msg("ana@exemplo.com", mais(1)));
  const r3 = passo(g, r2.proximoEstado, msg("bia@exemplo.com", mais(2)));
  const campos = [...r2.efeitos, ...r3.efeitos].filter((e) => e.tipo === "campo");
  assert.deepEqual(campos.map((e) => e.nodeId), ["#dado:pede", "#dado:pede#"]);
  assert.equal(new Set([...r1.efeitos, ...r2.efeitos, ...r3.efeitos].map((e) => e.chave)).size, r1.efeitos.length + r2.efeitos.length + r3.efeitos.length);
});

test("revisão F8: validação do dado bate com o que o contato grava (e-mail, telefone, texto, limites)", () => {
  assert.equal(validarDado("email", "  Ana.B+x@Exemplo.COM.br "), "ana.b+x@exemplo.com.br");
  for (const ruim of ["a@b..com", "a..b@c.com", ".a@b.com", "a@-b.com", "a@b.c", "a b@c.com", "@b.com", "a@b", `${"a".repeat(65)}@b.com`, `${"a".repeat(600)}@example.com`, `a@${"b".repeat(250)}.com`]) {
    assert.equal(validarDado("email", ruim), null, ruim);
  }
  assert.equal(validarDado("telefone", "(11) 98888.7777"), "11988887777");
  for (const ruim of ["abc1234567890xyz", "11 9888-777", "+55 11 98888-7777 ramal 2", "55+11988887777", "1".repeat(14)]) {
    assert.equal(validarDado("telefone", ruim), null, ruim);
  }
  assert.equal(validarDado("texto", "  oi  "), "oi");
  assert.equal(validarDado("texto", "a".repeat(500)), "a".repeat(500));
  assert.equal(validarDado("texto", "a".repeat(501)), null);
  assert.equal(validarDado("texto", "   "), null);
});

test("revisão F8: contato sem espaço para campo novo não conta como gravado (passo pulado, segue por 'invalido')", () => {
  ligar();
  const g = gDado();
  const cheio = contato({ campos: Object.fromEntries(Array.from({ length: CAMPOS_MAX_CONTATO }, (_, i) => [`c${i}`, "x"])) });
  const r1 = passo(g, exec(g), comentario("QUERO"), cheio);
  const r2 = passo(g, r1.proximoEstado, msg("ana@exemplo.com", mais(1)), cheio);
  assert.deepEqual(r2.efeitos.map((e) => [e.tipo, e.nodeId]), [["pular", `pede${SUFIXO_DADO}`], ["enviar", "semEmail"]]);
  assert.equal((r2.efeitos[0] as { motivo: string }).motivo, MOTIVO_DADO_SEM_ESPACO);
  assert.equal(r2.proximoEstado.campos.email, undefined);
  // Campo que já existe no contato cheio: sobrescreve (cabe).
  const comEmail = contato({ campos: { ...cheio.campos, email: "velho@exemplo.com" } });
  const r3 = passo(g, passo(g, exec(g), comentario("QUERO"), comEmail).proximoEstado, msg("ana@exemplo.com", mais(1)), comEmail);
  assert.deepEqual(r3.efeitos.map((e) => e.tipo), ["campo", "enviar"]);
});

test("revisão: domínio da lista na mesma forma do host da URL (punycode, ponto no fim); caminho, porta e usuário recusados", () => {
  assert.equal(normalizarDominio("Café.Exemplo."), "xn--caf-dma.exemplo");
  assert.ok(dominioValido("café.exemplo.com"));
  assert.ok(dominioValido("xn--caf-dma.exemplo.com"));
  assert.ok(dominioPermitido("https://café.exemplo.com/x", [normalizarDominio("café.exemplo.com")]));
  for (const ruim of ["exemplo.com.br/x", "exemplo.com.br:443", "u@exemplo.com.br", "exemplo.com.br?x", "exemplo .com"]) assert.ok(!dominioValido(ruim), ruim);
  assert.ok(linkValido("https://loja.exemplo.com.br:443/p"), "443 é a porta da https");
  assert.ok(!linkValido("https://loja.exemplo.com.br:8443/p"));
});
