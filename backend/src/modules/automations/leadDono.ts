/**
 * FIX-lead-cliente: o motor só lê lead de formulário (ads_leads) com prova de dono (routing_state = 'OWNED').
 * O motor não importa traffic/ (imports.test): a chave é lida aqui com a mesma regra de config/flags.ts
 * (LEAD_OWNER_GUARD_DISABLED=1 desliga). Usado como `AND (${guardaDesligada()} OR l.routing_state = 'OWNED')`.
 */
export function guardaDesligada(): boolean {
  return process.env.LEAD_OWNER_GUARD_DISABLED === "1";
}
