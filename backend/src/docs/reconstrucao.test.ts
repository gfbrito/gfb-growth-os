/**
 * Liga docs/RECONSTRUCAO.md ao código: toda variável lida pelo backend tem que estar no roteiro, só pelo nome.
 *   cd backend && node --import tsx --test src/docs/reconstrucao.test.ts
 */
import { test as nodeTest } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FLAGS, OTHER_ENV } from "../config/flags.js";

const aqui = path.dirname(fileURLToPath(import.meta.url));
const raiz = path.resolve(aqui, "../../..");
// O pacote do Docker leva só backend/; lá docs/ não existe e estes testes pulam.
const semDocs = !fs.existsSync(path.join(raiz, "docs"));
const test = (nome: string, fn: () => void) =>
  nodeTest(nome, { skip: semDocs && "docs/ fora do pacote do backend" }, fn);
const texto = semDocs ? "" : fs.readFileSync(path.join(raiz, "docs/RECONSTRUCAO.md"), "utf8");
const linhas = texto.split("\n");

/** Chaves em maiúsculas dentro do z.object({...}) de config/env.ts. */
function nomesDoEsquema(): string[] {
  const fonte = fs.readFileSync(path.join(aqui, "../config/env.ts"), "utf8").split("\n");
  const ini = fonte.findIndex((l) => /^const envSchema = z\.object\(\{/.test(l));
  assert.ok(ini >= 0, "não achei z.object({ em config/env.ts");
  const fim = fonte.findIndex((l, i) => i > ini && /^\}\);/.test(l));
  assert.ok(fim > ini, "não achei o fim do z.object em config/env.ts");
  const nomes: string[] = [];
  for (const l of fonte.slice(ini + 1, fim)) {
    const m = /^ {2}([A-Z][A-Z0-9_]*):/.exec(l);
    if (m) nomes.push(m[1]);
  }
  return nomes;
}

test("o esquema do env.ts foi lido", () => {
  const n = nomesDoEsquema();
  assert.ok(n.includes("DATABASE_URL") && n.includes("JWT_ACCESS_SECRET"), "leitura do esquema falhou");
});

test("todo nome do código está no roteiro", () => {
  const nomes = [...nomesDoEsquema(), ...Object.keys(FLAGS), ...Object.keys(OTHER_ENV)];
  for (const n of nomes) {
    // O nome tem que ser a primeira célula de uma linha de tabela, não só aparecer numa descrição.
    const aparece = new RegExp(`^\\| \`${n}\` \\|`, "m").test(texto);
    assert.ok(aparece, `${n}: acrescente em docs/RECONSTRUCAO.md, só o nome`);
  }
});

test("nenhum valor de segredo no texto", () => {
  const re = /\b([A-Z0-9_]*(?:_KEY|_SECRET|_TOKEN|_PASS|DATABASE_URL))\s*[=:]\s*(\S+)/;
  for (const l of linhas) {
    const m = re.exec(l);
    assert.ok(!m, `parece valor de segredo (${m?.[1]}): ${l}`);
  }
});

test("o filtro de segredo pega DATABASE_URL e as formas com espaço ou dois pontos", () => {
  const re = /\b([A-Z0-9_]*(?:_KEY|_SECRET|_TOKEN|_PASS|DATABASE_URL))\s*[=:]\s*(\S+)/;
  for (const l of ["DATABASE_URL=postgres://u:p@h/db", "APP_ENCRYPTION_KEY=abc", "JWT_ACCESS_SECRET = abc", "X_TOKEN: abc"]) {
    assert.ok(re.test(l), l);
  }
});

test("o aviso PROVISÓRIO vem logo depois do título", () => {
  assert.ok(linhas[0].startsWith("# "));
  const prox = linhas.slice(1).find((l) => l.trim() !== "");
  assert.equal(prox, "PROVISÓRIO: roteiro sem ensaio; o tempo de 2 h não foi medido (D86 aberta).");
});

test("as seções estão na ordem", () => {
  const ordem = [
    "## O que precisa existir antes",
    "## Serviços",
    "## Variáveis por serviço",
    "## Restaurar o banco",
    "## Conferência",
    "## Cronômetro",
    "## O que este roteiro não cobre",
  ];
  const pos = ordem.map((t) => linhas.indexOf(t));
  pos.forEach((p, i) => assert.ok(p >= 0, `falta a seção: ${ordem[i]}`));
  for (let i = 1; i < pos.length; i++) assert.ok(pos[i] > pos[i - 1], `fora de ordem: ${ordem[i]}`);
});

test("os serviços e a pendência da cópia externa estão no texto", () => {
  for (const t of ["growthos-db", "growthos-backend", "growthos-frontend", "pendente (P1 completo, D42)", "cliente.gfbdigital.com.br"]) {
    assert.ok(texto.includes(t), `falta citar ${t}`);
  }
});

test("cada caminho citado entre crases existe no repositório", () => {
  const caminhos = new Set<string>();
  for (const m of texto.matchAll(/`([^`\s]+)`/g)) {
    const t = m[1].replace(/:\d+(-\d+)?$/, "");
    if (/^(docs|scripts|backend|frontend)\//.test(t)) caminhos.add(t);
  }
  assert.ok(caminhos.size > 0);
  for (const c of caminhos) assert.ok(fs.existsSync(path.join(raiz, c)), `caminho não existe: ${c}`);
});

test("sem travessão (U+2014)", () => {
  assert.ok(!texto.includes("—"));
});
