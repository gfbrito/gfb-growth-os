import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const FLAG = "WHATSAPP_INBOUND_CYCLE_ENABLED";
const antes = process.env[FLAG];
const reg0 = () => (() => { throw new Error("não devia registrar"); }) as any;
afterEach(() => { if (antes === undefined) delete process.env[FLAG]; else process.env[FLAG] = antes; });

test("id do provedor sai só de chave message:<id>", async () => {
  const { idDoProvedor } = await import("./entradaMensagem.js");
  assert.equal(idDoProvedor("message:3EB0ABC"), "3EB0ABC");
  assert.equal(idDoProvedor("message:wamid.HBg:1"), "wamid.HBg:1");
  assert.equal(idDoProvedor("hash:abc"), null);
  assert.equal(idDoProvedor("echo:3EB0ABC"), null);
  assert.equal(idDoProvedor("status:3EB0ABC:read"), null);
  assert.equal(idDoProvedor("message:"), null);
});

test("id do eco sai só de chave echo:<id>", async () => {
  const { idDoEco } = await import("./entradaMensagem.js");
  assert.equal(idDoEco("echo:3EB0ABC"), "3EB0ABC");
  assert.equal(idDoEco("message:3EB0ABC"), null);
  assert.equal(idDoEco("status:3EB0ABC:read"), null);
  assert.equal(idDoEco("hash:abc"), null);
  assert.equal(idDoEco("echo:"), null);
});

test("EcoAguardandoFila: o ciclo grava só o nome do erro, sem dado pessoal", async () => {
  const { EcoAguardandoFila } = await import("./entradaMensagem.js");
  const e = new EcoAguardandoFila();
  assert.equal(e.name, "EcoAguardandoFila");
  assert.ok(!/\d{6,}/.test(e.message));
});

test("chave desligada: não registra processador e não toca no banco", async () => {
  const { registrarEntradaWhatsapp, processarEntrada } = await import("./entradaMensagem.js");
  delete process.env[FLAG];
  const chamadas: unknown[] = [];
  assert.equal(registrarEntradaWhatsapp(((...a: unknown[]) => { chamadas.push(a); }) as any), false);
  assert.equal(chamadas.length, 0);
  const db = new Proxy({}, { get: () => { throw new Error("tocou no banco"); } });
  await assert.rejects(processarEntrada({ id: "1" }, db as any), /desligada/);
});

test("chave ligada com a trava (descadastro sem tratamento; eco 1.9/2 e status 1.8a-status prontos): nada registrado", async () => {
  const { registrarEntradaWhatsapp } = await import("./entradaMensagem.js");
  const { TRATAMENTOS_PRONTOS, tratamentosFaltando } = await import("../channels/whatsappInbound.cycle.js");
  process.env[FLAG] = "1";
  assert.deepEqual([...TRATAMENTOS_PRONTOS], ["echo", "status"]);
  assert.deepEqual(tratamentosFaltando(), ["optout"]);
  assert.equal(registrarEntradaWhatsapp(reg0()), false);
  const chamadas: unknown[] = [];
  const reg = ((...a: unknown[]) => { chamadas.push(a); }) as any;
  assert.equal(registrarEntradaWhatsapp(reg), false);
  assert.equal(registrarEntradaWhatsapp(reg, ["echo", "status"]), false);
  assert.equal(chamadas.length, 0);
});

test("chave ligada e todos os tratamentos prontos: registra só o canal whatsapp", async () => {
  const { registrarEntradaWhatsapp, processarItemWhatsapp } = await import("./entradaMensagem.js");
  const { TRATAMENTOS_EXIGIDOS } = await import("../channels/whatsappInbound.cycle.js");
  process.env[FLAG] = "1";
  const chamadas: Array<[string, unknown]> = [];
  assert.equal(registrarEntradaWhatsapp(((c: string, fn: unknown) => { chamadas.push([c, fn]); }) as any, TRATAMENTOS_EXIGIDOS), true);
  assert.deepEqual(chamadas, [["whatsapp", processarItemWhatsapp]]);
});

test("relógio do provedor: futuro vira agora + 5 min; passado fica", async () => {
  const { limitarRelogio } = await import("./entradaMensagem.js");
  const agora = new Date("2026-12-15T12:00:00Z");
  assert.equal(limitarRelogio(new Date("2026-12-16T12:00:00Z"), agora).toISOString(), "2026-12-15T12:05:00.000Z");
  assert.equal(limitarRelogio(new Date("2026-12-15T12:04:00Z"), agora).toISOString(), "2026-12-15T12:04:00.000Z");
  assert.equal(limitarRelogio(new Date("2026-12-14T12:00:00Z"), agora).toISOString(), "2026-12-14T12:00:00.000Z");
});

test("3.5: push depois de gravar nunca lança, nem com erro síncrono do disparo", async () => {
  const { pushAposGravar } = await import("./entradaMensagem.js");
  const c = { conversationId: "conv1", clientId: "c1", organizationId: "o1" };
  let recebido: unknown = null;
  pushAposGravar(c, (x) => { recebido = x; });
  assert.deepEqual(recebido, c);
  assert.doesNotThrow(() => pushAposGravar(c, () => { throw new Error("push caiu"); }));
});
