/**
 * sendAllowed e setSwitch com banco falso (só findMany/upsert/findUnique do Prisma, sem SQL cru).
 *   cd backend && node --import tsx --test src/modules/channels/sendAllowed.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const mod = await import("./sendAllowed.js");
const { sendAllowed, setSwitch, SWITCH_KEYS } = mod;
type Db = Parameters<typeof sendAllowed>[1];

type Setting = { organizationId: string; key: string; value: unknown; updatedBy?: string | null };
type Client = { id: string; organizationId: string; whatsappSendsPausedAt: Date | null };

function fakeDb(settings: Setting[] = [], clients: Client[] = []) {
  const calls: string[] = [];
  const db = {
    appSetting: {
      findMany: async (a: { where: { organizationId: string; key: { in: string[] } } }) => {
        calls.push(`appSetting.findMany:${a.where.organizationId}`);
        return settings.filter((s) => s.organizationId === a.where.organizationId && a.where.key.in.includes(s.key));
      },
      upsert: async (a: { where: { organizationId_key: { organizationId: string; key: string } }; create: Setting; update: Partial<Setting> }) => {
        calls.push("appSetting.upsert");
        const { organizationId, key } = a.where.organizationId_key;
        const cur = settings.find((s) => s.organizationId === organizationId && s.key === key);
        if (cur) Object.assign(cur, a.update);
        else settings.push({ ...a.create });
        return {};
      },
    },
    client: {
      findUnique: async (a: { where: { id: string } }) => {
        calls.push("client.findUnique");
        const c = clients.find((x) => x.id === a.where.id);
        return c ? { whatsappSendsPausedAt: c.whatsappSendsPausedAt } : null;
      },
    },
  };
  return { db: db as unknown as Db, settings, calls };
}

const off = (motivo = "teste") => ({ desligado: true, motivo, por: "u1", em: "2026-12-13T12:00:00.000Z" });
const C1: Client = { id: "c1", organizationId: "orgA", whatsappSendsPausedAt: null };

test("SWITCH_KEYS: lista fechada da L1004", () => {
  assert.deepEqual(
    [...SWITCH_KEYS].sort(),
    ["ai.run", "automations.run", "inbound.record", "instagram.ingest", "instagram.send", "master.send", "sends.all"],
  );
});

test("nada desligado: ok", async () => {
  const f = fakeDb([], [C1]);
  assert.deepEqual(await sendAllowed({ channel: "whatsapp", clientId: "c1" }, f.db), { ok: true });
});

test("sends.all desligado segura todos os canais com SENDS_ALL", async () => {
  const f = fakeDb([{ organizationId: "_system", key: "sends.all", value: off() }], [C1]);
  for (const channel of ["whatsapp", "instagram", "master"] as const) {
    assert.deepEqual(await sendAllowed({ channel, clientId: "c1" }, f.db), { ok: false, motivo: "SENDS_ALL" });
  }
});

test("chave do canal: instagram lê instagram.send, master lê master.send, whatsapp não lê chave de canal", async () => {
  const f = fakeDb(
    [
      { organizationId: "_system", key: "instagram.send", value: off() },
      { organizationId: "_system", key: "master.send", value: off() },
    ],
    [C1],
  );
  assert.deepEqual(await sendAllowed({ channel: "instagram", clientId: "c1" }, f.db), { ok: false, motivo: "CANAL" });
  assert.deepEqual(await sendAllowed({ channel: "master", clientId: "c1" }, f.db), { ok: false, motivo: "CANAL" });
  assert.deepEqual(await sendAllowed({ channel: "whatsapp", clientId: "c1" }, f.db), { ok: true });
});

test("desligado: false ou valor torto não segura", async () => {
  const f = fakeDb(
    [
      { organizationId: "_system", key: "sends.all", value: { desligado: false, motivo: "voltou", por: "u1", em: "x" } },
      { organizationId: "_system", key: "instagram.send", value: { desligado: "sim" } },
    ],
    [C1],
  );
  assert.deepEqual(await sendAllowed({ channel: "instagram", clientId: "c1" }, f.db), { ok: true });
});

test("pausa do cliente vale para todos os canais", async () => {
  const f = fakeDb([], [{ ...C1, whatsappSendsPausedAt: new Date() }]);
  for (const channel of ["whatsapp", "instagram", "master"] as const) {
    assert.deepEqual(await sendAllowed({ channel, clientId: "c1" }, f.db), { ok: false, motivo: "CLIENTE_PAUSADO" });
  }
});

test("pausa da conta: parâmetro aceito e ignorado (sem tabela ainda)", async () => {
  const f = fakeDb([], [C1]);
  assert.deepEqual(await sendAllowed({ channel: "whatsapp", clientId: "c1", channelAccountId: "chip1" }, f.db), { ok: true });
  assert.ok(f.calls.every((c) => c === "appSetting.findMany:_system" || c === "client.findUnique"));
});

test("chave só vale em _system: segura cliente de outra organização; chave na organização do cliente é ignorada", async () => {
  const sys = fakeDb([{ organizationId: "_system", key: "sends.all", value: off() }], [C1]);
  assert.deepEqual(await sendAllowed({ channel: "whatsapp", clientId: "c1" }, sys.db), { ok: false, motivo: "SENDS_ALL" });

  const own = fakeDb(
    [
      { organizationId: "orgA", key: "sends.all", value: off() },
      { organizationId: "orgA", key: "instagram.send", value: off() },
    ],
    [C1],
  );
  assert.deepEqual(await sendAllowed({ channel: "instagram", clientId: "c1" }, own.db), { ok: true });
  assert.ok(own.calls.filter((c) => c.startsWith("appSetting")).every((c) => c === "appSetting.findMany:_system"));
});

test("sem cache: a mudança vale na chamada seguinte", async () => {
  const f = fakeDb([], [C1]);
  assert.deepEqual(await sendAllowed({ channel: "whatsapp", clientId: "c1" }, f.db), { ok: true });
  f.settings.push({ organizationId: "_system", key: "sends.all", value: off() });
  assert.deepEqual(await sendAllowed({ channel: "whatsapp", clientId: "c1" }, f.db), { ok: false, motivo: "SENDS_ALL" });
});

test("setSwitch: recusa chave fora da lista e motivo vazio, sem gravar", async () => {
  const f = fakeDb();
  const logs: unknown[] = [];
  const log = (o: unknown) => void logs.push(o);
  await assert.rejects(setSwitch("tudo.off" as never, true, { userId: "u1", motivo: "x" }, f.db, log));
  await assert.rejects(setSwitch("sends.all", true, { userId: "u1", motivo: "   " }, f.db, log));
  assert.equal(f.settings.length, 0);
  assert.equal(logs.length, 0);
});

test("setSwitch: grava em _system e escreve a linha GOV (quem, o quê, motivo, hora)", async () => {
  const f = fakeDb([], [C1]);
  const logs: Array<Record<string, unknown>> = [];
  const now = new Date("2026-12-13T15:00:00Z");
  await setSwitch("sends.all", true, { userId: "u9", motivo: " pane no chip " }, f.db, (o) => void logs.push(o), now);
  assert.equal(f.settings.length, 1);
  assert.equal(f.settings[0].organizationId, "_system");
  assert.equal(f.settings[0].key, "sends.all");
  assert.deepEqual(f.settings[0].value, { desligado: true, motivo: "pane no chip", por: "u9", em: now.toISOString() });
  assert.deepEqual(logs, [{ gov: "switch", chave: "sends.all", desligado: true, por: "u9", motivo: "pane no chip", em: now.toISOString() }]);
  assert.deepEqual(await sendAllowed({ channel: "whatsapp", clientId: "c1" }, f.db), { ok: false, motivo: "SENDS_ALL" });

  await setSwitch("sends.all", false, { userId: "u9", motivo: "chip trocado" }, f.db, (o) => void logs.push(o), now);
  assert.equal(f.settings.length, 1);
  assert.deepEqual(await sendAllowed({ channel: "whatsapp", clientId: "c1" }, f.db), { ok: true });
});

test("contatoDescadastrado: devolve o que o banco responde e consulta pelo hash, nunca pelo IGSID", async () => {
  process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
  const { contactHash } = await import("./suppressions.js");
  type Raw = Parameters<typeof mod.contatoDescadastrado>[0];
  const igsid = "17841400000000001";
  const q = { channel: "instagram" as const, clientId: "cli-1", organizationId: "org-1", contactKey: igsid };
  for (const ok of [true, false]) {
    const valores: unknown[] = [];
    const raw = {
      $queryRaw: async (sql: TemplateStringsArray, ...v: unknown[]) => {
        valores.push(sql.join("?"), ...v);
        return [{ ok }];
      },
    } as unknown as Raw;
    assert.equal(await mod.contatoDescadastrado(raw, q), ok);
    assert.ok(valores.includes(contactHash("instagram", igsid)), "manda o hash");
    assert.ok(!valores.some((x) => String(x).includes(igsid)), "não manda o IGSID");
  }
  delete process.env.APP_ENCRYPTION_KEY;
  await assert.rejects(() => mod.contatoDescadastrado({ $queryRaw: async () => [{ ok: false }] } as unknown as Raw, q), /APP_ENCRYPTION_KEY/);
});

test("ai.run usa somente a pausa em SYSTEM_ORG, sem cache", async () => {
  const f = fakeDb([{ organizationId: "orgA", key: "ai.run", value: off() }]);
  assert.equal(await mod.aiRunAllowed(f.db), true);
  f.settings.push({ organizationId: "_system", key: "ai.run", value: off() });
  assert.equal(await mod.aiRunAllowed(f.db), false);
  f.settings.pop();
  assert.equal(await mod.aiRunAllowed(f.db), true);
});

test("AUTOMATIONS_ACCOUNTS: lista por vírgula sem espaços nem repetidos; vazia, ausente ou só vírgulas = sem lista", () => {
  const antes = process.env.AUTOMATIONS_ACCOUNTS;
  try {
    process.env.AUTOMATIONS_ACCOUNTS = " ca-2, ca-1 ,,ca-2 ";
    assert.deepEqual(mod.contasAutomacao(), ["ca-1", "ca-2"]);
    for (const v of ["", " ", " , ,", undefined]) {
      if (v === undefined) delete process.env.AUTOMATIONS_ACCOUNTS;
      else process.env.AUTOMATIONS_ACCOUNTS = v;
      assert.equal(mod.contasAutomacao(), null);
    }
  } finally {
    if (antes === undefined) delete process.env.AUTOMATIONS_ACCOUNTS;
    else process.env.AUTOMATIONS_ACCOUNTS = antes;
  }
});
