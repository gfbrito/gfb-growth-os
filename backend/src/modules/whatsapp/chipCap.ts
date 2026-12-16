/**
 * 0.35: teto diário do chip. Subir é só da agência, com motivo; o dono do chip só baixa.
 * DECISAO PROVISÓRIA D100: chip novo nasce no menor teto já usado pelo cliente (ou pelos compartilhados).
 */

export const TETO_MAX = 1000;
export const TETO_PADRAO = 50;

export const MSG_SO_AGENCIA = "Só a agência pode subir o limite por dia deste número.";
export const MSG_MOTIVO = "Escreva o motivo para subir o limite (de 5 a 300 letras).";
export const MSG_VALOR = "O limite por dia vai de 1 a 1000.";

export function capRulesOn(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.WHATSAPP_CHIP_CAP_RULES_ENABLED === "1";
}

export type ErroTeto = { erro: 400 | 403; code: string; mensagem: string };

const ERRO_AGENCIA: ErroTeto = { erro: 403, code: "CAP_SO_AGENCIA", mensagem: MSG_SO_AGENCIA };

/** Inteiro positivo vindo do corpo (número ou texto só com dígitos); senão null. */
function inteiro(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isInteger(n) ? n : null;
}

export function decidirTetoCadastro(p: { pedido: unknown; irrestrito: boolean; tetoInicial: number }): { teto: number } | ErroTeto {
  const pedido = inteiro(p.pedido);
  if (pedido === null || pedido <= 0) return { teto: p.tetoInicial };
  if (p.irrestrito) return { teto: Math.min(pedido, TETO_MAX) };
  if (pedido > p.tetoInicial) return ERRO_AGENCIA;
  return { teto: pedido };
}

export type MudancaTeto = { semMudanca: true } | { teto: number; subiu: boolean; motivo: string };

export function decidirMudancaTeto(p: { atual: number; novo: unknown; irrestrito: boolean; motivo: unknown }): MudancaTeto | ErroTeto {
  const novo = inteiro(p.novo);
  if (novo === null || novo < 1 || novo > TETO_MAX) return { erro: 400, code: "CAP_INVALIDO", mensagem: MSG_VALOR };
  if (novo === p.atual) return { semMudanca: true };
  const motivo = typeof p.motivo === "string" ? p.motivo.trim() : "";
  if (novo > p.atual) {
    if (!p.irrestrito) return ERRO_AGENCIA;
    if (motivo.length < 5 || motivo.length > 300) return { erro: 400, code: "CAP_MOTIVO", mensagem: MSG_MOTIVO };
    return { teto: novo, subiu: true, motivo };
  }
  return { teto: novo, subiu: false, motivo: motivo.slice(0, 300) || "baixado sem motivo" };
}

type DbTeto = {
  whatsAppInstance: {
    aggregate(args: { where: { organizationId: string; clientId: string | null }; _min: { dailySendCap: true } }): Promise<{ _min: { dailySendCap: number | null } }>;
  };
};

/** D100: menor teto entre os chips da organização com o mesmo cliente (null = compartilhados); nenhum = 50. */
export async function tetoInicial(db: DbTeto, p: { organizationId: string; clientId: string | null }): Promise<number> {
  const r = await db.whatsAppInstance.aggregate({
    where: { organizationId: p.organizationId, clientId: p.clientId },
    _min: { dailySendCap: true },
  });
  return r._min.dailySendCap ?? TETO_PADRAO;
}
