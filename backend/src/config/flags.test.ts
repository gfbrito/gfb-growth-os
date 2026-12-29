/**
 * Toda variável lida por process.env em backend/src tem dono: FLAGS, o esquema de env.ts ou OTHER_ENV.
 *   cd backend && node --import tsx --test src/config/flags.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FLAGS, OTHER_ENV, flag } from "./flags.js";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Arquivos que leem process.env[nome] com nome variável, e como achar os nomes.
const DYNAMIC: Record<string, RegExp> = {
  "config/flags.ts": /(?!)/g, // flag(): os nomes são as chaves de FLAGS
  "modules/whatsapp/sendGate.ts": /intEnv\(\s*"([A-Z0-9_]+)"/g,
};

function listTs(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return listTs(p);
    return e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") ? [p] : [];
  });
}

/** Troca comentários por espaço, mantendo as quebras de linha (o número da linha não muda). */
export function stripComments(code: string): string {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:"'`\\])\/\/.*$/gm, (_m, pre) => pre);
}

type Read = { name: string | null; file: string; line: number };

/** Lista as leituras de process.env; name null = acesso com nome variável. */
export function scanEnv(code: string, file: string): Read[] {
  const out: Read[] = [];
  const re = /process\.env(?:\.([A-Za-z_][A-Za-z0-9_]*)|\[\s*(?:["'`]([A-Za-z0-9_]+)["'`]|([^\]]+))\s*\])/g;
  const clean = stripComments(code);
  for (const m of clean.matchAll(re)) {
    const line = clean.slice(0, m.index).split("\n").length;
    out.push({ name: m[1] ?? m[2] ?? null, file, line });
  }
  return out;
}

function envSchemaKeys(): Set<string> {
  const text = fs.readFileSync(path.join(SRC, "config/env.ts"), "utf8");
  const body = text.slice(text.indexOf("z.object({"), text.indexOf("});"));
  return new Set([...stripComments(body).matchAll(/^\s+([A-Z][A-Z0-9_]*)\s*:/gm)].map((m) => m[1]));
}

function problems(reads: Read[], known: Set<string>): string[] {
  const out: string[] = [];
  for (const r of reads) {
    if (r.name === null) {
      if (!(r.file in DYNAMIC)) out.push(`${r.file}:${r.line} process.env com nome variável`);
    } else if (!known.has(r.name)) {
      out.push(`${r.file}:${r.line} ${r.name} fora de FLAGS, env.ts e OTHER_ENV`);
    }
  }
  return out;
}

function knownNames(): Set<string> {
  return new Set([...Object.keys(FLAGS), ...envSchemaKeys(), ...Object.keys(OTHER_ENV)]);
}

test("toda leitura de process.env em backend/src tem dono", () => {
  const known = knownNames();
  const reads: Read[] = [];
  for (const abs of listTs(SRC)) {
    const file = path.relative(SRC, abs).split(path.sep).join("/");
    const code = fs.readFileSync(abs, "utf8");
    reads.push(...scanEnv(code, file));
    const dyn = DYNAMIC[file];
    if (dyn) {
      const clean = stripComments(code);
      for (const m of clean.matchAll(dyn)) {
        reads.push({ name: m[1], file, line: clean.slice(0, m.index).split("\n").length });
      }
    }
  }
  assert.ok(reads.length > 20, "o varredor achou poucas leituras; o regex quebrou?");
  assert.deepEqual(problems(reads, known), []);
});

test("as flags de hoje estão em FLAGS, cada uma com uma frase", () => {
  const esperadas = [
    "AI_LEAD_QUALIFY_DISABLED", "AUTOMATIONS_ENGINE_DISABLED", "CAPI_OUTBOX_DISABLED", "CHIP_STATUS_JOB_DISABLED", "DATA_RETENTION_DISABLED", "HUB_DISABLED", "IG_COMMENTS_POLL_DISABLED",
    "IG_DM_POLL_DISABLED", "IG_INBOUND_PROCESS_DISABLED", "IG_OUTBOX_DISABLED", "INBOUND_MEDIA_QUEUE_DISABLED", "LEADS_META_SENDER_DISABLED", "LEAD_NOTIFY_DISABLED",
    "LEAD_OWNER_GUARD_DISABLED", "LEAD_ROUTING_JOB_DISABLED", "MEDIA_CLEANUP_DISABLED", "OPS_MONITOR_DISABLED", "ORGANIC_SYNC_DISABLED",
    "PUSH_CAMPAIGNS_DISABLED", "PUSH_DISABLED", "PUSH_METRIC_DIGEST_DISABLED", "PUSH_RULES_DISABLED",
    "REPORTS_SEND_DISABLED", "REPORT_IG_BLOCK_ENABLED", "TRACKING_RETENTION_DISABLED", "TRAFFIC_DIGEST_DISABLED", "TRAFFIC_SYNC_DISABLED",
    "WHATSAPP_CLOUD_WEBHOOK_DISABLED", "WHATSAPP_EXECUTOR_DISABLED", "WHATSAPP_INBOUND_CYCLE_DISABLED", "WHATSAPP_SENDS_DISABLED",
  ];
  assert.deepEqual(Object.keys(FLAGS).sort(), esperadas);
  for (const [k, v] of Object.entries(FLAGS)) assert.ok(String(v).trim().length > 10, `${k} sem descrição`);
  for (const [k, v] of Object.entries(OTHER_ENV)) assert.ok(v.trim().length > 10, `${k} sem motivo`);
});

test("nenhuma variável aparece em duas listas", () => {
  const schema = envSchemaKeys();
  for (const k of Object.keys(FLAGS)) {
    assert.ok(!schema.has(k) && !(k in OTHER_ENV), `${k} repetida`);
  }
  for (const k of Object.keys(OTHER_ENV)) assert.ok(!schema.has(k), `${k} já está em env.ts`);
});

test("variável nova fora das listas reprova com arquivo e linha", () => {
  const code = "const a = 1;\n// process.env.EM_COMENTARIO\nconst b = process.env.VARIAVEL_NOVA;\nconst c = process.env[nome];\n";
  const reads = scanEnv(code, "modules/x/y.ts");
  assert.deepEqual(problems(reads, knownNames()), [
    "modules/x/y.ts:3 VARIAVEL_NOVA fora de FLAGS, env.ts e OTHER_ENV",
    "modules/x/y.ts:4 process.env com nome variável",
  ]);
});

test("flag() só liga com '1'", () => {
  const nome = Object.keys(FLAGS)[0] as keyof typeof FLAGS;
  const antes = process.env[nome];
  try {
    process.env[nome] = "1";
    assert.equal(flag(nome), true);
    process.env[nome] = "true";
    assert.equal(flag(nome), false);
    delete process.env[nome];
    assert.equal(flag(nome), false);
  } finally {
    if (antes === undefined) delete process.env[nome];
    else process.env[nome] = antes;
  }
});
