/**
 * Inventário das escritas na Graph: reprova escrita fora da lista fechada.
 * Lê o texto de backend/src; não importa código de produção.
 *   cd backend && node --import tsx --test src/modules/organic/graphWriteInventory.test.ts
 * Escrita nova: usar graphWrite em modules/instagram/ ou pedir inclusão na lista ao coordenador.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const GRAPH_FILE = "modules/organic/organic.graph.ts";
/** Lista fechada, com o motivo. */
const ALLOWED_FILES: Record<string, string> = {
  [GRAPH_FILE]: "define graphWrite; replyToComment usa graphWrite('reply_human')",
};
const IG_DIR = "modules/instagram/";

const isAllowed = (file: string) => file.startsWith(IG_DIR) || file in ALLOWED_FILES;

type Rule = { name: string; applies: (file: string) => boolean };
export type Violation = { file: string; line: number; rule: string };

const WRITE_PATH = /\/(?:messages|replies|comments|private_replies)(?![\w])|messenger_profile/;
const WRITE_METHOD = /method\s*:\s*["'`](?:POST|DELETE)["'`]/i;

/** Troca comentários por espaços, mantendo as linhas. Respeita aspas e template. */
export function stripComments(src: string): string {
  let out = "";
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === "/" && d === "/") {
      while (i < n && src[i] !== "\n") i++;
    } else if (c === "/" && d === "*") {
      i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) {
        out += src[i] === "\n" ? "\n" : " ";
        i++;
      }
      i += 2;
    } else if (c === '"' || c === "'" || c === "`") {
      out += c;
      i++;
      while (i < n && src[i] !== c) {
        if (src[i] === "\\") out += src[i++];
        if (i < n) out += src[i++];
      }
      if (i < n) out += src[i++];
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

const lineOf = (text: string, idx: number) => text.slice(0, idx).split("\n").length;

export function scanFile(file: string, text: string): Violation[] {
  const found: Violation[] = [];
  const code = stripComments(text);
  if (file !== GRAPH_FILE) {
    code.split("\n").forEach((l, i) => {
      if (/\bgraphPost\b/.test(l)) found.push({ file, line: i + 1, rule: "graphPost" });
    });
  }
  if (isAllowed(file)) return found;
  code.split("\n").forEach((l, i) => {
    if (/\bgraphWrite\s*\(/.test(l)) found.push({ file, line: i + 1, rule: "graphWrite(" });
  });
  for (const m of code.matchAll(/\bfetch\s*\(/g)) {
    const start = m.index!;
    const next = code.indexOf("fetch(", start + 6);
    const call = code.slice(start, next === -1 ? start + 600 : Math.min(next, start + 600));
    if (WRITE_METHOD.test(call) && WRITE_PATH.test(call)) {
      found.push({ file, line: lineOf(code, start), rule: "fetch POST/DELETE de escrita" });
    }
  }
  return found;
}

const explain = (v: Violation) =>
  `${v.file}:${v.line}: escrita na Graph fora da lista (${v.rule}). Use graphWrite em modules/instagram/ ou peça ao coordenador para incluir o arquivo na lista.`;

function listSources(root: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(root)) {
    const p = join(root, name);
    if (statSync(p).isDirectory()) out.push(...listSources(p));
    else if (name.endsWith(".ts") && !name.endsWith(".test.ts")) out.push(p);
  }
  return out;
}

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const rel = (f: string) => relative(SRC, f).split(sep).join("/");

test("nenhuma escrita na Graph fora da lista fechada", () => {
  const files = listSources(SRC);
  assert.ok(files.length > 50, "varredura não achou os arquivos de backend/src");
  const bad = files.flatMap((f) => scanFile(rel(f), readFileSync(f, "utf8")));
  assert.deepEqual(bad.map(explain), []);
});

test("graphPost não é mais exportado e graphWrite exige tipo", () => {
  const code = stripComments(readFileSync(join(SRC, GRAPH_FILE), "utf8"));
  assert.doesNotMatch(code, /export\s+async\s+function\s+graphPost/);
  assert.doesNotMatch(code, /\bgraphPost\b/);
  assert.match(code, /export\s+async\s+function\s+graphWrite<[^>]*>\(\s*_tipo:\s*GraphWriteKind\s*,/);
  assert.match(code, /export type GraphWriteKind = "dm" \| "reply_public" \| "reply_human" \| "setup"/);
});

test("replyToComment usa graphWrite('reply_human') em {commentId}/replies", () => {
  const code = stripComments(readFileSync(join(SRC, GRAPH_FILE), "utf8"));
  assert.match(code, /graphWrite<[^>]*>\(\s*"reply_human",\s*`\$\{commentId\}\/replies`,\s*token,\s*\{\s*message\s*\}/);
});

test("a lista fechada ainda bate com o código", () => {
  for (const f of Object.keys(ALLOWED_FILES)) {
    assert.match(readFileSync(join(SRC, f), "utf8"), /graphWrite/, `${f} saiu da lista: tire-o daqui`);
  }
});

test("CAPI e leads da Meta não são violação", () => {
  for (const f of ["modules/traffic/traffic.leadsMeta.ts", "modules/capi/capi.client.ts"]) {
    assert.deepEqual(scanFile(f, readFileSync(join(SRC, f), "utf8")), [], f);
  }
});

// Prova do teste: texto sintético.
const OUTSIDE = "modules/novo/envio.ts";
const rulesOf = (file: string, text: string) => scanFile(file, text).map((v) => v.rule);

test("reprova graphPost fora do organic.graph.ts", () => {
  assert.deepEqual(rulesOf(OUTSIDE, "await graphPost(p, t, {});"), ["graphPost", ]);
  assert.deepEqual(rulesOf("modules/instagram/send.ts", "await graphPost(p, t, {});"), ["graphPost"]);
  assert.deepEqual(rulesOf(GRAPH_FILE, "await graphPost(p, t, {});"), []);
});

test("reprova graphWrite( fora da lista", () => {
  assert.deepEqual(rulesOf(OUTSIDE, 'await graphWrite("dm", p, t, {});'), ["graphWrite("]);
  assert.deepEqual(rulesOf("modules/instagram/send.ts", 'await graphWrite("dm", p, t, {});'), []);
  assert.deepEqual(rulesOf(GRAPH_FILE, 'await graphWrite("reply_human", p, t, {});'), []);
});

test("reprova fetch POST para /messages e afins fora da lista", () => {
  const t = 'const r = await fetch(`${u}/me/messages`, {\n  method: "POST",\n  body: b,\n});';
  assert.deepEqual(rulesOf(OUTSIDE, t), ["fetch POST/DELETE de escrita"]);
  assert.deepEqual(rulesOf("modules/instagram/send.ts", t), []);
  for (const p of ["/x/replies", "/x/comments", "/x/private_replies", "/me/messenger_profile"]) {
    assert.equal(rulesOf(OUTSIDE, `fetch(\`\${u}${p}\`, { method: "DELETE" })`).length, 1, p);
  }
});

test("não reprova GET, nem POST em /events", () => {
  assert.deepEqual(rulesOf(OUTSIDE, "fetch(`${u}/x/comments`, { method: 'GET' })"), []);
  assert.deepEqual(rulesOf(OUTSIDE, "fetch(`${u}/${id}/events`, { method: 'POST' })"), []);
});

test("ignora comentário", () => {
  assert.deepEqual(rulesOf(OUTSIDE, "// graphPost(a)\n/* graphWrite('dm') */"), []);
});

test("a mensagem traz arquivo, linha e o que fazer", () => {
  const [v] = scanFile(OUTSIDE, "\n\ngraphPost(a);");
  const msg = explain(v);
  assert.match(msg, /modules\/novo\/envio\.ts:3:/);
  assert.match(msg, /coordenador/);
});
