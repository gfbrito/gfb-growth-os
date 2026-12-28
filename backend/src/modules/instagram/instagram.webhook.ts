/**
 * Webhook do Instagram (IG.2r): grava o que a Meta avisa e responde 200. Nada é processado aqui (IG.2q).
 *
 * POST: HMAC com o segredo atual ou o `_PREV`, `object` igual a instagram, divide o corpo em itens,
 * acha o dono em channel_accounts (a única consulta) e grava inbound_events e inbound_items numa
 * transação. O 200 só sai depois do commit; falha de gravação dá 500 e a Meta reenvia. Sem rede.
 *
 * Desligada por padrão: sem `meta_webhooks` em PUBLIC_INGEST_ENABLED o portão dá 401, e sem
 * META_APP_SECRET_INSTAGRAM atual o guard dá 401, mesmo com _PREV. Nomes provisórios (D92).
 * SAIR (IG.4a-c): item novo com optout_candidate grava a supressão pending_review e cancela as
 * execuções abertas do contato, na mesma transação. Sem confirmação para a pessoa (D27, L657).
 * Log: só ids e contagens. Nunca corpo, texto, id de remetente, hash, token ou segredo.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { wrapAsyncRouter } from "../../utils/asyncHandler.js";
import { metaSignatureGuard } from "../webhooks/metaSignature.js";
import { dedupeKey } from "../channels/dedupeKey.js";
import { pediuSaida } from "../automations/match.js";
import { cancelOpenFor } from "../automations/cancel.js";
import { recordSuppression } from "../channels/suppressions.js";

export const INSTAGRAM_PATH = "/api/webhooks/meta/instagram";
/** App da Meta desta rota. Provisório (D92). */
export const META_APP_KEY_INSTAGRAM = "instagram";

const CHALLENGE_RE = /^[\w.-]{1,256}$/;
const NUM_ID_RE = /^\d{1,30}$/;
/** mid e ids do provedor: texto imprimível sem espaço. */
const PROVIDER_ID_RE = /^[\x21-\x7e]{1,512}$/;
const FIELD_RE = /^[a-z_]{1,40}$/;
/** Linhas por INSERT (14 parâmetros cada, abaixo do teto de 65535). */
const INSERT_CHUNK = 500;

export interface ChannelAccountRow {
  id: string;
  external_id: string;
  client_id: string | null;
  organization_id: string;
  scope: string;
  meta_app_key: string;
}

export interface InboundItemRow {
  channelAccountId: string | null;
  externalAccountId: string;
  senderExternalId: string | null;
  clientId: string | null;
  organizationId: string | null;
  scope: "CLIENT" | "MASTER" | "UNKNOWN";
  kind: string;
  dedupeKey: string;
  state: "recebido" | "ignorado";
  optoutCandidate: boolean;
  providerAt: Date | null;
}

export interface Descadastro {
  itemId: string;
  supressaoNova: boolean;
  execucoes: number;
  passos: number;
}

export interface SaveResult {
  novos: number;
  descadastros?: Descadastro[];
  /** IG.dm: ids dos itens novos (para a projeção da caixa de Direct, depois do commit). */
  novosIds?: bigint[];
}

type Parsed = Omit<InboundItemRow, "channelAccountId" | "clientId" | "organizationId" | "scope" | "state">;

export interface InstagramDeps {
  getSecrets: () => Array<string | null | undefined>;
  getVerifyToken: () => string | null | undefined;
  /** Contas ativas do Instagram com external_id na lista. */
  findAccounts: (externalIds: string[]) => Promise<ChannelAccountRow[]>;
  /** Evento, itens e descadastros numa transação; devolve quantos itens eram novos. */
  save: (ev: { body: unknown; bodyBytes: number; items: InboundItemRow[] }) => Promise<SaveResult>;
  log: Pick<typeof logger, "info" | "warn" | "error">;
  /**
   * IG.dm: chamado depois do commit com os itens novos (caixa de Direct). Fora da transação e sem await na
   * resposta: o 200 da Meta nunca depende da caixa. Erro só vai para o log (ids e tipo).
   */
  depoisDeGravar?: (novosIds: bigint[]) => Promise<unknown>;
}

const isObj = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : "");
const numId = (v: unknown) => (NUM_ID_RE.test(str(v)) ? str(v) : null);
const providerId = (v: unknown) => (PROVIDER_ID_RE.test(str(v)) ? str(v) : null);

/** Hora da Meta: messaging vem em ms, changes em segundos. */
function toDate(v: unknown): Date | null {
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return null;
  const d = new Date(v < 1e12 ? v * 1000 : v);
  return Number.isNaN(d.getTime()) ? null : d;
}

const MESSAGING_KINDS = ["message", "postback", "reaction", "read", "referral"] as const;

/** IG.5/b: gatilhos do Direct, Story e ig.me. Ausente = desligado. */
export const igMessagingTriggersOn = () => process.env.IG_MESSAGING_TRIGGERS_ENABLED === "1";

/**
 * O referral não tem mid; a chave (hash opaco, sem IGSID) leva conta, remetente, tipo e hora, para duas pessoas
 * no mesmo ms não colidirem (IG.5/b). Estável: não depende de chave nenhuma.
 */
function fromMessaging(account: string, entryTime: unknown, ev: unknown): Parsed | null {
  if (!isObj(ev)) return null;
  const type = MESSAGING_KINDS.find((k) => isObj(ev[k]));
  if (!type) return null;
  const v = ev[type];
  const echo = type === "message" && v.is_echo === true;
  const kind = echo ? "echo" : type;
  // No eco quem manda é a própria conta; o contato é o destinatário.
  const sender = numId(echo ? ev.recipient?.id : ev.sender?.id);
  if (!sender) return null;
  const providerAt = toDate(ev.timestamp) ?? toDate(entryTime);
  const status = type === "reaction" ? (FIELD_RE.test(str(v.action)) ? str(v.action) : null) : null;
  if (type === "reaction" && !status) return null;
  const conta = type === "referral" ? `${account}|${sender}` : account;
  const key = dedupeKey({ kind, providerId: type === "referral" ? null : providerId(v.mid), status, account: conta, providerAt });
  if (!key) return null;
  // SAIR só vale no Direct, na resposta a Story e no botão (L383 (e)).
  const texto = type === "message" && !echo ? str(v.text) : type === "postback" ? str(v.title) : "";
  return { externalAccountId: account, senderExternalId: sender, kind, dedupeKey: key, optoutCandidate: texto ? pediuSaida(texto) : false, providerAt };
}

/**
 * IG.5/b: o evento de messaging do item, achado pela mesma chave da gravação. Só olha o entry da conta.
 */
export function acharMessaging(body: unknown, externalAccountId: string, key: string): Record<string, any> | null {
  if (!isObj(body) || !Array.isArray(body.entry)) return null;
  for (const e of body.entry) {
    if (!isObj(e) || numId(e.id) !== externalAccountId || !Array.isArray(e.messaging)) continue;
    for (const ev of e.messaging) {
      if (fromMessaging(externalAccountId, e.time, ev)?.dedupeKey === key) return ev;
    }
  }
  return null;
}

function fromChange(account: string, entryTime: unknown, ch: unknown): Parsed | null {
  if (!isObj(ch) || !isObj(ch.value) || !FIELD_RE.test(str(ch.field))) return null;
  const field = str(ch.field);
  const v = ch.value;
  const kind = field === "comments" ? "comment" : field === "live_comments" ? "live_comment" : field === "mentions" ? "mention" : field;
  const id = field === "mentions" ? providerId(v.comment_id) ?? providerId(v.media_id) : providerId(v.id);
  if ((kind === "comment" || kind === "live_comment") && !id) return null;
  const providerAt = toDate(v.timestamp) ?? toDate(entryTime);
  const key = dedupeKey({ kind, providerId: id, account, providerAt });
  if (!key) return null;
  return { externalAccountId: account, senderExternalId: numId(v.from?.id), kind, dedupeKey: key, optoutCandidate: false, providerAt };
}

/** Um item por messaging[] e por changes[]. Entrada malformada conta em `invalidos` e não derruba as outras. */
export function splitInstagramBody(body: unknown): { items: Parsed[]; invalidos: number } {
  const items: Parsed[] = [];
  let invalidos = 0;
  const entries = isObj(body) && Array.isArray(body.entry) ? body.entry : [];
  for (const e of entries) {
    const account = isObj(e) ? numId(e.id) : null;
    if (!account) {
      invalidos++;
      continue;
    }
    const { messaging, changes } = e;
    if ((messaging !== undefined && !Array.isArray(messaging)) || (changes !== undefined && !Array.isArray(changes)) || (!messaging && !changes)) {
      invalidos++;
      continue;
    }
    for (const ev of messaging ?? []) {
      const it = fromMessaging(account, e.time, ev);
      if (it) items.push(it);
      else invalidos++;
    }
    for (const ch of changes ?? []) {
      const it = fromChange(account, e.time, ch);
      if (it) items.push(it);
      else invalidos++;
    }
  }
  return { items, invalidos };
}

/** Dono pelo channel_accounts. App diferente (L383 (c)) e AGENCY_SHARED ficam ignorados até a IG.2q. */
function withOwner(it: Parsed, acc: ChannelAccountRow | undefined): InboundItemRow {
  if (!acc) return { ...it, channelAccountId: null, clientId: null, organizationId: null, scope: "UNKNOWN", state: "ignorado" };
  if (acc.scope === "AGENCY_SHARED") {
    return { ...it, channelAccountId: acc.id, clientId: null, organizationId: acc.organization_id, scope: "UNKNOWN", state: "ignorado" };
  }
  const scope = acc.scope === "MASTER" ? "MASTER" : "CLIENT";
  return {
    ...it,
    channelAccountId: acc.id,
    clientId: scope === "CLIENT" ? acc.client_id : null,
    organizationId: acc.organization_id,
    scope,
    state: acc.meta_app_key === META_APP_KEY_INSTAGRAM ? "recebido" : "ignorado",
  };
}

function sameToken(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

function rawLength(req: Request): number {
  const raw = (req as Request & { rawBody?: Buffer }).rawBody;
  return Buffer.isBuffer(raw) ? raw.length : 0;
}

export function createInstagramRouter(deps: InstagramDeps): Router {
  const router = wrapAsyncRouter(Router());

  router.get(INSTAGRAM_PATH, (req: Request, res: Response) => {
    const expected = deps.getVerifyToken() ?? "";
    const mode = req.query["hub.mode"];
    const token = req.query["hub.verify_token"];
    const challenge = req.query["hub.challenge"];
    if (!expected || mode !== "subscribe" || typeof token !== "string" || !sameToken(token, expected)) {
      deps.log.warn({ tipo: "instagram_verificacao_recusada" }, "Webhook do Instagram: verificação recusada");
      res.sendStatus(403);
      return;
    }
    if (typeof challenge !== "string" || !CHALLENGE_RE.test(challenge)) {
      res.sendStatus(400);
      return;
    }
    res.type("text/plain").send(challenge);
  });

  router.post(INSTAGRAM_PATH, metaSignatureGuard({ getSecrets: deps.getSecrets }), async (req: Request, res: Response) => {
    if (req.body?.object !== "instagram") {
      deps.log.warn({ tipo: "instagram_objeto_errado" }, "Webhook do Instagram: objeto diferente de instagram");
      res.status(400).json({ error: "Objeto não aceito nesta rota.", code: "WRONG_OBJECT" });
      return;
    }
    const t0 = Date.now();
    const { items: parsed, invalidos } = splitInstagramBody(req.body);
    const conta = { itens: parsed.length, sem_dono: 0, ignorados: 0, invalidos };

    try {
      let novos = 0;
      let descadastros: Descadastro[] = [];
      if (parsed.length) {
        const ids = [...new Set(parsed.map((i) => i.externalAccountId))];
        const byExt = new Map((await deps.findAccounts(ids)).map((a) => [a.external_id, a]));
        const items = parsed.map((it) => withOwner(it, byExt.get(it.externalAccountId)));
        for (const it of items) {
          if (!it.channelAccountId) conta.sem_dono++;
          else if (it.state === "ignorado") conta.ignorados++;
        }
        const r = await deps.save({ body: req.body, bodyBytes: rawLength(req), items });
        novos = r.novos;
        descadastros = r.descadastros ?? [];
        if (deps.depoisDeGravar && r.novosIds?.length) {
          deps.depoisDeGravar(r.novosIds).catch((err: unknown) => {
            deps.log.warn({ tipo: "instagram_dm_projecao_falhou", erro: String((err as Error)?.name ?? "Error").slice(0, 40) }, "Caixa de Direct: projeção depois do webhook falhou");
          });
        }
      }
      for (const d of descadastros) {
        deps.log.info(
          { tipo: "instagram_descadastro", item_id: d.itemId, supressao_nova: d.supressaoNova, execucoes_canceladas: d.execucoes, passos_cancelados: d.passos },
          "Entrada: descadastro gravado"
        );
      }
      deps.log.info({ tipo: "instagram_webhook", ...conta, novos, repetidos: parsed.length - novos, ms: Date.now() - t0 }, "Webhook do Instagram gravado");
    } catch (err) {
      const codigo = isObj(err) && typeof err.code === "string" ? err.code : undefined;
      deps.log.error({ tipo: "instagram_webhook_falha_gravacao", ...conta, codigo, ms: Date.now() - t0 }, "Webhook do Instagram: falha ao gravar, a Meta reenvia");
      res.status(500).json({ error: "Falha ao gravar. Tente de novo.", code: "STORE_FAILED" });
      return;
    }
    res.status(200).json({ ok: true });
  });

  return router;
}

async function findAccounts(externalIds: string[]): Promise<ChannelAccountRow[]> {
  return prisma.$queryRaw<ChannelAccountRow[]>(Prisma.sql`
    SELECT id, external_id, client_id, organization_id, scope, meta_app_key
    FROM channel_accounts
    WHERE channel = 'instagram' AND status = 'active' AND external_id IN (${Prisma.join(externalIds)})`);
}

const NUL_RE = /\u0000/g;
const LONE_SURROGATE_RE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const cleanStr = (s: string) => s.replace(NUL_RE, "").replace(LONE_SURROGATE_RE, "�");

/**
 * jsonb recusa \u0000 e surrogate solto, em chave ou valor; sem isso o POST daria 500 e a Meta
 * reenviaria para sempre. Tira o \u0000 e troca o surrogate solto por U+FFFD. Par válido fica.
 */
export function cleanForPg(v: unknown): unknown {
  if (typeof v === "string") return cleanStr(v);
  if (Array.isArray(v)) return v.map(cleanForPg);
  if (typeof v === "object" && v !== null) {
    // fromEntries cria chave própria: "__proto__" vindo do JSON.parse não vira protótipo.
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [cleanStr(k), cleanForPg(x)]));
  }
  return v;
}

const jsonForPg = (body: unknown) => JSON.stringify(cleanForPg(body));

type NovoItem = {
  id: bigint;
  channel_account_id: string | null;
  sender_external_id: string | null;
  client_id: string | null;
  organization_id: string | null;
  scope: string;
  kind: string;
  state: string;
  optout_candidate: boolean;
};

/** SAIR vale em item recebido de conta conhecida (CLIENT ou MASTER); ignorado não grava. */
function pedeDescadastro(it: NovoItem): boolean {
  return it.optout_candidate && it.state === "recebido" && (it.scope === "CLIENT" || it.scope === "MASTER") &&
    Boolean(it.channel_account_id && it.sender_external_id && it.organization_id);
}

/** Supressão e cancelamento dentro da transação do item; erro desfaz tudo e a Meta reenvia (L467). */
async function descadastrar(tx: Prisma.TransactionClient, it: NovoItem, agora: Date): Promise<Descadastro> {
  const { criada } = await recordSuppression(tx, {
    channel: "instagram",
    scope: it.scope === "MASTER" ? "organization" : "client",
    clientId: it.scope === "MASTER" ? null : it.client_id,
    organizationId: it.organization_id!,
    contactKey: it.sender_external_id!,
    origin: it.kind === "postback" ? "botao" : "mensagem",
    sourceItemId: it.id,
  });
  const c = await cancelOpenFor(tx, { tipo: "contato", channelAccountId: it.channel_account_id!, externalId: it.sender_external_id! }, "descadastro", agora);
  return { itemId: String(it.id), supressaoNova: criada, execucoes: c.execucoes, passos: c.passos };
}

/**
 * Evento sem item novo é apagado na mesma transação (L898 rodada 3 (4)).
 * IG.dm: exportado para a busca periódica do Direct (dmBusca.ts) gravar pelo mesmo caminho, com via = 'poll':
 * mesma dedupe_key (o mid), mesmo SAIR e mesmo cancelamento.
 */
export async function save(ev: { body: unknown; bodyBytes: number; items: InboundItemRow[]; via?: "webhook" | "poll" }): Promise<SaveResult> {
  const via = ev.via ?? "webhook";
  return prisma.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<Array<{ id: bigint }>>`
      INSERT INTO inbound_events (channel, meta_app_key, body, body_bytes)
      VALUES ('instagram', ${META_APP_KEY_INSTAGRAM}, ${jsonForPg(ev.body)}::jsonb, ${ev.bodyBytes})
      RETURNING id`;
    const agora = new Date();
    let novos = 0;
    const descadastros: Descadastro[] = [];
    const novosIds: bigint[] = [];
    for (let i = 0; i < ev.items.length; i += INSERT_CHUNK) {
      const values = ev.items.slice(i, i + INSERT_CHUNK).map(
        (it) => Prisma.sql`(${row.id}, 'instagram', ${it.channelAccountId}, ${it.externalAccountId}, ${it.senderExternalId},
          ${it.clientId}, ${it.organizationId}, ${it.scope}, ${it.kind}, ${it.dedupeKey}, ${it.state},
          ${it.optoutCandidate}, ${META_APP_KEY_INSTAGRAM}, ${it.providerAt}, ${via})`
      );
      const inseridos = await tx.$queryRaw<NovoItem[]>`
        INSERT INTO inbound_items (event_id, channel, channel_account_id, external_account_id, sender_external_id,
          client_id, organization_id, scope, kind, dedupe_key, state, optout_candidate, meta_app_key, provider_at, via)
        VALUES ${Prisma.join(values)}
        ON CONFLICT (channel, external_account_id, dedupe_key) DO NOTHING
        RETURNING id, channel_account_id, sender_external_id, client_id, organization_id, scope, kind, state, optout_candidate`;
      novos += inseridos.length;
      for (const it of inseridos) {
        novosIds.push(it.id);
        if (it.kind === "message" && it.state === "recebido" && it.channel_account_id && it.sender_external_id) {
          await tx.$executeRaw`
            UPDATE channel_contacts c SET last_inbound_at = GREATEST(c.last_inbound_at, LEAST(i.provider_at, i.created_at))
            FROM inbound_items i WHERE i.id = ${it.id} AND c.channel_account_id = ${it.channel_account_id}
              AND c.external_id = ${it.sender_external_id}`;
        }
        if (pedeDescadastro(it)) descadastros.push(await descadastrar(tx, it, agora));
      }
    }
    if (novos === 0) await tx.$executeRaw`DELETE FROM inbound_events WHERE id = ${row.id}`;
    return { novos, descadastros, novosIds };
  });
}

/**
 * IG.dm: o mesmo caminho do POST para um corpo montado no servidor (busca periódica): divide, acha o dono,
 * grava com via = 'poll'. Sem corpo de evento grande: body_bytes = tamanho do JSON.
 */
export async function gravarCorpoInstagram(body: unknown, via: "webhook" | "poll"): Promise<SaveResult & { itens: number }> {
  const { items: parsed } = splitInstagramBody(body);
  if (!parsed.length) return { novos: 0, itens: 0 };
  const ids = [...new Set(parsed.map((i) => i.externalAccountId))];
  const byExt = new Map((await findAccounts(ids)).map((a) => [a.external_id, a]));
  const items = parsed.map((it) => withOwner(it, byExt.get(it.externalAccountId)));
  const r = await save({ body, bodyBytes: Buffer.byteLength(JSON.stringify(body)), items, via });
  return { ...r, itens: parsed.length };
}

/** Deps reais: banco e variáveis de ambiente. */
export function instagramDeps(): InstagramDeps {
  return {
    getSecrets: () => [process.env.META_APP_SECRET_INSTAGRAM, process.env.META_APP_SECRET_INSTAGRAM_PREV],
    getVerifyToken: () => process.env.META_WEBHOOK_VERIFY_TOKEN_INSTAGRAM,
    findAccounts,
    save,
    log: logger,
    depoisDeGravar: async (ids) => (await import("./dmProjecao.js")).projetarDepoisDoWebhook(ids),
  };
}
