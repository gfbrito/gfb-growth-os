/**
 * 1.10b-1b: o caminho antigo (conversion.controller, POST /api/whatsapp/inbound-webhook) com as chaves da
 * 1.10b-1 ligadas (WHATSAPP_SUPPRESSIONS_ENABLED=1 e WHATSAPP_SUPPRESSION_REVOKE_ENABLED=1).
 *
 * D27: o descadastro pede confirmação. Em vez de gravar direto (registrarSaidaWhatsapp), usa o mesmo fluxo da
 * entrada 1.9: SAIR/PARAR/CANCELAR enfileira a pergunta, SIM em até 24 h, do mesmo contato no mesmo chip,
 * descadastra (descadastroConfirmacao.ts). O pedido fica num item de entrada (inbound_items) já fechado
 * ('feito', dedupe_key `legacy:<uuid>`), porque é nele que o SIM procura o SAIR.
 *
 * O caminho antigo não diz de qual chip veio a mensagem. O chip é o chip ativo do cliente que recebeu mensagem
 * desse contato (de outro item, não `legacy:`) nas últimas 24 h, mesmo havendo um chip só. Sem isso, nada é
 * feito (`sem_chip`): nem pergunta, nem descadastro. O telefone vai normalizado (DDI) e os cruzamentos com o
 * caminho novo comparam pelas variantes do contato (com e sem 55, com e sem o 9).
 *
 * Mesma mensagem pelos dois caminhos: a pergunta sai uma vez. O segundo SAIR cai em `pergunta_recente`
 * (mesmo contato e cliente, 10 min) ou, se o SIM já descadastrou, em `ja_descadastrado`; o segundo SIM
 * não acha pedido pendente (a supressão é posterior a ele) e não faz nada.
 * Só ids e a ação vão para o log; telefone e texto nunca.
 */
import { randomUUID } from "node:crypto";
import { contactKey, normalizePhoneDigits, phoneVariants } from "../../utils/phone.js";
import {
  PRAZO_CONFIRMACAO_MS,
  tratarPalavraDescadastro,
  type AcaoDescadastro,
  type DbDescadastro,
} from "./descadastroConfirmacao.js";
import { pediuSaidaWhatsapp, respondeuSimWhatsapp, suppressionRevokeEnabled } from "./optout.js";

export type AcaoLegado = AcaoDescadastro | "ignorado" | "sem_chip";

export interface ResultadoLegado {
  acao: AcaoLegado;
  enfileirou?: boolean;
  gravou?: boolean;
}

interface Chip {
  id: string;
  externalId: string;
  chipKey: string;
  organizationId: string;
}

async function acharChip(db: DbDescadastro, clientId: string, sender: string, agora: Date): Promise<Chip | null> {
  const contas = await db.$queryRaw<Array<{ id: string; external_id: string; organization_id: string; instance_key: string | null }>>`
    SELECT a.id, a.external_id, a.organization_id,
      (SELECT i.instance_key FROM whatsapp_instances i
       WHERE i.channel_account_id = a.id AND i.organization_id = a.organization_id AND i.client_id = a.client_id
       ORDER BY i.instance_key LIMIT 1) AS instance_key
    FROM channel_accounts a JOIN clients cl ON cl.id = a.client_id
    WHERE a.channel = 'whatsapp' AND a.scope = 'CLIENT' AND a.status = 'active'
      AND a.client_id = ${clientId} AND cl.organization_id = a.organization_id
    ORDER BY a.id`;
  if (!contas.length) return null;
  // Só vale o chip com que o contato falou nas últimas 24 h (mensagem dele, de outro item que não o do caminho
  // antigo): sem isso a pergunta iria como mensagem fria, por um chip que ele nunca viu. Mesmo com um chip só.
  const desde = new Date(agora.getTime() - PRAZO_CONFIRMACAO_MS);
  const [ult] = await db.$queryRaw<Array<{ channel_account_id: string }>>`
    SELECT channel_account_id FROM inbound_items
    WHERE channel = 'whatsapp' AND scope = 'CLIENT' AND client_id = ${clientId}
      AND kind IN ('message', 'message_sim', 'message_entrar') AND dedupe_key NOT LIKE 'legacy:%'
      AND sender_external_id = ANY(${phoneVariants(sender)})
      AND channel_account_id = ANY(${contas.map((c) => c.id)}) AND created_at >= ${desde}
    ORDER BY created_at DESC, id DESC LIMIT 1`;
  const conta = contas.find((c) => c.id === ult?.channel_account_id) ?? null;
  if (!conta) return null;
  return { id: conta.id, externalId: conta.external_id, chipKey: conta.instance_key ?? conta.external_id, organizationId: conta.organization_id };
}

/** SIM só interessa com um pedido de saída dos últimos 24 h no mesmo contato e cliente: evita item à toa. */
async function temPedidoRecente(db: DbDescadastro, clientId: string, chipId: string, sender: string, agora: Date): Promise<boolean> {
  const desde = new Date(agora.getTime() - PRAZO_CONFIRMACAO_MS);
  const [p] = await db.$queryRaw<Array<{ id: bigint }>>`
    SELECT id FROM inbound_items
    WHERE channel = 'whatsapp' AND scope = 'CLIENT' AND optout_candidate AND client_id = ${clientId}
      AND channel_account_id = ${chipId} AND sender_external_id = ANY(${phoneVariants(sender)}) AND created_at >= ${desde}
    LIMIT 1`;
  return !!p;
}

/** Chamar só com suppressionRevokeEnabled(); sem a chave devolve "ignorado" sem consultar. */
export async function tratarMensagemLegado(
  db: DbDescadastro,
  m: { clientId: string; phone: string; texto: unknown },
  agora: Date = new Date(),
): Promise<ResultadoLegado> {
  if (!suppressionRevokeEnabled()) return { acao: "ignorado" };
  const palavra = pediuSaidaWhatsapp(m.texto) ? "sair" : respondeuSimWhatsapp(m.texto) ? "sim" : null;
  if (!palavra) return { acao: "ignorado" };
  // Telefone com DDI, como o provedor manda; o controller aceita "(11) 9..." e afins.
  const sender = normalizePhoneDigits(m.phone);
  const chave = contactKey(m.phone);
  if (!chave || !sender) return { acao: "ignorado" };
  const chip = await acharChip(db, m.clientId, sender, agora);
  if (!chip) return { acao: "sem_chip" };
  if (palavra === "sim" && !(await temPedidoRecente(db, m.clientId, chip.id, sender, agora))) return { acao: "ignorado" };

  const [item] = await db.$queryRaw<Array<{ id: bigint; created_at: Date }>>`
    INSERT INTO inbound_items (channel, channel_account_id, external_account_id, sender_external_id, client_id,
      organization_id, scope, kind, dedupe_key, state, via, optout_candidate, provider_at)
    VALUES ('whatsapp', ${chip.id}, ${chip.externalId}, ${sender}, ${m.clientId}, ${chip.organizationId}, 'CLIENT',
      ${palavra === "sair" ? "message" : "message_sim"}, ${`legacy:${randomUUID()}`}, 'feito', 'webhook',
      ${palavra === "sair"}, now())
    RETURNING id, created_at`;
  if (!item) return { acao: "ignorado" };
  const r = await tratarPalavraDescadastro(db, palavra, {
    itemId: item.id.toString(),
    clientId: m.clientId,
    organizationId: chip.organizationId,
    numberId: chip.id,
    chipKey: chip.chipKey,
    sender,
    chave,
    recebidoEm: item.created_at,
    entradaEm: item.created_at,
  }, agora);
  return { acao: r.acao, enfileirou: r.enfileirou, gravou: r.gravou };
}
