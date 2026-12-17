/**
 * 1.10b-1: descadastro pedido pelo contato, com confirmação (D27/D70, decisão do dono).
 *
 *  - SAIR, PARAR ou CANCELAR (item com optout_candidate): não descadastra. Põe na fila a pergunta
 *    TEXTO_PERGUNTA. O pedido fica registrado no próprio item de entrada (inbound_items, 14 dias),
 *    mesmo que a pergunta não saia (portão fechado, chave desligada, janela fechada).
 *  - SIM em até PRAZO_CONFIRMACAO_MS depois do SAIR, do mesmo contato no mesmo cliente: grava a
 *    supressão (escopo cliente, origem mensagem, source_item_id = item do SIM) e põe na fila TEXTO_PRONTO.
 *    SIM sem pedido pendente não é consumido: volta como mensagem comum.
 *  - Pedido pendente sem SIM expira sozinho (só conta SAIR das últimas 24 h e posterior a qualquer
 *    supressão ou revogação do mesmo contato no cliente).
 *  - ENTRAR: só destinatário de aviso do cliente (clients.lead_notify_whatsapp, 1.10a) com supressão
 *    ativa no escopo do cliente. Revoga com revoked_by_user_id = 'self' e registra em governance_events
 *    (ator nulo = sistema). Sem resposta automática (não há texto aprovado para isso). Quem não é
 *    destinatário de aviso: mensagem comum.
 *  - SAIR repetido não manda a pergunta de novo antes de INTERVALO_PERGUNTA_MS.
 *  - 1.10b-2 (WHATSAPP_OPTOUT_DIRECT_ENABLED): SAIR com mais de IDADE_MAX_PERGUNTA_MS descadastra direto (e
 *    confirma, se a janela ainda está aberta); SIM que descadastra cancela a fila (descadastroFila.ts); o SAIR
 *    sem SIM em 24 h é descadastrado pelo varredor (descadastroDireto.ts). Sem a chave, o pedido sem SIM expira.
 *
 * As respostas vão pela fila (whatsapp_outbox), com o executor, o portão e as chaves de sempre. Vencem no
 * que vier primeiro: VALIDADE_FILA_MS na fila ou a janela de 24 h desde a mensagem do contato. A resposta
 * final (OPTOUT_DONE) é a única exceção à checagem de descadastro do portão (outbox.executor.ts): ela
 * confirma o próprio descadastro.
 *
 * Número mestre: itens MASTER não chegam aqui (o ciclo e a entrada os ignoram). O SAIR ao mestre segue a
 * V3.17 (D28), sem pergunta: o mestre nunca atende conversa.
 *
 * Puro quanto a dependências: não importa services/db.js, config/env.ts nem o logger. Quem loga é o
 * chamador, só com ids e a ação; telefone e texto nunca.
 */
import { randomUUID } from "node:crypto";
import { contactHash, isSuppressed, recordSuppression } from "../channels/suppressions.js";
import { contactKey, phoneVariants } from "../../utils/phone.js";
import { outboxPriorityEnabled, priorityForSource } from "./outboxPriority.js";
import { optoutDiretoEnabled } from "./optout.js";
import { cancelarFilaDoContato } from "./descadastroFila.js";

/** Textos aprovados pelo dono (D27/D70). */
export const TEXTO_PERGUNTA = "Quer mesmo parar de receber? Responda SIM";
export const TEXTO_PRONTO = "Pronto, você não vai mais receber nossas mensagens. Para voltar, responda ENTRAR.";

export const SOURCE_PERGUNTA = "OPTOUT_ASK";
export const SOURCE_PRONTO = "OPTOUT_DONE";

/** DECISAO (dono): SIM vale até 24 h depois do SAIR. */
export const PRAZO_CONFIRMACAO_MS = 24 * 3600_000;
/** DECISAO PROVISÓRIA: SAIR repetido não manda a pergunta de novo antes de 10 min. */
export const INTERVALO_PERGUNTA_MS = 10 * 60_000;
/** Como a automação (4.4): a resposta vence 6 h depois de entrar na fila, ou antes, quando a janela fecha. */
export const VALIDADE_FILA_MS = 6 * 3600_000;
export const JANELA_WHATSAPP_MS = 24 * 3600_000;
/**
 * 1.10b-1b: SAIR com mais de 6 h (item devolvido de adiado:optout ou preso na fila) não pergunta mais.
 * Chave da 1.10b-2 desligada: fecha sem mandar nada (pedido_antigo, marcado no item para o contador).
 * Ligada (DECISÃO DO DONO 17/12, o pedido de SAIR nunca se perde): descadastra direto, sem perguntar, e põe a
 * confirmação na fila se a janela de 24 h ainda está aberta (descadastrou_atrasado).
 */
export const IDADE_MAX_PERGUNTA_MS = 6 * 3600_000;

/** Marcas gravadas em inbound_items.last_error do item fechado 'feito' (contador da entrada, 1.10b-2). */
export const MARCA_PEDIDO_ANTIGO = "optout:pedido_antigo";
export const MARCA_ATRASADO = "optout:atrasado";

export const MOTIVO_ENTRAR = "contato mandou ENTRAR";
export const REVOGADO_PELO_CONTATO = "self";

type Sql = {
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<number>;
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<T>;
};
export type DbDescadastro = Sql & { $transaction<T>(fn: (tx: any) => Promise<T>): Promise<T> }; // eslint-disable-line @typescript-eslint/no-explicit-any

export type Palavra = "sair" | "sim" | "entrar";

export interface ItemDescadastro {
  /** id do inbound_items */
  itemId: string;
  clientId: string;
  organizationId: string;
  /** channel_account_id do chip que recebeu */
  numberId: string;
  /** instance_key do chip (fila) */
  chipKey: string;
  /** sender_external_id: telefone só com dígitos, como veio do provedor */
  sender: string;
  /** contactKey do telefone */
  chave: string;
  /** created_at do item (relógio do servidor): compara com outros itens e com as supressões */
  recebidoEm: Date;
  /** hora da mensagem do contato, já limitada (abre a janela de 24 h) */
  entradaEm: Date;
}

export type AcaoDescadastro =
  | "perguntou"
  | "pergunta_recente"
  | "pedido_antigo"
  | "descadastrou_atrasado"
  | "pedido_resolvido"
  | "ja_descadastrado"
  | "descadastrou"
  | "sem_pedido"
  | "reativou"
  | "nao_destinatario"
  | "sem_descadastro";

export interface ResultadoDescadastro {
  /** true = o item foi tratado aqui e fecha como 'feito'; false = segue como mensagem comum */
  consumiu: boolean;
  acao: AcaoDescadastro;
  /** a resposta ao contato entrou (ou já estava) na fila */
  enfileirou?: boolean;
  /** supressão nova gravada (SIM) */
  gravou?: boolean;
  /** marca para inbound_items.last_error (item 'feito'); só nos casos contados pelo contador da entrada */
  marca?: string;
}

/** Vence no que vier primeiro: VALIDADE_FILA_MS na fila ou a janela de 24 h desde a mensagem do contato. */
export function validadeResposta(agora: Date, entradaEm: Date): Date {
  return new Date(Math.min(agora.getTime() + VALIDADE_FILA_MS, entradaEm.getTime() + JANELA_WHATSAPP_MS));
}

/** Trava consultiva por (cliente, contato): SAIR, SIM e ENTRAR do mesmo contato não correm em paralelo. */
export async function travar(tx: Sql, clientId: string, hash: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`optout_wa:${clientId}:${hash}`}, 0))`;
}

/**
 * Põe a resposta na fila só se o chip ainda é do cliente e da organização, está ativo e não é o mestre.
 * Repetir com o mesmo item não duplica (unique source_type, source_id, recipient).
 */
async function enfileirarResposta(tx: Sql, it: ItemDescadastro, tipo: string, texto: string, agora: Date): Promise<boolean> {
  const expira = validadeResposta(agora, it.entradaEm);
  if (expira.getTime() <= agora.getTime()) return false;
  const id = `wao_${randomUUID().replace(/-/g, "")}`;
  const sourceId = `item:${it.itemId}`;
  const prioridade = outboxPriorityEnabled() ? priorityForSource(tipo) : null;
  const n = prioridade === null
    ? await tx.$executeRaw`
      INSERT INTO whatsapp_outbox (id, client_id, instance_key, source_type, source_id, recipient, recipient_kind,
        text, status, next_attempt_at, expires_at, created_at, channel_account_id)
      SELECT ${id}, ${it.clientId}, ${it.chipKey}, ${tipo}, ${sourceId}, ${it.sender}, 'CONTACT',
        ${texto}, 'PENDING', ${agora}, ${expira}, ${agora}, a.id
      FROM channel_accounts a
      WHERE a.id = ${it.numberId} AND a.channel = 'whatsapp' AND a.status = 'active' AND a.scope = 'CLIENT'
        AND a.client_id = ${it.clientId} AND a.organization_id = ${it.organizationId}
      ON CONFLICT (source_type, source_id, recipient) DO NOTHING`
    : await tx.$executeRaw`
      INSERT INTO whatsapp_outbox (id, client_id, instance_key, source_type, source_id, recipient, recipient_kind,
        text, status, next_attempt_at, expires_at, created_at, channel_account_id, priority)
      SELECT ${id}, ${it.clientId}, ${it.chipKey}, ${tipo}, ${sourceId}, ${it.sender}, 'CONTACT',
        ${texto}, 'PENDING', ${agora}, ${expira}, ${agora}, a.id, ${prioridade}::smallint
      FROM channel_accounts a
      WHERE a.id = ${it.numberId} AND a.channel = 'whatsapp' AND a.status = 'active' AND a.scope = 'CLIENT'
        AND a.client_id = ${it.clientId} AND a.organization_id = ${it.organizationId}
      ON CONFLICT (source_type, source_id, recipient) DO NOTHING`;
  if (n > 0) return true;
  const [ja] = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM whatsapp_outbox
    WHERE source_type = ${tipo} AND source_id = ${sourceId} AND recipient = ${it.sender} AND client_id = ${it.clientId}`;
  return !!ja;
}

/** Há supressão do contato no cliente gravada ou revogada desde `desde`? (pedido de SAIR já resolvido) */
export async function resolvidoDesde(tx: Sql, clientId: string, organizationId: string, hash: string, desde: Date): Promise<boolean> {
  const [r] = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM contact_suppressions
    WHERE channel = 'whatsapp' AND scope = 'client' AND client_id = ${clientId}
      AND organization_id = ${organizationId} AND contact_hash = ${hash}
      AND (created_at >= ${desde} OR revoked_at >= ${desde})
    LIMIT 1`;
  return !!r;
}

async function tratarSair(db: DbDescadastro, it: ItemDescadastro, agora: Date): Promise<ResultadoDescadastro> {
  const hash = contactHash("whatsapp", it.chave);
  return db.$transaction(async (tx: Sql) => {
    await travar(tx, it.clientId, hash);
    const jaSuprimido = await isSuppressed(tx, {
      channel: "whatsapp", clientId: it.clientId, organizationId: it.organizationId, contactKey: it.chave,
    });
    if (jaSuprimido) return { consumiu: true, acao: "ja_descadastrado" as const };
    // Fora de hora: o SAIR ficou velho demais para a pergunta fazer sentido.
    if (agora.getTime() - it.recebidoEm.getTime() > IDADE_MAX_PERGUNTA_MS) {
      // Sem a 1.10b-2 o SIM ainda vale pelo prazo dele; com ela, descadastra já (decisão do dono, 17/12).
      if (!optoutDiretoEnabled()) return { consumiu: true, acao: "pedido_antigo" as const, enfileirou: false, marca: MARCA_PEDIDO_ANTIGO };
      // Descadastro gravado ou revogado depois deste SAIR (SIM ou ENTRAR mais novos): o pedido já foi resolvido.
      if (await resolvidoDesde(tx, it.clientId, it.organizationId, hash, it.recebidoEm)) return { consumiu: true, acao: "pedido_resolvido" as const, enfileirou: false };
      const { criada } = await recordSuppression(tx, {
        channel: "whatsapp",
        scope: "client",
        clientId: it.clientId,
        organizationId: it.organizationId,
        contactKey: it.chave,
        origin: "mensagem",
        sourceItemId: BigInt(it.itemId),
      });
      await cancelarFilaDoContato(tx, { escopo: "client", clientId: it.clientId, organizationId: it.organizationId, telefone: it.sender, chave: it.chave }, agora);
      // enfileirarResposta não põe nada se a janela de 24 h desde a mensagem do contato já fechou.
      const enfileirou = await enfileirarResposta(tx, it, SOURCE_PRONTO, TEXTO_PRONTO, agora);
      return { consumiu: true, acao: "descadastrou_atrasado" as const, enfileirou, gravou: criada, marca: MARCA_ATRASADO };
    }
    const desde = new Date(agora.getTime() - INTERVALO_PERGUNTA_MS);
    // O contato pode estar escrito de outro jeito na fila (com ou sem 55, com ou sem o 9): compara pelas variantes.
    const fones = phoneVariants(it.sender);
    const [recente] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM whatsapp_outbox
      WHERE client_id = ${it.clientId} AND source_type = ${SOURCE_PERGUNTA} AND recipient = ANY(${fones})
        AND (created_at > ${desde} OR created_at >= ${it.recebidoEm}) AND source_id <> ${`item:${it.itemId}`}
      LIMIT 1`;
    if (recente) return { consumiu: true, acao: "pergunta_recente" as const, enfileirou: false };
    const enfileirou = await enfileirarResposta(tx, it, SOURCE_PERGUNTA, TEXTO_PERGUNTA, agora);
    return { consumiu: true, acao: "perguntou" as const, enfileirou };
  });
}

async function tratarSim(db: DbDescadastro, it: ItemDescadastro, agora: Date): Promise<ResultadoDescadastro> {
  const hash = contactHash("whatsapp", it.chave);
  return db.$transaction(async (tx: Sql) => {
    await travar(tx, it.clientId, hash);
    // Reprocesso do mesmo SIM (queda depois do commit): já gravou; só garante a resposta na fila.
    const [feito] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM contact_suppressions
      WHERE channel = 'whatsapp' AND scope = 'client' AND client_id = ${it.clientId}
        AND organization_id = ${it.organizationId} AND contact_hash = ${hash} AND source_item_id = ${BigInt(it.itemId)}
        AND revoked_at IS NULL
      LIMIT 1`;
    if (feito) {
      const enfileirou = await enfileirarResposta(tx, it, SOURCE_PRONTO, TEXTO_PRONTO, agora);
      return { consumiu: true, acao: "descadastrou" as const, enfileirou, gravou: false };
    }
    const desde = new Date(it.recebidoEm.getTime() - PRAZO_CONFIRMACAO_MS);
    const [pedido] = await tx.$queryRaw<Array<{ em: Date }>>`
      SELECT created_at AS em FROM inbound_items
      WHERE channel = 'whatsapp' AND scope = 'CLIENT' AND optout_candidate
        AND client_id = ${it.clientId} AND organization_id = ${it.organizationId}
        AND channel_account_id = ${it.numberId}
        AND sender_external_id = ANY(${phoneVariants(it.sender)}) AND id <> ${BigInt(it.itemId)}
        AND created_at <= ${it.recebidoEm} AND created_at >= ${desde}
      ORDER BY created_at DESC, id DESC
      LIMIT 1`;
    if (!pedido) return { consumiu: false, acao: "sem_pedido" as const };
    // Pedido já resolvido: supressão gravada ou revogada depois dele.
    const [resolvido] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM contact_suppressions
      WHERE channel = 'whatsapp' AND scope = 'client' AND client_id = ${it.clientId}
        AND organization_id = ${it.organizationId} AND contact_hash = ${hash}
        AND (created_at >= ${pedido.em} OR revoked_at >= ${pedido.em})
      LIMIT 1`;
    if (resolvido) return { consumiu: false, acao: "sem_pedido" as const };
    const { criada } = await recordSuppression(tx, {
      channel: "whatsapp",
      scope: "client",
      clientId: it.clientId,
      organizationId: it.organizationId,
      contactKey: it.chave,
      origin: "mensagem",
      sourceItemId: BigInt(it.itemId),
    });
    // 1.10b-2: o descadastro cancela o envio em massa e a automação que ainda não saíram.
    if (optoutDiretoEnabled()) {
      await cancelarFilaDoContato(tx, { escopo: "client", clientId: it.clientId, organizationId: it.organizationId, telefone: it.sender, chave: it.chave }, agora);
    }
    const enfileirou = await enfileirarResposta(tx, it, SOURCE_PRONTO, TEXTO_PRONTO, agora);
    return { consumiu: true, acao: "descadastrou" as const, enfileirou, gravou: criada };
  });
}

/** Mesma separação de leadNotify.splitList (aqui sem importar o módulo, que abre o banco). */
function listaDeTelefones(v: string | null | undefined): string[] {
  return [...new Set(String(v ?? "").split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean))];
}

/** O contato é destinatário de aviso de lead deste cliente (1.10a)? */
export function ehDestinatarioDeAviso(leadNotifyWhatsapp: string | null | undefined, chave: string): boolean {
  return listaDeTelefones(leadNotifyWhatsapp).some((p) => {
    const d = p.replace(/\D/g, "");
    return contactKey(p) === chave || contactKey(d) === chave || contactKey(`+${d}`) === chave;
  });
}

async function tratarEntrar(db: DbDescadastro, it: ItemDescadastro, agora: Date): Promise<ResultadoDescadastro> {
  const [cli] = await db.$queryRaw<Array<{ lead_notify_whatsapp: string | null }>>`
    SELECT lead_notify_whatsapp FROM clients WHERE id = ${it.clientId} AND organization_id = ${it.organizationId}`;
  if (!cli || !ehDestinatarioDeAviso(cli.lead_notify_whatsapp, it.chave)) return { consumiu: false, acao: "nao_destinatario" };
  const hash = contactHash("whatsapp", it.chave);
  return db.$transaction(async (tx: Sql) => {
    await travar(tx, it.clientId, hash);
    // Reprocesso do mesmo ENTRAR: o evento de governança guarda o id do item.
    const [ja] = await tx.$queryRaw<Array<{ id: bigint }>>`
      SELECT id FROM governance_events
      WHERE organization_id = ${it.organizationId} AND client_id = ${it.clientId}
        AND target LIKE 'contact_suppression:%' AND after->>'itemId' = ${it.itemId}
      LIMIT 1`;
    if (ja) return { consumiu: true, acao: "reativou" as const };
    const [ativa] = await tx.$queryRaw<Array<{ id: string; state: string; origin: string }>>`
      SELECT id, state, origin FROM contact_suppressions
      WHERE channel = 'whatsapp' AND scope = 'client' AND client_id = ${it.clientId}
        AND organization_id = ${it.organizationId} AND contact_hash = ${hash} AND revoked_at IS NULL
        AND origin = 'mensagem'
      FOR UPDATE
      LIMIT 1`;
    if (!ativa) return { consumiu: false, acao: "sem_descadastro" as const };
    const n = await tx.$executeRaw`
      UPDATE contact_suppressions
      SET revoked_at = ${agora}, revoked_by_user_id = ${REVOGADO_PELO_CONTATO}, revoked_reason = ${MOTIVO_ENTRAR},
          updated_at = ${agora}
      WHERE id = ${ativa.id} AND revoked_at IS NULL`;
    if (!n) return { consumiu: false, acao: "sem_descadastro" as const };
    const antes = JSON.stringify({ revoked: false, state: ativa.state, channel: "whatsapp", scope: "client", origin: ativa.origin });
    const depois = JSON.stringify({ revoked: true, state: ativa.state, channel: "whatsapp", scope: "client", revokedBy: REVOGADO_PELO_CONTATO, itemId: it.itemId });
    await tx.$executeRaw`
      INSERT INTO governance_events (organization_id, client_id, actor_user_id, kind, target, before, after, motivo)
      VALUES (${it.organizationId}, ${it.clientId}, NULL, 'aprovacao', ${`contact_suppression:${ativa.id}`},
        ${antes}::jsonb, ${depois}::jsonb, ${MOTIVO_ENTRAR})`;
    return { consumiu: true, acao: "reativou" as const };
  });
}

/** Trata SAIR, SIM ou ENTRAR do contato. Ver o cabeçalho. Chamar só com a chave da 1.10b-1 ligada. */
export async function tratarPalavraDescadastro(db: DbDescadastro, palavra: Palavra, it: ItemDescadastro, agora: Date = new Date()): Promise<ResultadoDescadastro> {
  if (palavra === "sair") return tratarSair(db, it, agora);
  if (palavra === "sim") return tratarSim(db, it, agora);
  return tratarEntrar(db, it, agora);
}
