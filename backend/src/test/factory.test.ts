import { test } from "node:test";
import assert from "node:assert/strict";
import { novaFabrica } from "./factory.js";

// db falso: devolve o que recebe, sem abrir conexão.
function dbFalso() {
  const gravados: Record<string, any[]> = {};
  const tabela = (nome: string) => ({
    create: async ({ data }: { data: any }) => {
      (gravados[nome] ??= []).push(data);
      return { ...data };
    },
  });
  const db: any = {
    organization: tabela("organization"),
    client: tabela("client"),
    lead: tabela("lead"),
    whatsAppInstance: tabela("chip"),
    whatsAppOutbox: tabela("fila"),
  };
  return { db, gravados };
}

test("dois novaFabrica() seguidos dão prefixos diferentes, no formato esperado", () => {
  const a = novaFabrica({} as any);
  const b = novaFabrica({} as any);
  assert.notEqual(a.prefixo, b.prefixo);
  for (const f of [a, b]) {
    assert.match(f.prefixo, /^t[0-9a-z]+[a-z]{4}$/);
    assert.ok(f.prefixo.length <= 16);
  }
});

test("cliente() e linhaFila() gravam ids e campos únicos com o prefixo", async () => {
  const { db, gravados } = dbFalso();
  const f = novaFabrica(db);
  const cli = await f.cliente();
  const fila = await f.linhaFila(cli);
  const chip = await f.chip(cli);
  const lead = await f.lead(cli);
  assert.ok(gravados.organization[0].id.startsWith(f.prefixo));
  assert.ok(cli.id.startsWith(f.prefixo));
  assert.ok(cli.slug.startsWith(f.prefixo));
  assert.ok(cli.organizationId.startsWith(f.prefixo));
  assert.ok(fila.id.startsWith(f.prefixo));
  assert.ok(fila.sourceId.startsWith(f.prefixo));
  assert.equal(fila.status, "PENDING");
  assert.equal(fila.sourceType, "CHAT");
  assert.ok(fila.expiresAt.getTime() > Date.now());
  assert.ok(chip.instanceKey.startsWith(f.prefixo));
  assert.ok(lead.email.startsWith(f.prefixo));
});

test("extra sobrescreve campos", async () => {
  const { db } = dbFalso();
  const f = novaFabrica(db);
  const cli = await f.cliente(null, { name: "Outro nome" });
  const fila = await f.linhaFila(cli, { status: "SENT" });
  assert.equal(cli.name, "Outro nome");
  assert.equal(fila.status, "SENT");
});
