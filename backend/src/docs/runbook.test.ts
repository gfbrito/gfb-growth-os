/**
 * Liga docs/RUNBOOK.md ao código: todo alerta do backend e do vigia tem uma página.
 *   cd backend && node --import tsx --test src/docs/runbook.test.ts
 */
import { test as nodeTest } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { primeiraAcao } from "../modules/ops/alertLevels.js";

const aqui = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(aqui, "..");
const raiz = path.resolve(aqui, "../../..");
// O pacote do Docker leva só backend/; lá docs/ não existe e estes testes pulam.
const semDocs = !fs.existsSync(path.join(raiz, "docs"));
const test = (nome: string, fn: () => void) => nodeTest(nome, { skip: semDocs && "docs/ fora do pacote do backend" }, fn);
const ler = (rel: string) => (semDocs ? "" : fs.readFileSync(path.join(raiz, rel), "utf8"));
const existe = !semDocs && fs.existsSync(path.join(raiz, "docs/RUNBOOK.md"));
const texto = existe ? ler("docs/RUNBOOK.md") : "";
const linhas = texto.split("\n");

/** Troca comentários por espaço, mantendo as quebras de linha (os números de linha não mudam). */
export function semComentarios(fonte: string): string {
  let out = "";
  let i = 0;
  let aspa = "";
  while (i < fonte.length) {
    const c = fonte[i];
    const d = fonte[i + 1];
    if (aspa) {
      out += c;
      if (c === "\\") out += fonte[++i] ?? "";
      else if (c === aspa) aspa = "";
      i++;
    } else if (c === "/" && d === "/") {
      while (i < fonte.length && fonte[i] !== "\n") i++;
    } else if (c === "/" && d === "*") {
      i += 2;
      while (i < fonte.length && !(fonte[i] === "*" && fonte[i + 1] === "/")) out += fonte[i++] === "\n" ? "\n" : "";
      i += 2;
    } else {
      if (c === '"' || c === "'" || c === "`") aspa = c;
      out += c;
      i++;
    }
  }
  return out;
}

export interface Chave {
  chave: string;
  linha: number;
}

/** Chaves de toda chamada alertOps( com o primeiro argumento literal; o template vale até o primeiro ${. */
export function chavesDoTexto(fonte: string): Chave[] {
  const limpo = semComentarios(fonte);
  const achadas: Chave[] = [];
  for (const m of limpo.matchAll(/\balertOps\(\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/g)) {
    const chave = m[2].split("${")[0];
    if (chave.length < 3) continue;
    achadas.push({ chave, linha: limpo.slice(0, m.index).split("\n").length });
  }
  return achadas;
}

function arquivosTs(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...arquivosTs(p));
    else if (e.name.endsWith(".ts") && !e.name.endsWith(".test.ts")) out.push(p);
  }
  return out;
}

/** Prefixos da tabela de ops/alertLevels.ts. */
function prefixosDaTabela(): Chave[] {
  const f = fs.readFileSync(path.join(src, "modules/ops/alertLevels.ts"), "utf8").split("\n");
  const out: Chave[] = [];
  f.forEach((l, i) => {
    const m = /\bprefixo: "([^"]+)"/.exec(l);
    if (m) out.push({ chave: m[1], linha: i + 1 });
  });
  return out;
}

interface Pagina {
  titulo: string;
  corpo: string[];
}

export function paginas(md: string[]): Pagina[] {
  const out: Pagina[] = [];
  let atual: Pagina | null = null;
  for (const l of md) {
    if (l.startsWith("### ")) out.push((atual = { titulo: l, corpo: [] }));
    else if (/^#{1,2} /.test(l)) atual = null;
    else atual?.corpo.push(l);
  }
  return out;
}

/** Tipos do agendador (heartbeat.ts), para abrir a chave `scheduler-${kind}:`. */
function tiposDoAgendador(): string[] {
  const f = fs.readFileSync(path.join(src, "modules/ops/heartbeat.ts"), "utf8");
  const m = /kind: ((?:"[a-z]+"(?: \| )?)+);/.exec(f);
  assert.ok(m, "não achei os tipos em heartbeat.ts");
  return [...m[1].matchAll(/"([a-z]+)"/g)].map((x) => x[1]);
}

/** Chaves sem um título `### ` com essa chave inteira entre crases. */
export function semPagina(chaves: Chave[], arquivo: string, md: string[]): string[] {
  const titulos = new Set(paginas(md).flatMap((p) => [...p.titulo.matchAll(/`([^`]+)`/g)].map((m) => m[1])));
  const erros: string[] = [];
  for (const k of chaves) {
    // Chave montada com ${kind}: cada tipo precisa da própria página.
    const exigidas = k.chave === "scheduler-" ? tiposDoAgendador().map((t) => `scheduler-${t}:`) : [k.chave];
    for (const e of exigidas) {
      if (!titulos.has(e)) erros.push(`${e} (${arquivo}:${k.linha}): acrescente uma página em docs/RUNBOOK.md`);
    }
  }
  return erros;
}

const rel = (p: string) => path.relative(src, p);

test("docs/RUNBOOK.md existe", () => {
  assert.ok(existe, "falta docs/RUNBOOK.md");
});

test("toda chave de alertOps no código tem página", () => {
  const erros: string[] = [];
  const vistas = new Set<string>();
  for (const arq of arquivosTs(src)) {
    for (const k of chavesDoTexto(fs.readFileSync(arq, "utf8"))) {
      vistas.add(k.chave);
      erros.push(...semPagina([k], rel(arq), linhas));
    }
  }
  erros.push(...semPagina(prefixosDaTabela(), "modules/ops/alertLevels.ts", linhas));
  assert.ok(vistas.size >= 7, "a varredura achou poucas chaves; o padrão de leitura quebrou?");
  assert.deepEqual(erros, []);
});

test("os assuntos das mensagens do vigia estão no runbook", () => {
  const vigia = ler("docs/VIGIA.md").split("\n");
  const pega = (ini: string, fim: string) => {
    const a = vigia.findIndex((l) => l.startsWith(ini));
    const b = vigia.findIndex((l, i) => i > a && l.startsWith(fim));
    assert.ok(a >= 0 && b > a, `não achei o trecho "${ini}" em docs/VIGIA.md`);
    return vigia.slice(a + 1, b);
  };
  const itens = [...pega("Mensagens (assunto", "As horas saem"), ...pega("Quando avisa:", "Se o log novo")];
  const assuntos: string[] = [];
  for (const l of itens) {
    const m = /^- ((?:`[^`]+`(?: e )?)+):/.exec(l);
    if (m) for (const a of m[1].matchAll(/`([^`]+)`/g)) assuntos.push(a[1]);
  }
  assert.ok(assuntos.length >= 10, `achei só ${assuntos.length} assuntos no VIGIA.md`);
  for (const a of assuntos) assert.ok(texto.includes(`\`${a}\``), `${a} (docs/VIGIA.md): acrescente uma página em docs/RUNBOOK.md`);
});

test("toda seção ### tem as cinco linhas, na ordem", () => {
  const campos = ["**Sintoma:**", "**Causa provável:**", "**Primeira ação:**", "**Quem decide:**", "**Como desfazer:**"];
  const ps = paginas(linhas);
  assert.ok(ps.length > 0, "nenhuma página ### encontrada em docs/RUNBOOK.md");
  for (const p of ps) {
    const pos = campos.map((c) => p.corpo.findIndex((l) => l.startsWith(c)));
    pos.forEach((x, i) => assert.ok(x >= 0, `${p.titulo}: falta ${campos[i]}`));
    for (let i = 1; i < pos.length; i++) assert.ok(pos[i] > pos[i - 1], `${p.titulo}: ${campos[i]} fora de ordem`);
  }
});

test("a primeira ação das páginas do backend começa pelo texto do alertLevels", () => {
  for (const k of prefixosDaTabela()) {
    const p = paginas(linhas).find((x) => x.titulo.includes(`\`${k.chave}\``));
    assert.ok(p, `${k.chave}: sem página`);
    const l = p.corpo.find((x) => x.startsWith("**Primeira ação:**"));
    assert.ok(l?.startsWith(`**Primeira ação:** ${primeiraAcao(k.chave)}`), `${k.chave}: a primeira ação não começa pelo texto de primeiraAcao()`);
  }
});

test("as páginas mínimas existem", () => {
  const titulos = paginas(linhas).map((p) => p.titulo.toLowerCase());
  const minimas = ["fila parada", "chip-down:", "backup", "disco", "meta-token:", "deploy", "freio", "cliente saiu", "reclama", "número mestre", "meta restring"];
  for (const m of minimas) assert.ok(titulos.some((t) => t.includes(m)), `falta página com "${m}" no título`);
  assert.ok(titulos.some((t) => t.includes("quarentena") || t.includes("chip-down:")));
});

test("estrutura: seções e regra final", () => {
  for (const s of ["## Alertas do backend", "## Alertas do vigia", "## Casos sem alerta automático", "## Modelos de aviso", "## Páginas pendentes"]) {
    assert.ok(linhas.includes(s), `falta a seção: ${s}`);
  }
  assert.ok(texto.includes("Toda tarefa que cria alerta novo acrescenta a página aqui."));
});

test("nenhum valor de segredo, telefone ou e-mail real", () => {
  const re = /\b([A-Z0-9_]*(?:_KEY|_SECRET|_TOKEN|_PASS|DATABASE_URL))\s*[=:]\s*(\S+)/;
  const email = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
  const fone = /(?:\+?55\s?)?\(?\d{2}\)?\s?9?\d{4}-?\d{4}\b/;
  for (const l of linhas) {
    const m = re.exec(l);
    assert.ok(!m, `parece valor de segredo (${m?.[1]}): ${l}`);
    const e = email.exec(l);
    assert.ok(!e || e[0].includes("exemplo"), `e-mail real: ${l}`);
    assert.ok(!fone.test(l), `telefone: ${l}`);
  }
});

test("cada caminho citado entre crases existe no repositório", () => {
  const caminhos = new Set<string>();
  for (const m of texto.matchAll(/`([^`\s]+)`/g)) {
    const t = m[1].replace(/:\d+(-\d+)?$/, "");
    if (/^(docs|scripts|backend|frontend)\/[^*<>]+$/.test(t)) caminhos.add(t);
  }
  assert.ok(caminhos.size > 5);
  for (const c of caminhos) assert.ok(fs.existsSync(path.join(raiz, c)), `caminho não existe: ${c}`);
});

test("sem travessão (U+2014)", () => {
  assert.ok(!texto.includes("—"));
});

// A varredura sozinha, com texto sintético (roda mesmo sem docs/).
nodeTest("varredura: chave nova sem página reprova", () => {
  const ch = chavesDoTexto('void alertOps("fila-nova", "x");');
  assert.deepEqual(ch, [{ chave: "fila-nova", linha: 1 }]);
  const erros = semPagina(ch, "modules/x/y.ts", ["### Chip caiu (`chip-down:`)"]);
  assert.deepEqual(erros, ["fila-nova (modules/x/y.ts:1): acrescente uma página em docs/RUNBOOK.md"]);
  assert.deepEqual(semPagina(ch, "a.ts", ["### Fila nova (`fila-nova`)"]), []);
});

nodeTest("varredura: prefixo de título não cobre a chave", () => {
  const md = ["### Chip caiu (`chip-down:`)"];
  assert.equal(semPagina([{ chave: "chip", linha: 1 }], "a.ts", md).length, 1);
  const erros = semPagina([{ chave: "scheduler-", linha: 1 }], "a.ts", ["### A (`scheduler-stale:`)"]);
  assert.equal(erros.length, 2);
});

nodeTest("varredura: comentário é ignorado", () => {
  const f = ['// alertOps("fila-nova", "x");', "/* alertOps(", '"outra-chave") */', 'const u = "http://x"; alertOps("lead-x", "m");'].join("\n");
  assert.deepEqual(chavesDoTexto(f), [{ chave: "lead-x", linha: 4 }]);
});

nodeTest("varredura: template vira o prefixo e chamada em várias linhas é lida", () => {
  assert.deepEqual(chavesDoTexto("void alertOps(`chip-down:${x}`, m);"), [{ chave: "chip-down:", linha: 1 }]);
  assert.deepEqual(chavesDoTexto("void alertOps(\n  `scheduler-${k}:${n}`,\n m);"), [{ chave: "scheduler-", linha: 1 }]);
  assert.deepEqual(chavesDoTexto("alertOps(`${x}`, m); alertOps(chave, m);"), []);
});
