/**
 * 4.10: portas do passo "enviar modelo" do motor (boot/automationPorts.ts registra). O motor não importa
 * whatsapp; aqui ficam a conferência do modelo (publicação) e a linha na fila de modelo (execução).
 *
 * Mesmas regras da escolha de modelo na conversa (3.1c, inbox/janelaModelosRegras.ts): modelo sincronizado,
 * presente, APPROVED, só variáveis de texto, valores sem quebra de linha e até 500 caracteres. Diferença: o motor
 * aceita também MARKETING (a fila confere a prova de permissão com WHATSAPP_MARKETING_PROOF_ENABLED=1).
 * A linha vai pela mesma fila e pela mesma idempotência da 3.1c (enqueueUtilityTemplate: único por
 * source_type, source_id e telefone), com source_type AUTOMATION e source_id = stepKey.
 * Nunca registra telefone nem valor de variável.
 */
import type { Prisma } from "@prisma/client";
import type { TemplateComponent } from "../channels/cloudApiGateway.js";
import { montarComponentes, slotsPreenchiveis } from "../inbox/janelaModelosRegras.js";
import {
  categoriasDoEnvio,
  enqueueUtilityTemplate,
  type UtilityTemplateDb,
} from "./utilityTemplateOutbox.js";

type Sql = Pick<Prisma.TransactionClient, "$queryRaw">;

const SOURCE_AUTOMACAO = "AUTOMATION";

/** Motivos fixos (sem dado do cliente além do nome do modelo). */
export const MOTIVO_MODELO_CONTA = {
  semConta: "o número do fluxo não é um número oficial deste cliente",
  semModelo: "modelo não sincronizado para este número e idioma",
  sumiu: "modelo sumiu da Meta na última sincronização",
  categoria: "modelo fora das categorias aceitas (utilidade ou marketing)",
  campos: "modelo com campo que a automação ainda não preenche (mídia, moeda ou código)",
} as const;

interface ModeloLinha {
  category: string;
  status: string;
  missing_since: Date | null;
  parameter_spec: unknown;
}

/** Conta oficial do cliente (escopo CLIENT, ativa) e o modelo pedido, por SQL cru (serve na publicação e no passo). */
async function lerModelo(
  tx: Sql,
  p: { clientId: string; organizationId: string; channelAccountId: string; nome: string; idioma: string },
): Promise<{ ok: true; modelo: ModeloLinha } | { ok: false; motivo: string }> {
  const [conta] = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT w.id FROM whatsapp_cloud_accounts w JOIN channel_accounts a ON a.id = w.channel_account_id
    WHERE w.channel_account_id = ${p.channelAccountId} AND a.channel = 'whatsapp' AND a.status = 'active' AND a.scope = 'CLIENT'
      AND a.client_id = ${p.clientId} AND a.organization_id = ${p.organizationId}`;
  if (!conta) return { ok: false, motivo: MOTIVO_MODELO_CONTA.semConta };
  const [m] = await tx.$queryRaw<ModeloLinha[]>`
    SELECT category, status, missing_since, parameter_spec FROM whatsapp_templates
    WHERE whatsapp_cloud_account_id = ${conta.id} AND name = ${p.nome} AND language = ${p.idioma}
      AND organization_id = ${p.organizationId} AND client_id = ${p.clientId}`;
  if (!m) return { ok: false, motivo: MOTIVO_MODELO_CONTA.semModelo };
  return { ok: true, modelo: m };
}

/** Confere o modelo e as variáveis; devolve os componentes da Meta prontos. Pura sobre a linha lida. */
export function conferirLinhaModelo(
  m: ModeloLinha,
  valores: readonly string[],
  categorias: readonly string[],
): { ok: true; categoria: string; components: TemplateComponent[] } | { ok: false; motivo: string } {
  if (m.missing_since) return { ok: false, motivo: MOTIVO_MODELO_CONTA.sumiu };
  if (m.status !== "APPROVED") return { ok: false, motivo: `modelo não aprovado na Meta (${m.status})` };
  if (!categorias.includes(m.category)) return { ok: false, motivo: MOTIVO_MODELO_CONTA.categoria };
  if (!slotsPreenchiveis(m.parameter_spec)) return { ok: false, motivo: MOTIVO_MODELO_CONTA.campos };
  const montagem = montarComponentes(m.parameter_spec, [...valores]);
  if (!montagem.ok) return { ok: false, motivo: montagem.motivo };
  return { ok: true, categoria: m.category, components: montagem.components };
}

/** Porta conferirModeloWhatsApp: publicação do fluxo (nada grava). */
export async function conferirModeloAutomacao(
  tx: Sql,
  p: { clientId: string; organizationId: string; channelAccountId: string; nome: string; idioma: string; valores: string[] },
): Promise<{ ok: true; categoria: string } | { ok: false; motivo: string }> {
  const lido = await lerModelo(tx, p);
  if (!lido.ok) return lido;
  const c = conferirLinhaModelo(lido.modelo, p.valores, categoriasDoEnvio(SOURCE_AUTOMACAO));
  return c.ok ? { ok: true, categoria: c.categoria } : c;
}

/**
 * Porta enfileirarModeloWhatsApp: linha de modelo na whatsapp_outbox, na transação do passo. O destino é o
 * contato da execução (external_id do contato do WhatsApp, do mesmo cliente e conta).
 */
export async function enfileirarModeloAutomacao(
  tx: Prisma.TransactionClient,
  p: { clientId: string; organizationId: string; channelAccountId: string; channelContactId: string; sourceId: string; nome: string; idioma: string; valores: string[]; agora: Date; expiresAt: Date },
): Promise<{ ok: true } | { ok: false; motivo: string }> {
  const lido = await lerModelo(tx, p);
  if (!lido.ok) return lido;
  const categorias = categoriasDoEnvio(SOURCE_AUTOMACAO);
  const c = conferirLinhaModelo(lido.modelo, p.valores, categorias);
  if (!c.ok) return c;
  const [ct] = await tx.$queryRaw<Array<{ external_id: string }>>`
    SELECT external_id FROM channel_contacts
    WHERE id = ${p.channelContactId} AND client_id = ${p.clientId} AND channel_account_id = ${p.channelAccountId} AND channel = 'whatsapp'`;
  if (!ct) return { ok: false, motivo: "contato não pertence ao cliente ou número do envio" };
  const r = await enqueueUtilityTemplate(
    {
      clientId: p.clientId,
      channelAccountId: p.channelAccountId,
      sourceType: SOURCE_AUTOMACAO,
      sourceId: p.sourceId,
      recipient: ct.external_id,
      recipientKind: "CONTACT",
      channelContactId: p.channelContactId,
      templateName: p.nome,
      languageCode: p.idioma,
      components: c.components,
      expiresAt: p.expiresAt,
      now: p.agora,
      categorias,
    },
    { db: tx as unknown as UtilityTemplateDb },
  );
  return r.ok ? { ok: true } : { ok: false, motivo: r.motivo };
}
