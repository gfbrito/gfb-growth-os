/**
 * Lista dos agendadores: cada um tem flag de FLAGS e o server.ts só percorre a lista.
 * O server.ts nunca é importado aqui (faz listen e process.exit no topo); é lido como texto.
 *   cd backend && node --import tsx --test src/boot/schedulers.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const START_RE = /\b(start[A-Z]\w*|register\w*Task)\b/g;

const resourcesBefore = process.getActiveResourcesInfo();
const { SCHEDULERS } = await import("./schedulers.js");
const resourcesAfter = process.getActiveResourcesInfo();
const { FLAGS } = await import("../config/flags.js");

function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:"'`\\])\/\/.*$/gm, (_m, pre) => pre);
}

type Item = { name: string; flag: string; start: { name: string } };

function problems(list: readonly Item[]): string[] {
  const out: string[] = [];
  const names = new Set<string>();
  for (const s of list) {
    if (!(s.flag in FLAGS)) out.push(`${s.name}: flag ${s.flag} fora de FLAGS`);
    if (names.has(s.name)) out.push(`${s.name}: nome repetido`);
    names.add(s.name);
  }
  return out;
}

function listTs(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return listTs(p);
    return e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") ? [p] : [];
  });
}

test("importar a lista não sobe timer nem abre conexão", () => {
  const count = (xs: string[], k: string) => xs.filter((x) => x === k).length;
  for (const k of ["Timeout", "TCPWRAP", "TCPConnectWrap", "PipeConnectWrap"]) {
    assert.equal(count(resourcesAfter, k), count(resourcesBefore, k), `import criou ${k}`);
  }
});

test("todo agendador tem flag de FLAGS", () => {
  assert.equal(SCHEDULERS.length, 24);
  assert.deepEqual(problems(SCHEDULERS), []);
});

test("item sintético com flag fora da lista reprova", () => {
  const fake = [...SCHEDULERS, { name: "novo", flag: "NOVO_DISABLED", start: () => undefined }];
  assert.deepEqual(problems(fake), ["novo: flag NOVO_DISABLED fora de FLAGS"]);
});

test("N46: a métrica ruim do push conta como coberta por PUSH_METRIC_DIGEST_DISABLED", () => {
  const item = SCHEDULERS.find((s) => s.start.name === "registerBadMetricPushTask");
  assert.equal(item?.flag, "PUSH_METRIC_DIGEST_DISABLED");
});

test("todo start*/register*Task exportado pelos módulos está na lista", () => {
  const inList = new Set(SCHEDULERS.map((s) => s.start.name));
  const missing: string[] = [];
  for (const abs of listTs(path.join(SRC, "modules"))) {
    const code = stripComments(fs.readFileSync(abs, "utf8"));
    for (const m of code.matchAll(/export (?:async )?function (start[A-Z]\w*|register\w*Task)\b/g)) {
      if (!inList.has(m[1])) missing.push(`${path.relative(SRC, abs)}: ${m[1]}`);
    }
  }
  assert.deepEqual(missing, []);
});

test("server.ts não chama start*() nem register*Task() fora da lista", () => {
  const code = stripComments(fs.readFileSync(path.join(SRC, "server.ts"), "utf8"));
  assert.deepEqual([...code.matchAll(START_RE)].map((m) => m[1]), []);
  assert.match(code, /for \(const \w+ of SCHEDULERS\)/);
});

test("ordem de subida igual à de antes da lista", () => {
  assert.deepEqual(SCHEDULERS.map((s) => s.start.name), [
    "startOrganicSyncScheduler",
    "startTrafficSyncScheduler",
    "startLeadsMetaSender",
    "startCapiOutboxSender",
    "startLeadNotifier",
    "registerMonthlyReportsTask",
    "startOpsMonitor",
    "startWhatsAppExecutor",
    "startChipStatusJob",
    "startTrackingRetention",
    "startMediaCleanup",
    "startEntradaWhatsapp",
    "startFilaMidiaRecebida",
    "startPushCampaignsScheduler",
    "startPushRulesScheduler",
    "registerBadMetricPushTask",
    "startDataRetention",
    "startFilaQualificacao",
    "startLeadRoutingJob",
    "startConsultaComentariosIg",
    "startEntradaInstagram",
    "startMotorAutomacoes",
    "startFilaInstagram",
    "startBuscaDm",
  ]);
});
