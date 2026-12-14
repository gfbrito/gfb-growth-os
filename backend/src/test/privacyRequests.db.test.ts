/**
 * 0.29-e: privacy_requests e ads_leads.erased_at (só schema; nada grava até a 0.29-c).
 * Só SQL cru: o cliente Prisma gerado é compartilhado e pode não ter a tabela.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "./dbGuard.js";
import { novaFabrica } from "./factory.js";
import type { Col } from "../modules/traffic/traffic.sync.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";

const f = enabled ? novaFabrica() : null;

type Prisma = (typeof import("../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../services/db.js")).prisma;
}

after(async () => {
  if (!f) return;
  const p = await db();
  await p.$executeRaw`DELETE FROM privacy_requests WHERE id LIKE ${`${f.prefixo}%`}`;
  await p.$executeRaw`DELETE FROM ads_leads WHERE id LIKE ${`${f.prefixo}%`}`;
  await f.limpar();
  await p.$disconnect();
});

let seq = 0;
interface Pedido {
  org: string;
  cli: string | null;
  kind?: string;
  status?: string;
  requestedAt?: Date;
  dueAt?: Date;
  completedAt?: Date | null;
}
async function pedir(x: Pedido): Promise<string> {
  const p = await db();
  const id = `${f!.prefixo}-pr-${++seq}`;
  const req = x.requestedAt ?? new Date();
  const due = x.dueAt ?? new Date(req.getTime() + 15 * 86_400_000);
  await p.$executeRaw`INSERT INTO privacy_requests
      (id, organization_id, client_id, kind, requested_at, due_at, status, completed_at, updated_at)
    VALUES (${id}, ${x.org}, ${x.cli}, ${x.kind ?? "apagar_titular"}, ${req}, ${due},
      ${x.status ?? "aberto"}, ${x.completedAt ?? null}, now())`;
  return id;
}

test("pedido apagar_titular com prazo de 15 dias entra aberto, sem completed_at", { skip }, async () => {
  const p = await db();
  const cli = await f!.cliente();
  const id = `${f!.prefixo}-pr-15d`;
  await p.$executeRaw`INSERT INTO privacy_requests (id, organization_id, client_id, kind, due_at, subject_ref, updated_at)
    VALUES (${id}, ${cli.organizationId}, ${cli.id}, 'apagar_titular', now() + interval '15 days', 'lead-1', now())`;
  const [r] = await p.$queryRaw<Array<{ status: string; completed_at: Date | null; result: unknown; dias: number }>>`
    SELECT status, completed_at, result, extract(day FROM due_at - requested_at)::int AS dias
    FROM privacy_requests WHERE id = ${id}`;
  assert.deepEqual(r, { status: "aberto", completed_at: null, result: {}, dias: 15 });
});

test("pedido da agência (client_id nulo) entra", { skip }, async () => {
  const cli = await f!.cliente();
  await pedir({ org: cli.organizationId, cli: null, kind: "apagar_cliente" });
});

test("CHECKs: kind, status x completed_at e prazo", { skip }, async () => {
  const cli = await f!.cliente();
  const o = { org: cli.organizationId, cli: cli.id };
  await assert.rejects(pedir({ ...o, kind: "outro" }), /privacy_requests_kind_chk/);
  await assert.rejects(pedir({ ...o, status: "outro", completedAt: new Date() }), /privacy_requests_status_chk/);
  await assert.rejects(pedir({ ...o, status: "concluido" }), /privacy_requests_completed_chk/);
  await assert.rejects(pedir({ ...o, status: "recusado" }), /privacy_requests_completed_chk/);
  await assert.rejects(pedir({ ...o, status: "aberto", completedAt: new Date() }), /privacy_requests_completed_chk/);
  const t = new Date();
  await assert.rejects(pedir({ ...o, requestedAt: t, dueAt: t }), /privacy_requests_due_chk/);
  await assert.rejects(pedir({ ...o, requestedAt: t, dueAt: new Date(t.getTime() - 1000) }), /privacy_requests_due_chk/);
  await pedir({ ...o, status: "concluido", completedAt: new Date() });
  await pedir({ ...o, status: "recusado", completedAt: new Date() });
  await pedir({ ...o, kind: "exportar_titular" });
});

test("FKs: organização e cliente inexistentes falham", { skip }, async () => {
  const cli = await f!.cliente();
  await assert.rejects(pedir({ org: `${f!.prefixo}-sem-org`, cli: null }), /privacy_requests_organization_id_fkey/);
  await assert.rejects(pedir({ org: cli.organizationId, cli: `${f!.prefixo}-sem-cli` }), /privacy_requests_client_id_fkey/);
});

test("lista de vencidos devolve só o aberto com prazo passado", { skip }, async () => {
  const p = await db();
  const cli = await f!.cliente();
  const o = { org: cli.organizationId, cli: cli.id };
  const dia = 86_400_000;
  const agora = Date.now();
  const vencido = await pedir({ ...o, requestedAt: new Date(agora - 20 * dia), dueAt: new Date(agora - 5 * dia) });
  await pedir({ ...o, requestedAt: new Date(agora - 2 * dia), dueAt: new Date(agora + 13 * dia) });
  await pedir({ ...o, requestedAt: new Date(agora - 20 * dia), dueAt: new Date(agora - 5 * dia), status: "concluido", completedAt: new Date(agora - 6 * dia) });
  const rows = await p.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM privacy_requests
    WHERE organization_id = ${cli.organizationId} AND status = 'aberto' AND due_at < now()`;
  assert.deepEqual(rows, [{ id: vencido }]);
});

test("privacy_requests não tem coluna de telefone, e-mail ou nome", { skip }, async () => {
  const p = await db();
  const cols = await p.$queryRaw<Array<{ column_name: string }>>`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'privacy_requests' ORDER BY column_name`;
  const nomes = cols.map((c) => c.column_name);
  assert.ok(nomes.includes("subject_ref"), "tabela existe");
  const pessoais = nomes.filter((n) => /phone|telefone|email|e_mail|name|nome/i.test(n));
  assert.deepEqual(pessoais, []);
});

test("índice (organization_id, status, due_at) existe", { skip }, async () => {
  const p = await db();
  const [r] = await p.$queryRaw<Array<{ indexdef: string }>>`
    SELECT indexdef FROM pg_indexes WHERE tablename = 'privacy_requests'
      AND indexname = 'privacy_requests_organization_id_status_due_at_idx'`;
  assert.match(r?.indexdef ?? "", /\(organization_id, status, due_at\)/);
});

test("ads_leads.erased_at existe, anulável, sem default; upsertLeadRows deixa nulo", { skip }, async () => {
  const p = await db();
  const [c] = await p.$queryRaw<Array<{ data_type: string; is_nullable: string; column_default: string | null }>>`
    SELECT data_type, is_nullable, column_default FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'ads_leads' AND column_name = 'erased_at'`;
  assert.deepEqual(c, { data_type: "timestamp with time zone", is_nullable: "YES", column_default: null });

  const { upsertLeadRows } = await import("../modules/traffic/traffic.sync.js");
  const cli = await f!.cliente();
  const id = `${f!.prefixo}-lead`;
  const cols: Col[] = [{ name: "client_id" }, { name: "id" }, { name: "form_id" }, { name: "created_time", cast: "timestamptz" }];
  await upsertLeadRows(cli.id, cols, [[cli.id, id, "form-teste", new Date("2026-01-01T10:00:00Z")]]);
  await upsertLeadRows(cli.id, cols, [[cli.id, id, "form-teste", new Date("2026-01-01T10:00:00Z")]]);
  const [r] = await p.$queryRaw<Array<{ erased_at: Date | null }>>`
    SELECT erased_at FROM ads_leads WHERE client_id = ${cli.id} AND id = ${id}`;
  assert.deepEqual(r, { erased_at: null });
});

test("eraseClientData segue com pedido registrado (cliente anonimizado, não apagado)", { skip }, async () => {
  const p = await db();
  const { eraseClientData } = await import("../modules/crm/privacy.service.js");
  const cli = await f!.cliente();
  const id = await pedir({ org: cli.organizationId, cli: cli.id, kind: "apagar_cliente" });
  await eraseClientData(cli.id);
  const [r] = await p.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM privacy_requests WHERE id = ${id}`;
  assert.equal(r.n, 1);
  // o cliente não pode sumir com o registro do pedido apontando para ele
  await assert.rejects(p.$executeRaw`DELETE FROM clients WHERE id = ${cli.id}`, /privacy_requests_client_id_fkey/);
});
