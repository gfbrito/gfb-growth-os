/**
 * Peças puras da porta EvoGo (1.5-evogo-p): token fora do corpo (1.5a), evento de outro chip,
 * itens no formato de inbound_items e dono pela conta (D111 provisória = b).
 * Corpos falsos no formato do dossiê coord/cons/1.5-evogo-p.md.
 *   cd backend && node --import tsx --test src/modules/channels/evogoInbound.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { limparSegredos, tokenDoCorpo, eventoDoChip, itensDoEvento } = await import("./evogoInbound.js");

const TOKEN = "tok-secreto-9f8e7d6c5b4a";
const CHIP = { instanceKey: "gfb-cliente-a", providerInstanceId: "inst-111" };
const CONTA_CLIENTE = { id: "acc-1", external_id: "5511900000001", client_id: "cli-A", organization_id: "org-1", scope: "CLIENT" };
const CONTA_AGENCIA = { id: "acc-2", external_id: "5511900003763", client_id: null, organization_id: "org-1", scope: "AGENCY_SHARED" };
const AGORA = new Date("2026-12-14T15:00:30.000Z");

function corpo(event: string, data: unknown, extra: Record<string, unknown> = {}) {
  return { event, data, instanceToken: TOKEN, instanceId: "inst-111", instanceName: "gfb-cliente-a", ...extra };
}

function mensagem(info: Record<string, unknown> = {}, message: Record<string, unknown> = { conversation: "oi" }) {
  return corpo("Message", {
    Info: { Chat: "5511988887777@s.whatsapp.net", Sender: "5511988887777@s.whatsapp.net", IsFromMe: false, IsGroup: false, ID: "3EB0ABC123", Timestamp: "2026-12-14T12:00:00-03:00", PushName: "Ana", ...info },
    Message: message,
    instanceToken: TOKEN,
  });
}

test("limparSegredos tira token do topo, de data e de dentro de lista; original intacto", () => {
  const original = { ...mensagem(), extra: [{ apikey: TOKEN, ok: 1 }, [{ token: TOKEN }]], Token: TOKEN };
  const limpo = limparSegredos(original) as any;
  assert.equal("instanceToken" in limpo, false);
  assert.equal("instanceToken" in limpo.data, false);
  assert.deepEqual(limpo.extra, [{ ok: 1 }, [{}]]);
  assert.equal(limpo.data.Info.ID, "3EB0ABC123");
  assert.doesNotMatch(JSON.stringify(limpo), new RegExp(TOKEN));
  assert.equal(original.instanceToken, TOKEN);
  assert.equal((original.data as any).instanceToken, TOKEN);
  assert.equal((original.extra[0] as any).apikey, TOKEN);
});

test("limparSegredos não muda protótipo com __proto__ vindo do corpo", () => {
  const cru = JSON.parse('{"__proto__":{"admin":true},"a":{"instanceToken":"x"}}');
  const limpo = limparSegredos(cru) as any;
  assert.equal(({} as any).admin, undefined);
  assert.equal(limpo.admin, undefined);
  assert.deepEqual(limpo.a, {});
  assert.equal(limparSegredos(undefined), undefined);
});

test("tokenDoCorpo lê só o instanceToken do topo", () => {
  assert.equal(tokenDoCorpo(mensagem()), TOKEN);
  assert.equal(tokenDoCorpo({ data: { instanceToken: TOKEN } }), null);
  assert.equal(tokenDoCorpo({ instanceToken: "" }), null);
  assert.equal(tokenDoCorpo(null), null);
});

test("eventoDoChip: só o chip da URL; chip do Grupos pela URL global é descartado", () => {
  assert.equal(eventoDoChip(mensagem(), CHIP), true);
  assert.equal(eventoDoChip({ instanceName: "outro", instanceId: "inst-111" }, CHIP), true);
  assert.equal(eventoDoChip({ instanceName: "gfb-cliente-a", instanceId: "outro" }, CHIP), true);
  assert.equal(eventoDoChip({ instanceName: "grupos-chip-3763", instanceId: "inst-999" }, CHIP), false);
  assert.equal(eventoDoChip({ instanceName: "grupos-chip-3763" }, { instanceKey: "gfb-cliente-a" }), false);
  assert.equal(eventoDoChip({}, { instanceKey: "", providerInstanceId: "" }), false);
  assert.equal(eventoDoChip({ instanceName: "", instanceId: "" }, { instanceKey: "", providerInstanceId: null }), false);
  assert.equal(eventoDoChip("lixo", CHIP), false);
});

test("Message do contato: 1 item message, contato só com dígitos, chave message:<ID>", () => {
  const { items, ignorados } = itensDoEvento(mensagem(), CONTA_CLIENTE);
  assert.equal(ignorados.length, 0);
  assert.equal(items.length, 1);
  const it = items[0]!;
  assert.equal(it.channel, "whatsapp");
  assert.equal(it.kind, "message");
  assert.equal(it.senderExternalId, "5511988887777");
  assert.equal(it.dedupeKey, "message:3EB0ABC123");
  assert.equal(it.externalAccountId, "5511900000001");
  assert.equal(it.providerAt?.toISOString(), "2026-12-14T15:00:00.000Z");
  assert.equal(it.fromMe, false);
  assert.equal(it.grupo, false);
  assert.equal(it.optoutCandidate, false);
});

test("Message com IsFromMe vira echo; IsFromMe fora de Info não conta", () => {
  assert.equal(itensDoEvento(mensagem({ IsFromMe: true }), CONTA_CLIENTE).items[0]!.kind, "echo");
  assert.equal(itensDoEvento(mensagem({ IsFromMe: true }), CONTA_CLIENTE).items[0]!.fromMe, true);
  const forjado = { ...mensagem(), fromMe: true, IsFromMe: true };
  (forjado.data as any).IsFromMe = true;
  const it = itensDoEvento(forjado, CONTA_CLIENTE).items[0]!;
  assert.equal(it.kind, "message");
  assert.equal(it.fromMe, false);
  assert.equal(itensDoEvento(mensagem({ IsFromMe: "true" }), CONTA_CLIENTE).items[0]!.kind, "message");
});

test("Message de grupo e de status: grupo = true, sem contato, sem pedido de saída", () => {
  for (const chat of ["120363000000000001@g.us", "status@broadcast"]) {
    const it = itensDoEvento(mensagem({ Chat: chat, IsGroup: true }, { conversation: "SAIR" }), CONTA_CLIENTE).items[0]!;
    assert.equal(it.grupo, true);
    assert.equal(it.senderExternalId, null);
    assert.equal(it.optoutCandidate, false);
  }
});

test("pedido de saída: SAIR do contato sim; frase, eco e texto estendido", () => {
  assert.equal(itensDoEvento(mensagem({}, { conversation: "SAIR" }), CONTA_CLIENTE).items[0]!.optoutCandidate, true);
  assert.equal(itensDoEvento(mensagem({}, { extendedTextMessage: { text: "parar" } }), CONTA_CLIENTE).items[0]!.optoutCandidate, true);
  assert.equal(itensDoEvento(mensagem({}, { conversation: "quero sair do grupo" }), CONTA_CLIENTE).items[0]!.optoutCandidate, false);
  assert.equal(itensDoEvento(mensagem({ IsFromMe: true }, { conversation: "SAIR" }), CONTA_CLIENTE).items[0]!.optoutCandidate, false);
});

test("@lid: usa SenderAlt (ou RecipientAlt no eco); sem alternativa, contato nulo", () => {
  const lid = { Chat: "123456789012345@lid", Sender: "123456789012345@lid" };
  assert.equal(itensDoEvento(mensagem({ ...lid, SenderAlt: "5511977776666@s.whatsapp.net" }), CONTA_CLIENTE).items[0]!.senderExternalId, "5511977776666");
  assert.equal(itensDoEvento(mensagem(lid), CONTA_CLIENTE).items[0]!.senderExternalId, null);
  const eco = mensagem({ ...lid, IsFromMe: true, SenderAlt: "5511900000001@s.whatsapp.net", RecipientAlt: "5511977776666@s.whatsapp.net" });
  assert.equal(itensDoEvento(eco, CONTA_CLIENTE).items[0]!.senderExternalId, "5511977776666");
});

test("Receipt com 2 ids: 2 itens status com chaves diferentes e estado na chave", () => {
  const body = corpo("Receipt", { MessageIDs: ["3EB0AAA", "3EB0BBB"], Type: "read", Chat: "5511988887777@s.whatsapp.net", Timestamp: "2026-12-14T12:01:00-03:00" }, { state: "Read" });
  const { items, ignorados } = itensDoEvento(body, CONTA_CLIENTE);
  assert.equal(ignorados.length, 0);
  assert.deepEqual(items.map((i) => i.kind), ["status", "status"]);
  assert.deepEqual(items.map((i) => i.dedupeKey), ["status:3EB0AAA:Read", "status:3EB0BBB:Read"]);
  assert.equal(items[0]!.senderExternalId, "5511988887777");
  const entregue = corpo("Receipt", { MessageIDs: ["3EB0AAA"], Type: "", Chat: "5511988887777@s.whatsapp.net" }, { state: "Delivered" });
  assert.equal(itensDoEvento(entregue, CONTA_CLIENTE).items[0]!.dedupeKey, "status:3EB0AAA:Delivered");
});

test("Receipt malformado: id ruim conta em ignorados e não derruba os outros", () => {
  const body = corpo("Receipt", { MessageIDs: ["3EB0AAA", 42, ""], Chat: "5511988887777@s.whatsapp.net" }, { state: "Read" });
  const { items, ignorados } = itensDoEvento(body, CONTA_CLIENTE);
  assert.equal(items.length, 1);
  assert.equal(ignorados.length, 2);
  assert.ok(ignorados.every((i) => i.evento === "Receipt" && i.motivo === "malformado"));
  assert.equal(itensDoEvento(corpo("Receipt", { MessageIDs: [] }, { state: "Read" }), CONTA_CLIENTE).ignorados.length, 1);
});

test("TemporaryBan e LoggedOut: 1 item cada, sem contato", () => {
  const ban = itensDoEvento(corpo("TemporaryBan", { Code: 101, Expire: 3600 }), CONTA_CLIENTE, AGORA);
  const out = itensDoEvento(corpo("LoggedOut", { OnConnect: false, Reason: 401 }), CONTA_CLIENTE, AGORA);
  assert.equal(ban.items.length, 1);
  assert.equal(out.items.length, 1);
  assert.equal(ban.items[0]!.kind, "chip_banido");
  assert.equal(out.items[0]!.kind, "chip_deslogado");
  for (const it of [ban.items[0]!, out.items[0]!]) {
    assert.equal(it.senderExternalId, null);
    assert.equal(it.optoutCandidate, false);
    assert.match(it.dedupeKey, /^hash:[0-9a-f]{64}$/);
  }
  // Repetição no mesmo minuto dá a mesma chave.
  const de_novo = itensDoEvento(corpo("TemporaryBan", {}), CONTA_CLIENTE, new Date("2026-12-14T15:00:59.000Z"));
  assert.equal(de_novo.items[0]!.dedupeKey, ban.items[0]!.dedupeKey);
});

test("HistorySync, Presence e evento sem nome: zero itens, contados em ignorados", () => {
  const hs = itensDoEvento(corpo("HistorySync", { Data: {} }), CONTA_CLIENTE);
  const pr = itensDoEvento(corpo("Presence", { From: "x" }), CONTA_CLIENTE);
  assert.equal(hs.items.length + pr.items.length, 0);
  assert.deepEqual(hs.ignorados, [{ evento: "HistorySync", motivo: "nao_usado" }]);
  assert.deepEqual(pr.ignorados, [{ evento: "Presence", motivo: "nao_usado" }]);
  const sujo = itensDoEvento(corpo("<script>5511988887777", {}), CONTA_CLIENTE);
  assert.deepEqual(sujo.ignorados, [{ evento: "desconhecido", motivo: "nao_usado" }]);
});

test("dono pela conta: CLIENT = recebido com o cliente da conta, mesmo com clientId no corpo", () => {
  const body = { ...mensagem(), clientId: "cli-FALSO", client_id: "cli-FALSO", organizationId: "org-FALSO" };
  (body.data as any).clientId = "cli-FALSO";
  const it = itensDoEvento(body, CONTA_CLIENTE).items[0]!;
  assert.equal(it.state, "recebido");
  assert.equal(it.scope, "CLIENT");
  assert.equal(it.clientId, "cli-A");
  assert.equal(it.organizationId, "org-1");
  assert.equal(it.channelAccountId, "acc-1");
});

test("L513: chip compartilhado ou sem conta não cria nada em cliente nenhum", () => {
  const body = { ...mensagem(), clientId: "cli-FALSO" };
  const compartilhado = itensDoEvento(body, CONTA_AGENCIA).items[0]!;
  assert.equal(compartilhado.state, "ignorado");
  assert.equal(compartilhado.scope, "UNKNOWN");
  assert.equal(compartilhado.clientId, null);
  assert.equal(compartilhado.channelAccountId, "acc-2");
  assert.equal(compartilhado.externalAccountId, "5511900003763");
  const sem = itensDoEvento(body, null).items[0]!;
  assert.equal(sem.state, "ignorado");
  assert.equal(sem.scope, "UNKNOWN");
  assert.equal(sem.clientId, null);
  assert.equal(sem.organizationId, null);
  assert.equal(sem.channelAccountId, null);
  assert.equal(sem.externalAccountId, "inst-111");
  const clienteSemId = itensDoEvento(body, { ...CONTA_CLIENTE, client_id: null }).items[0]!;
  assert.equal(clienteSemId.state, "ignorado");
  assert.equal(clienteSemId.clientId, null);
  assert.equal(itensDoEvento(body, { ...CONTA_CLIENTE, scope: "MASTER" }).items[0]!.state, "ignorado");
});

test("corpo sem data, Info sem ID e sem Timestamp: conta em ignorados e não lança", () => {
  const semData = itensDoEvento(corpo("Message", undefined), CONTA_CLIENTE);
  assert.deepEqual(semData, { items: [], ignorados: [{ evento: "Message", motivo: "malformado" }] });
  const semId = itensDoEvento(mensagem({ ID: undefined, Timestamp: undefined }), CONTA_CLIENTE);
  assert.deepEqual(semId, { items: [], ignorados: [{ evento: "Message", motivo: "malformado" }] });
  const semChat = itensDoEvento(mensagem({ Chat: undefined }), CONTA_CLIENTE);
  assert.equal(semChat.items.length, 0);
  assert.equal(semChat.ignorados.length, 1);
  for (const lixo of [null, undefined, "x", 1, [], { event: "Message" }, { event: "Message", data: { Info: null } }]) {
    assert.doesNotThrow(() => itensDoEvento(lixo, CONTA_CLIENTE));
    assert.equal(itensDoEvento(lixo, CONTA_CLIENTE).items.length, 0);
  }
  // Só com Timestamp: chave por hash, sem id do provedor.
  const soHora = itensDoEvento(mensagem({ ID: undefined }), CONTA_CLIENTE).items[0]!;
  assert.match(soHora.dedupeKey, /^hash:/);
});

test("evogoInbound.ts não importa banco nem log", () => {
  const src = readFileSync(new URL("./evogoInbound.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /services\/db|prisma|logger|console\./i);
});

test("evento anterior ao início da conta ativa é ignorado", () => {
  const body = mensagem({ Timestamp: "2025-01-01T00:00:00Z" });
  assert.equal(itensDoEvento(body, { ...CONTA_CLIENTE, active_since: new Date("2025-01-02T00:00:00Z") }).items[0]!.state, "ignorado");
  assert.equal(itensDoEvento(body, { ...CONTA_CLIENTE, active_since: new Date("2024-12-31T00:00:00Z") }).items[0]!.state, "recebido");
});

test("limparSegredos tira access_token, accessToken e Authorization em qualquer nível", () => {
  const limpo = limparSegredos({ access_token: "a", data: { accessToken: "b", headers: { Authorization: "Bearer c" }, ok: 1 } }) as any;
  assert.equal(JSON.stringify(limpo).includes("\"a\""), false);
  assert.equal(limpo.access_token, undefined);
  assert.equal(limpo.data.accessToken, undefined);
  assert.equal(limpo.data.headers.Authorization, undefined);
  assert.equal(limpo.data.ok, 1);
});

test("1.9a: chave filtra mensagens e recibos de grupo, sem alterar particulares ou quarentena", () => {
  const anterior = process.env.WHATSAPP_FILTER_GROUPS_ENABLED;
  try {
    delete process.env.WHATSAPP_FILTER_GROUPS_ENABLED;
    assert.equal(itensDoEvento(mensagem({ Chat: "120363000000000001@g.us" }), CONTA_CLIENTE).items.length, 1);
    process.env.WHATSAPP_FILTER_GROUPS_ENABLED = "1";
    for (const body of [mensagem({ Chat: "120363000000000001@g.us" }), corpo("Receipt", { Chat: "120363000000000001@g.us", MessageIDs: ["id1", "id2"] }, { state: "Read" })]) {
      const resultado = itensDoEvento(body, CONTA_CLIENTE);
      assert.equal(resultado.items.length, 0);
      assert.equal(resultado.ignorados[0]?.motivo, "grupo");
    }
    assert.equal(itensDoEvento(mensagem(), CONTA_CLIENTE).items.length, 1);
    assert.equal(itensDoEvento(corpo("TemporaryBan", {}), CONTA_CLIENTE).items[0]?.kind, "chip_banido");
    assert.equal(itensDoEvento(corpo("LoggedOut", {}), CONTA_CLIENTE).items[0]?.kind, "chip_deslogado");
    const lid = { Chat: "123456789@lid", Sender: "123456789@lid" };
    assert.equal(itensDoEvento(mensagem({ ...lid, SenderAlt: "5511977776666@s.whatsapp.net" }), CONTA_CLIENTE).items[0]?.senderExternalId, "5511977776666");
    const eco = itensDoEvento(mensagem({ ...lid, IsFromMe: true, RecipientAlt: "5511977776666@s.whatsapp.net" }), CONTA_CLIENTE).items[0];
    assert.equal(eco?.kind, "echo"); assert.equal(eco?.senderExternalId, "5511977776666");
    const status = itensDoEvento(mensagem({ Chat: "status@broadcast", IsGroup: true }), CONTA_CLIENTE).items[0];
    assert.equal(status?.grupo, true); assert.equal(status?.senderExternalId, null);
  } finally {
    if (anterior === undefined) delete process.env.WHATSAPP_FILTER_GROUPS_ENABLED;
    else process.env.WHATSAPP_FILTER_GROUPS_ENABLED = anterior;
  }
});
