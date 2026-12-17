/**
 * 1.12: mídia recebida em fila própria. Sem banco e sem env.ts.
 *   cd backend && node --import tsx --test src/modules/media/inboundMedia.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  MAX_MB_PADRAO,
  MAX_TENTATIVAS,
  MidiaErro,
  RESERVA_DISCO_BYTES,
  baixarMidia,
  checarEspaco,
  depoisDaFalha,
  expiraEm,
  inboundMediaConfig,
  inboundMediaLigada,
  refDaMidia,
  refDeTexto,
  refParaTexto,
  hostDaListaValido,
  detectarRecebida,
  erroDoDisco,
  urlPermitida,
  type DestinoMidia,
  type FetchLike,
  type InboundMediaConfig,
  type RespostaLike,
} from "./inboundMedia.js";
import { MB } from "./media.validation.js";

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(120, 1)]);
const TOKEN = "EAAG-token-secreto-123";
const URL_ASSINADA = "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1&ext=2&hash=assinatura";

const cfg = (o: Partial<InboundMediaConfig> = {}): InboundMediaConfig => ({ maxBytes: 1 * MB, hosts: ["midia.evogo.exemplo.com.br"], timeoutMs: 5_000, ...o });

function resposta(status: number, corpo: Buffer | null, headers: Record<string, string> = {}, json?: unknown): RespostaLike {
  return {
    status,
    headers: { get: (n) => headers[n.toLowerCase()] ?? null },
    body: corpo
      ? (async function* () {
          for (let i = 0; i < corpo.length; i += 16) yield corpo.subarray(i, i + 16);
        })()
      : null,
    json: async () => json,
  };
}

type Chamada = { url: string; headers: Record<string, string>; redirect: string };
function fetchFalso(respostas: Array<(url: string) => RespostaLike>): { fetch: FetchLike; chamadas: Chamada[] } {
  const chamadas: Chamada[] = [];
  let i = 0;
  const fetch: FetchLike = async (url, init) => {
    chamadas.push({ url, headers: init.headers, redirect: init.redirect });
    const f = respostas[i++];
    if (!f) throw new Error("chamada a mais");
    return f(url);
  };
  return { fetch, chamadas };
}

function destino(): DestinoMidia & { bytes: Buffer; abortado: boolean; concluido: string | null } {
  const d = {
    bytes: Buffer.alloc(0),
    abortado: false,
    concluido: null as string | null,
    async escrever(p: Uint8Array) {
      d.bytes = Buffer.concat([d.bytes, p]);
    },
    async abortar() {
      d.abortado = true;
    },
    async concluir(t: { mime: string }) {
      d.concluido = t.mime;
    },
  };
  return d;
}

async function erroDe(p: Promise<unknown>): Promise<MidiaErro> {
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof MidiaErro, `esperava MidiaErro, veio ${String(e)}`);
    return e;
  }
  assert.fail("esperava erro");
}

const metaRef = { provedor: "meta" as const, mediaId: "1234567890", phoneNumberId: "555" };
const graphOk = (url = URL_ASSINADA, extra: Record<string, unknown> = {}) => () => resposta(200, null, {}, { url, mime_type: "image/png", file_size: PNG.length, ...extra });

test("chave nova desligada por padrão; só '1' liga", () => {
  assert.equal(inboundMediaLigada({}), false);
  assert.equal(inboundMediaLigada({ INBOUND_MEDIA_QUEUE_ENABLED: "true" }), false);
  assert.equal(inboundMediaLigada({ INBOUND_MEDIA_QUEUE_ENABLED: "1" }), true);
});

test("configuração: teto padrão 16 MB, máximo 100 MB, hosts limpos e lista vazia por padrão", () => {
  assert.equal(inboundMediaConfig({}).maxBytes, MAX_MB_PADRAO * MB);
  assert.deepEqual(inboundMediaConfig({}).hosts, []);
  assert.equal(inboundMediaConfig({ INBOUND_MEDIA_MAX_MB: "999" }).maxBytes, 100 * MB);
  assert.equal(inboundMediaConfig({ INBOUND_MEDIA_MAX_MB: "-1" }).maxBytes, MAX_MB_PADRAO * MB);
  assert.deepEqual(inboundMediaConfig({ INBOUND_MEDIA_HOSTS: " S3.Evo.com.br, *.minio.x.com ,http://mal, 10.0.0.1:80,," }).hosts, ["s3.evo.com.br", "*.minio.x.com"]);
});

test("lista de hosts: curinga exige 2 rótulos além do sufixo público; senão é recusado", () => {
  for (const ruim of ["*.com.br", "*.co.uk", "*.net.br", "*.gov.br", "*.org.uk", "*.com.au", "*.blogspot.com", "*.foo.blogspot.com", "*.br", "*.uk", "*.com", "*.co",
    "*.empresa.com.br", "*.empresa.co.uk", "*.agencia.com", "*.agencia.io",
    // fora da lista fixa: cai na heurística de ccTLD com segundo nível curto
    "*.med.br", "*.adv.br", "*.co.kr", "*.com.tw", "*.empresa.med.br", "*.empresa.co.kr", "*.empresa.com.tw"]) {
    assert.equal(hostDaListaValido(ruim), false, ruim);
  }
  for (const ok of ["*.api.empresa.com.br", "*.cdn.empresa.co.uk", "*.cdn.agencia.com", "*.minio.agencia.com.br", "*.x.empresa.med.br", "*.x.empresa.co.kr"]) assert.ok(hostDaListaValido(ok), ok);
  // host exato dentro de sufixo público não é curinga: segue valendo
  for (const ok of ["midia.com.br", "midia.co.uk", "evo.blogspot.com", "empresa.med.br"]) assert.ok(hostDaListaValido(ok), ok);
  assert.deepEqual(inboundMediaConfig({ INBOUND_MEDIA_HOSTS: "*.com.br,*.co.uk,*.blogspot.com,*.empresa.com.br,*.med.br,*.api.empresa.com.br,midia.com.br" }).hosts, ["*.api.empresa.com.br", "midia.com.br"]);
});

test("lista de hosts: sem IP literal e sem curinga amplo (nuvem, CDN, hospedagem)", () => {
  for (const ok of ["s3.evo.com.br", "*.minio.agencia.com.br", "bucket-evogo.s3.amazonaws.com", "*.midia.evogo.com.br"]) assert.ok(hostDaListaValido(ok), ok);
  for (const ruim of ["10.0.0.1", "127.0.0.1", "169.254.169.254", "*.10.0.0.1", "*.amazonaws.com", "*.s3.amazonaws.com",
    "*.storage.googleapis.com", "*.cloudfront.net", "*.blob.core.windows.net", "*.com", "*.com.br.", "*.easypanel.host", "*.fbsbx.com"]) {
    assert.equal(hostDaListaValido(ruim), false, ruim);
  }
  assert.deepEqual(inboundMediaConfig({ INBOUND_MEDIA_HOSTS: "*.amazonaws.com,10.1.2.3,ok.evo.com.br" }).hosts, ["ok.evo.com.br"]);
});

test("media_ref: ida e volta; texto de outro provedor ou inválido = null", () => {
  const m = { provedor: "meta" as const, mediaId: "123", phoneNumberId: "555" };
  assert.deepEqual(refDeTexto("meta", refParaTexto(m)), m);
  const e = { provedor: "evogo" as const, url: "https://a.b.com/x" };
  assert.deepEqual(refDeTexto("evogo", refParaTexto(e)), e);
  assert.equal(refDeTexto("evolution", refParaTexto(e)), null);
  assert.equal(refDeTexto("meta", '{"provedor":"meta","mediaId":"../x"}'), null);
  assert.equal(refDeTexto("meta", "não é json"), null);
  assert.equal(refDeTexto("meta", null), null);
});

function zipCom(nomes: string[]): Buffer {
  const partes: Buffer[] = [];
  for (const n of nomes) {
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(20, 4);
    h.writeUInt32LE(3, 18);
    h.writeUInt32LE(3, 22);
    h.writeUInt16LE(Buffer.byteLength(n), 26);
    partes.push(h, Buffer.from(n, "latin1"), Buffer.from("abc"));
  }
  return Buffer.concat([...partes, Buffer.alloc(200, 0)]);
}

test("documentos: docx, xlsx e zip pelos bytes; exe com nome de docx é recusado", () => {
  assert.equal(detectarRecebida(zipCom(["[Content_Types].xml", "_rels/.rels", "word/document.xml"]))?.ext, "docx");
  assert.equal(detectarRecebida(zipCom(["[Content_Types].xml", "xl/workbook.xml"]))?.ext, "xlsx");
  assert.equal(detectarRecebida(zipCom(["foto.jpg", "nota.txt"]))?.ext, "zip");
  assert.equal(detectarRecebida(Buffer.concat([Buffer.from("MZ"), Buffer.alloc(200)])), null);
  assert.equal(detectarRecebida(Buffer.concat([Buffer.from("PK\x05\x06"), Buffer.alloc(100)])), null);
  assert.equal(detectarRecebida(PNG)?.ext, "png");
});

test("documentos: docx baixado com o mesmo teto da mídia", async () => {
  const docx = zipCom(["[Content_Types].xml", "word/document.xml"]);
  const d = destino();
  const r = await baixarMidia({ provedor: "evogo", url: "https://midia.evogo.exemplo.com.br/a" }, { fetch: fetchFalso([() => resposta(200, docx)]).fetch, config: cfg() }, d);
  assert.equal(r.tipo.ext, "docx");
  assert.equal(r.tipo.kind, "DOCUMENT");
  const grande = Buffer.concat([docx, Buffer.alloc(1 * MB)]);
  const e = await erroDe(baixarMidia({ provedor: "evogo", url: "https://midia.evogo.exemplo.com.br/a" }, { fetch: fetchFalso([() => resposta(200, grande)]).fetch, config: cfg() }, destino()));
  assert.equal(e.codigo, "grande_demais");
});

test("disco cheio sai como disco_cheio, outra falha do disco como disco, nunca como rede", async () => {
  assert.equal(erroDoDisco(Object.assign(new Error("x"), { code: "ENOSPC" })).codigo, "disco_cheio");
  assert.equal(erroDoDisco(Object.assign(new Error("x"), { code: "EDQUOT" })).codigo, "disco_cheio");
  assert.equal(erroDoDisco(Object.assign(new Error("x"), { code: "ELOOP" })).codigo, "disco");
  for (const [code, esperado] of [["ENOSPC", "disco_cheio"], ["EIO", "disco"]] as const) {
    const d = destino();
    d.escrever = async () => { throw Object.assign(new Error("falha"), { code }); };
    const e = await erroDe(baixarMidia({ provedor: "evogo", url: "https://midia.evogo.exemplo.com.br/a" }, { fetch: fetchFalso([() => resposta(200, PNG)]).fetch, config: cfg() }, d));
    assert.equal(e.codigo, esperado);
    assert.equal(e.temporario, true);
    assert.equal(d.abortado, true);
  }
  const d = destino();
  d.concluir = async () => { throw Object.assign(new Error("rename"), { code: "ENOSPC" }); };
  assert.equal((await erroDe(baixarMidia({ provedor: "evogo", url: "https://midia.evogo.exemplo.com.br/a" }, { fetch: fetchFalso([() => resposta(200, PNG)]).fetch, config: cfg() }, d))).codigo, "disco_cheio");
});

test("D17: mídia expira em 90 dias", () => {
  assert.equal(expiraEm(new Date("2026-01-01T00:00:00Z")).toISOString(), "2026-04-01T00:00:00.000Z");
});

test("referência: Meta pelo id da mídia da mensagem certa", () => {
  const body = { entry: [{ id: "w", changes: [{ field: "messages", value: { metadata: { phone_number_id: "555" }, messages: [
    { id: "wamid.A", type: "text", text: { body: "oi" } },
    { id: "wamid.B", type: "image", image: { id: "987", mime_type: "image/jpeg" } },
  ] } }] }] };
  assert.deepEqual(refDaMidia("meta", body, "wamid.B"), { provedor: "meta", mediaId: "987", phoneNumberId: "555" });
  assert.equal(refDaMidia("meta", body, "wamid.A"), null);
  assert.equal(refDaMidia("meta", body, "wamid.X"), null);
  assert.equal(refDaMidia("meta", null, "wamid.B"), null);
});

test("referência: Evolution e EvoGo só pelo mediaUrl; URL cifrada do WhatsApp é ignorada", () => {
  const evo = { data: { key: { id: "ID1" }, message: { mediaUrl: "https://s3.x.com/a.jpg", imageMessage: { url: "https://mmg.whatsapp.net/x.enc" } } } };
  assert.deepEqual(refDaMidia("evolution", evo, "ID1"), { provedor: "evolution", url: "https://s3.x.com/a.jpg" });
  assert.equal(refDaMidia("evolution", evo, "ID2"), null);
  assert.equal(refDaMidia("evolution", { data: { key: { id: "ID1" }, message: { imageMessage: { url: "https://mmg.whatsapp.net/x.enc" } } } }, "ID1"), null);
  const go = { event: "Message", data: { Info: { ID: "G1" }, Message: { mediaUrl: "https://minio.y.com/b.ogg", imageMessage: { URL: "https://mmg.whatsapp.net/y.enc" } } } };
  assert.deepEqual(refDaMidia("evogo", go, "G1"), { provedor: "evogo", url: "https://minio.y.com/b.ogg" });
  assert.equal(refDaMidia("evogo", { data: { Info: { ID: "G1" }, Message: { imageMessage: { URL: "https://mmg.whatsapp.net/y.enc" } } } }, "G1"), null);
});

test("host: só https, porta padrão, sem usuário, host da lista (exato ou *.)", () => {
  const hosts = ["s3.evo.com.br", "*.minio.x.com"];
  assert.ok(urlPermitida("https://s3.evo.com.br/a", hosts));
  assert.ok(urlPermitida("https://a.b.minio.x.com/a", hosts));
  for (const u of [
    "http://s3.evo.com.br/a",
    "https://s3.evo.com.br:8443/a",
    "https://user:pw@s3.evo.com.br/a",
    "https://s3.evo.com.br.atacante.com/a",
    "https://minio.x.com/a",
    "https://169.254.169.254/latest",
    "https://localhost/a",
    "nao é url",
  ]) assert.equal(urlPermitida(u, hosts), null, u);
});

test("host de fora: EvoGo com URL fora da lista não chama a rede", async () => {
  const { fetch, chamadas } = fetchFalso([]);
  const e = await erroDe(baixarMidia({ provedor: "evogo", url: "https://169.254.169.254/latest/meta-data" }, { fetch, config: cfg() }, destino()));
  assert.equal(e.codigo, "host_nao_permitido");
  assert.equal(e.temporario, false);
  assert.equal(chamadas.length, 0);
});

test("host de fora: a Graph devolve URL fora da Meta e o download não acontece", async () => {
  const { fetch, chamadas } = fetchFalso([graphOk("https://atacante.com/x")]);
  const e = await erroDe(baixarMidia(metaRef, { fetch, config: cfg(), tokenMeta: async () => TOKEN, graphVersion: "v21.0" }, destino()));
  assert.equal(e.codigo, "host_nao_permitido");
  assert.equal(chamadas.length, 1);
});

test("redirect: 302 não é seguido (redirect manual) e vira erro definitivo", async () => {
  const { fetch, chamadas } = fetchFalso([() => resposta(302, null, { location: "https://169.254.169.254/" })]);
  const d = destino();
  const e = await erroDe(baixarMidia({ provedor: "evolution", url: "https://midia.evogo.exemplo.com.br/a" }, { fetch, config: cfg() }, d));
  assert.equal(e.codigo, "redirect");
  assert.equal(e.temporario, false);
  assert.equal(chamadas.length, 1);
  assert.equal(chamadas[0].redirect, "manual");
  assert.equal(d.bytes.length, 0);
});

test("arquivo grande: Content-Length acima do teto para antes de ler", async () => {
  const { fetch } = fetchFalso([() => resposta(200, PNG, { "content-length": String(2 * MB) })]);
  const d = destino();
  const e = await erroDe(baixarMidia({ provedor: "evogo", url: "https://midia.evogo.exemplo.com.br/a" }, { fetch, config: cfg() }, d));
  assert.equal(e.codigo, "grande_demais");
  assert.equal(d.bytes.length, 0);
});

test("arquivo grande: sem Content-Length, a contagem corta e apaga o parcial", async () => {
  const grande = Buffer.concat([PNG, Buffer.alloc(300)]);
  const { fetch } = fetchFalso([() => resposta(200, grande)]);
  const d = destino();
  const e = await erroDe(baixarMidia({ provedor: "evogo", url: "https://midia.evogo.exemplo.com.br/a" }, { fetch, config: cfg({ maxBytes: 200 }) }, d));
  assert.equal(e.codigo, "grande_demais");
  assert.equal(d.abortado, true);
  assert.equal(d.concluido, null);
});

test("arquivo grande: Meta informa file_size acima do teto e o download não acontece", async () => {
  const { fetch, chamadas } = fetchFalso([graphOk(URL_ASSINADA, { file_size: 50 * MB })]);
  const e = await erroDe(baixarMidia(metaRef, { fetch, config: cfg(), tokenMeta: async () => TOKEN, graphVersion: "v21.0" }, destino()));
  assert.equal(e.codigo, "grande_demais");
  assert.equal(chamadas.length, 1);
});

test("tipo pelos primeiros bytes: HTML com content-type de imagem é recusado sem gravar", async () => {
  const html = Buffer.from("<html><script>alert(1)</script>" + " ".repeat(100));
  const { fetch } = fetchFalso([() => resposta(200, html, { "content-type": "image/png" })]);
  const d = destino();
  const e = await erroDe(baixarMidia({ provedor: "evogo", url: "https://midia.evogo.exemplo.com.br/a" }, { fetch, config: cfg() }, d));
  assert.equal(e.codigo, "tipo_nao_permitido");
  assert.equal(d.bytes.length, 0);
  assert.equal(d.abortado, true);
});

test("URL vencida (Meta): pede outra URL à Graph uma vez e baixa", async () => {
  const { fetch, chamadas } = fetchFalso([graphOk(), () => resposta(404, null), graphOk(), () => resposta(200, PNG)]);
  const d = destino();
  const r = await baixarMidia(metaRef, { fetch, config: cfg(), tokenMeta: async () => TOKEN, graphVersion: "v21.0" }, d);
  assert.equal(r.tipo.mime, "image/png");
  assert.equal(r.bytes, PNG.length);
  assert.deepEqual(d.bytes, PNG);
  assert.equal(d.concluido, "image/png");
  assert.equal(chamadas.length, 4);
  assert.match(chamadas[0].url, /^https:\/\/graph\.facebook\.com\/v21\.0\/1234567890\?phone_number_id=555$/);
  assert.equal(chamadas[1].headers.Authorization, `Bearer ${TOKEN}`);
  assert.ok(chamadas.every((c) => c.redirect === "manual"));
});

test("URL vencida (Meta) duas vezes: erro temporário, a fila tenta depois", async () => {
  const { fetch } = fetchFalso([graphOk(), () => resposta(403, null), graphOk(), () => resposta(410, null)]);
  const e = await erroDe(baixarMidia(metaRef, { fetch, config: cfg(), tokenMeta: async () => TOKEN, graphVersion: "v21.0" }, destino()));
  assert.equal(e.codigo, "url_vencida");
  assert.equal(e.temporario, true);
});

test("URL vencida (EvoGo/Evolution): definitiva, sem nova chamada", async () => {
  const { fetch, chamadas } = fetchFalso([() => resposta(403, null)]);
  const e = await erroDe(baixarMidia({ provedor: "evolution", url: "https://midia.evogo.exemplo.com.br/a?X-Amz-Signature=abc" }, { fetch, config: cfg() }, destino()));
  assert.equal(e.codigo, "url_vencida");
  assert.equal(e.temporario, false);
  assert.equal(chamadas.length, 1);
});

test("Meta sem token ou sem versão válida não chama a rede", async () => {
  const { fetch, chamadas } = fetchFalso([]);
  assert.equal((await erroDe(baixarMidia(metaRef, { fetch, config: cfg(), tokenMeta: async () => null, graphVersion: "v21.0" }, destino()))).codigo, "sem_token");
  assert.equal((await erroDe(baixarMidia(metaRef, { fetch, config: cfg(), tokenMeta: async () => TOKEN, graphVersion: "../x" }, destino()))).codigo, "resposta_invalida");
  assert.equal(chamadas.length, 0);
});

test("erro de rede e 5xx são temporários; mensagem do erro sem URL, token nem assinatura", async () => {
  const falha: FetchLike = async () => {
    throw Object.assign(new Error(`falhou ${URL_ASSINADA} ${TOKEN}`), { name: "TypeError" });
  };
  const e1 = await erroDe(baixarMidia(metaRef, { fetch: falha, config: cfg(), tokenMeta: async () => TOKEN, graphVersion: "v21.0" }, destino()));
  assert.equal(e1.codigo, "rede");
  assert.equal(e1.temporario, true);
  const { fetch } = fetchFalso([() => resposta(503, null)]);
  const e2 = await erroDe(baixarMidia({ provedor: "evogo", url: "https://midia.evogo.exemplo.com.br/a" }, { fetch, config: cfg() }, destino()));
  assert.equal(e2.codigo, "http_temporario");
  for (const e of [e1, e2]) {
    const texto = `${e.message} ${JSON.stringify(e)} ${e.stack ?? ""}`;
    assert.ok(!texto.includes(TOKEN) && !texto.includes("assinatura") && !texto.includes("https://"), texto);
  }
});

test("download comum (EvoGo) grava os bytes e conclui com o tipo detectado", async () => {
  const { fetch, chamadas } = fetchFalso([() => resposta(200, PNG)]);
  const d = destino();
  const r = await baixarMidia({ provedor: "evogo", url: "https://midia.evogo.exemplo.com.br/a.png" }, { fetch, config: cfg() }, d);
  assert.equal(r.tipo.ext, "png");
  assert.deepEqual(d.bytes, PNG);
  assert.deepEqual(chamadas[0].headers, {});
});

test("espaço: cota do cliente e reserva de disco", () => {
  assert.doesNotThrow(() => checarEspaco({ usadoCliente: 0, cotaCliente: 100 * MB, maxBytes: 16 * MB, livreDisco: null }));
  assert.equal((() => { try { checarEspaco({ usadoCliente: 90 * MB, cotaCliente: 100 * MB, maxBytes: 16 * MB, livreDisco: null }); } catch (e) { return (e as MidiaErro).codigo; } })(), "cota_cliente");
  assert.equal((() => { try { checarEspaco({ usadoCliente: 0, cotaCliente: 100 * MB, maxBytes: 16 * MB, livreDisco: RESERVA_DISCO_BYTES }); } catch (e) { return (e as MidiaErro).codigo; } })(), "disco_cheio");
});

test("tentativas: temporário volta com espera crescente; definitivo ou 5ª tentativa falha", () => {
  const agora = new Date("2026-01-01T00:00:00Z");
  const r1 = depoisDaFalha(new MidiaErro("rede"), 1, agora);
  assert.equal(r1.estado, "recebido");
  assert.equal(r1.estado === "recebido" && r1.em.getTime() - agora.getTime(), 60_000);
  const r3 = depoisDaFalha(new MidiaErro("tempo_esgotado"), 3, agora);
  assert.equal(r3.estado === "recebido" && r3.em.getTime() - agora.getTime(), 240_000);
  assert.deepEqual(depoisDaFalha(new MidiaErro("redirect"), 1, agora), { estado: "falhou", codigo: "redirect" });
  assert.equal(depoisDaFalha(new MidiaErro("rede"), MAX_TENTATIVAS, agora).estado, "falhou");
  assert.equal(depoisDaFalha(new Error("x"), 1, agora).codigo, "rede");
});

test("peças da 1.12 não carregam banco, env.ts nem logger", () => {
  for (const f of ["inboundMedia.ts", "inboundMedia.disk.ts", "inboundMedia.rede.ts"]) {
    const src = fs.readFileSync(path.join(AQUI, f), "utf8");
    assert.doesNotMatch(src, /from\s+["'][^"']*(services\/db|config\/env|utils\/logger|media\.storage|traffic\.media)/, f);
  }
});
