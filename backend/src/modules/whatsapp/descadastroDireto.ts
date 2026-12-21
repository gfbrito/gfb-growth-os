/**
 * 1.10b-2: descadastro direto, sem pergunta. Atrás de WHATSAPP_OPTOUT_DIRECT_ENABLED (com
 * WHATSAPP_SUPPRESSIONS_ENABLED=1); quem chama confere a chave.
 *
 * 1. "Parar promoções" da Meta (item kind 'optout_meta', gravado pelo webhook da conta oficial só com a chave
 *    ligada, ver channels/whatsappCloud.webhook.ts): a pessoa já usou o botão oficial, então grava a supressão
 *    direto (origin 'botao', source_item_id = o item), cancela a fila (descadastroFila.ts) e não manda nada: a
 *    própria Meta mostra a confirmação, e a Meta já recusa marketing para esse número.
 *    - Chip do cliente: escopo do cliente.
 *    - Número mestre: escopo da organização (D28, igual ao SAIR no mestre da V3.17), com ou sem
 *      WHATSAPP_MASTER_REPLIES_ENABLED (FIX-cloud-sair; antes, sem ela, o item ficava 'ignorado' por "mestre").
 *    O "resume" (a pessoa voltou a aceitar promoções na Meta) não revoga nada: revogar segue a regra da
 *    1.10b-1 (OWNER/ADMIN pela rota). A supressão 'botao' não é revogada pelo ENTRAR (que só revoga 'mensagem').
 * 2. Varredor do SAIR sem SIM (DECISÃO DO DONO 17/12: o pedido de SAIR nunca se perde): todo SAIR de chip do
 *    cliente com mais de PRAZO_CONFIRMACAO_MS + MARGEM_VARREDURA_MS, que não teve SIM, ENTRAR nem revogação
 *    depois dele, vira supressão (origin 'mensagem', source_item_id = o SAIR) e cancela a fila. Vale para o
 *    SAIR que perguntou e não teve resposta, para o que nem chegou a perguntar (janela fechada, chip fora,
 *    pedido_antigo de antes da chave, adiado:optout que passou de 24 h, item que falhou de vez) e para o
 *    caminho antigo (itens legacy:). A confirmação não sai: passadas 24 h desde a mensagem do contato, a
 *    janela já fechou. Roda dentro do ciclo de entrada (inbound.cycle.ts), no máximo a cada
 *    INTERVALO_VARREDURA_MS, em lotes de LOTE_VARREDURA, uma transação curta por item.
 *    Idempotente: cada SAIR varrido ganha marca em last_error ('optout:sem_resposta' ou 'optout:resolvido')
 *    e não volta; a trava consultiva do contato é a mesma do SAIR/SIM/ENTRAR (descadastroConfirmacao.ts).
 *    Correções da revisão: ENTRAR do contato depois do SAIR é desistência ('optout:desistiu', não descadastra);
 *    erro num item não para os outros (try por item, 'optout:falha_<n>' e o item vai para o fim; na 5ª falha
 *    'optout:falha_final', log de erro e contador); virada da chave: só SAIR recebido depois da primeira passada
 *    com a chave ligada (app_settings _system, CHAVE_DESDE), para o histórico não ser descadastrado de uma vez.
 * Log só com ids e contagens; telefone e texto nunca.
 */
import { contactHash, isSuppressed, recordSuppression } from "../channels/suppressions.js";
import { contactKey, phoneVariants } from "../../utils/phone.js";
import { logger } from "../../utils/logger.js";
import { MARCA_ATRASADO, PRAZO_CONFIRMACAO_MS, resolvidoDesde, travar } from "./descadastroConfirmacao.js";
import { travarClienteEContato } from "./travaContato.js";
import { cancelarFilaDoContato, type FilaCancelada } from "./descadastroFila.js";

export const KIND_OPTOUT_META = "optout_meta";
export const MARCA_BOTAO_META = "optout:botao_meta";
export const MARCA_SEM_RESPOSTA = "optout:sem_resposta";
export const MARCA_RESOLVIDO = "optout:resolvido";
/** ENTRAR do contato depois do SAIR e antes do varredor: desistiu do pedido, não descadastra. */
export const MARCA_DESISTIU = "optout:desistiu";
/** Item que falhou FALHAS_MAX vezes no varredor: sai da fila do varredor, vai para o log e o contador. */
export const MARCA_FALHA_FINAL = "optout:falha_final";
/** Prefixo das falhas ainda com nova tentativa: optout:falha_1 ... optout:falha_<FALHAS_MAX - 1>. */
export const PREFIXO_FALHA = "optout:falha_";
export const FALHAS_MAX = 5;
/** Marcas finais: o item não volta para o varredor. (pedido_antigo volta: ele não descadastrou.) */
export const MARCAS_FINAIS = [MARCA_ATRASADO, MARCA_BOTAO_META, MARCA_SEM_RESPOSTA, MARCA_RESOLVIDO, MARCA_DESISTIU, MARCA_FALHA_FINAL] as const;
/**
 * Virada da chave: o varredor só olha SAIR recebido depois da primeira passada com a chave ligada (gravada uma vez
 * em app_settings, organização "_system"), para não descadastrar de uma vez o histórico de 14 dias.
 */
export const ORG_SISTEMA = "_system";
export const CHAVE_DESDE = "whatsapp.optout_direto.varredor_desde";

/** Folga depois das 24 h do SIM: um SIM que chegou no fim do prazo ainda é processado antes. */
export const MARGEM_VARREDURA_MS = 15 * 60_000;
export const INTERVALO_VARREDURA_MS = 5 * 60_000;
export const LOTE_VARREDURA = 100;

type Sql = {
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<number>;
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<T>;
};
export type DbDireto = Sql & { $transaction<T>(fn: (tx: any) => Promise<T>): Promise<T> }; // eslint-disable-line @typescript-eslint/no-explicit-any

// ---- 1. Botão da Meta ----

export interface ItemOptoutMeta {
  itemId: string;
  scope: "CLIENT" | "MASTER";
  clientId: string | null;
  organizationId: string;
  /** telefone só com dígitos, com DDI (wa_id da Meta) */
  sender: string;
  chave: string;
}

export interface ResultadoOptoutMeta {
  acao: "descadastrou" | "ja_descadastrado";
  gravou: boolean;
  fila: FilaCancelada;
}

export async function tratarOptoutMeta(db: DbDireto, it: ItemOptoutMeta, agora: Date = new Date()): Promise<ResultadoOptoutMeta> {
  const escopo = it.scope === "MASTER" ? "organization" as const : "client" as const;
  if (escopo === "client" && !it.clientId) throw new Error("item do botão da Meta sem cliente");
  const hash = contactHash("whatsapp", it.chave);
  return db.$transaction(async (tx: Sql) => {
    if (escopo === "client") await travarClienteEContato(tx, it.clientId!, hash);
    else await travar(tx, `org:${it.organizationId}`, hash);
    const { criada } = await recordSuppression(tx, {
      channel: "whatsapp",
      scope: escopo,
      clientId: escopo === "client" ? it.clientId : null,
      organizationId: it.organizationId,
      contactKey: it.chave,
      origin: "botao",
      sourceItemId: BigInt(it.itemId),
    });
    const fila = await cancelarFilaDoContato(tx, {
      escopo, clientId: escopo === "client" ? it.clientId : null, organizationId: it.organizationId, telefone: it.sender, chave: it.chave,
    }, agora);
    return { acao: criada ? "descadastrou" as const : "ja_descadastrado" as const, gravou: criada, fila };
  });
}

// ---- 2. Varredor do SAIR sem SIM ----

export interface ResultadoVarredura {
  vistos: number;
  descadastrados: number;
  resolvidos: number;
  desistiram: number;
  /** falhas nesta passada (o item segue para a próxima, atrás dos outros) */
  falhas: number;
  /** itens que chegaram a FALHAS_MAX nesta passada */
  falhasFinais: number;
  filaCancelada: number;
}

type Candidato = {
  id: bigint;
  client_id: string;
  organization_id: string;
  sender_external_id: string;
  created_at: Date;
};

type Candidato2 = Candidato & { last_error: string | null };

/** SAIR de chip do cliente ainda sem desfecho final, entre `desde` (virada da chave) e `corte`. Falhas por último. */
async function candidatos(db: Sql, desde: Date, corte: Date, lote: number): Promise<Candidato2[]> {
  const finais = [...MARCAS_FINAIS];
  return db.$queryRaw<Candidato2[]>`
    SELECT i.id, i.client_id, i.organization_id, i.sender_external_id, i.created_at, i.last_error
    FROM inbound_items i JOIN clients cl ON cl.id = i.client_id AND cl.organization_id = i.organization_id
    WHERE i.channel = 'whatsapp' AND i.scope = 'CLIENT' AND i.optout_candidate AND i.kind <> ${KIND_OPTOUT_META}
      AND i.sender_external_id IS NOT NULL AND i.created_at <= ${corte} AND i.created_at >= ${desde}
      AND (i.state IN ('feito', 'falhou') OR (i.state = 'ignorado' AND i.last_error = 'adiado:optout'))
      AND (i.last_error IS NULL OR NOT (i.last_error = ANY(${finais})))
    ORDER BY (coalesce(i.last_error, '') LIKE ${`${PREFIXO_FALHA}%`}), i.id
    LIMIT ${lote}`;
}

/** Desde quando o varredor vale: gravado na primeira passada com a chave ligada; depois só lido. */
export async function varredorDesde(db: Sql, agora: Date): Promise<Date> {
  await db.$executeRaw`
    INSERT INTO app_settings (organization_id, key, value, updated_at)
    VALUES (${ORG_SISTEMA}, ${CHAVE_DESDE}, jsonb_build_object('desde', ${agora.toISOString()}::text), now())
    ON CONFLICT (organization_id, key) DO NOTHING`;
  const [r] = await db.$queryRaw<Array<{ desde: string | null }>>`
    SELECT value->>'desde' AS desde FROM app_settings WHERE organization_id = ${ORG_SISTEMA} AND key = ${CHAVE_DESDE}`;
  const d = r?.desde ? new Date(r.desde) : null;
  return d && !Number.isNaN(d.getTime()) ? d : agora;
}

/** Quantas falhas o item já teve no varredor (pela marca optout:falha_<n>). */
export function falhasDoItem(lastError: string | null): number {
  const m = new RegExp(`^${PREFIXO_FALHA}(\\d+)$`).exec(lastError ?? "");
  return m ? Number(m[1]) : 0;
}

async function marcar(tx: Sql, id: bigint, marca: string, agora: Date): Promise<void> {
  await tx.$executeRaw`
    UPDATE inbound_items SET state = 'feito', last_error = ${marca}, locked_until = NULL, updated_at = ${agora}
    WHERE id = ${id}`;
}

/** Um SAIR por transação. Devolve o desfecho, ou null se outro varredor já tratou o item. */
async function varrerUm(db: DbDireto, c: Candidato, corte: Date, agora: Date): Promise<{ desfecho: "descadastrou" | "resolvido" | "desistiu"; fila: number } | null> {
  const chave = contactKey(`+${c.sender_external_id}`);
  return db.$transaction(async (tx: Sql) => {
    if (!chave) {
      // telefone que não vira contato não tem como ser descadastrado (nem receber envio pelo portão)
      await marcar(tx, c.id, MARCA_RESOLVIDO, agora);
      return { desfecho: "resolvido" as const, fila: 0 };
    }
    const hash = contactHash("whatsapp", chave);
    await travarClienteEContato(tx, c.client_id, hash);
    // Releitura com a trava: outro varredor pode ter acabado de fechar o mesmo item.
    const finais = [...MARCAS_FINAIS];
    const [ainda] = await tx.$queryRaw<Array<{ id: bigint }>>`
      SELECT id FROM inbound_items
      WHERE id = ${c.id} AND created_at <= ${corte}
        AND (state IN ('feito', 'falhou') OR (state = 'ignorado' AND last_error = 'adiado:optout'))
        AND (last_error IS NULL OR NOT (last_error = ANY(${finais})))
      FOR UPDATE`;
    if (!ainda) return null;
    const ativo = await isSuppressed(tx, { channel: "whatsapp", clientId: c.client_id, organizationId: c.organization_id, contactKey: chave });
    if (ativo || (await resolvidoDesde(tx, c.client_id, c.organization_id, hash, c.created_at))) {
      await marcar(tx, c.id, MARCA_RESOLVIDO, agora);
      return { desfecho: "resolvido" as const, fila: 0 };
    }
    // Desistiu: ENTRAR do mesmo contato no mesmo cliente depois do SAIR (qualquer chip; item de entrada, não do envio).
    const [entrou] = await tx.$queryRaw<Array<{ id: bigint }>>`
      SELECT id FROM inbound_items
      WHERE channel = 'whatsapp' AND scope = 'CLIENT' AND kind = 'message_entrar' AND client_id = ${c.client_id}
        AND organization_id = ${c.organization_id} AND sender_external_id = ANY(${phoneVariants(c.sender_external_id)})
        AND (created_at > ${c.created_at} OR (created_at = ${c.created_at} AND id > ${c.id}))
      LIMIT 1`;
    if (entrou) {
      await marcar(tx, c.id, MARCA_DESISTIU, agora);
      return { desfecho: "desistiu" as const, fila: 0 };
    }
    await recordSuppression(tx, {
      channel: "whatsapp",
      scope: "client",
      clientId: c.client_id,
      organizationId: c.organization_id,
      contactKey: chave,
      origin: "mensagem",
      sourceItemId: c.id,
    });
    const fila = await cancelarFilaDoContato(tx, {
      escopo: "client", clientId: c.client_id, organizationId: c.organization_id, telefone: c.sender_external_id, chave,
    }, agora);
    await marcar(tx, c.id, MARCA_SEM_RESPOSTA, agora);
    return { desfecho: "descadastrou" as const, fila: fila.fila };
  });
}

/**
 * Falha num item: a transação dele voltou atrás. Grava optout:falha_<n> (estado 'falhou': a retenção guarda) e o
 * item vai para o fim da fila do varredor; na FALHAS_MAX-ésima vira optout:falha_final, sai do varredor e vai para
 * o log de erro e o contador. Só o id e o tipo do erro no log.
 */
async function registrarFalha(db: Sql, c: Candidato2, err: unknown, agora: Date): Promise<boolean> {
  const n = falhasDoItem(c.last_error) + 1;
  const final = n >= FALHAS_MAX;
  const marca = final ? MARCA_FALHA_FINAL : `${PREFIXO_FALHA}${n}`;
  await db.$executeRaw`
    UPDATE inbound_items SET state = 'falhou', last_error = ${marca}, locked_until = NULL, updated_at = ${agora}
    WHERE id = ${c.id} AND last_error IS NOT DISTINCT FROM ${c.last_error}`;
  const ctx = { itemId: String(c.id), falhas: n, erro: String((err as Error)?.name ?? "Error").slice(0, 40) };
  if (final) logger.error(ctx, "Entrada WhatsApp: varredor do SAIR desistiu do item depois de várias falhas");
  else logger.warn(ctx, "Entrada WhatsApp: varredor do SAIR falhou num item; tenta de novo na próxima passada");
  return final;
}

/** Uma passada do varredor (um lote). Quem chama confere as chaves. Erro num item não para os outros. */
export async function varrerPedidosSemResposta(db: DbDireto, agora: Date = new Date(), lote = LOTE_VARREDURA): Promise<ResultadoVarredura> {
  const corte = new Date(agora.getTime() - PRAZO_CONFIRMACAO_MS - MARGEM_VARREDURA_MS);
  const desde = await varredorDesde(db, agora);
  const out: ResultadoVarredura = { vistos: 0, descadastrados: 0, resolvidos: 0, desistiram: 0, falhas: 0, falhasFinais: 0, filaCancelada: 0 };
  for (const c of await candidatos(db, desde, corte, lote)) {
    out.vistos++;
    let r: Awaited<ReturnType<typeof varrerUm>>;
    try {
      r = await varrerUm(db, c, corte, agora);
    } catch (err) {
      out.falhas++;
      try {
        if (await registrarFalha(db, c, err, agora)) out.falhasFinais++;
      } catch {
        // nem a marca gravou (banco fora): o item volta na próxima passada como estava
      }
      continue;
    }
    if (!r) continue;
    if (r.desfecho === "descadastrou") out.descadastrados++;
    else if (r.desfecho === "desistiu") out.desistiram++;
    else out.resolvidos++;
    out.filaCancelada += r.fila;
  }
  return out;
}

let ultimaVarredura: number | null = null;

/** Para o ciclo: no máximo uma passada a cada INTERVALO_VARREDURA_MS por processo. */
export function horaDeVarrer(agora: Date): boolean {
  if (ultimaVarredura !== null && agora.getTime() - ultimaVarredura < INTERVALO_VARREDURA_MS && agora.getTime() >= ultimaVarredura) return false;
  ultimaVarredura = agora.getTime();
  return true;
}

export function zerarRelogioVarreduraParaTeste(): void {
  ultimaVarredura = null;
}
