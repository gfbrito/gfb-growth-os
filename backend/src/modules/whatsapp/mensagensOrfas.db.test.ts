/**
 * 0.2-s: mensagens sem conversa. Roda sobre o banco inteiro; as verificações olham só as linhas do prefixo
 * da fábrica e a contagem global é tratada como "pelo menos".
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";
import { apagarOrfas, contarOrfas } from "./mensagensOrfas.js";

const BACKEND = fileURLToPath(new URL("../../..", import.meta.url));
const SCRIPT = fileURLToPath(new URL("../../../scripts/mensagens-orfas.mjs", import.meta.url));

/** Roda o script só com DATABASE_URL: prova que não passa por env.ts. */
function script(args: string[]) {
  const r = spawnSync(process.execPath, ["--import", "tsx", SCRIPT, ...args], {
    cwd: BACKEND,
    encoding: "utf8",
    timeout: 120_000,
    env: { PATH: process.env.PATH ?? "", DATABASE_URL: process.env.DATABASE_URL ?? "", NODE_ENV: "test" },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const f = enabled ? novaFabrica() : null;

type Prisma = (typeof import("../../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}

after(async () => {
  if (!f) return;
  await f.limpar();
  await (await db()).$disconnect();
});

async function doPrefixo(): Promise<{ orfas: number; daConversa: number }> {
  const p = await db();
  const like = `${f!.prefixo}%`;
  const [r] = await p.$queryRaw<Array<{ orfas: bigint; conv: bigint }>>`
    SELECT count(*) FILTER (WHERE conversation_id LIKE ${`${f!.prefixo}-sumiu%`}) AS orfas,
           count(*) FILTER (WHERE conversation_id NOT LIKE ${`${f!.prefixo}-sumiu%`}) AS conv
    FROM chat_messages WHERE id LIKE ${like}`;
  return { orfas: Number(r.orfas), daConversa: Number(r.conv) };
}

test("mensagens sem conversa: conta, recusa número errado, apaga em lotes e é idempotente", { skip }, async () => {
  const p = await db();
  const org = await f!.organizacao();
  const cli = await f!.cliente(org);
  const conv = await f!.conversa(cli);
  await f!.mensagemChat(conv);
  await f!.mensagemChat(conv);
  const sumiu = { id: `${f!.prefixo}-sumiu-1` };
  for (let i = 0; i < 3; i++) await f!.mensagemChat(sumiu);

  // (a) a contagem inclui as 3; o script sem opção não apaga nada.
  const c = await contarOrfas(p);
  assert.ok(c.total >= 3, `total ${c.total}`);
  assert.ok(c.maisAntiga && c.maisNova);
  assert.ok(c.porConversa.length <= 20);
  assert.ok(c.porConversa.every((x) => x.conversa.length <= 8));
  const s = script([]);
  assert.equal(s.code, 0, s.err);
  assert.match(s.out, /nada foi apagado/i);
  assert.doesNotMatch(s.out, /Mensagem \d|Contato /);
  assert.deepEqual(await doPrefixo(), { orfas: 3, daConversa: 2 });

  // (b) número errado: sai 3 e nada some.
  const errado = script(["--aplicar", "--esperado", String(c.total + 1000)]);
  assert.equal(errado.code, 3, errado.err);
  assert.deepEqual(await doPrefixo(), { orfas: 3, daConversa: 2 });
  await assert.rejects(apagarOrfas(p, { lote: 2, esperado: c.total + 1 }), (e: { code?: string }) => e.code === "CONTAGEM_MUDOU");
  await assert.rejects(apagarOrfas(p, { lote: 2 } as never), (e: { code?: string }) => e.code === "CONTAGEM_MUDOU");
  assert.deepEqual(await doPrefixo(), { orfas: 3, daConversa: 2 });

  // (c) número certo, lote 2: apaga em pelo menos 2 lotes; as da conversa existente ficam.
  let pausas = 0;
  const atual = (await contarOrfas(p)).total;
  const r = await apagarOrfas(p, { lote: 2, esperado: atual, pausar: async () => void pausas++ });
  assert.equal(r.antes, atual);
  assert.equal(r.apagadas, atual);
  assert.equal(r.travados, 0);
  assert.ok(r.porLote.length >= 2, `lotes ${r.porLote.join(",")}`);
  assert.equal(pausas, r.porLote.length - 1);
  assert.equal(r.depois, 0);
  assert.deepEqual(await doPrefixo(), { orfas: 0, daConversa: 2 });

  // (d) segunda rodada apaga 0.
  const r2 = await apagarOrfas(p, { lote: 2, esperado: 0 });
  assert.equal(r2.apagadas, 0);
  assert.deepEqual(r2.porLote, []);
  const s2 = script(["--aplicar", "--esperado", "0"]);
  assert.equal(s2.code, 0, s2.err);
  assert.match(s2.out, /antes: 0/);
  assert.match(s2.out, /depois: 0/);
  assert.deepEqual(await doPrefixo(), { orfas: 0, daConversa: 2 });
});
