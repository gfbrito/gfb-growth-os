/**
 * IG.8/c sem banco: teto do app (valor do ADMIN só baixa), texto do motivo e chave desligada.
 *   cd backend && node --import tsx --test src/modules/instagram/igLimites.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
// igLimites importa o logger, que lê env.ts: env mínimo antes do import (cada arquivo de teste roda no seu processo).
process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const { lerTetoApp, motivoParada, pararFluxosPorFalha, TETO_APP_DIA_PADRAO, TETO_APP_HORA_PADRAO } = await import("./igLimites.js");

function txTeto(value: unknown, contas: number) {
  let i = 0;
  return {
    $queryRaw: async () => (i++ === 0 ? (value === undefined ? [] : [{ value }]) : [{ n: contas }]) as any,
  } as any;
}

test("teto do app: padrão D93, ADMIN só baixa, nunca acima de 200/h por conta ativa", async () => {
  assert.deepEqual(await lerTetoApp(txTeto(undefined, 10)), { porHora: TETO_APP_HORA_PADRAO, porDia: TETO_APP_DIA_PADRAO });
  assert.deepEqual(await lerTetoApp(txTeto({ porHora: 100, porDia: 900 }, 10)), { porHora: 100, porDia: 900 });
  assert.deepEqual(await lerTetoApp(txTeto({ porHora: 5000, porDia: 99999 }, 10)), { porHora: 600, porDia: 4800 });
  assert.deepEqual(await lerTetoApp(txTeto({ porHora: -1, porDia: "x" }, 2)), { porHora: 400, porDia: 4800 });
  assert.equal((await lerTetoApp(txTeto(undefined, 0))).porHora, 200);
});

test("motivo da parada: contagens, sem texto de mensagem nem id de pessoa", () => {
  assert.equal(motivoParada(21, 100), "Pausada pelo sistema: muitas falhas na última hora (21 de 100 envios falharam). Só volta quando alguém religar.");
});

test("chave desligada: parada não consulta o banco", async () => {
  delete process.env.IG_SEND_LIMITS_ENABLED;
  const db = { $queryRaw: async () => { throw new Error("não devia consultar"); } } as any;
  assert.deepEqual(await pararFluxosPorFalha(db, new Date()), []);
});
