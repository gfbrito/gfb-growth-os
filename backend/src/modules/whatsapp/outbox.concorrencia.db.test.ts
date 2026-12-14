/**
 * Fila com banco (0.26b): corrida na mesma linha, contador do chip, SENDING órfão, 0.7 e 0.9.
 * Gateway falso segura a resposta até a outra chamada terminar (sem setTimeout).
 * Sem ALLOW_DB_TESTS=1 pula; com ele, banco fora do padrão (_test, host local) fica vermelho.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";

type Fabrica = ReturnType<typeof novaFabrica>;
type OutboxDeps = import("./outbox.executor.js").OutboxDeps;
type TickContext = import("./tickContext.js").TickContext;
type Envio = { providerMessageId: string | null };

const fabricas: Fabrica[] = [];
after(async () => {
  if (!enabled) return;
  const { prisma } = await import("../../services/db.js");
  for (const f of fabricas) {
    await prisma.task.deleteMany({ where: { sourceRef: { contains: f.prefixo } } });
    await f.limpar();
  }
  await prisma.$disconnect();
});

async function carregar() {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma } = await import("../../services/db.js");
  const ex = await import("./outbox.executor.js");
  const gate = await import("./sendGate.js");
  return { prisma, ex, gate };
}

function adiada() {
  let soltar!: () => void;
  const promessa = new Promise<void>((r) => (soltar = r));
  return { promessa, soltar };
}

/** Gateway falso: conta chamadas; com `porta`, só responde depois que ela abre. */
function gatewayFalso(opts: { porta?: Promise<void>; erro?: string } = {}) {
  const g = {
    chamadas: 0,
    sendText: async (): Promise<Envio> => {
      const n = ++g.chamadas;
      if (opts.porta) await opts.porta;
      if (opts.erro) throw new Error(opts.erro);
      return { providerMessageId: `pm-${n}` };
    },
    sendMedia: async (): Promise<Envio> => g.sendText(),
  };
  return g;
}

function ctxFalso(gw: unknown, gatewayOk = true): TickContext {
  return {
    client: async (id: string) => {
      const { prisma } = await import("../../services/db.js");
      const c = await prisma.client.findUnique({ where: { id }, select: { organizationId: true, whatsappSendsPausedAt: true } });
      return c ? { organizationId: c.organizationId, paused: !!c.whatsappSendsPausedAt } : null;
    },
    gateway: async () => (gatewayOk ? { ok: true, gateway: gw } : { ok: false }),
  } as unknown as TickContext;
}

async function depsReais(extra: Partial<OutboxDeps> = {}): Promise<OutboxDeps> {
  const { prisma, gate } = await carregar();
  return {
    db: prisma,
    gate: { reserveSlot: gate.reserveSlot, recordInstanceResult: gate.recordInstanceResult, isOptedOut: gate.isOptedOut },
    sendAllowed: async () => ({ ok: true }) as never,
    ensureSystemTask: (async () => undefined) as never,
    ...extra,
  };
}

async function cenario(extraLinha: Record<string, unknown> = {}) {
  const f = novaFabrica();
  fabricas.push(f);
  const cli = await f.cliente();
  const chip = await f.chip(cli, { status: "CONNECTED" });
  const linha = await f.linhaFila(cli, { instanceKey: chip.instanceKey, ...extraLinha });
  return { f, cli, chip, linha };
}

async function lerChip(instanceKey: string) {
  const { prisma } = await import("../../services/db.js");
  return prisma.whatsAppInstance.findUniqueOrThrow({ where: { instanceKey } });
}

async function lerLinha(id: string) {
  const { prisma } = await import("../../services/db.js");
  return prisma.whatsAppOutbox.findUniqueOrThrow({ where: { id } });
}

async function comChave<T>(valor: string | undefined, fn: () => Promise<T>): Promise<T> {
  const antes = process.env.OUTBOX_RESERVE_AFTER_CLAIM;
  if (valor === undefined) delete process.env.OUTBOX_RESERVE_AFTER_CLAIM;
  else process.env.OUTBOX_RESERVE_AFTER_CLAIM = valor;
  try {
    return await fn();
  } finally {
    if (antes === undefined) delete process.env.OUTBOX_RESERVE_AFTER_CLAIM;
    else process.env.OUTBOX_RESERVE_AFTER_CLAIM = antes;
  }
}

/** Pior caso do deploy (dois contêineres): zera next_send_at e reserva, uma chamada por vez, então as duas passam. */
async function reservaDoisConteineres(): Promise<OutboxDeps["gate"]["reserveSlot"]> {
  const { prisma, gate } = await carregar();
  let fila: Promise<unknown> = Promise.resolve();
  return (instanceKey, clientId, now) => {
    const vez = fila.then(async () => {
      await prisma.whatsAppInstance.update({ where: { instanceKey }, data: { nextSendAt: null } });
      return gate.reserveSlot(instanceKey, clientId, now);
    });
    fila = vez.catch(() => undefined);
    return vez;
  };
}

/** Duas chamadas juntas na mesma linha; o gateway solta quando a outra chamada termina ou quando chega a 2ª chamada. */
async function corrida(deps: OutboxDeps) {
  const { ex } = await carregar();
  const { linha, chip } = await cenario();
  const porta = adiada();
  const gw = gatewayFalso({ porta: porta.promessa });
  const orig = gw.sendText;
  gw.sendText = async () => {
    if (gw.chamadas >= 1) porta.soltar();
    return orig();
  };
  const ctx = ctxFalso(gw);
  const now = new Date();
  const chamar = () => ex.processOutboxRow(linha as never, ctx, now, deps).finally(porta.soltar);
  const retornos = await Promise.all([chamar(), chamar()]);
  return { retornos: retornos.sort(), gw, linha: await lerLinha(linha.id), chip: await lerChip(chip.instanceKey) };
}

function conferirUmEnvio(r: Awaited<ReturnType<typeof corrida>>) {
  assert.equal(r.gw.chamadas, 1, "uma chamada ao gateway");
  assert.ok(r.retornos.includes("SENT"), `retornos ${r.retornos}`);
  const outro = r.retornos.find((x) => x !== "SENT");
  assert.ok(outro === "SKIP_CLAIM" || outro === "HOLD", `a outra devolveu ${outro}`);
  assert.equal(r.linha.status, "SENT");
  assert.equal(r.linha.attempts, 1);
}

test("1. corrida: duas chamadas na mesma linha, um envio, linha SENT", { skip }, async () => {
  for (const chave of [undefined, "1"]) {
    const r = await comChave(chave, async () => corrida(await depsReais()));
    conferirUmEnvio(r);
  }
});

test("2a. contador do chip com o intervalo real: sobe 1 com a chave ligada e desligada", { skip }, async () => {
  for (const chave of [undefined, "1"]) {
    const r = await comChave(chave, async () => corrida(await depsReais()));
    conferirUmEnvio(r);
    assert.equal(r.chip.sentTodayCount, 1, `chave ${chave ?? "desligada"}`);
  }
});

test("2b. contador do chip com dois contêineres (as duas reservas passam)", { skip }, async () => {
  const { gate } = await carregar();
  const g = async () => ({ ...(await depsReais()).gate, reserveSlot: await reservaDoisConteineres() });

  // Ordem antiga (chave desligada): as duas reservam antes do claim
  const velho = await comChave(undefined, async () => corrida(await depsReais({ gate: await g() })));
  conferirUmEnvio(velho);
  assert.equal(velho.chip.sentTodayCount, 2, "chave desligada: reserva antes do claim conta as duas");

  const novo = await comChave("1", async () => corrida(await depsReais({ gate: await g() })));
  conferirUmEnvio(novo);
  assert.deepEqual(novo.retornos, ["SENT", "SKIP_CLAIM"]);
  assert.equal(novo.chip.sentTodayCount, 1, "chave ligada: só quem ganhou o claim reserva");
  assert.ok(gate.MIN_INTERVAL_S >= 15);
});

test("2c. chave ligada e reserva recusada: linha volta ao estado de antes do claim, sem envio", { skip }, async () => {
  const { prisma, ex } = await carregar();
  for (const [status, attempts] of [["PENDING", 0], ["RETRY", 1], ["SENDING", 2]] as const) {
    const { linha, chip } = await cenario({ status, attempts, nextAttemptAt: new Date(Date.now() - 1000) });
    const fim = new Date(Date.now() + 30_000);
    await prisma.whatsAppInstance.update({ where: { id: chip.id }, data: { nextSendAt: fim } });
    const gw = gatewayFalso();

    const r = await comChave("1", async () => ex.processOutboxRow(linha as never, ctxFalso(gw), new Date(), await depsReais()));

    assert.equal(r, "HOLD", status);
    assert.equal(gw.chamadas, 0);
    const l = await lerLinha(linha.id);
    assert.deepEqual(
      { status: l.status, attempts: l.attempts, nextAttemptAt: l.nextAttemptAt.getTime(), statusReason: l.statusReason },
      { status, attempts, nextAttemptAt: fim.getTime(), statusReason: "aguardando o intervalo mínimo entre envios do chip" },
    );
    assert.equal((await lerChip(chip.instanceKey)).sentTodayCount, 0);
  }

  // Fim do intervalo depois do expiresAt: NOT_SENT, attempts igual
  const { linha, chip } = await cenario({ expiresAt: new Date(Date.now() + 10_000) });
  await prisma.whatsAppInstance.update({ where: { id: chip.id }, data: { nextSendAt: new Date(Date.now() + 60_000) } });
  const gw = gatewayFalso();
  const r = await comChave("1", async () => ex.processOutboxRow(linha as never, ctxFalso(gw), new Date(), await depsReais()));
  assert.equal(r, "NOT_SENT");
  assert.equal(gw.chamadas, 0);
  const l = await lerLinha(linha.id);
  assert.equal(l.status, "NOT_SENT");
  assert.equal(l.attempts, 0);
  assert.equal(l.statusReason, "não enviado: aguardando o intervalo mínimo entre envios do chip até expirar");
});

test("3. SENDING órfão: a busca do executor pega o aluguel vencido e deixa o que vale; envia uma vez, attempts 2", { skip }, async () => {
  const { prisma, ex } = await carregar();
  const now = new Date();
  const { f, cli, linha } = await cenario({ status: "SENDING", attempts: 1, nextAttemptAt: new Date(now.getTime() - 1000) });
  const chip2 = await f.chip(cli, { status: "CONNECTED" });
  const alugada = await f.linhaFila(cli, {
    instanceKey: chip2.instanceKey, status: "SENDING", attempts: 1, nextAttemptAt: new Date(now.getTime() + ex.LEASE_MS),
  });

  // Mesmo where do runOutboxOnce, preso ao prefixo deste teste
  const achadas = await prisma.whatsAppOutbox.findMany({
    where: { status: { in: ex.OPEN_OUTBOX }, nextAttemptAt: { lte: now }, id: { startsWith: f.prefixo } },
  });
  assert.deepEqual(achadas.map((r) => r.id), [linha.id]);
  assert.ok(!achadas.some((r) => r.id === alugada.id));

  const gw = gatewayFalso();
  const r = await ex.processOutboxRow(achadas[0] as never, ctxFalso(gw), now, await depsReais());

  assert.equal(r, "SENT");
  assert.equal(gw.chamadas, 1);
  const l = await lerLinha(linha.id);
  assert.equal(l.status, "SENT");
  assert.equal(l.attempts, 2);
  assert.equal((await lerLinha(alugada.id)).status, "SENDING");
});

test("4. 0.7 com banco: erro ao carregar o gateway segura 1 min sem tentativa nem reserva; vencida vira NOT_SENT", { skip }, async () => {
  const { ex } = await carregar();
  const { linha, chip } = await cenario({ status: "RETRY", attempts: 1 });
  const gw = gatewayFalso();
  const now = new Date();

  const r = await ex.processOutboxRow(linha as never, ctxFalso(gw, false), now, await depsReais());

  assert.equal(r, "HOLD");
  assert.equal(gw.chamadas, 0);
  const l = await lerLinha(linha.id);
  assert.equal(l.status, "RETRY");
  assert.equal(l.attempts, 1);
  assert.equal(l.statusReason, ex.GATEWAY_LOAD_HOLD);
  assert.equal(l.nextAttemptAt.getTime(), now.getTime() + 60_000);
  assert.equal((await lerChip(chip.instanceKey)).sentTodayCount, 0);

  const vencida = await cenario({ expiresAt: new Date(Date.now() - 60_000) });
  const r2 = await ex.processOutboxRow(vencida.linha as never, ctxFalso(gw, false), new Date(), await depsReais());
  assert.equal(r2, "NOT_SENT");
  assert.equal(gw.chamadas, 0);
  const l2 = await lerLinha(vencida.linha.id);
  assert.equal(l2.status, "NOT_SENT");
  assert.equal(l2.statusReason, "não enviado: ficou segurado até expirar");
  assert.equal((await lerChip(vencida.chip.instanceKey)).sentTodayCount, 0);
});

test("5. 0.9 com banco: liberar o chip pela tela zera as falhas, fecha a tarefa e o próximo envio sai", { skip }, async () => {
  const { prisma, ex } = await carregar();
  const { ensureSystemTask } = await import("../tasks/systemTasks.service.js");
  const { toggleInstanceStatus } = await import("./whatsapp.controller.js");
  const { cli, chip, linha } = await cenario();
  await prisma.whatsAppInstance.update({ where: { id: chip.id }, data: { status: "QUARANTINED", consecutiveFailures: 5 } });
  const ref = `instance-quarantine:${chip.instanceKey}`;
  await ensureSystemTask({ clientId: cli.id, sourceRef: ref, title: "quarentena", area: "WHATSAPP", priority: "URGENT" });

  const resposta: { code: number; body?: unknown } = { code: 200 };
  const res = {
    status(c: number) {
      resposta.code = c;
      return res;
    },
    json(b: unknown) {
      resposta.body = b;
      return res;
    },
  };
  const req = { params: { instanceKey: chip.instanceKey }, body: { status: "CONNECTED" }, user: { organizationId: cli.organizationId } };
  await toggleInstanceStatus(req as never, res as never);

  assert.equal(resposta.code, 200, JSON.stringify(resposta.body));
  const c = await lerChip(chip.instanceKey);
  assert.equal(c.status, "CONNECTED");
  assert.equal(c.consecutiveFailures, 0);
  const tarefas = await prisma.task.findMany({ where: { sourceRef: ref } });
  assert.equal(tarefas.length, 1);
  assert.equal(tarefas[0].status, "DONE");

  const gw = gatewayFalso();
  const r = await ex.processOutboxRow(linha as never, ctxFalso(gw), new Date(), await depsReais());
  assert.equal(r, "SENT");
  assert.equal(gw.chamadas, 1);
});

test("6. quarentena pelo executor: QUARANTINE_AFTER erros seguidos no chip, ensureSystemTask uma vez", { skip }, async () => {
  const { prisma, ex, gate } = await carregar();
  const { f, cli, chip } = await cenario();
  const tarefas: string[] = [];
  const deps = await depsReais({
    ensureSystemTask: (async (p: { sourceRef: string }) => {
      tarefas.push(p.sourceRef);
    }) as never,
  });
  const gw = gatewayFalso({ erro: "timeout" });
  const retornos: string[] = [];

  for (let i = 0; i < gate.QUARANTINE_AFTER + 1; i++) {
    const linha = await f.linhaFila(cli, { instanceKey: chip.instanceKey });
    // Cada linha numa vaga nova do chip
    await prisma.whatsAppInstance.update({ where: { id: chip.id }, data: { nextSendAt: null } });
    retornos.push(await ex.processOutboxRow(linha as never, ctxFalso(gw), new Date(), deps));
    const c = await lerChip(chip.instanceKey);
    assert.equal(c.status, i + 1 >= gate.QUARANTINE_AFTER ? "QUARANTINED" : "CONNECTED", `depois da linha ${i + 1}`);
  }

  assert.deepEqual(retornos, [...Array(gate.QUARANTINE_AFTER).fill("RETRY"), "HOLD"]);
  assert.equal(gw.chamadas, gate.QUARANTINE_AFTER);
  assert.deepEqual(tarefas, [`instance-quarantine:${chip.instanceKey}`]);
  assert.equal((await lerChip(chip.instanceKey)).consecutiveFailures, gate.QUARANTINE_AFTER);
});
