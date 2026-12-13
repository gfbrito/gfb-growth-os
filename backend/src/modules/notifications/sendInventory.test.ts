/**
 * Inventário dos envios de WhatsApp: reprova envio fora da lista fechada.
 * Lê o texto de backend/src; não importa código de produção.
 *   cd backend && node --import tsx --test src/modules/notifications/sendInventory.test.ts
 * Chamada nova: passar pelo freio (sendGate) ou pedir inclusão na lista ao coordenador.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** Os 4 arquivos que chamam sendEvoGoText (a definição está em leadNotify.ts). */
const EVOGO_CALLERS = [
  "modules/notifications/leadNotify.ts",
  "modules/reports/report.send.ts",
  "modules/ops/alertOps.ts",
  "modules/notifications/leadNotify.admin.routes.ts",
];

/** Exceções já existentes, com o motivo. */
const EXCEPTIONS: Record<string, string> = {
  "modules/whatsapp/outbox.executor.ts": "único chamador de gateway.sendText e gateway.sendMedia; passa pelo sendGate",
  "modules/whatsapp/gateway.ts": "implementa o envio (EvoGo /send/text, Evolution /message/send*); só o outbox.executor o usa",
  "modules/whatsapp/evolutionClient.ts":
    "temporária: sendTextMessage e sendMediaMessage não têm chamador; sair da lista quando forem apagados",
};

const ALLOWED_SEND = new Set([...EVOGO_CALLERS, ...Object.keys(EXCEPTIONS)]);

type Rule = { name: string; re: RegExp; allowed: Set<string> };
const RULES: Rule[] = [
  { name: "sendEvoGoText", re: /\bsendEvoGoText\b/, allowed: new Set(EVOGO_CALLERS) },
  { name: "caminho /send/", re: /\/send\//, allowed: ALLOWED_SEND },
  { name: ".sendText( ou .sendMedia(", re: /\.send(?:Text|Media)\(/, allowed: ALLOWED_SEND },
  { name: "/message/send", re: /\/message\/send/, allowed: ALLOWED_SEND },
  { name: "sendTextMessage ou sendMediaMessage", re: /\bsend(?:Text|Media)Message\b/, allowed: ALLOWED_SEND },
];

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
        if (src[i] === "\\") { out += src[i++]; }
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

export type Violation = { file: string; line: number; rule: string };

export function scanFile(file: string, text: string): Violation[] {
  const found: Violation[] = [];
  const lines = stripComments(text).split("\n");
  for (const rule of RULES) {
    if (rule.allowed.has(file)) continue;
    lines.forEach((l, idx) => {
      if (rule.re.test(l)) found.push({ file, line: idx + 1, rule: rule.name });
    });
  }
  return found;
}

/** Toda chamada de sendEvoGoText abre com o tipo escrito como texto literal (L791). */
const KIND_CALL = /(?<!function\s+)\bsendEvoGoText\s*\(\s*(?!\s|["'](?:lead|report|test|ops)["']\s*,)/g;

export function scanKinds(file: string, text: string): Violation[] {
  const clean = stripComments(text);
  return [...clean.matchAll(KIND_CALL)].map((m) => ({
    file,
    line: clean.slice(0, m.index).split("\n").length,
    rule: "sendEvoGoText sem tipo",
  }));
}

const explain = (v: Violation) =>
  `${v.file}:${v.line}: envio fora da lista (${v.rule}). Passe pelo freio (sendGate) ou peça ao coordenador para incluir o arquivo na lista.`;

function listSources(root: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(root)) {
    const p = join(root, name);
    if (statSync(p).isDirectory()) out.push(...listSources(p));
    else if (name.endsWith(".ts") && !name.endsWith(".test.ts")) out.push(p);
  }
  return out;
}

test("nenhum envio de WhatsApp fora da lista fechada", () => {
  const src = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const files = listSources(src);
  assert.ok(files.length > 50, "varredura não achou os arquivos de backend/src");
  const bad = files.flatMap((f) => scanFile(relative(src, f).split(sep).join("/"), readFileSync(f, "utf8")));
  assert.deepEqual(bad.map(explain), []);
});

test("toda chamada de sendEvoGoText passa o tipo", () => {
  const src = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const bad = listSources(src).flatMap((f) => scanKinds(relative(src, f).split(sep).join("/"), readFileSync(f, "utf8")));
  assert.deepEqual(bad.map((v) => `${v.file}:${v.line}: ${v.rule}. Primeiro argumento: "lead", "report", "test" ou "ops".`), []);
});

test("a lista fechada ainda bate com o código", () => {
  const src = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  for (const f of EVOGO_CALLERS) {
    assert.match(readFileSync(join(src, f), "utf8"), /sendEvoGoText/, `${f} saiu da lista: tire-o daqui`);
  }
});

// Prova do teste: texto sintético.
const OUTSIDE = "modules/novo/envio.ts";
const rulesOf = (file: string, text: string) => scanFile(file, text).map((v) => v.rule);

test("reprova chamada nova de sendEvoGoText", () => {
  assert.deepEqual(rulesOf(OUTSIDE, "await sendEvoGoText(w, n, t);"), ["sendEvoGoText"]);
  assert.deepEqual(rulesOf("modules/ops/alertOps.ts", "await sendEvoGoText(w, n, t);"), []);
});

test("reprova sendEvoGoText sem tipo literal", () => {
  const kinds = (t: string) => scanKinds(OUTSIDE, t).map((v) => v.line);
  assert.deepEqual(kinds("await sendEvoGoText(w, n, t);"), [1]);
  assert.deepEqual(kinds("await sendEvoGoText(kind, w, n, t);"), [1]);
  assert.deepEqual(kinds('await sendEvoGoText("outro", w, n, t);'), [1]);
  assert.deepEqual(kinds('await sendEvoGoText("lead"+x, w, n, t);'), [1]);
  assert.deepEqual(kinds('\nawait sendEvoGoText(\n  w, n, t);'), [2]);
  for (const k of ["lead", "report", "test", "ops"]) assert.deepEqual(kinds(`await sendEvoGoText("${k}", w, n, t);`), []);
  assert.deepEqual(kinds("await sendEvoGoText(\n  'ops', w, n, t);"), []);
  assert.deepEqual(kinds("export async function sendEvoGoText(kind: K, w: W) {}"), []);
  assert.deepEqual(kinds("// sendEvoGoText(w, n, t)"), []);
});

test("reprova fetch com /send/", () => {
  const t = "const r = await fetch(`${u}/send/text`, {});";
  assert.deepEqual(rulesOf(OUTSIDE, t), ["caminho /send/"]);
  assert.deepEqual(rulesOf("modules/whatsapp/gateway.ts", t), []);
});

test("reprova .sendText( e .sendMedia(", () => {
  assert.deepEqual(rulesOf(OUTSIDE, "await g.sendText(a, b, c);"), [".sendText( ou .sendMedia("]);
  assert.deepEqual(rulesOf(OUTSIDE, "await g.sendMedia(a, b, c);"), [".sendText( ou .sendMedia("]);
  assert.deepEqual(rulesOf("modules/whatsapp/outbox.executor.ts", "await g.sendText(a, b, c);"), []);
});

test("reprova /message/send e sendTextMessage|sendMediaMessage", () => {
  assert.deepEqual(rulesOf(OUTSIDE, "fetch(`${u}/message/sendText/x`)"), ["/message/send"]);
  assert.deepEqual(rulesOf(OUTSIDE, "c.sendTextMessage(a, b, c)"), ["sendTextMessage ou sendMediaMessage"]);
  assert.deepEqual(rulesOf(OUTSIDE, "c.sendMediaMessage(a)"), ["sendTextMessage ou sendMediaMessage"]);
  assert.deepEqual(rulesOf("modules/whatsapp/evolutionClient.ts", "c.sendTextMessage(a)"), []);
});

test("ignora comentário, mas não texto com // dentro de aspas", () => {
  assert.deepEqual(rulesOf(OUTSIDE, "// await sendEvoGoText(w, n, t);\n/* g.sendText(a)\n fetch('/send/x') */"), []);
  const v = scanFile(OUTSIDE, 'const u = "http://x"; sendEvoGoText(a);');
  assert.deepEqual(v.map((x) => x.line), [1]);
});

test("a mensagem traz arquivo, linha e o que fazer", () => {
  const [v] = scanFile(OUTSIDE, "\n\nsendEvoGoText(a);");
  const msg = explain(v);
  assert.match(msg, /modules\/novo\/envio\.ts:3:/);
  assert.match(msg, /freio/);
  assert.match(msg, /coordenador/);
});
