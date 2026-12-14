/**
 * Registro de módulos: leitura, recusa de repetidos e regra de import.
 *   cd backend && node --import tsx --test src/modules/registry/registry.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  registerModules,
  getOutboundQueue,
  getChannelPolicy,
  getOutboxCompletion,
  getPrivacyHandlers,
  type ContactRef,
  type ModuleDescriptor,
} from "./index.js";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(DIR, "../..");

const noop = async () => undefined;

// Só node:* ou `import type` de arquivo do próprio diretório.
function badImports(code: string): string[] {
  const out: string[] = [];
  const re = /^\s*(import|export)\s+(type\s+)?[^;]*?\bfrom\s+["']([^"']+)["']|^\s*import\s+["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/gm;
  for (const m of code.matchAll(re)) {
    const spec = m[3] ?? m[4] ?? m[5];
    const typeOnly = Boolean(m[2]);
    if (spec.startsWith("node:")) continue;
    if (typeOnly && /^\.\/[^/]+$/.test(spec)) continue;
    out.push(spec);
  }
  return out;
}

test("modules/registry não importa outro módulo do projeto", () => {
  const files = fs.readdirSync(DIR).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
  assert.ok(files.includes("index.ts"));
  for (const f of files) {
    assert.deepEqual(badImports(fs.readFileSync(path.join(DIR, f), "utf8")), [], f);
  }
});

test("import sintético de outro módulo reprova", () => {
  assert.deepEqual(badImports(`import { x } from "../whatsapp/x.js";`), ["../whatsapp/x.js"]);
  assert.deepEqual(badImports(`import "../whatsapp/x.js";`), ["../whatsapp/x.js"]);
  assert.deepEqual(badImports(`const m = await import("../whatsapp/x.js");`), ["../whatsapp/x.js"]);
  assert.deepEqual(badImports(`import { y } from "./tipos.js";`), ["./tipos.js"]);
  assert.deepEqual(badImports(`import type { y } from "./tipos.js";\nimport fs from "node:fs";`), []);
});

test("registro vazio: leitura devolve nada", () => {
  assert.equal(getChannelPolicy("canal-que-nao-existe"), undefined);
  assert.equal(getOutboundQueue("canal-que-nao-existe"), undefined);
  assert.equal(getOutboxCompletion("origem-que-nao-existe"), undefined);
});

test("registra e lê por canal, sourceType e privacidade", () => {
  const policy = { channel: "t1-canal", validateStep: () => [] };
  const queue = { channel: "t1-canal", enqueue: noop };
  const done = noop;
  const privacy = { tables: ["t1_tabela"], eraseClient: noop };
  const before = getPrivacyHandlers().length;
  registerModules([
    { name: "t1", channel: policy, outboundQueue: queue, outboxCompletion: { T1_ORIGEM: done }, privacy },
    { name: "t1-sem-nada" },
  ]);
  assert.equal(getChannelPolicy("t1-canal"), policy);
  assert.equal(getOutboundQueue("t1-canal"), queue);
  assert.equal(getOutboxCompletion("T1_ORIGEM"), done);
  const handlers = getPrivacyHandlers();
  assert.equal(handlers.length, before + 1);
  assert.deepEqual(handlers.at(-1), { module: "t1", handler: privacy });
});

test("eraseContact recebe { leadId } ou { channel, key }", async () => {
  const seen: string[] = [];
  const privacy = {
    tables: ["t6_tabela"],
    eraseContact: async (_tx: unknown, _clientId: string, contact: ContactRef) => {
      seen.push("leadId" in contact ? `lead:${contact.leadId}` : `${contact.channel}:${contact.key}`);
    },
  };
  registerModules([{ name: "t6", privacy }]);
  const h = getPrivacyHandlers().find((x) => x.module === "t6")!.handler;
  await h.eraseContact!(null, "c1", { leadId: "L1" });
  await h.eraseContact!(null, "c1", { channel: "instagram", key: "@ana" });
  assert.deepEqual(seen, ["lead:L1", "instagram:@ana"]);
});

test("nome repetido é recusado com o nome no erro", () => {
  registerModules([{ name: "t2" }]);
  assert.throws(() => registerModules([{ name: "t2" }]), /módulo "t2" repetido/);
  assert.throws(() => registerModules([{ name: "t2b" }, { name: "t2b" }]), /módulo "t2b" repetido/);
});

test("canal repetido é recusado com o canal no erro", () => {
  registerModules([{ name: "t3a", channel: { channel: "t3-canal" } }]);
  assert.throws(
    () => registerModules([{ name: "t3b", channel: { channel: "t3-canal" } }]),
    /canal "t3-canal" repetido \(t3a e t3b\)/,
  );
  registerModules([{ name: "t3c", outboundQueue: { channel: "t3-fila", enqueue: noop } }]);
  assert.throws(
    () => registerModules([{ name: "t3d", outboundQueue: { channel: "t3-fila", enqueue: noop } }]),
    /fila do canal "t3-fila" repetida \(t3c e t3d\)/,
  );
});

test("sourceType repetido é recusado com o sourceType no erro", () => {
  registerModules([{ name: "t4a", outboxCompletion: { T4_ORIGEM: noop } }]);
  assert.throws(
    () => registerModules([{ name: "t4b", outboxCompletion: { T4_ORIGEM: noop } }]),
    /sourceType "T4_ORIGEM" repetido \(t4a e t4b\)/,
  );
});

test("lista recusada não registra nada dela", () => {
  const bad: ModuleDescriptor[] = [
    { name: "t5a", channel: { channel: "t5-canal" }, outboxCompletion: { T5_ORIGEM: noop } },
    { name: "t5a" },
  ];
  assert.throws(() => registerModules(bad));
  assert.equal(getChannelPolicy("t5-canal"), undefined);
  assert.equal(getOutboxCompletion("T5_ORIGEM"), undefined);
  registerModules([{ name: "t5a" }]);
});

test("boot: automations antes de channels e server.ts registra antes dos agendadores", async () => {
  const { MODULES } = await import("../../boot/modules.js");
  assert.deepEqual(MODULES.map((m) => m.name), ["automations", "channels"]);
  const server = fs.readFileSync(path.join(SRC, "server.ts"), "utf8");
  const call = server.indexOf("bootModules()");
  assert.ok(call > 0, "server.ts não chama bootModules()");
  assert.ok(call < server.indexOf("for (const s of SCHEDULERS)"), "bootModules() depois dos agendadores");
  assert.equal(server.split("bootModules()").length - 1, 1);
});
