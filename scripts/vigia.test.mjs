// Testes do scripts/alerta.sh e do scripts/vigia.sh sem rede.
// curl falso no PATH grava argumentos e o conteúdo do -K e responde conforme FAKE_*.
// Rodar: node --test scripts/vigia.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ALERTA = fileURLToPath(new URL("./alerta.sh", import.meta.url));
const VIGIA = fileURLToPath(new URL("./vigia.sh", import.meta.url));

const TOKEN = "123456:TOKEN-SECRETO-tg";
const SENHA = 'senha"secreta\\smtp';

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
node -e 'const fs=require("fs");const [log,kc,kmodo,corpo,dados,...args]=process.argv.slice(1);fs.appendFileSync(log,JSON.stringify({args,kc,kmodo,corpo,dados})+"\\n")' \\
  "$FAKE_LOG" "$kc" "$kmodo" "$corpo" "$dados" "$@"
case "$kc $*" in
  *api.telegram.org*) exit "\${FAKE_TG_RC:-0}" ;;
  *--mail-from*) exit "\${FAKE_SMTP_RC:-0}" ;;
  *) code="$(cat "$FAKE_HEALTH")"; printf '%s' "$code"; [ "$code" = 000 ] && exit 28; exit 0 ;;
esac
`;

function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vigia-test-"));
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "curl"), FAKE_CURL, { mode: 0o755 });
  const log = path.join(tmp, "curl.log");
  const health = path.join(tmp, "health");
  fs.writeFileSync(health, "200");
  return { tmp, bin, log, health, estado: path.join(tmp, "estado") };
}

function run(ctx, script, args, extra = {}) {
  const env = {
    PATH: `${ctx.bin}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: ctx.tmp,
    TMPDIR: ctx.tmp,
    FAKE_LOG: ctx.log,
    FAKE_HEALTH: ctx.health,
    VIGIA_ESTADO_DIR: ctx.estado,
    VIGIA_URL: "https://exemplo.test/health",
    ...extra,
  };
  return spawnSync("bash", [script, ...args], { env, encoding: "utf8" });
}

function chamadas(ctx) {
  if (!fs.existsSync(ctx.log)) return [];
  return fs.readFileSync(ctx.log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

const TG = { TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: "-100" };
const EMAIL = {
  ALERT_EMAIL_TO: "dono@exemplo.com",
  ALERT_EMAIL_FROM: "vigia@exemplo.com",
  ALERT_SMTP_URL: "smtps://smtp.exemplo.com:465",
  ALERT_SMTP_USER: "vigia@exemplo.com",
  ALERT_SMTP_PASS: SENHA,
};

const tgCalls = (ctx) => chamadas(ctx).filter((c) => c.kc.includes("api.telegram.org"));
const tgTextos = (ctx) => tgCalls(ctx).map((c) => JSON.parse(c.dados).text);

test("(a) alerta.sh sem destino: sai 0, não chama curl e escreve 'sem destino'", () => {
  const ctx = setup();
  const r = run(ctx, ALERTA, ["Assunto", "Texto"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /sem destino/);
  assert.equal(chamadas(ctx).length, 0);
});

test("(b) alerta.sh com Telegram e e-mail: 2 chamadas, token e senha fora dos argumentos", () => {
  const ctx = setup();
  const r = run(ctx, ALERTA, ["Growth OS fora do ar", 'linha 1\nlinha "2"'], { ...TG, ...EMAIL });
  assert.equal(r.status, 0, r.stderr);
  const cs = chamadas(ctx);
  assert.equal(cs.length, 2);
  for (const c of cs) {
    const args = c.args.join(" ");
    assert.ok(!args.includes(TOKEN), `token nos argumentos: ${args}`);
    assert.ok(!args.includes("TOKEN-SECRETO"), args);
    assert.ok(!args.includes("senha"), `senha nos argumentos: ${args}`);
    assert.ok(c.args.includes("--max-time") && c.args.includes("15"), args);
    assert.equal(c.kmodo, "600");
  }
  assert.ok(!r.stderr.includes("TOKEN-SECRETO") && !r.stderr.includes("senha"));
  const tg = tgCalls(ctx)[0];
  assert.ok(tg.kc.includes(`https://api.telegram.org/bot${TOKEN}/sendMessage`));
  assert.deepEqual(JSON.parse(tg.dados), { chat_id: "-100", text: 'Growth OS fora do ar\nlinha 1\nlinha "2"' });
  const em = chamadas(ctx).find((c) => c.args.includes("--mail-from"));
  assert.ok(em.kc.includes('user = "vigia@exemplo.com:senha\\"secreta\\\\smtp"'), em.kc);
  assert.ok(em.args.includes("smtps://smtp.exemplo.com:465"));
  assert.ok(em.args.includes("dono@exemplo.com"));
  assert.match(em.corpo, /^Subject: =\?UTF-8\?B\?/m);
  assert.match(em.corpo, /linha "2"/);
  // Os arquivos temporários somem no fim.
  assert.equal(fs.readdirSync(ctx.tmp).filter((f) => f.startsWith("alerta.")).length, 0);
});

test("(b2) alerta.sh lê token e senha de arquivo", () => {
  const ctx = setup();
  const tf = path.join(ctx.tmp, "tok");
  const pf = path.join(ctx.tmp, "pass");
  fs.writeFileSync(tf, TOKEN + "\n");
  fs.writeFileSync(pf, SENHA + "\n");
  const { TELEGRAM_BOT_TOKEN, ...tgSem } = TG;
  const { ALERT_SMTP_PASS, ...emSem } = EMAIL;
  const r = run(ctx, ALERTA, ["A", "B"], { ...tgSem, ...emSem, TELEGRAM_BOT_TOKEN_FILE: tf, ALERT_SMTP_PASS_FILE: pf });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(tgCalls(ctx)[0].kc.includes(`bot${TOKEN}/sendMessage"`));
  assert.ok(chamadas(ctx).some((c) => c.kc.includes('senha\\"secreta\\\\smtp"')));
});

test("(c) um canal falha e o outro entrega: sai 0; os dois falham: sai 1", () => {
  let ctx = setup();
  let r = run(ctx, ALERTA, ["A", "B"], { ...TG, ...EMAIL, FAKE_TG_RC: "22" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /telegram/i);
  assert.equal(chamadas(ctx).length, 2);

  ctx = setup();
  r = run(ctx, ALERTA, ["A", "B"], { ...TG, ...EMAIL, FAKE_TG_RC: "22", FAKE_SMTP_RC: "67" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /e-mail/i);
});

test("(c2) canal configurado pela metade conta como falha", () => {
  const ctx = setup();
  const r = run(ctx, ALERTA, ["A", "B"], { TELEGRAM_BOT_TOKEN: TOKEN });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /TELEGRAM_CHAT_ID/);
  assert.equal(chamadas(ctx).length, 0);
});

test("(d) vigia: alerta na 3ª falha, repete só depois de 60 min, avisa a volta uma vez", () => {
  const ctx = setup();
  const t0 = 1_800_000_000;
  const rodar = (seg) => run(ctx, VIGIA, [], { ...TG, VIGIA_AGORA: String(t0 + seg) });
  fs.writeFileSync(ctx.health, "502");

  for (const s of [0, 60]) assert.equal(rodar(s).status, 0);
  assert.equal(tgCalls(ctx).length, 0, "2 falhas não alertam");

  let r = rodar(120);
  assert.equal(r.status, 0, r.stderr);
  let textos = tgTextos(ctx);
  assert.equal(textos.length, 1, "3ª falha alerta");
  assert.match(textos[0], /^Growth OS fora do ar\n/);
  assert.match(textos[0], /Primeira ação: abrir o Easypanel e ver o log do growthos-backend\./);
  assert.match(textos[0], /horário de Brasília/);
  assert.match(textos[0], /502/);
  assert.doesNotMatch(textos[0], /[\u2013\u2014]/);

  rodar(180);
  rodar(120 + 59 * 60);
  assert.equal(tgCalls(ctx).length, 1, "não repete antes de 60 min");

  rodar(120 + 60 * 60);
  textos = tgTextos(ctx);
  assert.equal(textos.length, 2, "repete depois de 60 min");
  assert.match(textos[1], /continua fora do ar/);

  fs.writeFileSync(ctx.health, "200");
  r = rodar(120 + 61 * 60);
  assert.equal(r.status, 0, r.stderr);
  rodar(120 + 62 * 60);
  textos = tgTextos(ctx);
  assert.equal(textos.length, 3, "volta avisa uma vez");
  assert.match(textos[2], /^Growth OS voltou\n/);
  assert.match(textos[2], /Primeira ação:/);
});

test("(d2) vigia: sem resposta conta falha; VIGIA_REPETIR_MIN muda a repetição", () => {
  const ctx = setup();
  const t0 = 1_800_000_000;
  const rodar = (seg) => run(ctx, VIGIA, [], { ...TG, VIGIA_AGORA: String(t0 + seg), VIGIA_REPETIR_MIN: "5" });
  fs.writeFileSync(ctx.health, "000");
  for (const s of [0, 60, 120]) rodar(s);
  assert.equal(tgCalls(ctx).length, 1);
  assert.match(tgTextos(ctx)[0], /sem resposta/);
  const h = chamadas(ctx).find((c) => c.args.includes("https://exemplo.test/health"));
  assert.ok(h.args.includes("--max-time") && h.args.includes("10"));
  rodar(120 + 5 * 60);
  assert.equal(tgCalls(ctx).length, 2);
});

test("(d3) vigia: envio que falha não marca o alerta e tenta de novo na rodada seguinte", () => {
  const ctx = setup();
  const t0 = 1_800_000_000;
  fs.writeFileSync(ctx.health, "503");
  for (const s of [0, 60]) run(ctx, VIGIA, [], { ...TG, VIGIA_AGORA: String(t0 + s) });
  const r = run(ctx, VIGIA, [], { ...TG, VIGIA_AGORA: String(t0 + 120), FAKE_TG_RC: "7" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /alerta não saiu/);
  run(ctx, VIGIA, [], { ...TG, VIGIA_AGORA: String(t0 + 180) });
  assert.equal(tgCalls(ctx).length, 2, "tentou de novo na rodada seguinte");
  run(ctx, VIGIA, [], { ...TG, VIGIA_AGORA: String(t0 + 240) });
  assert.equal(tgCalls(ctx).length, 2, "depois de entregar, não repete");
});

test("(d4) vigia: outra rodada segurando o lock faz esta sair sem checar", () => {
  const ctx = setup();
  fs.mkdirSync(ctx.estado, { recursive: true });
  const lock = path.join(ctx.estado, "lock");
  const r = spawnSync("flock", [lock, "bash", VIGIA], {
    env: { PATH: `${ctx.bin}:/usr/bin:/bin`, FAKE_LOG: ctx.log, FAKE_HEALTH: ctx.health, VIGIA_ESTADO_DIR: ctx.estado },
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /outra rodada/);
  assert.equal(chamadas(ctx).length, 0);
});

test("(e) vigia --teste manda assunto com TESTE", () => {
  const ctx = setup();
  const r = run(ctx, VIGIA, ["--teste"], { ...TG, ...EMAIL });
  assert.equal(r.status, 0, r.stderr);
  const textos = tgTextos(ctx);
  assert.equal(textos.length, 1);
  assert.match(textos[0].split("\n")[0], /TESTE/);
  assert.match(textos[0], /Primeira ação:/);
  assert.equal(chamadas(ctx).filter((c) => !c.kc.includes("api.telegram.org") && !c.args.includes("--mail-from")).length, 0, "--teste não chama o /health");
});
