/**
 * 1.10b-1, sem banco: descadastro com confirmação (SAIR pergunta, SIM em 24 h, ENTRAR), tipo do item no
 * webhook, validação da revogação. Não importa services/db.js nem config/env.ts.
 *   cd backend && node --import tsx --test src/modules/whatsapp/descadastroConfirmacao.test.ts
 */
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";

const KEYS = ["WHATSAPP_SUPPRESSIONS_ENABLED", "WHATSAPP_SUPPRESSION_REVOKE_ENABLED", "APP_ENCRYPTION_KEY", "WHATSAPP_OUTBOX_PRIORITY_ENABLED"] as const;
const antes = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
afterEach(() => {
  for (const k of KEYS) if (antes[k] === undefined) delete process.env[k]; else process.env[k] = antes[k];
});
const ligar = () => {
  process.env.WHATSAPP_SUPPRESSIONS_ENABLED = "1";
  process.env.WHATSAPP_SUPPRESSION_REVOKE_ENABLED = "1";
  process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
};

const optout = await import("./optout.js");
const dc = await import("./descadastroConfirmacao.js");
const { itensDoEvento } = await import("../channels/evogoInbound.js");
const { parseRevokeBody } = await import("./suppressionRevoke.body.js");
const { revokeSuppression, MAX_REVOKE_REASON_LEN } = await import("../channels/suppressions.js");
const { PRIORITY_BY_SOURCE, OUTBOX_PRIORITY } = await import("./outboxPriority.js");

test("textos aprovados pelo dono (D27/D70) e prazos", () => {
  assert.equal(dc.TEXTO_PERGUNTA, "Quer mesmo parar de receber? Responda SIM");
  assert.equal(dc.TEXTO_PRONTO, "Pronto, você não vai mais receber nossas mensagens. Para voltar, responda ENTRAR.");
  assert.equal(dc.PRAZO_CONFIRMACAO_MS, 24 * 3600_000);
  assert.equal(dc.INTERVALO_PERGUNTA_MS, 10 * 60_000);
  assert.equal(PRIORITY_BY_SOURCE[dc.SOURCE_PERGUNTA], OUTBOX_PRIORITY.RESPOSTA);
  assert.equal(PRIORITY_BY_SOURCE[dc.SOURCE_PRONTO], OUTBOX_PRIORITY.RESPOSTA);
});

test("chave: desligada por padrão e só com WHATSAPP_SUPPRESSIONS_ENABLED=1", () => {
  delete process.env.WHATSAPP_SUPPRESSIONS_ENABLED;
  delete process.env.WHATSAPP_SUPPRESSION_REVOKE_ENABLED;
  assert.equal(optout.suppressionRevokeEnabled(), false);
  process.env.WHATSAPP_SUPPRESSION_REVOKE_ENABLED = "1";
  assert.equal(optout.suppressionRevokeEnabled(), false);
  process.env.WHATSAPP_SUPPRESSIONS_ENABLED = "1";
  for (const v of ["", "0", "true"]) {
    process.env.WHATSAPP_SUPPRESSION_REVOKE_ENABLED = v;
    assert.equal(optout.suppressionRevokeEnabled(), false, v);
  }
  process.env.WHATSAPP_SUPPRESSION_REVOKE_ENABLED = "1";
  assert.equal(optout.suppressionRevokeEnabled(), true);
});

test("SIM e ENTRAR: só a palavra inteira, sem ligar para caixa, acento e pontuação", () => {
  for (const t of ["SIM", "sim", "Sim!", " sim. ", "SÍM"]) assert.equal(optout.respondeuSimWhatsapp(t), true, t);
  for (const t of ["sim, quero", "simm", "não", "", null, 3]) assert.equal(optout.respondeuSimWhatsapp(t), false, String(t));
  for (const t of ["ENTRAR", "entrar.", "Entrar!"]) assert.equal(optout.pediuVoltaWhatsapp(t), true, t);
  for (const t of ["quero entrar", "entrarr", "sair"]) assert.equal(optout.pediuVoltaWhatsapp(t), false, t);
});

test("tipo do item: SIM/ENTRAR só ganham tipo próprio com a chave ligada", () => {
  delete process.env.WHATSAPP_SUPPRESSIONS_ENABLED;
  delete process.env.WHATSAPP_SUPPRESSION_REVOKE_ENABLED;
  assert.equal(optout.tipoDaMensagemWhatsapp("SIM"), "message");
  assert.equal(optout.tipoDaMensagemWhatsapp("ENTRAR"), "message");
  ligar();
  assert.equal(optout.tipoDaMensagemWhatsapp("SIM"), optout.KIND_SIM);
  assert.equal(optout.tipoDaMensagemWhatsapp("entrar"), optout.KIND_ENTRAR);
  assert.equal(optout.tipoDaMensagemWhatsapp("oi"), "message");
});

function evento(texto: string, fromMe = false, chat = "5511977770001@s.whatsapp.net") {
  return {
    event: "Message",
    instanceName: "chip1",
    data: { Info: { Chat: chat, ID: "ABC123", IsFromMe: fromMe, Timestamp: "2026-12-16T10:00:00Z" }, Message: { conversation: texto } },
  };
}
const conta = { id: "ca1", external_id: "ext1", client_id: "c1", organization_id: "o1", scope: "CLIENT" };

test("webhook EvoGo: SIM e ENTRAR mudam só o kind com a chave ligada; a chave de deduplicação não muda", () => {
  delete process.env.WHATSAPP_SUPPRESSIONS_ENABLED;
  delete process.env.WHATSAPP_SUPPRESSION_REVOKE_ENABLED;
  const [desl] = itensDoEvento(evento("SIM"), conta).items;
  assert.equal(desl.kind, "message");
  assert.equal(desl.dedupeKey, "message:ABC123");
  ligar();
  const [sim] = itensDoEvento(evento("Sim!"), conta).items;
  assert.equal(sim.kind, "message_sim");
  assert.equal(sim.dedupeKey, "message:ABC123");
  assert.equal(sim.optoutCandidate, false);
  const [entrar] = itensDoEvento(evento("ENTRAR"), conta).items;
  assert.equal(entrar.kind, "message_entrar");
  const [sair] = itensDoEvento(evento("SAIR"), conta).items;
  assert.equal(sair.kind, "message");
  assert.equal(sair.optoutCandidate, true);
  const [eco] = itensDoEvento(evento("SIM", true), conta).items;
  assert.equal(eco.kind, "echo");
  const [grupo] = itensDoEvento(evento("SIM", false, "123@g.us"), conta).items;
  assert.equal(grupo.kind, "message");
});

test("validade da resposta: 6 h na fila ou a janela de 24 h, o que vier primeiro", () => {
  const agora = new Date("2026-12-16T12:00:00Z");
  assert.equal(dc.validadeResposta(agora, new Date("2026-12-16T11:59:00Z")).toISOString(), "2026-12-16T18:00:00.000Z");
  assert.equal(dc.validadeResposta(agora, new Date("2026-12-15T14:00:00Z")).toISOString(), "2026-12-16T14:00:00.000Z");
});

test("destinatário de aviso: confere a lista do cliente pela chave do contato (com ou sem o 9)", () => {
  assert.equal(dc.ehDestinatarioDeAviso("5511977770001, 5511900000000", "5511977770001"), true);
  assert.equal(dc.ehDestinatarioDeAviso("(11) 97777-0001", "5511977770001"), true);
  assert.equal(dc.ehDestinatarioDeAviso("551177770001", "5511977770001"), true);
  assert.equal(dc.ehDestinatarioDeAviso("5511900000000", "5511977770001"), false);
  assert.equal(dc.ehDestinatarioDeAviso(null, "5511977770001"), false);
});

/** Banco falso: responde pelas palavras do SQL e guarda o que foi gravado. */
function bancoFalso(o: { suprimido?: boolean; perguntaRecente?: boolean; pedido?: Date | null; resolvido?: boolean; jaFeito?: boolean; contaAtiva?: boolean; notify?: string | null; ativa?: boolean } = {}) {
  const gravados: string[] = [];
  const outbox: Array<{ tipo: unknown; texto: unknown; recipient: unknown; expira: unknown }> = [];
  const sql = (q: TemplateStringsArray) => q.join("?").replace(/\s+/g, " ");
  const db: any = {
    async $queryRaw(q: TemplateStringsArray, ...v: unknown[]) {
      const s = sql(q);
      if (s.includes("SELECT EXISTS")) return [{ ok: !!o.suprimido }];
      if (s.includes("FROM whatsapp_outbox") && s.includes("created_at >")) return o.perguntaRecente ? [{ id: "w0" }] : [];
      if (s.includes("FROM whatsapp_outbox")) return [];
      if (s.includes("source_item_id =")) return o.jaFeito ? [{ id: "s0" }] : [];
      if (s.includes("FROM inbound_items")) return o.pedido ? [{ em: o.pedido }] : [];
      if (s.includes("revoked_at >=")) return o.resolvido ? [{ id: "s1" }] : [];
      if (s.includes("FROM clients")) return [{ lead_notify_whatsapp: o.notify ?? null }];
      if (s.includes("FROM governance_events")) return [];
      if (s.includes("revoked_at IS NULL")) return o.ativa ? [{ id: "s2", state: "pending_review", origin: "mensagem" }] : [];
      throw new Error(`consulta inesperada: ${s}`);
    },
    async $executeRaw(q: TemplateStringsArray, ...v: unknown[]) {
      const s = sql(q);
      if (s.includes("pg_advisory_xact_lock")) return 1;
      // barreira do cliente antes da trava do contato (FIX-travas-descadastro, B2)
      if (s.includes("FROM clients") && s.includes("FOR KEY SHARE")) return 1;
      if (s.includes("INSERT INTO whatsapp_outbox")) {
        if (o.contaAtiva === false) return 0;
        outbox.push({ tipo: v[3], texto: v[6], recipient: v[5], expira: v[8] });
        return 1;
      }
      gravados.push(s.slice(0, 40));
      return 1;
    },
    async $transaction(fn: (tx: unknown) => Promise<unknown>) { return fn(db); },
  };
  return { db, gravados, outbox };
}

const agora = new Date("2026-12-16T12:00:00Z");
const item = {
  itemId: "42", clientId: "c1", organizationId: "o1", numberId: "ca1", chipKey: "chip1",
  sender: "5511977770001", chave: "5511977770001", recebidoEm: agora, entradaEm: agora,
};

test("SAIR: pergunta na fila e não descadastra; repetido em 10 min não pergunta de novo", async () => {
  ligar();
  const f = bancoFalso();
  const r = await dc.tratarPalavraDescadastro(f.db, "sair", item, agora);
  assert.deepEqual(r, { consumiu: true, acao: "perguntou", enfileirou: true });
  assert.equal(f.outbox.length, 1);
  assert.equal(f.outbox[0].tipo, dc.SOURCE_PERGUNTA);
  assert.equal(f.outbox[0].texto, dc.TEXTO_PERGUNTA);
  assert.equal(f.gravados.length, 0, "SAIR não grava supressão");

  const rep = bancoFalso({ perguntaRecente: true });
  assert.deepEqual(await dc.tratarPalavraDescadastro(rep.db, "sair", item, agora), { consumiu: true, acao: "pergunta_recente", enfileirou: false });
  assert.equal(rep.outbox.length, 0);

  const ja = bancoFalso({ suprimido: true });
  assert.deepEqual(await dc.tratarPalavraDescadastro(ja.db, "sair", item, agora), { consumiu: true, acao: "ja_descadastrado" });
  assert.equal(ja.outbox.length, 0);
});

test("SAIR com a resposta impossível (conta fora, janela fechada): o pedido fica, sem descadastrar", async () => {
  ligar();
  const fora = bancoFalso({ contaAtiva: false });
  assert.deepEqual(await dc.tratarPalavraDescadastro(fora.db, "sair", item, agora), { consumiu: true, acao: "perguntou", enfileirou: false });
  const velho = bancoFalso();
  const r = await dc.tratarPalavraDescadastro(velho.db, "sair", { ...item, entradaEm: new Date(agora.getTime() - 25 * 3600_000) }, agora);
  assert.equal(r.enfileirou, false);
  assert.equal(velho.outbox.length, 0);
  assert.equal(velho.gravados.length, 0);
});

test("SIM: sem pedido pendente, ou pedido já resolvido, segue como mensagem comum", async () => {
  ligar();
  const sem = bancoFalso({ pedido: null });
  assert.deepEqual(await dc.tratarPalavraDescadastro(sem.db, "sim", item, agora), { consumiu: false, acao: "sem_pedido" });
  const res = bancoFalso({ pedido: new Date(agora.getTime() - 3600_000), resolvido: true });
  assert.deepEqual(await dc.tratarPalavraDescadastro(res.db, "sim", item, agora), { consumiu: false, acao: "sem_pedido" });
  assert.equal(sem.gravados.length + res.gravados.length + sem.outbox.length + res.outbox.length, 0);
});

test("SIM com pedido pendente: grava a supressão e põe a confirmação na fila", async () => {
  ligar();
  const f = bancoFalso({ pedido: new Date(agora.getTime() - 3600_000) });
  const r = await dc.tratarPalavraDescadastro(f.db, "sim", item, agora);
  assert.deepEqual(r, { consumiu: true, acao: "descadastrou", enfileirou: true, gravou: true });
  assert.ok(f.gravados.some((g) => g.includes("INSERT INTO contact_suppressions")));
  assert.equal(f.outbox[0].tipo, dc.SOURCE_PRONTO);
  assert.equal(f.outbox[0].texto, dc.TEXTO_PRONTO);
});

test("ENTRAR: só destinatário de aviso com descadastro ativo; senão mensagem comum", async () => {
  ligar();
  const nao = bancoFalso({ notify: "5511900000000", ativa: true });
  assert.deepEqual(await dc.tratarPalavraDescadastro(nao.db, "entrar", item, agora), { consumiu: false, acao: "nao_destinatario" });
  const semDesc = bancoFalso({ notify: "5511977770001", ativa: false });
  assert.deepEqual(await dc.tratarPalavraDescadastro(semDesc.db, "entrar", item, agora), { consumiu: false, acao: "sem_descadastro" });
  const sim = bancoFalso({ notify: "5511977770001", ativa: true });
  assert.deepEqual(await dc.tratarPalavraDescadastro(sim.db, "entrar", item, agora), { consumiu: true, acao: "reativou" });
  assert.ok(sim.gravados.some((g) => g.includes("UPDATE contact_suppressions")));
  assert.ok(sim.gravados.some((g) => g.includes("INSERT INTO governance_events")));
  assert.equal(sim.outbox.length, 0, "ENTRAR não responde: não há texto aprovado");
});

test("parseRevokeBody: valida motivo, alvo único, telefone e escopo", () => {
  assert.equal(parseRevokeBody({ suppressionId: "s1", motivo: "   " }).ok, false);
  assert.equal(parseRevokeBody({ suppressionId: "s1", motivo: "x".repeat(MAX_REVOKE_REASON_LEN + 1) }).ok, false);
  assert.equal(parseRevokeBody({ motivo: "pedido escrito" }).ok, false);
  assert.equal(parseRevokeBody({ suppressionId: "s1", phone: "+5511999998888", motivo: "ok" }).ok, false);
  assert.equal(parseRevokeBody({ phone: "abc", clientId: "c1", motivo: "ok" }).ok, false);
  assert.equal(parseRevokeBody({ phone: "+5511999998888", motivo: "ok" }).ok, false);
  assert.equal(parseRevokeBody({ phone: "+5511999998888", scope: "organization", clientId: "c1", motivo: "ok" }).ok, false);
  assert.deepEqual(parseRevokeBody({ suppressionId: " sup-1 ", motivo: " Contato pediu retorno " }), {
    ok: true, mode: "id", suppressionId: "sup-1", motivo: "Contato pediu retorno",
  });
  assert.deepEqual(parseRevokeBody({ phone: "551199998888", clientId: "c1", reason: "Pediu por escrito" }), {
    ok: true, mode: "contact", scope: "client", clientId: "c1", contactKey: "5511999998888", motivo: "Pediu por escrito",
  });
});

test("revokeSuppression: ADMIN no escopo organização recusa antes da transação; entrada inválida lança", async () => {
  let tx = 0;
  const db = { $transaction: async () => { tx++; throw new Error("não deveria abrir transação"); } };
  const r = await revokeSuppression(db, {
    target: { by: "contact", channel: "whatsapp", scope: "organization", organizationId: "o1", clientId: null, contactKey: "5511999998888" },
    actorUserId: "u-admin", actorRole: "ADMIN", reason: "pedido escrito",
  });
  assert.deepEqual(r, { status: "forbidden_org_scope" });
  assert.equal(tx, 0);
  await assert.rejects(revokeSuppression(db, { target: { by: "id", suppressionId: "s1", organizationId: "o1" }, actorUserId: " ", actorRole: "OWNER", reason: "m" }), /sem usuário/);
  await assert.rejects(revokeSuppression(db, { target: { by: "id", suppressionId: "s1", organizationId: "o1" }, actorUserId: "u1", actorRole: "OWNER", reason: " " }), /motivo/);
});
