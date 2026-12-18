/** 6.6-e: contrato SQL da base institucional por cliente, sem rotas/tela. */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "./dbGuard.js";
import { novaFabrica } from "./factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const f = enabled ? novaFabrica() : null;

type Prisma = (typeof import("../services/db.js"))["prisma"];
type Cliente = Awaited<ReturnType<ReturnType<typeof novaFabrica>["cliente"]>>;
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../services/db.js")).prisma;
}

after(async () => {
  if (!f) return;
  const p = await db();
  try {
    // FK do cliente é RESTRICT: remover os itens antes da limpeza da fábrica.
    await p.$executeRaw`DELETE FROM knowledge_items WHERE organization_id LIKE ${f.prefixo + "%"}`;
    await f.limpar();
  } finally {
    await p.$disconnect();
  }
});

let seq = 0;
async function criar(
  cli: Cliente,
  opts: { title?: string; content?: string; version?: number; clientId?: string | null; organizationId?: string } = {},
): Promise<string> {
  const p = await db();
  const id = `${f!.prefixo}-knowledge-${++seq}`;
  await p.$executeRaw`INSERT INTO knowledge_items (id, organization_id, client_id, title, content, version)
    VALUES (${id}, ${opts.organizationId ?? cli.organizationId},
      ${opts.clientId === undefined ? cli.id : opts.clientId}, ${opts.title ?? "Horário de atendimento"},
      ${opts.content ?? "De segunda a sexta, das 9h às 18h."}, ${opts.version ?? 1})`;
  return id;
}

test("knowledge_items: criação via Prisma, defaults e metadados de edição", { skip }, async () => {
  const p = await db();
  const cli = await f!.cliente();
  const autor = await f!.usuario({ role: "GESTOR", clientIds: [cli.id] });
  const item = await p.knowledgeItem.create({ data: {
    organizationId: cli.organizationId, clientId: cli.id,
    title: "Entregas", content: "Entregas em dias úteis.", createdBy: autor.id, updatedBy: autor.id,
  } });
  assert.equal(item.isActive, true);
  assert.equal(item.version, 1);
  assert.equal(item.createdBy, autor.id);
  assert.equal(item.updatedBy, autor.id);
  assert.ok(item.createdAt instanceof Date);
  assert.ok(item.updatedAt instanceof Date);

  const editado = await p.knowledgeItem.update({ where: { id: item.id }, data: {
    content: "Entregas de segunda a sexta.", isActive: false, version: { increment: 1 },
  } });
  assert.equal(editado.version, 2);
  assert.equal(editado.isActive, false);
  assert.equal(editado.createdAt.getTime(), item.createdAt.getTime());
  assert.ok(editado.updatedAt.getTime() >= item.updatedAt.getTime());
});

test("knowledge_items: CHECK de conteúdo aceita limite Unicode e recusa vazio/excesso no INSERT e UPDATE", { skip }, async () => {
  const p = await db();
  const cli = await f!.cliente();
  const id = await criar(cli, { content: "📚".repeat(50_000) });
  const [r] = await p.$queryRaw<Array<{ tamanho: number }>>`
    SELECT char_length(content) AS tamanho FROM knowledge_items WHERE id = ${id}`;
  assert.equal(r.tamanho, 50_000);
  await assert.rejects(criar(cli, { content: "a".repeat(50_001) }), /knowledge_items_content_chk/);
  await assert.rejects(criar(cli, { content: "" }), /knowledge_items_content_chk/);
  await assert.rejects(p.$executeRaw`UPDATE knowledge_items SET content = ${"📚".repeat(50_001)} WHERE id = ${id}`,
    /knowledge_items_content_chk/);
  await criar(cli, { content: "a" });
});

test("knowledge_items: CHECKs de título e versão", { skip }, async () => {
  const cli = await f!.cliente();
  await criar(cli, { title: "á".repeat(200) });
  await assert.rejects(criar(cli, { title: "a".repeat(201) }), /knowledge_items_title_chk/);
  await assert.rejects(criar(cli, { title: "" }), /knowledge_items_title_chk/);
  await assert.rejects(criar(cli, { title: "   " }), /knowledge_items_title_chk/);
  await assert.rejects(criar(cli, { version: 0 }), /knowledge_items_version_chk/);
  await assert.rejects(criar(cli, { version: -1 }), /knowledge_items_version_chk/);
});

test("knowledge_items: cliente obrigatório e FKs de organização/cliente", { skip }, async () => {
  const cli = await f!.cliente();
  // Prisma pode omitir o nome da coluna; 23502 é a violação de NOT NULL.
  await assert.rejects(criar(cli, { clientId: null }), /23502/);
  await assert.rejects(criar(cli, { clientId: `${f!.prefixo}-sem-cliente` }), /knowledge_items_client_id_organization_id_fkey/);
  // Sem cliente válido, qualquer uma das duas FKs pode ser a primeira a falhar.
  await assert.rejects(criar(cli, { organizationId: `${f!.prefixo}-sem-org` }),
    /knowledge_items_(?:organization_id|client_id_organization_id)_fkey/);
});

test("knowledge_items: recusa cliente de outra organização no INSERT e UPDATE; consulta por organização/cliente isola os itens", { skip }, async () => {
  const p = await db();
  const a = await f!.cliente();
  const b = await f!.cliente();
  const vizinho = await f!.cliente({ id: a.organizationId });
  const id = await criar(a);
  await criar(b);
  await criar(vizinho);
  await assert.rejects(criar(a, { clientId: b.id }), /knowledge_items_client_id_organization_id_fkey/);
  await assert.rejects(p.$executeRaw`UPDATE knowledge_items SET organization_id = ${b.organizationId} WHERE id = ${id}`,
    /knowledge_items_client_id_organization_id_fkey/);
  await assert.rejects(p.$executeRaw`UPDATE knowledge_items SET client_id = ${b.id} WHERE id = ${id}`,
    /knowledge_items_client_id_organization_id_fkey/);
  const rows = await p.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM knowledge_items WHERE organization_id = ${a.organizationId} AND client_id = ${a.id}`;
  assert.deepEqual(rows, [{ id }]);
});

test("knowledge_items: DELETE do cliente é barrado enquanto há itens, ativos ou inativos", { skip }, async () => {
  const p = await db();
  const cli = await f!.cliente();
  const vizinho = await f!.cliente({ id: cli.organizationId });
  const ativo = await criar(cli);
  const inativo = await criar(cli);
  await p.$executeRaw`UPDATE knowledge_items SET is_active = false WHERE id = ${inativo}`;
  const preservado = await criar(vizinho);
  await assert.rejects(p.$executeRaw`DELETE FROM clients WHERE id = ${cli.id}`,
    /knowledge_items_client_id_organization_id_fkey/);
  const rows = await p.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM knowledge_items WHERE organization_id = ${cli.organizationId} ORDER BY id`;
  assert.deepEqual(rows.map((r) => r.id).sort(), [ativo, inativo, preservado].sort());
  // Sem itens, o cliente pode ser excluído.
  await p.$executeRaw`DELETE FROM knowledge_items WHERE client_id = ${cli.id}`;
  await p.$executeRaw`DELETE FROM clients WHERE id = ${cli.id}`;
});

test("knowledge_items: exclusão do autor anula referências sem apagar conteúdo", { skip }, async () => {
  const p = await db();
  const cli = await f!.cliente();
  const autor = await f!.usuario({ role: "GESTOR", clientIds: [cli.id] });
  const id = await criar(cli);
  await p.$executeRaw`UPDATE knowledge_items SET created_by = ${autor.id}, updated_by = ${autor.id} WHERE id = ${id}`;
  await p.user.delete({ where: { id: autor.id } });
  const [r] = await p.$queryRaw<Array<{ created_by: string | null; updated_by: string | null; content: string }>>`
    SELECT created_by, updated_by, content FROM knowledge_items WHERE id = ${id}`;
  assert.deepEqual(r, { created_by: null, updated_by: null, content: "De segunda a sexta, das 9h às 18h." });
});

test("knowledge_items: índices de organização/cliente e único de clients estão válidos", { skip }, async () => {
  const p = await db();
  const [u] = await p.$queryRaw<Array<{ indexdef: string; indisvalid: boolean }>>`
    SELECT i.indexdef, x.indisvalid FROM pg_indexes i
    JOIN pg_class c ON c.relname = i.indexname AND c.relnamespace = current_schema()::regnamespace
    JOIN pg_index x ON x.indexrelid = c.oid
    WHERE i.schemaname = current_schema() AND i.tablename = 'clients'
      AND i.indexname = 'clients_id_organization_id_key'`;
  assert.match(u?.indexdef ?? "", /UNIQUE INDEX.*\(id, organization_id\)/);
  assert.equal(u.indisvalid, true);
  const [r] = await p.$queryRaw<Array<{ indexdef: string; indisvalid: boolean }>>`
    SELECT i.indexdef, x.indisvalid FROM pg_indexes i
    JOIN pg_class c ON c.relname = i.indexname AND c.relnamespace = current_schema()::regnamespace
    JOIN pg_index x ON x.indexrelid = c.oid
    WHERE i.schemaname = current_schema() AND i.tablename = 'knowledge_items'
      AND i.indexname = 'knowledge_items_organization_id_client_id_idx'`;
  assert.match(r?.indexdef ?? "", /\(organization_id, client_id\)/);
  assert.equal(r.indisvalid, true);
});
