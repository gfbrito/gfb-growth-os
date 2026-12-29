/**
 * HUB.20: parte pura do registro de episódio: datas de São Paulo, mapa de categorias, validação e máscara. Sem banco.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CATEGORIA_DO_FORM, FORM_CATEGORIES, diaSP, instanteSP, normalizarEpisodio, semanaSP, type EpisodeInput,
} from "./episodeLedger.js";

// terça, 29/12/2026, 12:00 em São Paulo
const AGORA = new Date("2026-12-29T15:00:00.000Z");
const base = { categoria: "SALDO_PAGAMENTO", comoDescobri: "GERENCIADOR", corrigido: false };

function ok(corpo: object): EpisodeInput {
  const v = normalizarEpisodio(corpo, AGORA);
  if (!v.ok) assert.fail(`recusado: ${v.code}`);
  return v.valor;
}
function recusado(corpo: unknown, code: string): void {
  const v = normalizarEpisodio(corpo, AGORA);
  assert.equal(v.ok ? "OK" : v.code, code, JSON.stringify(corpo));
}

test("datas em São Paulo: dia, instante e segunda-feira da semana", () => {
  assert.equal(diaSP(new Date("2027-01-01T02:59:00.000Z")), "2026-12-31");
  assert.equal(instanteSP("2026-12-29", "14:30").toISOString(), "2026-12-29T17:30:00.000Z");
  assert.equal(semanaSP(AGORA), "2026-12-28");
  assert.equal(semanaSP(new Date("2027-01-04T02:00:00.000Z")), "2026-12-28", "domingo 23h em São Paulo ainda é a semana anterior");
  assert.equal(semanaSP(new Date("2027-01-04T03:00:00.000Z")), "2027-01-04");
});

test("as 10 opções viram categoria do livro; só o obrigatório usa os padrões", () => {
  assert.equal(FORM_CATEGORIES.length, 10);
  for (const c of FORM_CATEGORIES) assert.ok(CATEGORIA_DO_FORM[c]);
  const e = ok(base);
  assert.deepEqual(e, {
    adAccountId: null, formCategory: "SALDO_PAGAMENTO", category: "SALDO", note: null, startedAt: null,
    startedAtPrecision: "DESCONHECIDO", discoveredAt: AGORA, discoveredVia: "GERENCIADOR", endedAt: null,
    moneyBandByManager: "NAO_SEI", evidence: { quando: "NAO_SEI" }, formMs: null, requestKey: null,
  });
});

test("quando começou: hoje, ontem, esta semana, antes e hora", () => {
  const caso = (quando: string, hora?: string) => {
    const e = ok({ ...base, quando, ...(hora ? { hora } : {}) });
    return [e.startedAt?.toISOString() ?? null, e.startedAtPrecision];
  };
  assert.deepEqual(caso("HOJE"), ["2026-12-29T03:00:00.000Z", "DIA"]);
  assert.deepEqual(caso("HOJE", "09:15"), ["2026-12-29T12:15:00.000Z", "HORA"]);
  assert.deepEqual(caso("ONTEM", "23:00"), ["2026-12-29T02:00:00.000Z", "HORA"]);
  assert.deepEqual(caso("ESTA_SEMANA"), ["2026-12-28T03:00:00.000Z", "SEMANA"]);
  assert.deepEqual(caso("ANTES"), [null, "DESCONHECIDO"]);
  recusado({ ...base, quando: "HOJE", hora: "23:00" }, "INVALID_HOUR"); // futuro
  recusado({ ...base, quando: "ANTES", hora: "10:00" }, "INVALID_HOUR");
  recusado({ ...base, quando: "HOJE", hora: "25:00" }, "INVALID_HOUR");
  recusado({ ...base, quando: "AMANHA" }, "INVALID_WHEN");
});

test("descoberta e correção: fuso obrigatório, nada no futuro, correção depois do começo", () => {
  const e = ok({ ...base, quando: "HOJE", hora: "08:00", descobertoEm: "2026-12-29T09:00:00-03:00", corrigido: true, corrigidoEm: "2026-12-29T10:00:00-03:00" });
  assert.equal(e.discoveredAt.toISOString(), "2026-12-29T12:00:00.000Z");
  assert.equal(e.endedAt?.toISOString(), "2026-12-29T13:00:00.000Z");
  assert.equal(ok({ ...base, corrigido: true }).endedAt, AGORA);
  recusado({ ...base, descobertoEm: "2026-12-29T09:00:00" }, "INVALID_DISCOVERED_AT");
  recusado({ ...base, descobertoEm: "2027-01-01T00:00:00Z" }, "INVALID_DISCOVERED_AT");
  recusado({ ...base, quando: "HOJE", hora: "10:00", descobertoEm: "2026-12-29T09:00:00-03:00" }, "INVALID_DISCOVERED_AT");
  recusado({ ...base, quando: "HOJE", hora: "10:00", corrigido: true, corrigidoEm: "2026-12-29T09:00:00-03:00" }, "INVALID_FIXED_AT");
  recusado({ ...base, corrigido: "sim" }, "INVALID_FIXED");
});

test("texto livre só em Outro, até 80 caracteres, com telefone e e-mail mascarados", () => {
  const e = ok({ ...base, categoria: "OUTRO", texto: "  cliente ligou (71) 99999-0001\n  joao@loja.com  " });
  assert.equal(e.note, "cliente ligou [telefone] [email]");
  assert.ok(ok({ ...base, categoria: "OUTRO", texto: "a@b.co ".repeat(11).trim() }).note!.length <= 80);
  recusado({ ...base, categoria: "OUTRO" }, "INVALID_NOTE");
  recusado({ ...base, categoria: "OUTRO", texto: "x".repeat(81) }, "INVALID_NOTE");
  recusado({ ...base, texto: "sobrou" }, "INVALID_NOTE");
});

test("link https; conversa do WhatsApp, http e usuário no endereço são recusados", () => {
  assert.equal(ok({ ...base, link: "https://drive.google.com/file/d/abc" }).evidence.link, "https://drive.google.com/file/d/abc");
  for (const link of ["http://x.com/a", "https://wa.me/5571999990001", "https://api.whatsapp.com/send?phone=5571999990001", "https://wa.me./5571999990001", "https://u:s@x.com", "javascript:alert(1)", "print"]) {
    recusado({ ...base, link }, "INVALID_LINK");
  }
});

test("campos obrigatórios e o que o gestor não escolhe", () => {
  recusado(null, "INVALID_CATEGORY");
  recusado({ ...base, categoria: "SALDO" }, "INVALID_CATEGORY");
  recusado({ ...base, comoDescobri: "HUB" }, "INVALID_VIA");
  recusado({ ...base, faixaValor: "1000" }, "INVALID_AMOUNT_BAND");
  recusado({ ...base, tempoMs: -1 }, "INVALID_FORM_TIME");
  recusado({ ...base, chaveEnvio: "curta" }, "INVALID_REQUEST_KEY");
  recusado({ ...base, adAccountId: 5 }, "INVALID_AD_ACCOUNT");
  const e = ok({ ...base, source: "RETRO", severity: "P1", b1NetCents: 999, reportedBy: "outro", organizationId: "x", phase: "H3P" }) as unknown as Record<string, unknown>;
  for (const k of ["source", "severity", "b1NetCents", "reportedBy", "organizationId", "phase"]) assert.ok(!(k in e), k);
});
