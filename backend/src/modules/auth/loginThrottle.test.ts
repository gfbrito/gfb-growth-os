/**
 * Testes unitários (puros) do limite de login e do TRUST_PROXY.
 *   cd backend && node --import tsx --test src/modules/auth/loginThrottle.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  EMAIL_FREE_FAILURES,
  EMAIL_MAX_DELAY_MS,
  IP_MAX_FAILURES,
  LOGIN_WINDOW_MS,
  LoginThrottle,
  MAX_ENTRIES,
  Semaphore,
  ipKey,
} from "./loginThrottle.js";
import { parseTrustProxy } from "../../middlewares/trustProxy.js";

test("e-mail do dono nunca fica bloqueado: só atraso progressivo com teto", () => {
  let now = 0;
  const t = new LoginThrottle(() => now);
  for (let i = 0; i < 50; i++) t.registerFailure(`10.0.0.${i % 250}`, "dono@x.com");
  assert.equal(t.emailDelayMs("dono@x.com"), EMAIL_MAX_DELAY_MS);
  // outro IP, sem falhas próprias, não é bloqueado
  assert.equal(t.isIpBlocked("200.1.1.1"), false);
  t.registerSuccess("dono@x.com");
  assert.equal(t.emailDelayMs("dono@x.com"), 0);
});

test("atraso começa depois das falhas livres e dobra", () => {
  const t = new LoginThrottle(() => 0);
  for (let i = 0; i < EMAIL_FREE_FAILURES; i++) {
    assert.equal(t.emailDelayMs("a@x.com"), 0);
    t.registerFailure("1.1.1.1", "a@x.com");
  }
  const d1 = t.emailDelayMs("a@x.com");
  t.registerFailure("1.1.1.1", "a@x.com");
  assert.ok(d1 > 0);
  assert.equal(t.emailDelayMs("a@x.com"), d1 * 2);
});

test("IP bloqueia depois do limite e libera após a janela", () => {
  let now = 0;
  const t = new LoginThrottle(() => now);
  for (let i = 0; i < IP_MAX_FAILURES; i++) t.registerFailure("6.6.6.6", `u${i}@x.com`);
  assert.equal(t.isIpBlocked("6.6.6.6"), true);
  assert.equal(t.isIpBlocked("7.7.7.7"), false);
  now = LOGIN_WINDOW_MS + 1;
  assert.equal(t.isIpBlocked("6.6.6.6"), false);
});

test("poda remove vencidos e o Map tem teto", () => {
  let now = 0;
  const t = new LoginThrottle(() => now);
  for (let i = 0; i < 100; i++) t.registerFailure(`ip${i}`, `e${i}@x.com`);
  now = LOGIN_WINDOW_MS + 1;
  assert.equal(t.prune(), 200);
  assert.deepEqual(t.size(), { ip: 0, email: 0 });
  now = 0;
  for (let i = 0; i < MAX_ENTRIES + 50; i++) t.registerFailure("1.1.1.1", `e${i}@x.com`);
  assert.ok(t.size().email <= MAX_ENTRIES);
});

test("parseTrustProxy: padrão 2, número, booleano e lista", () => {
  assert.equal(parseTrustProxy(undefined), 2);
  assert.equal(parseTrustProxy(""), 2);
  assert.equal(parseTrustProxy("1"), 1);
  assert.equal(parseTrustProxy("true"), true);
  assert.equal(parseTrustProxy("false"), false);
  assert.equal(parseTrustProxy("loopback, 10.0.0.0/8"), "loopback, 10.0.0.0/8");
});

test("reserva conta antes do bcrypt: rajada paralela para no limite do IP", () => {
  const t = new LoginThrottle(() => 0);
  // 2.000 chamadas "simultâneas": todas reservam antes de qualquer await
  const results = Array.from({ length: 2000 }, () => t.reserve("6.6.6.6", "dono@x.com"));
  assert.equal(results.filter((r) => r.allowed).length, IP_MAX_FAILURES);
  assert.equal(t.isIpBlocked("6.6.6.6"), true);
});

test("login certo desfaz a reserva do IP e zera o e-mail", () => {
  const t = new LoginThrottle(() => 0);
  for (let i = 0; i < IP_MAX_FAILURES - 1; i++) t.reserve("1.2.3.4", `u${i}@x.com`);
  t.reserve("1.2.3.4", "ok@x.com");
  assert.equal(t.isIpBlocked("1.2.3.4"), true);
  t.registerSuccess("ok@x.com", "1.2.3.4");
  assert.equal(t.isIpBlocked("1.2.3.4"), false);
  assert.equal(t.emailDelayMs("ok@x.com"), 0);
});

test("atraso da reserva usa as falhas anteriores do e-mail", () => {
  const t = new LoginThrottle(() => 0);
  for (let i = 0; i < EMAIL_FREE_FAILURES; i++) assert.equal(t.reserve(`9.9.9.${i}`, "a@x.com").delayMs, 0);
  assert.ok(t.reserve("9.9.9.9", "a@x.com").delayMs > 0);
});

test("ipKey agrupa IPv6 por /64 e desembrulha IPv4 mapeado", () => {
  assert.equal(ipKey("200.1.2.3"), "200.1.2.3");
  assert.equal(ipKey("::ffff:200.1.2.3"), "200.1.2.3");
  assert.equal(ipKey("2001:db8:1:2:aaaa::1"), "2001:db8:1:2::/64");
  assert.equal(ipKey("2001:db8:1:2:ffff:ffff:ffff:ffff"), "2001:db8:1:2::/64");
  assert.equal(ipKey("2001:DB8:0001:0002::5"), "2001:db8:1:2::/64");
  assert.equal(ipKey("2001:db8::1"), "2001:db8:0:0::/64");
  assert.equal(ipKey("::1"), "0:0:0:0::/64");
  assert.equal(ipKey("unknown"), "unknown");
});

test("semáforo: no máximo N em execução, fila limitada e liberação em ordem", async () => {
  const s = new Semaphore(2, 1);
  const r1 = await s.tryAcquire()!;
  const r2 = await s.tryAcquire()!;
  const p3 = s.tryAcquire();
  assert.ok(p3);
  assert.equal(s.tryAcquire(), null); // fila cheia
  assert.deepEqual(s.stats(), { active: 2, queued: 1 });
  r1();
  r1(); // liberar duas vezes não conta em dobro
  const r3 = await p3!;
  assert.deepEqual(s.stats(), { active: 2, queued: 0 });
  r2();
  r3();
  assert.deepEqual(s.stats(), { active: 0, queued: 0 });
});
