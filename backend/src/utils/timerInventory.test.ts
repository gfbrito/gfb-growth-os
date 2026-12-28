/**
 * Inventário de setInterval/setTimeout em backend/src (L438): timer novo fora da lista reprova.
 * Lê o texto dos arquivos; não importa código de produção.
 *   cd backend && node --import tsx --test src/utils/timerInventory.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Livres: heartbeat.ts tem o runTick; shutdown.ts tem a saída à força. */
const FREE = new Set(["modules/ops/heartbeat.ts", "utils/shutdown.ts"]);

/** Estado de 14/12/2026: arquivo e quantos timers tinha. Subir a conta só com ok do coordenador. */
const ALLOWED: Record<string, number> = {
  "modules/ai/client.ts": 2, // 6.2: espera limitada entre tentativas e timeout por chamada, limpo no finally; sem agendador
  "modules/ai/qualify.agenda.ts": 2, // agendador da fila de qualificação de lead (6.5/1), sem efeito sem a chave
  "modules/auth/auth.controller.ts": 2,
  "modules/capi/capi.outbox.ts": 2,
  "modules/channels/whatsappInbound.agenda.ts": 2, // agendador do ciclo de entrada do WhatsApp (1.9-boot), sem efeito sem a chave
  "modules/crm/privacy.service.ts": 1, // 6.5/1 rev2: espera curta (até ~75 ms) entre as 3 tentativas da exclusão LGPD em conflito; sem agendador
  "modules/inbox/sse.ts": 1,
  "modules/ops/motorAutomacoes.agenda.ts": 2, // motor de automações (IG.poll), sem efeito sem a chave
  "modules/instagram/igOutbox.agenda.ts": 2, // fila de envio do Instagram (IG.poll), sem efeito sem a chave
  "modules/instagram/igInbound.agenda.ts": 2, // ciclo de entrada do Instagram (IG.poll), sem efeito sem a chave
  "modules/instagram/commentPoll.agenda.ts": 2, // agendador da consulta de comentários do Instagram (IG.poll), sem efeito sem a chave // batimento do SSE, um por conexão (3.2a2)
  "modules/launches/launch.executor.ts": 1,
  "modules/launches/launch.publicPage.ts": 1,
  "modules/media/inboundMedia.agenda.ts": 2, // agendador da fila de mídia recebida (1.12-3), sem efeito sem a chave
  "modules/media/media.cleanup.ts": 2,
  "modules/notifications/leadNotify.resend.ts": 1,
  "modules/notifications/leadNotify.ts": 3,
  "modules/ops/dataRetention.ts": 2,
  "modules/ops/health.ts": 1,
  "modules/ops/monitor.ts": 2,
  "modules/organic/organic.graph.ts": 1,
  "modules/organic/organic.sync.ts": 3,
  "modules/push/push.campaigns.ts": 2,
  "modules/push/push.rules.ts": 2,
  "modules/tracking/snippet/snippetBuilder.ts": 1,
  "modules/tracking/tracking.retention.ts": 2,
  "modules/traffic/leadRouting.estado.ts": 2, // FIX-lead-cliente r3: reavaliação do roteamento (1 min, runTick "lead-routing"); PEDE OK DO COORDENADOR
  "modules/instagram/dmBusca.ts": 2, // IG.dm: busca do Direct do Instagram (1 min, runTick "ig-dm-poll"; só com IG_DM_INBOX_ENABLED e IG_DM_POLL_ENABLED); PEDE OK DO COORDENADOR
  "modules/traffic/leadgen.webhook.ts": 1, // sleep entre tentativas da busca do lead (V2a-b)
  "modules/traffic/traffic.analytics.ts": 1,
  "modules/traffic/traffic.graph.ts": 2,
  "modules/traffic/traffic.leadsMeta.ts": 2,
  "modules/traffic/traffic.scheduler.ts": 4,
  "modules/whatsapp/chipStatus.job.ts": 2,
  "modules/whatsapp/outbox.executor.ts": 2,
  "services/csvImporterService.ts": 1,
};

const HINT = "rode dentro de runTick ou de try/catch que termina em beatFail, ou peça inclusão ao coordenador";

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

/** Linhas (1-based) com setInterval( ou setTimeout( fora de comentário. */
export function timerLines(text: string): number[] {
  const lines: number[] = [];
  stripComments(text).split("\n").forEach((l, i) => {
    for (const _m of l.matchAll(/\bset(?:Interval|Timeout)\s*\(/g)) lines.push(i + 1);
  });
  return lines;
}

export function problems(files: Record<string, string>, allowed: Record<string, number> = ALLOWED): string[] {
  const out: string[] = [];
  for (const [file, text] of Object.entries(files)) {
    if (FREE.has(file)) continue;
    const lines = timerLines(text);
    const max = allowed[file] ?? 0;
    if (lines.length > max) {
      const extra = lines.slice(max).join(", ");
      out.push(`${file}:${extra} tem ${lines.length} timer(s), a lista aceita ${max}: ${HINT}`);
    }
  }
  return out;
}

function listTs(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return listTs(p);
    return e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") ? [p] : [];
  });
}

function readSrc(): Record<string, string> {
  const files: Record<string, string> = {};
  for (const abs of listTs(SRC)) files[relative(SRC, abs).split(sep).join("/")] = readFileSync(abs, "utf8");
  return files;
}

test("nenhum setInterval/setTimeout novo fora da lista", () => {
  const files = readSrc();
  assert.ok(Object.keys(files).length > 50, "o varredor achou poucos arquivos; o caminho quebrou?");
  assert.deepEqual(problems(files), []);
});

test("a lista não tem arquivo sumido nem conta sobrando", () => {
  const files = readSrc();
  const sobra: string[] = [];
  for (const [file, max] of Object.entries(ALLOWED)) {
    const n = file in files ? timerLines(files[file]).length : 0;
    if (n < max) sobra.push(`${file}: lista aceita ${max}, tem ${n}`);
  }
  assert.deepEqual(sobra, []);
});

test("timer novo fora da lista reprova com arquivo, linha e o que fazer", () => {
  const code = "const a = 1;\n// setTimeout(() => x(), 10)\n/* setInterval(f, 1) */\nconst t = setTimeout(() => x(), 10);\n";
  assert.deepEqual(problems({ "modules/x/novo.ts": code }, {}), [
    `modules/x/novo.ts:4 tem 1 timer(s), a lista aceita 0: ${HINT}`,
  ]);
});

test("comentário não conta; // dentro de string não corta a linha", () => {
  assert.deepEqual(timerLines("// setTimeout(f, 1)\n/*\nsetTimeout(\n*/\nconst u = \"http://x\"; setTimeout(f, 1);\n"), [5]);
});

test("o mesmo texto em heartbeat.ts e shutdown.ts passa", () => {
  const code = "setTimeout(() => x(), 10);\nsetInterval(f, 5);\n";
  assert.deepEqual(problems({ "modules/ops/heartbeat.ts": code, "utils/shutdown.ts": code }, {}), []);
});

test("conta maior num arquivo da lista reprova", () => {
  const code = "setTimeout(f, 1);\nsetTimeout(g, 2);\n";
  assert.equal(problems({ "modules/x/y.ts": code }, { "modules/x/y.ts": 1 }).length, 1);
  assert.deepEqual(problems({ "modules/x/y.ts": code }, { "modules/x/y.ts": 2 }), []);
});
