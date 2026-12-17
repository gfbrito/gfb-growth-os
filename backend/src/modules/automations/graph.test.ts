/**
 *   cd backend && node --import tsx --test src/modules/automations/graph.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { SCHEMA_VERSION, SIDE_EFFECT_POR_TIPO, TIPOS_NO, validarGrafo, type Grafo } from "./graph.js";

// 4.4: nós mover_etapa e criar_tarefa só existem com a chave; cada arquivo de teste roda no seu processo.
process.env.AUTOMATIONS_WHATSAPP_ENABLED = "1";

const base: Grafo = {
  schemaVersion: 1,
  id: "g",
  gatilho: { tipo: "comentario", palavras: ["QUERO"] },
  inicio: "oi",
  nos: [
    { id: "oi", tipo: "mensagem", sideEffect: "envio", texto: "Oi" },
    { id: "fim", tipo: "fim", sideEffect: "nenhum" },
  ],
  arestas: [{ de: "oi", rotulo: "proximo", para: "fim" }],
};

test("schemaVersion 1 e lista fechada de tipos de nó", () => {
  assert.equal(SCHEMA_VERSION, 1);
  assert.deepEqual([...TIPOS_NO], [
    "mensagem", "botoes", "espera", "condicao", "etiqueta", "campo", "humano", "pedir_dado", "iniciar_lead",
    "mover_etapa", "criar_tarefa", "fim", "resposta_publica", "modelo",
  ]);
  assert.deepEqual(Object.keys(SIDE_EFFECT_POR_TIPO).sort(), [...TIPOS_NO].sort());
});

test("grafo válido não tem erro", () => {
  assert.deepEqual(validarGrafo(base), []);
});

test("recusa versão, tipo fora da lista, sideEffect errado, aresta solta e rótulo desconhecido", () => {
  const ruim = {
    ...base,
    schemaVersion: 2,
    nos: [
      { id: "oi", tipo: "mensagem", sideEffect: "nenhum", texto: "Oi" },
      { id: "x", tipo: "sorteio", sideEffect: "nenhum" },
      { id: "fim", tipo: "fim", sideEffect: "nenhum" },
    ],
    arestas: [
      { de: "oi", rotulo: "proximo", para: "nada" },
      { de: "fim", rotulo: "sim", para: "oi" },
    ],
  } as unknown as Grafo;
  const erros = validarGrafo(ruim).join("\n");
  assert.match(erros, /schemaVersion/);
  assert.match(erros, /tipo desconhecido: sorteio/);
  assert.match(erros, /sideEffect de oi/);
  assert.match(erros, /aresta oi -> nada/);
  assert.match(erros, /rótulo "sim" não vale para fim/);
});

test("sideEffect ausente reprova", () => {
  const sem = { ...base, nos: [{ id: "oi", tipo: "mensagem", texto: "Oi" }, base.nos[1]] } as unknown as Grafo;
  assert.match(validarGrafo(sem).join("\n"), /sideEffect de oi/);
});

test("nó sem a aresta obrigatória reprova", () => {
  const g: Grafo = { ...base, arestas: [] };
  assert.match(validarGrafo(g).join("\n"), /oi precisa da aresta "proximo"/);
});

test("4.4: mover etapa só para etapa do funil sem detalhe; tarefa com título de 1 a 200", () => {
  const com = (no: Record<string, unknown>) =>
    validarGrafo({ ...base, inicio: "n", nos: [{ id: "n", ...no } as never, base.nos[1]], arestas: [{ de: "n", rotulo: "proximo", para: "fim" }] }).join("\n");
  assert.equal(com({ tipo: "mover_etapa", sideEffect: "crm", etapa: "QUALIFICADO" }), "");
  assert.equal(com({ tipo: "criar_tarefa", sideEffect: "atendimento", titulo: "Ligar" }), "");
  for (const etapa of ["DESQUALIFICADO", "qualificado", "", undefined]) {
    assert.match(com({ tipo: "mover_etapa", sideEffect: "crm", etapa }), /etapa inválida em n/, String(etapa));
  }
  for (const titulo of ["", "   ", "x".repeat(201), 3, undefined]) {
    assert.match(com({ tipo: "criar_tarefa", sideEffect: "atendimento", titulo }), /título da tarefa inválido em n/, String(titulo));
  }
  assert.equal(com({ tipo: "criar_tarefa", sideEffect: "atendimento", titulo: "x".repeat(200) }), "");
});

test("4.4: chave desligada recusa mover_etapa e criar_tarefa (fluxo do Instagram também)", () => {
  const antes = process.env.AUTOMATIONS_WHATSAPP_ENABLED;
  delete process.env.AUTOMATIONS_WHATSAPP_ENABLED;
  try {
    for (const no of [{ tipo: "mover_etapa", sideEffect: "crm", etapa: "QUALIFICADO" }, { tipo: "criar_tarefa", sideEffect: "atendimento", titulo: "Ligar" }]) {
      const g = { ...base, inicio: "n", nos: [{ id: "n", ...no } as never, base.nos[1]], arestas: [{ de: "n", rotulo: "proximo", para: "fim" }] };
      assert.match(validarGrafo(g).join("\n"), /nó exige AUTOMATIONS_WHATSAPP_ENABLED: n/);
    }
    assert.deepEqual(validarGrafo(base), []);
  } finally {
    process.env.AUTOMATIONS_WHATSAPP_ENABLED = antes;
  }
});

// IG.6/c: nó resposta_publica atrás de IG_PUBLIC_REPLY_ENABLED.
function comPublica(texto: unknown): Grafo {
  return {
    ...base,
    inicio: "pub",
    nos: [{ id: "pub", tipo: "resposta_publica", sideEffect: "publico", texto } as never, ...base.nos],
    arestas: [{ de: "pub", rotulo: "proximo", para: "oi" }, ...base.arestas],
  };
}

function comChave<T>(valor: string | undefined, fn: () => T): T {
  const antes = process.env.IG_PUBLIC_REPLY_ENABLED;
  if (valor === undefined) delete process.env.IG_PUBLIC_REPLY_ENABLED;
  else process.env.IG_PUBLIC_REPLY_ENABLED = valor;
  try {
    return fn();
  } finally {
    if (antes === undefined) delete process.env.IG_PUBLIC_REPLY_ENABLED;
    else process.env.IG_PUBLIC_REPLY_ENABLED = antes;
  }
}

test("IG.6/c: chave desligada, resposta_publica é tipo desconhecido (como antes)", () => {
  for (const v of [undefined, "0", "true"]) {
    const erros = comChave(v, () => validarGrafo(comPublica("Te chamei no Direct!")));
    assert.ok(erros.includes("tipo desconhecido: resposta_publica"), String(v));
  }
});

test("IG.6/c: chave ligada, resposta_publica com texto vale; sem texto não", () => {
  comChave("1", () => {
    assert.deepEqual(validarGrafo(comPublica("Te chamei no Direct!")), []);
    assert.deepEqual(validarGrafo(comPublica("  ")), ["pub precisa do texto da resposta pública"]);
    assert.deepEqual(validarGrafo(comPublica(undefined)), ["pub precisa do texto da resposta pública"]);
    const semAresta = { ...comPublica("ok"), arestas: base.arestas };
    assert.deepEqual(validarGrafo(semAresta), ['pub precisa da aresta "proximo"']);
  });
});

test("variável desconhecida no texto reprova; first_name e username passam", async () => {
  const { VARIAVEIS } = await import("./graph.js");
  assert.deepEqual([...VARIAVEIS], ["first_name", "username"]);
  const com = (texto: string): Grafo => ({ ...base, nos: [{ id: "oi", tipo: "mensagem", sideEffect: "envio", texto }, base.nos[1]] });
  assert.deepEqual(validarGrafo(com("Oi {{first_name}}, {{ username }}")), []);
  assert.deepEqual(validarGrafo(com("Oi {{nome}}")), ["variável desconhecida em oi: nome"]);
  assert.deepEqual(validarGrafo(com("Oi {{ email }}")), ["variável desconhecida em oi: email"]);
  const pedir: Grafo = {
    ...base,
    nos: [{ id: "oi", tipo: "pedir_dado", sideEffect: "envio", texto: "Qual seu e-mail?", textoInvalido: "{{x}} inválido", dado: "email", campo: "email" }, base.nos[1]],
    arestas: [{ de: "oi", rotulo: "valido", para: "fim" }, { de: "oi", rotulo: "invalido", para: "oi" }],
  };
  assert.deepEqual(validarGrafo(pedir), ["variável desconhecida em oi: x"]);
});

test("grafos dos cenários continuam válidos", async () => {
  const { grafoGuia, grafoLembrete, grafoEmail } = await import("./cenarios.js");
  for (const g of [grafoGuia, grafoLembrete, grafoEmail]) assert.deepEqual(validarGrafo(g), [], g.id);
});
