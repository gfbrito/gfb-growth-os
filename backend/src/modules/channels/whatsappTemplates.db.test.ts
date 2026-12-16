/**
 * V3.14a: sincronização dos modelos contra o Postgres, Graph simulada (fixture PROVISÓRIA, sem rede).
 * Idempotente, versão sobe só com mudança, sumido marcado e limpo, falha não marca nada, token fora do log.
 * Sem ALLOW_DB_TESTS=1 pula.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";
import { setEncryptionKeyForTests } from "../../utils/crypto.js";
import { metaFixtures } from "../../test-fixtures/meta/fixtures.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const RUN = `v314as${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
const TOKEN = `EAA${randomBytes(16).toString("hex")}`;
const f = enabled ? novaFabrica() : null;
type Prisma = (typeof import("../../services/db.js"))["prisma"];
let p: Prisma;
let wa = "";
let cli: { id: string; organizationId: string };

const { page1, page2 } = metaFixtures.templatesList;
function fakeFetch(pages: Array<{ status: number; body: unknown }>) {
  const calls: string[] = [];
  let i = 0;
  const fn = (async (url: string) => {
    calls.push(url);
    const pg = pages[i++];
    if (!pg) throw new Error("chamada a mais");
    return new Response(JSON.stringify(pg.body), { status: pg.status });
  }) as unknown as typeof fetch;
  return { fn, calls };
}
const linhas: string[] = [];
const log = { info: (o: object, m: string) => linhas.push(JSON.stringify(o) + m), warn: (o: object, m: string) => linhas.push(JSON.stringify(o) + m) };
const on = () => true;

before(async () => {
  if (!enabled) return;
  assertTestDatabase(process.env.DATABASE_URL);
  setEncryptionKeyForTests(randomBytes(32).toString("base64"), { kid: "teste-t" });
  p = (await import("../../services/db.js")).prisma;
  cli = (await f!.cliente()) as unknown as { id: string; organizationId: string };
  const ca = `${RUN}-ca`;
  wa = `${RUN}-wa`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${ca}, 'whatsapp', ${`${RUN}-num`}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'whatsapp_cloud', 'whatsapp')`;
  await p.$executeRaw`INSERT INTO whatsapp_cloud_accounts (id, channel_account_id, waba_id, updated_at) VALUES (${wa}, ${ca}, '102290129340398', now())`;
  await p.whatsAppCloudAccount.update({ where: { id: wa }, data: { accessToken: TOKEN } });
});

after(async () => {
  if (!enabled) return;
  await p.$executeRaw`DELETE FROM whatsapp_templates WHERE whatsapp_cloud_account_id LIKE ${`${RUN}%`}`;
  await p.$executeRaw`DELETE FROM whatsapp_cloud_accounts WHERE id LIKE ${`${RUN}%`}`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE id LIKE ${`${RUN}%`}`;
  await f!.limpar();
  setEncryptionKeyForTests(undefined);
  await p.$disconnect();
});

const rows = () =>
  p.whatsAppTemplate.findMany({ where: { whatsappCloudAccountId: wa }, orderBy: { name: "asc" } });

test("sincronização: cria, repete sem mudar versão, sobe versão na mudança, marca e limpa sumido", { skip }, async () => {
  const { syncWhatsAppTemplates } = await import("./whatsappTemplates.js");
  const { checkTemplateForSend } = await import("./templateParams.js");

  const desligada = fakeFetch([]);
  assert.equal((await syncWhatsAppTemplates(wa, { fetch: desligada.fn, log })).ok, false);
  assert.equal(desligada.calls.length, 0);
  assert.equal((await rows()).length, 0);

  const t0 = new Date("2026-12-15T10:00:00Z");
  const r1 = await syncWhatsAppTemplates(wa, { fetch: fakeFetch([page1, page2]).fn, log, enabled: on, now: () => t0 });
  assert.deepEqual(r1, { ok: true, criados: 3, atualizados: 0, iguais: 0, sumiram: 0, ignorados: 0 });
  let all = await rows();
  assert.deepEqual(all.map((r) => [r.name, r.status, r.version, r.clientId, r.organizationId]), [
    ["aviso_novo_lead", "APPROVED", 1, cli.id, cli.organizationId],
    ["promo_rejeitada", "REJECTED", 1, cli.id, cli.organizationId],
    ["relatorio_mensal", "PENDING", 1, cli.id, cli.organizationId],
  ]);
  assert.equal(all[1].statusReason, "INVALID_FORMAT");
  assert.equal((all[0].parameterSpec as unknown[]).length, 4); // cabeçalho, corpo, botão URL e resposta rápida (opcional)

  // de novo, igual: nada muda além de synced_at
  const t1 = new Date("2026-12-15T11:00:00Z");
  const r2 = await syncWhatsAppTemplates(wa, { fetch: fakeFetch([page1, page2]).fn, log, enabled: on, now: () => t1 });
  assert.deepEqual(r2, { ok: true, criados: 0, atualizados: 0, iguais: 3, sumiram: 0, ignorados: 0 });
  const all2 = await rows();
  assert.deepEqual(all2.map((r) => [r.id, r.version, r.contentHash]), all.map((r) => [r.id, r.version, r.contentHash]));
  assert.ok(all2.every((r) => r.syncedAt.getTime() === t1.getTime()));

  // relatorio aprovado e promo some
  const aprovado = { ...page1, body: { ...page1.body, data: [page1.body.data[0], { ...page1.body.data[1], status: "APPROVED" }], paging: {} } };
  const r3 = await syncWhatsAppTemplates(wa, { fetch: fakeFetch([aprovado]).fn, log, enabled: on, now: () => t1 });
  assert.deepEqual(r3, { ok: true, criados: 0, atualizados: 1, iguais: 1, sumiram: 1, ignorados: 0 });
  all = await rows();
  assert.deepEqual(all.map((r) => [r.name, r.status, r.version, r.missingSince?.getTime() ?? null]), [
    ["aviso_novo_lead", "APPROVED", 1, null],
    ["promo_rejeitada", "REJECTED", 1, t1.getTime()],
    ["relatorio_mensal", "APPROVED", 2, null],
  ]);

  // falha na segunda página: nada muda, nada marcado como sumido
  const falha = fakeFetch([page1, { status: 500, body: { error: { code: 1, message: `erro com ${TOKEN}` } } }]);
  const r4 = await syncWhatsAppTemplates(wa, { fetch: falha.fn, log, enabled: on });
  assert.equal(r4.ok, false);
  assert.ok(!(r4 as { motivo: string }).motivo.includes(TOKEN));
  assert.deepEqual((await rows()).map((r) => [r.status, r.version, r.missingSince?.getTime() ?? null]), all.map((r) => [r.status, r.version, r.missingSince?.getTime() ?? null]));

  // promo volta: missing_since limpo, versão igual
  const r5 = await syncWhatsAppTemplates(wa, { fetch: fakeFetch([page1, page2]).fn, log, enabled: on });
  assert.equal((r5 as { atualizados: number }).atualizados, 1); // relatorio voltou a PENDING
  const promo = (await rows()).find((r) => r.name === "promo_rejeitada")!;
  assert.equal(promo.missingSince, null);
  assert.equal(promo.version, 1);

  // conferência antes do envio com o modelo gravado
  assert.deepEqual(await checkTemplateForSend(wa, {
    templateName: "aviso_novo_lead",
    languageCode: "pt_BR",
    components: [
      { type: "header", parameters: [{ type: "text", text: "Campanha" }] },
      { type: "body", parameters: [{ type: "text", text: "Maria" }, { type: "text", text: "Campanha" }] },
      { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: "abc" }] },
    ],
  }), { ok: true });
  const falta = await checkTemplateForSend(wa, { templateName: "aviso_novo_lead", languageCode: "pt_BR", components: [] });
  assert.equal(falta.ok, false);
  assert.equal((await checkTemplateForSend(wa, { templateName: "relatorio_mensal", languageCode: "pt_BR" })).ok, false);

  assert.ok(linhas.length > 0);
  assert.ok(!linhas.join("\n").includes(TOKEN));
});

test("isolamento: duas organizações, clientes e contas; sincronizar e conferir uma nunca enxerga a outra", { skip }, async () => {
  const { syncWhatsAppTemplates } = await import("./whatsappTemplates.js");
  const { checkTemplateForSend } = await import("./templateParams.js");
  const cliB = (await f!.cliente()) as unknown as { id: string; organizationId: string };
  assert.notEqual(cliB.organizationId, cli.organizationId);
  const caB = `${RUN}-cb`;
  const waB = `${RUN}-wb`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${caB}, 'whatsapp', ${`${RUN}-numb`}, ${cliB.id}, ${cliB.organizationId}, 'CLIENT', 'whatsapp_cloud', 'whatsapp')`;
  await p.$executeRaw`INSERT INTO whatsapp_cloud_accounts (id, channel_account_id, waba_id, updated_at) VALUES (${waB}, ${caB}, '202290129340399', now())`;
  await p.whatsAppCloudAccount.update({ where: { id: waB }, data: { accessToken: `${TOKEN}b` } });

  // A com as duas páginas (3 modelos, nenhum sumido)
  await syncWhatsAppTemplates(wa, { fetch: fakeFetch([page1, page2]).fn, log, enabled: on });
  const antesA = await rows();
  assert.equal(antesA.length, 3);

  // B só com a página 2: o mesmo (nome, idioma) da A vira linha própria de B; nada da A some
  const sB = fakeFetch([page2]);
  const rB = await syncWhatsAppTemplates(waB, { fetch: sB.fn, log, enabled: on });
  assert.deepEqual(rB, { ok: true, criados: 1, atualizados: 0, iguais: 0, sumiram: 0, ignorados: 0 });
  assert.match(sB.calls[0], /\/202290129340399\/message_templates/);
  const linhasB = await p.whatsAppTemplate.findMany({ where: { whatsappCloudAccountId: waB } });
  assert.deepEqual(linhasB.map((r) => [r.name, r.organizationId, r.clientId]), [["promo_rejeitada", cliB.organizationId, cliB.id]]);
  const depoisA = await rows();
  assert.deepEqual(
    depoisA.map((r) => [r.id, r.version, r.missingSince, r.organizationId, r.clientId]),
    antesA.map((r) => [r.id, r.version, r.missingSince, cli.organizationId, cli.id]),
  );

  // B vazia de novo: só a linha de B some; A intacta
  const rB2 = await syncWhatsAppTemplates(waB, { fetch: fakeFetch([{ status: 200, body: { data: [] } }]).fn, log, enabled: on });
  assert.equal((rB2 as { sumiram: number }).sumiram, 1);
  assert.ok((await rows()).every((r) => r.missingSince === null));

  // conferência: modelo aprovado da A não existe para B
  const envio = {
    templateName: "aviso_novo_lead",
    languageCode: "pt_BR",
    components: [
      { type: "header" as const, parameters: [{ type: "text" as const, text: "Campanha" }] },
      { type: "body" as const, parameters: [{ type: "text" as const, text: "Maria" }, { type: "text" as const, text: "Campanha" }] },
      { type: "button" as const, sub_type: "url" as const, index: "0", parameters: [{ type: "text" as const, text: "abc" }] },
    ],
  };
  assert.deepEqual(await checkTemplateForSend(wa, envio), { ok: true });
  const paraB = await checkTemplateForSend(waB, envio);
  assert.equal(paraB.ok, false);
  assert.match((paraB as { erros: string[] }).erros[0], /não sincronizado/);
  assert.ok(!linhas.join("\n").includes(TOKEN));
});
