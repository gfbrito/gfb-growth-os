// Testes do scripts/vigia-backup.sh com arquivos falsos e curl falso (sem rede).
// Cada alerta é uma chamada do curl falso ao Telegram; o texto fica em "dados".
// Rodar: node --test scripts/vigia-backup.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const VIGIA = fileURLToPath(new URL("./vigia-backup.sh", import.meta.url));
const T0 = Date.parse("2026-12-14T10:00:00Z") / 1000;
const H = 3600;

const FAKE_CURL = `#!/bin/bash
# curl falso: uma linha JSON por chamada em $FAKE_LOG (argumentos e conteúdo do -K).
k="" prev="" up=""
for a in "$@"; do
  [ "$prev" = -K ] && k="$a"
  [ "$prev" = --upload-file ] && up="$a"
  prev="$a"
done
kc=""; [ -n "$k" ] && kc="$(cat "$k")"
corpo=""; [ -n "$up" ] && corpo="$(cat "$up")"
dados=""
if [ -n "$k" ]; then
  f="$(sed -n 's/^data-binary = "@\\(.*\\)"$/\\1/p' "$k")"
  [ -n "$f" ] && dados="$(cat "$f")"
fi
kmodo=""; [ -n "$k" ] && kmodo="$(stat -c %a "$k")"
"$FAKE_NODE" -e 'const fs=require("fs");const [log,kc,kmodo,corpo,dados,...args]=process.argv.slice(1);fs.appendFileSync(log,JSON.stringify({args,kc,kmodo,corpo,dados})+"\\n")' \\
  "$FAKE_LOG" "$kc" "$kmodo" "$corpo" "$dados" "$@"
case "$kc $*" in
  *api.telegram.org*) exit "\${FAKE_TG_RC:-0}" ;;
  *--mail-from*) exit "\${FAKE_SMTP_RC:-0}" ;;
  *) code="$(cat "$FAKE_HEALTH")"; printf '%s' "$code"; [ "$code" = 000 ] && exit 28; exit 0 ;;
esac
`;


function iso(epoch) {
  return new Date(epoch * 1000).toISOString().replace(".000Z", "Z");
}

function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vigia-backup-test-"));
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "curl"), FAKE_CURL, { mode: 0o755 });
  return {
    tmp, bin,
    fakeLog: path.join(tmp, "curl.log"),
    estado: path.join(tmp, "estado"),
    log: path.join(tmp, "vps-backups.log"),
    latest: path.join(tmp, "latest.json"),
  };
}

function escreveLog(ctx, linhas) {
  fs.writeFileSync(ctx.log, linhas.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n") + "\n");
}
function escreveLatest(ctx, epoch) {
  fs.writeFileSync(ctx.latest, JSON.stringify({ schema_version: 1, completed_at: iso(epoch), status: "complete" }));
}
function bom(ctx, agora) {
  escreveLog(ctx, [
    "OK configuration_backup bytes=10",
    { time: iso(agora - 3 * H), event: "backup_complete", files: 26, failures: 0 },
  ]);
  escreveLatest(ctx, agora - 2 * H);
}
function ruim(ctx, agora) {
  escreveLog(ctx, [
    { time: iso(agora - 6 * H), event: "backup_failed", files: 26, failures: 3 },
    { time: iso(agora - 5 * H), event: "retention_deleted", directory: "/x" },
  ]);
  escreveLatest(ctx, agora - 2 * H);
}

function run(ctx, agora, extra = {}) {
  const env = {
    PATH: `${ctx.bin}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: ctx.tmp,
    TMPDIR: ctx.tmp,
    FAKE_LOG: ctx.fakeLog,
    FAKE_NODE: process.execPath,
    FAKE_HEALTH: "/dev/null",
    TELEGRAM_BOT_TOKEN: "123:TOKEN-SECRETO",
    TELEGRAM_CHAT_ID: "42",
    BACKUP_LOG: ctx.log,
    BACKUP_LATEST_JSON: ctx.latest,
    VIGIA_ESTADO_DIR: ctx.estado,
    VIGIA_AGORA: String(agora),
    ...extra,
  };
  return spawnSync("bash", [VIGIA], { env, encoding: "utf8" });
}

function textos(ctx) {
  if (!fs.existsSync(ctx.fakeLog)) return [];
  return fs.readFileSync(ctx.fakeLog, "utf8").trim().split("\n").filter(Boolean)
    .map((l) => JSON.parse(l).dados).map((d) => JSON.parse(d).text);
}

const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");

test("(a) backup_failed alerta uma vez e não repete no mesmo dia; no outro dia repete", () => {
  const ctx = setup();
  ruim(ctx, T0);
  assert.equal(run(ctx, T0).status, 0);
  const t = textos(ctx);
  assert.equal(t.length, 1);
  assert.match(t[0], /^Backup da VPS falhou/);
  assert.match(t[0], /Arquivos com erro: 3/);
  assert.match(t[0], /14\/12\/2026 01:00/);
  assert.match(t[0], /Primeira ação: ver o fim de .*vps-backups\.log\./);
  assert.equal(run(ctx, T0 + H).status, 0);
  assert.equal(textos(ctx).length, 1);
  escreveLatest(ctx, T0 + 24 * H - 2 * H);
  assert.equal(run(ctx, T0 + 24 * H).status, 0);
  assert.equal(textos(ctx).length, 2);
});

test("(a2) evento desconhecido e linha que não é JSON não alertam; vale a última linha de fim de rodada", () => {
  const ctx = setup();
  escreveLog(ctx, [
    { time: iso(T0 - 9 * H), event: "backup_failed", failures: 1 },
    "linha de texto {quebrada",
    { time: iso(T0 - 3 * H), event: "backup_complete" },
    { time: iso(T0 - 2 * H), event: "coisa_nova", failures: 9 },
  ]);
  escreveLatest(ctx, T0 - 3 * H);
  assert.equal(run(ctx, T0).status, 0);
  assert.deepEqual(textos(ctx), []);
});

test("(b) latest.json de 30 h atrás alerta; de 2 h atrás não", () => {
  const ctx = setup();
  bom(ctx, T0);
  escreveLatest(ctx, T0 - 30 * H);
  assert.equal(run(ctx, T0).status, 0);
  const t = textos(ctx);
  assert.equal(t.length, 1);
  assert.match(t[0], /^Backup da VPS sem cópia nova/);
  assert.match(t[0], /há 30 horas/);
  assert.match(t[0], /limite é 26 horas/);
  const ctx2 = setup();
  bom(ctx2, T0);
  assert.equal(run(ctx2, T0).status, 0);
  assert.deepEqual(textos(ctx2), []);
  const ctx3 = setup();
  bom(ctx3, T0);
  escreveLatest(ctx3, T0 - 10 * H);
  assert.equal(run(ctx3, T0, { BACKUP_MAX_H: "8" }).status, 0);
  assert.equal(textos(ctx3).length, 1);
});

test("(c) arquivo faltando alerta 'não achei'", () => {
  const ctx = setup();
  bom(ctx, T0);
  fs.rmSync(ctx.latest);
  assert.equal(run(ctx, T0).status, 0);
  let t = textos(ctx);
  assert.equal(t.length, 1);
  assert.match(t[0], /não achei o resumo/);
  fs.writeFileSync(ctx.latest, "{ não é json");
  assert.equal(run(ctx, T0 + H).status, 0);
  assert.equal(textos(ctx).length, 1);
  const ctx2 = setup();
  bom(ctx2, T0);
  fs.rmSync(ctx2.log);
  assert.equal(run(ctx2, T0).status, 0);
  t = textos(ctx2);
  assert.equal(t.length, 1);
  assert.match(t[0], /não achei o log/);
});

test("(d) depois de alertar, tudo bom manda 'voltou' uma vez", () => {
  const ctx = setup();
  ruim(ctx, T0);
  escreveLatest(ctx, T0 - 30 * H);
  run(ctx, T0);
  assert.equal(textos(ctx).length, 2);
  bom(ctx, T0 + 2 * H);
  assert.equal(run(ctx, T0 + 2 * H).status, 0);
  const t = textos(ctx);
  assert.equal(t.length, 3);
  assert.match(t[2], /^Backup da VPS voltou ao normal/);
  assert.equal(run(ctx, T0 + 3 * H).status, 0);
  assert.equal(textos(ctx).length, 3);
});

test("(d2) um motivo some mas outro segue: sem 'voltou'", () => {
  const ctx = setup();
  ruim(ctx, T0);
  escreveLatest(ctx, T0 - 30 * H);
  run(ctx, T0);
  escreveLatest(ctx, T0 + H - 2 * H);
  run(ctx, T0 + H);
  assert.equal(textos(ctx).length, 2);
});

test("(d3) alerta que falha não marca o dia e tenta de novo; 'voltou' que falha também", () => {
  const ctx = setup();
  ruim(ctx, T0);
  assert.equal(run(ctx, T0, { FAKE_TG_RC: "7" }).status, 1);
  assert.equal(run(ctx, T0 + H).status, 0);
  assert.equal(textos(ctx).length, 2);
  bom(ctx, T0 + 2 * H);
  assert.equal(run(ctx, T0 + 2 * H, { FAKE_TG_RC: "7" }).status, 1);
  assert.equal(run(ctx, T0 + 3 * H).status, 0);
  const t = textos(ctx);
  assert.equal(t.length, 4);
  assert.match(t[3], /voltou ao normal/);
  assert.equal(run(ctx, T0 + 4 * H).status, 0);
  assert.equal(textos(ctx).length, 4);
});

test("(e) os arquivos de entrada não mudam e os textos não têm travessão", () => {
  const ctx = setup();
  ruim(ctx, T0);
  escreveLatest(ctx, T0 - 30 * H);
  const antes = [sha(ctx.log), sha(ctx.latest)];
  const st = [fs.statSync(ctx.log).mtimeMs, fs.statSync(ctx.latest).mtimeMs];
  assert.equal(run(ctx, T0).status, 0);
  assert.equal(textos(ctx).length, 2);
  assert.deepEqual([sha(ctx.log), sha(ctx.latest)], antes);
  assert.deepEqual([fs.statSync(ctx.log).mtimeMs, fs.statSync(ctx.latest).mtimeMs], st);
  bom(ctx, T0 + 2 * H);
  const bomAntes = [sha(ctx.log), sha(ctx.latest)];
  assert.equal(run(ctx, T0 + 2 * H).status, 0);
  assert.deepEqual([sha(ctx.log), sha(ctx.latest)], bomAntes);
  assert.equal(textos(ctx).length, 3);
  for (const t of textos(ctx)) assert.ok(!/[–—]/.test(t), t);
});

test("(g) sem node no PATH o vigia avisa que não conseguiu rodar, uma vez por dia", () => {
  const ctx = setup();
  bom(ctx, T0);
  const so = path.join(ctx.tmp, "semnode");
  fs.mkdirSync(so);
  for (const c of ["bash", "date", "flock", "mkdir", "cat", "sed", "dirname", "stat", "mv", "rm", "mktemp", "chmod", "ls", "sort", "tail", "tr", "head", "cut", "printf", "env", "grep", "awk", "wc", "id", "uname"]) {
    const r = spawnSync("sh", ["-c", `command -v ${c}`], { encoding: "utf8" });
    const p = r.stdout.trim();
    if (p.startsWith("/")) fs.symlinkSync(p, path.join(so, c));
  }
  fs.symlinkSync(path.join(ctx.bin, "curl"), path.join(so, "curl"));
  assert.ok(!fs.existsSync(path.join(so, "node")));
  const extra = { PATH: so };
  assert.equal(run(ctx, T0, extra).status, 0);
  let t = textos(ctx);
  assert.equal(t.length, 1);
  assert.match(t[0], /^Vigia do backup não conseguiu rodar/);
  assert.match(t[0], /NODE_BIN/);
  run(ctx, T0 + H, extra);
  assert.equal(textos(ctx).length, 1);
  // NODE_BIN aponta o node e a leitura volta ao normal, com um "voltou".
  assert.equal(run(ctx, T0 + 2 * H, { ...extra, NODE_BIN: process.execPath }).status, 0);
  t = textos(ctx);
  assert.equal(t.length, 2);
  assert.match(t[1], /^Backup da VPS voltou ao normal/);
});

test("(h) log novo sem fim de rodada depois de falha não manda 'voltou'", () => {
  const ctx = setup();
  ruim(ctx, T0);
  run(ctx, T0);
  assert.equal(textos(ctx).length, 1);
  escreveLog(ctx, ["OK configuration_backup bytes=10"]);
  escreveLatest(ctx, T0 + 2 * H - 2 * H);
  assert.equal(run(ctx, T0 + 2 * H).status, 0);
  assert.equal(textos(ctx).length, 1);
  bom(ctx, T0 + 3 * H);
  run(ctx, T0 + 3 * H);
  const t = textos(ctx);
  assert.equal(t.length, 2);
  assert.match(t[1], /voltou ao normal/);
});

test("(i) log grande: só o fim conta e a linha cortada é ignorada", () => {
  const ctx = setup();
  const lixo = JSON.stringify({ time: iso(T0 - 9 * H), event: "backup_failed", failures: 7 });
  const enche = Array(40000).fill(lixo.replace("backup_failed", "x_antigo"));
  escreveLog(ctx, [lixo, ...enche, { time: iso(T0 - 3 * H), event: "backup_complete", failures: 0 }]);
  escreveLatest(ctx, T0 - 2 * H);
  assert.ok(fs.statSync(ctx.log).size > 1024 * 1024);
  assert.equal(run(ctx, T0).status, 0);
  assert.deepEqual(textos(ctx), []);
});

test("(f) sem variável de alerta nada sai e o script não quebra", () => {
  const ctx = setup();
  ruim(ctx, T0);
  const r = run(ctx, T0, { TELEGRAM_BOT_TOKEN: "", TELEGRAM_CHAT_ID: "" });
  assert.equal(r.status, 0);
  assert.deepEqual(textos(ctx), []);
});
